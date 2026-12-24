import { CheckpointSchema, registry, successCooldownMs, type RailSnapshot, type RunResult, type SvodItem } from '@scrosync/adapters';
import { LeaseResultSchema, type LeaseRelease } from '@scrosync/core';
import { ingest, type Resolution } from '@scrosync/resolver';
import { transport } from '@/bridge/transport';
import { TransportError } from '@/bridge/protocol';
import { errorText } from '@/lib/errors';
import { MetadataUnavailableError } from '@/lib/metadataRetry';
import { STREAMING } from '@/lib/streaming';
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
  // The service itself was fine, only the title lookup was refused: come back soon instead of in the next 6–12 h window.
  const ms = e instanceof MetadataUnavailableError ? 30 * 60_000 : successCooldownMs(Math.random);
  return { provider, status: 'COOLDOWN', cooldownUntil: new Date(Date.now() + ms).toISOString(), checkpointJson };
}

const CONNECTED = (provider: string) => `svod-connected:${provider}`;

/**
 * Services this device should sync, of those the app offers. Web: the extension's host permissions. Native: every
 * adapter can run in the shared WebView, so only services the user signed in to here, or that synced successfully before.
 */
export async function connectedProviders(s: Pick<Services, 'store'>): Promise<string[]> {
  const st = await transport.status();
  if (!st.available) return [];
  const granted = st.granted.filter((id) => STREAMING.includes(id));
  if (transport.kind !== 'native') return granted;
  const out: string[] = [];
  for (const id of granted) if (await s.store.getMeta(CONNECTED(id))) out.push(id);
  return out;
}

/** Connected services whose last sync found them signed out: the user must sign in again. */
export async function signedOutProviders(s: Services): Promise<string[]> {
  const out: string[] = [];
  // Only services the user can still reach in Streaming services to sign in again.
  for (const id of STREAMING) {
    if (!(await s.store.getMeta(CONNECTED(id)))) continue;
    try {
      if (JSON.parse((await s.store.getMeta(`svod:${id}`)) ?? '{}').status === 'NEEDS_REAUTH') out.push(id);
    } catch {
      // unreadable meta: treat as not signed out
    }
  }
  return out;
}

/** Sign in to a service (native: login sheet; web: extension permission) and remember it as connected. */
export async function connectProvider(s: Services, provider: string): Promise<void> {
  await transport.connect(provider);
  await s.store.setMeta(CONNECTED(provider), '1');
}

/** Lifts a "signed out" or "paused" stop on every device, and forgets it here so Home and the automatic sync go on. */
export async function resumeProvider(s: Services, provider: string): Promise<void> {
  await s.api.request('PUT', '/api/v1/providers/status', { provider, status: 'IDLE' });
  await s.store.setMeta(`svod:${provider}`, null);
}

/** Native sign-out clears the one shared cookie store, so every service stops counting as connected. */
export async function disconnectProvider(s: Services, provider: string): Promise<void> {
  await transport.disconnect(provider);
  for (const id of transport.kind === 'native' ? [...registry.keys()] : [provider]) await s.store.setMeta(CONNECTED(id), null);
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
  /**
   * Drops finishes the rail gives no time for when a play since this device's last look already covers them. A play the
   * user removed counts too: it must not come back.
   */
  const unrecorded = async (found: Resolution[]) => {
    const guessed = (i: SvodItem) => i.status === 'completed' && i.confidence != null && i.precision !== 'exact';
    if (!prevSnapshot || !found.some((r) => guessed(r.item))) return found;
    await s.engine.sync().catch(() => undefined); // another device may have recorded them; without its plays, go on with ours
    const since = (await s.store.all('watch_events')).filter((e) => e.status === 'completed' && e.watchedAt > prevSnapshot.takenAt);
    return found.filter(
      (r) => !guessed(r.item) || !since.some((e) => (e.canonicalKey != null && e.canonicalKey === r.canonicalKey) || (e.provider === r.item.provider && e.providerItemId === r.item.providerItemId)),
    );
  };
  let chain: Promise<void> = Promise.resolve();
  const onChunk = (items: SvodItem[]) => {
    chain = chain.then(async () => {
      const r = await ingest(s.library, s.store, await unrecorded(await resolver.resolve(items)), timeZone);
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
    error = errorText(e);
    release = failed(provider, e, checkpointJson);
  }
  await s.engine.sync(release);
  await s.store.setMeta(`svod:${provider}`, JSON.stringify({ at: new Date().toISOString(), status: release.status, error, ...totals }));
  const outcome = release.status === 'NEEDS_REAUTH' || release.status === 'SCHEMA_DRIFT_PAUSED' ? release.status : result ? 'SYNCED' : 'FAILED';
  if (outcome === 'SYNCED') await s.store.setMeta(CONNECTED(provider), '1');
  return { provider, outcome, status: release.status, ...totals, error };
}
