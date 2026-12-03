import { describe, expect, it } from 'vitest';
import { LIMITS } from '../src/budget';
import { runAdapter } from '../src/runner';
import type { SvodItem } from '../src/types';
import { base, fakeHistory, json } from './helpers';

/** Endless history: page N holds 60 items on day 2026-12-(30-N), newest first. */
function pager() {
  const calls: string[] = [];
  const fetchImpl = (async (url: string) => {
    calls.push(url);
    const pg = Number(new URL(url).searchParams.get('pg'));
    const day = String(30 - pg).padStart(2, '0');
    return json({ items: Array.from({ length: 60 }, (_, i) => ({ id: `p${pg}-${i}`, title: `T${pg}-${i}`, date: `2026-11-${day}` })) });
  }) as unknown as typeof fetch;
  return { fetch: fetchImpl, calls };
}

describe('budgets and paging', () => {
  it('backfill stops after 5 pages with a 3–7 s pause between requests, then cools down cleanly', async () => {
    const { fetch, calls } = pager();
    const sleeps: number[] = [];
    const chunks: SvodItem[][] = [];
    const result = await runAdapter(fakeHistory, { ...base, mode: 'backfill', fetch, sleep: async (ms) => void sleeps.push(ms), random: Math.random, emit: (c) => void chunks.push(c) });
    expect(calls).toHaveLength(LIMITS.backfill);
    expect(result.requests).toBe(5);
    expect(sleeps).toHaveLength(4);
    for (const ms of sleeps) expect(ms).toBeGreaterThanOrEqual(3000), expect(ms).toBeLessThanOrEqual(7000);
    expect(result.emitted).toBe(300);
    expect(Math.max(...chunks.map((c) => c.length))).toBe(50);
    expect(result.release.status).toBe('COOLDOWN');
    expect(JSON.parse(result.release.checkpointJson)).toMatchObject({ profileHash: 'p1', lastWatchedAt: '2026-11-30', strikes: 0, backfillCursor: '5', backfillDone: false });
  });

  it('the next backfill session resumes at the stored cursor instead of re-reading pages 0–4', async () => {
    const { fetch, calls } = pager();
    const checkpointJson = JSON.stringify({ profileHash: 'p1', lastWatchedAt: '2026-11-30', backfillCursor: '5', strikes: 0 });
    const result = await runAdapter(fakeHistory, { ...base, mode: 'backfill', fetch, emit: () => {}, checkpointJson });
    expect(calls.map((u) => new URL(u).searchParams.get('pg'))).toEqual(['5', '6', '7', '8', '9']);
    // The newest-seen checkpoint is untouched by reading older pages.
    expect(JSON.parse(result.release.checkpointJson)).toMatchObject({ lastWatchedAt: '2026-11-30', backfillCursor: '10' });
  });

  it('incremental uses at most 2 requests', async () => {
    const { fetch, calls } = pager();
    const result = await runAdapter(fakeHistory, { ...base, mode: 'incremental', fetch, emit: () => {} });
    expect(calls).toHaveLength(2);
    expect(result.emitted).toBe(120);
  });

  it('incremental stops at the checkpoint and re-reads only its own day', async () => {
    const { fetch, calls } = pager();
    const result = await runAdapter(fakeHistory, { ...base, mode: 'incremental', fetch, emit: () => {}, checkpointJson: JSON.stringify({ profileHash: 'p1', lastWatchedAt: '2026-11-30', strikes: 0 }) });
    expect(calls).toHaveLength(2);
    expect(result.emitted).toBe(60);
  });

  it('a checkpoint from another profile starts fresh instead of mixing histories', async () => {
    const { fetch } = pager();
    const result = await runAdapter(fakeHistory, { ...base, mode: 'incremental', fetch, emit: () => {}, checkpointJson: JSON.stringify({ profileHash: 'other', lastWatchedAt: '2026-12-25', strikes: 1 }) });
    expect(result.emitted).toBe(120);
    expect(JSON.parse(result.release.checkpointJson).profileHash).toBe('p1');
  });
});
