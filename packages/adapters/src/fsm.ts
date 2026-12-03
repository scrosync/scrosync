import type { ResponseKind } from './errors';

export type SyncStatus = 'IDLE' | 'COOLDOWN' | 'NEEDS_REAUTH' | 'SCHEMA_DRIFT_PAUSED';

/** What ended a run. budget_exhausted is a clean stop; everything else except success is a failure. */
export type RunEvent =
  | { type: 'success' }
  | { type: 'budget_exhausted' }
  | { type: 'schema_drift' }
  | { type: ResponseKind; retryAfterSec?: number };

export interface Outcome {
  status: SyncStatus;
  cooldownUntil: string | null;
  /** Consecutive WAF/CAPTCHA blocks; the second earns the long cooldown. Reset by a clean run. */
  strikes: number;
}

const HOUR = 3_600_000;

/** 6–12 h, then -15%..+25% jitter, so syncs never settle into a detectable rhythm. */
export function successCooldownMs(random: () => number): number {
  const base = (6 + 6 * random()) * HOUR;
  return base * (1 - 0.15 + 0.4 * random());
}

/**
 * Fail-closed circuit breaker (spec §8C.3). There is no retry state: every failure ends the run and the next attempt
 * waits for the lease's cooldown.
 */
export function transition(event: RunEvent, strikes: number, now: Date, random: () => number = Math.random): Outcome {
  const at = (ms: number) => new Date(now.getTime() + ms).toISOString();
  switch (event.type) {
    case 'success':
    case 'budget_exhausted':
      return { status: 'COOLDOWN', cooldownUntil: at(successCooldownMs(random)), strikes: 0 };
    case 'unauthorized':
    case 'html':
      return { status: 'NEEDS_REAUTH', cooldownUntil: null, strikes };
    case 'waf':
      return { status: 'COOLDOWN', cooldownUntil: at((strikes >= 1 ? 96 : 48) * HOUR), strikes: strikes + 1 };
    case 'rate_limited':
      return { status: 'COOLDOWN', cooldownUntil: at(Math.max((event.retryAfterSec ?? 0) * 1000, 24 * HOUR)), strikes };
    case 'server_error':
    case 'unexpected_status':
      // Abort; the next normal window decides. Not a strike: provider outages are not about us.
      return { status: 'COOLDOWN', cooldownUntil: at(successCooldownMs(random)), strikes };
    case 'schema_drift':
      return { status: 'SCHEMA_DRIFT_PAUSED', cooldownUntil: null, strikes };
  }
}
