import { CheckpointSchema, successCooldownMs, type RailSnapshot, type RunResult, type SvodItem } from '@stream-sync/adapters';
import { LeaseResultSchema, type LeaseRelease } from '@stream-sync/core';
import { ingest } from '@stream-sync/resolver';
import { transport } from '@/bridge/transport';
import { TransportError } from '@/bridge/protocol';
import type { Services } from '@/storage/services';
import { makeResolver } from './sources';

export interface SvodReport {
  provider: string;
  outcome: 'SYNCED' | 'SKIP_COOLDOWN' | 'NEEDS_REAUTH' | 'SCHEMA_DRIFT_PAUSED' | 'FAILED' | 'UNAVAILABLE';
  retryAt?: string | null;
  recorded: number;
  review: number;
  unmatched: number;
  watchlisted: number;
  requests: number;
  status?: LeaseRelease['status'];
  error?: string;
}

const empty = { recorded: 0, review: 0, unmatched: 0, watchlisted: 0, requests: 0 };

/** Lease-held failure that never ran the adapter (or lost its output): no strike, normal next window, old checkpoint. */
function failed(provider: string, e: unknown, checkpointJson: string | null): LeaseRelease {
  const kind = e instanceof TransportError ? e.kind : 'page';
  if (kind === 'signed_out') return { provider, status: 'NEEDS_REAUTH', cooldownUntil: null, checkpointJson };
  if (kind === 'security') return { provider, status: 'SCHEMA_DRIFT_PAUSED', cooldownUntil: null, checkpointJson };
  return { provider, status: 'COOLDOWN', cooldownUntil: new Date(Date.now() + successCooldownMs(Math.random)).toISOString(), checkpointJson };
}

/**
 * One SVOD sync, foreground only: lease (5-min multi-device lock + cooldown) -> run the adapter in the provider's own
 * page -> resolve + store each 50-item chunk locally -> push with the lease release. A second device gets SKIP_COOLDOWN
 * and simply pulls the result through the server.
 */
export async function syncProvider(s: Services, provider: string, timeZone: string): Promise<SvodReport> {
  const available = await transport.status();
  if (!available.available || !available.granted.includes(provider)) {
    return { provider, outcome: 'UNAVAILABLE', ...empty, error: available.detail ?? 'not granted' };
  }
  const lease = await s.api.request('POST', '/api/v1/sync/lease', { provider, deviceId: s.deviceId }, LeaseResultSchema);
  if (lease.result !== 'GRANTED') {
    await s.engine.sync(); // nothing to run here; whatever the other device found arrives by pull
    return { provider, outcome: lease.result, retryAt: lease.retryAt, ...empty };
  }
  const checkpointJson = lease.checkpointJson ?? null;
  const checkpoint = CheckpointSchema.safeParse(checkpointJson ? JSON.parse(checkpointJson) : {});
  // Backfill (5 pages a session) until history is exhausted, then incremental (2 requests).
  const mode = checkpoint.success && checkpoint.data.backfillDone ? 'incremental' : 'backfill';
  const prevSnapshot = (await s.store.getDoc<RailSnapshot>('rail_snapshots', provider)) ?? null;
  const resolver = await makeResolver(s);
  const totals = { ...empty };
  let chain: Promise<void> = Promise.resolve();
  const onChunk = (items: SvodItem[]) => {
    chain = chain.then(async () => {
      const r = await ingest(s.library, s.store, await resolver.resolve(items), timeZone);
      totals.recorded += r.recorded;
      totals.review += r.review;
      totals.unmatched += r.unmatched;
      totals.watchlisted += r.watchlisted;
    });
  };

  let release: LeaseRelease;
  let result: RunResult | null = null;
  let error: string | undefined;
  try {
    result = await transport.run({ provider, mode, checkpointJson, prevSnapshot }, onChunk);
    // If storing a chunk failed, the checkpoint must not move past it: the old one is released instead.
    await chain;
    release = result.release;
    totals.requests = result.requests;
    error = result.error ?? undefined;
    if (result.snapshot) await s.store.putDoc('rail_snapshots', provider, result.snapshot);
    if (result.drift) await s.store.setMeta(`drift:${provider}`, JSON.stringify({ at: new Date().toISOString(), ...result.drift }));
  } catch (e) {
    await chain.catch(() => undefined);
    error = e instanceof Error ? e.message : String(e);
    release = failed(provider, e, checkpointJson);
  }
  await s.engine.sync(release);
  await s.store.setMeta(`svod:${provider}`, JSON.stringify({ at: new Date().toISOString(), status: release.status, error, ...totals }));
  const outcome = release.status === 'NEEDS_REAUTH' || release.status === 'SCHEMA_DRIFT_PAUSED' ? release.status : result ? 'SYNCED' : 'FAILED';
  return { provider, outcome, status: release.status, ...totals, error };
}
