import { BudgetExhausted } from './errors';
import type { Budget } from './guard';

export type SyncMode = 'incremental' | 'backfill';

/** incremental_sync: 2 requests. backfill_chunk: 5 pages per session. */
export const LIMITS: Record<SyncMode, number> = { incremental: 2, backfill: 5 };
export const SLEEP_MS = { min: 3000, max: 7000 };

/** Request counter plus a 3–7 s random pause before every request after the first. */
export function budget(mode: SyncMode, sleep: (ms: number) => Promise<void>, random: () => number = Math.random): Budget & { used: () => number } {
  let used = 0;
  return {
    used: () => used,
    async take() {
      if (used >= LIMITS[mode]) throw new BudgetExhausted(`${mode} budget of ${LIMITS[mode]} requests used`);
      if (used > 0) await sleep(SLEEP_MS.min + (SLEEP_MS.max - SLEEP_MS.min) * random());
      used++;
    },
  };
}
