import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fixture from '../__fixtures__/netflix.synthetic.json';
import { netflix, seasonNumber } from '../src/providers/netflix';
import { runAdapter } from '../src/runner';
import type { SvodItem } from '../src/types';
import { base, replay } from './helpers';

const g = globalThis as { netflix?: unknown };

describe('Netflix adapter (synthetic fixture, unverified)', () => {
  beforeEach(() => {
    g.netflix = { reactContext: { models: { userInfo: { data: { guid: 'PROFILE-GUID' } }, serverDefs: { data: { BUILD_IDENTIFIER: 'vSYNTH' } } } } };
  });
  afterEach(() => delete g.netflix);

  it('reads the active profile from the page and nothing else', () => {
    expect(netflix.profile()).toBe('PROFILE-GUID');
    delete g.netflix;
    expect(netflix.profile()).toBeNull();
  });

  it('maps one page of viewing activity plus My List into day-precision items', async () => {
    const { fetch, calls } = replay(fixture);
    const items: SvodItem[] = [];
    const r = await runAdapter(netflix, { ...base, mode: 'incremental', fetch, emit: (c) => void items.push(...c) });
    expect(r.release.status).toBe('COOLDOWN');
    expect(calls.map((u) => new URL(u).pathname)).toEqual(['/api/shakti/vSYNTH/viewingactivity', '/api/shakti/vSYNTH/mylist']);
    expect(items.map((i) => [i.providerItemId, i.kind, i.status, i.season, i.episodeTitle, i.progressPct])).toEqual([
      ['90000001', 'episode', 'completed', 2, 'The Second Thing', 89],
      ['90000002', 'episode', 'in_progress', 2, 'The Third Thing', 22],
      ['90000010', 'movie', 'completed', null, null, 97],
      ['90000020', 'episode', 'completed', null, 'Episode 1', null],
      ['90000030', 'movie', 'watchlist', undefined, undefined, undefined],
    ]);
    expect(items[0]).toMatchObject({ title: 'Synthetic Show', seriesId: '90000000', precision: 'day_only', watchedAt: '2025-12-04T00:00:00.000Z' });
    // Short page = end of history; the watchlist date never moves the incremental checkpoint.
    expect(JSON.parse(r.release.checkpointJson).lastWatchedAt).toBe('2025-12-04T00:00:00.000Z');
  });

  it('backfill marks history done after a short page', async () => {
    const { fetch } = replay(fixture);
    const r = await runAdapter(netflix, { ...base, mode: 'backfill', fetch, emit: () => {} });
    expect(JSON.parse(r.release.checkpointJson)).toMatchObject({ backfillCursor: null, backfillDone: true });
  });

  it('a missing build id is schema drift, not a guess', async () => {
    g.netflix = { reactContext: { models: { userInfo: { data: { guid: 'x' } } } } };
    const { fetch, calls } = replay(fixture);
    const r = await runAdapter(netflix, { ...base, mode: 'incremental', fetch, emit: () => {} });
    expect(r.release.status).toBe('SCHEMA_DRIFT_PAUSED');
    expect(calls).toEqual([]);
  });

  it('parses season descriptors conservatively', () => {
    expect([seasonNumber('Season 3'), seasonNumber('Staffel 2'), seasonNumber('Limited Series'), seasonNumber('Part 2'), seasonNumber(undefined)]).toEqual([3, 2, null, null, null]);
  });
});
