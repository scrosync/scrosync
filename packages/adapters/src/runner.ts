import { PROVIDERS, type ProviderConfig } from './config';
import { budget as makeBudget, type SyncMode } from './budget';
import { validate } from './drift';
import { BudgetExhausted, ProviderResponseError, SchemaDriftError, SecurityViolationError } from './errors';
import { transition, type Outcome, type RunEvent } from './fsm';
import { guardedFetch } from './guard';
import { diffRails } from './raildiff';
import { CheckpointSchema, SvodItemSchema, type Checkpoint, type RailItem, type RailSnapshot, type SvodItem } from './types';
import type { z } from 'zod';

export const CHUNK = 50;

export interface AdapterContext {
  mode: SyncMode;
  checkpoint: Checkpoint;
  /** The single active profile. Adapters never enumerate or switch profiles. */
  profileHash: string;
  now: Date;
  /** Guarded, budgeted, in-origin GET/POST whose JSON is validated against the adapter's schema (drift detector). */
  fetchJson<T>(url: string, schema: z.ZodType<T>, init?: { method?: 'GET' | 'POST'; body?: string; headers?: Record<string, string> }): Promise<T>;
}

interface AdapterBase {
  provider: string;
  /** The active profile's id as the page itself knows it; null when signed out or on the profile picker. */
  profile(): string | null;
}

/** One page of history, newest first. next is the cursor of the following (older) page, null at the end. */
export interface HistoryPage {
  items: SvodItem[];
  next: string | null;
}

export interface Tier1Adapter extends AdapterBase {
  tier: 1;
  /** Starts at ctx.checkpoint.backfillCursor in backfill mode. The runner stops at the checkpoint and at the budget. */
  history(ctx: AdapterContext): AsyncIterable<HistoryPage>;
}

export interface Tier2Adapter extends AdapterBase {
  tier: 2;
  rail(ctx: AdapterContext): Promise<RailItem[]>;
}

export type Adapter = Tier1Adapter | Tier2Adapter;

export interface RunOptions {
  mode: SyncMode;
  checkpointJson?: string | null;
  profileHash: string;
  /** Page origin, e.g. https://www.netflix.com. */
  origin: string;
  fetch: typeof fetch;
  /** Receives Zod-validated chunks of at most 50 items. */
  emit: (chunk: SvodItem[]) => void | Promise<void>;
  prevSnapshot?: RailSnapshot | null;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  config?: ProviderConfig;
}

/** Ready for POST /sync/push releaseLease, plus what the host stores locally. */
export interface RunResult {
  release: { provider: string; status: Outcome['status']; cooldownUntil: string | null; checkpointJson: string };
  emitted: number;
  requests: number;
  snapshot: RailSnapshot | null;
  /** Value-free response shape and failing paths, for the redacted debug export. */
  drift: { issues: { path: string; message: string }[]; shape: unknown } | null;
  error: string | null;
}

/**
 * Runs one adapter once, inside the provider's own page. Zero retries: the first failure ends the run and the
 * circuit breaker decides the lease status. Security violations are rethrown after being recorded as a pause.
 */
export async function runAdapter(adapter: Adapter, opts: RunOptions): Promise<RunResult> {
  const config = opts.config ?? PROVIDERS[adapter.provider];
  if (!config) throw new SecurityViolationError(`unknown provider ${adapter.provider}`);
  const now = opts.now?.() ?? new Date();
  const random = opts.random ?? Math.random;
  const checkpoint = CheckpointSchema.parse(opts.checkpointJson ? JSON.parse(opts.checkpointJson) : {});
  // A checkpoint belongs to one profile; another profile starts fresh rather than mixing histories.
  const base: Checkpoint = checkpoint.profileHash && checkpoint.profileHash !== opts.profileHash ? { profileHash: opts.profileHash, strikes: checkpoint.strikes, backfillDone: false } : checkpoint;
  const budget = makeBudget(opts.mode, opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))), random);
  const raw = guardedFetch(config, budget, opts.origin, opts.fetch);
  const ctx: AdapterContext = {
    mode: opts.mode,
    checkpoint: base,
    profileHash: opts.profileHash,
    now,
    fetchJson: async (url, schema, init) => validate(schema, await raw(url, init)),
  };

  let emitted = 0;
  let newest = base.lastWatchedAt ?? null;
  let buffer: SvodItem[] = [];
  let snapshot: RailSnapshot | null = null;
  // Incremental stops at the newest play it knows, a backfill at the end of history or where the gap it fills ends.
  const cut = (opts.mode === 'incremental' ? base.lastWatchedAt : base.backfillUntil) ?? null;
  let cursor: Pick<Checkpoint, 'backfillCursor' | 'backfillDone' | 'backfillUntil'> = { backfillCursor: base.backfillCursor, backfillDone: base.backfillDone, backfillUntil: base.backfillUntil };
  let older: string | null = null;
  const flush = async () => {
    while (buffer.length) {
      const chunk = buffer.splice(0, CHUNK);
      await opts.emit(chunk);
      emitted += chunk.length;
    }
  };
  const accept = (items: SvodItem[]) => {
    for (const item of items) {
      const valid = SvodItemSchema.parse(item);
      if (valid.profileHash !== opts.profileHash || valid.provider !== adapter.provider) throw new SecurityViolationError('item from another profile or provider');
      buffer.push(valid);
      if (!newest || valid.watchedAt > newest) newest = valid.watchedAt;
    }
  };

  let event: RunEvent = { type: 'success' };
  let error: string | null = null;
  let drift: RunResult['drift'] = null;
  try {
    if (adapter.tier === 1) {
      for await (const { items: page, next } of adapter.history(ctx)) {
        // Stop once a page reaches past the cut (pages are newest first). The cut's own timestamp is re-read because
        // day_only rows share it; deterministic event ids make the overlap harmless.
        const fresh = cut ? page.filter((i) => i.watchedAt >= cut) : page;
        accept(fresh);
        await flush();
        older = next;
        if (fresh.length < page.length) break;
      }
      if (opts.mode === 'backfill') cursor = { backfillCursor: null, backfillDone: true, backfillUntil: null };
    } else {
      const diff = diffRails(opts.prevSnapshot ?? null, await adapter.rail(ctx), { provider: adapter.provider, profileHash: opts.profileHash, now, excludeKinds: config.excludeKinds ?? [] });
      accept(diff.items);
      await flush();
      snapshot = diff.snapshot;
    }
  } catch (e) {
    if (e instanceof BudgetExhausted) {
      event = { type: 'budget_exhausted' };
      await flush();
      // Unread plays remain between here and the cut: the next sessions read them as a backfill.
      if (older) cursor = { backfillCursor: older, backfillDone: false, backfillUntil: cut };
    } else if (e instanceof ProviderResponseError) {
      event = { type: e.kind, ...(e.retryAfterSec != null ? { retryAfterSec: e.retryAfterSec } : {}) };
      error = e.message;
    } else if (e instanceof SchemaDriftError) {
      event = { type: 'schema_drift' };
      drift = { issues: e.issues, shape: e.shape };
      error = e.message;
    } else if (e instanceof SecurityViolationError) {
      throw e;
    } else {
      // Our own bug (or the emit callback failing): treat like drift so a human looks before the next run.
      event = { type: 'schema_drift' };
      error = e instanceof Error ? e.message : String(e);
    }
  }
  const outcome = transition(event, base.strikes, now, random);
  const ok = event.type === 'success' || event.type === 'budget_exhausted';
  const next: Checkpoint = { ...base, profileHash: opts.profileHash, strikes: outcome.strikes, ...(ok ? cursor : {}), ...(ok && newest ? { lastWatchedAt: newest } : {}) };
  return {
    release: { provider: adapter.provider, status: outcome.status, cooldownUntil: outcome.cooldownUntil, checkpointJson: JSON.stringify(next) },
    emitted,
    requests: budget.used(),
    snapshot: ok ? snapshot : null,
    drift,
    error,
  };
}
