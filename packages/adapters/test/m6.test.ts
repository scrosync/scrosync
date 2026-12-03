import { afterEach, describe, expect, it } from 'vitest';
import disneyFixture from '../__fixtures__/disneyplus.synthetic.json';
import hotstarFixture from '../__fixtures__/jiohotstar.synthetic.json';
import primeFixture from '../__fixtures__/primevideo.synthetic.json';
import { endpoint, pageValue } from '../src/config';
import { SecurityViolationError } from '../src/errors';
import { pathPrefix, primevideo } from '../src/providers/primevideo';
import { disneyplus, jiohotstar, kindOf } from '../src/providers/tier2';
import { runAdapter } from '../src/runner';
import type { RailSnapshot, SvodItem } from '../src/types';
import { base, json, replay } from './helpers';

const g = globalThis as { location?: unknown; __PV_CONTEXT__?: unknown; __HS_CONTEXT__?: unknown };
afterEach(() => {
  delete g.location;
  delete g.__PV_CONTEXT__;
  delete g.__HS_CONTEXT__;
});

describe('Prime Video (synthetic, unverified)', () => {
  it('routes by region and storefront', () => {
    expect(pathPrefix({ hostname: 'www.primevideo.com', pathname: '/region/eu/settings/watch-history' })).toBe('/region/eu');
    expect(pathPrefix({ hostname: 'www.amazon.co.uk', pathname: '/gp/video/settings' })).toBe('/gp/video');
    expect(pathPrefix({ hostname: 'www.primevideo.com', pathname: '/regional/x' })).toBe('');
    expect(endpoint('primevideo', 'history', { prefix: '/region/eu' })).toBe('/region/eu/api/getWatchHistory');
  });

  it('walks episode -> season -> series GTIs, drops trailers and unplayed rentals, pages by token', async () => {
    g.location = { hostname: 'www.primevideo.com', pathname: '/region/eu/settings/watch-history' };
    g.__PV_CONTEXT__ = { profile: { id: 'pv-profile' } };
    expect(primevideo.profile()).toBe('pv-profile');
    const { fetch, calls } = replay(primeFixture);
    const items: SvodItem[] = [];
    const r = await runAdapter(primevideo, { ...base, origin: 'https://www.primevideo.com', mode: 'backfill', fetch, emit: (c) => void items.push(...c) });
    expect(calls.map((u) => new URL(u).pathname + new URL(u).search)).toEqual(['/region/eu/api/getWatchHistory', '/region/eu/api/getWatchHistory?nextToken=tok-2']);
    expect(items.map((i) => [i.providerItemId, i.kind, i.title, i.seriesId, i.season, i.episode, i.episodeTitle, i.year, i.status])).toEqual([
      ['amzn1.dv.gti.EP-3', 'episode', 'Synthetic Prime Series', 'amzn1.dv.gti.SERIES-1', 2, 3, 'The Third Episode', 2019, 'completed'],
      ['amzn1.dv.gti.MOVIE-1', 'movie', 'Synthetic Prime Movie', null, null, null, null, 2024, 'in_progress'],
      ['amzn1.dv.gti.MOVIE-2', 'movie', 'Older Synthetic Movie', null, null, null, null, 2001, 'completed'],
    ]);
    expect(JSON.parse(r.release.checkpointJson)).toMatchObject({ backfillDone: true, backfillCursor: null });
  });

  it('the guard still refuses a request outside the regional allowlist', async () => {
    g.location = { hostname: 'www.primevideo.com', pathname: '/region/europe/x' };
    g.__PV_CONTEXT__ = { profile: { id: 'p' } };
    // "/region/europe" does not match the 2-letter pattern, so the prefix is dropped; a hand-made bad path is refused.
    expect(pathPrefix(g.location as never)).toBe('');
    const r = runAdapter({ ...primevideo, async *history(ctx) { yield { items: [], next: null }; await ctx.fetchJson('/region/eu/api/account/settings', {} as never); } }, { ...base, origin: 'https://www.primevideo.com', mode: 'incremental', fetch: async () => json({}), emit: () => {} });
    await expect(r).rejects.toBeInstanceOf(SecurityViolationError);
  });
});

describe('Tier 2 rails (synthetic, unverified)', () => {
  it('maps provider content types to rail kinds', () => {
    expect(['MOVIE', 'EPISODE', 'LIVE', 'SPORT', 'CLIP', 'extra', 'news'].map(kindOf)).toEqual(['movie', 'episode', 'live', 'sport', 'clip', 'clip', 'live']);
  });

  it('JioHotstar: three days of snapshots -> one high and one inferred completion, live/sport/clip ignored', async () => {
    g.__HS_CONTEXT__ = { profile: { id: 'hs-1' } };
    expect(jiohotstar.profile()).toBe('hs-1');
    let prev: RailSnapshot | null = null;
    const done: string[] = [];
    const progress: string[] = [];
    for (const [i, day] of hotstarFixture.days.entries()) {
      const items: SvodItem[] = [];
      const r = await runAdapter(jiohotstar, {
        ...base,
        origin: 'https://www.hotstar.com',
        mode: 'incremental',
        now: () => new Date(`2026-12-0${i + 1}T18:00:00Z`),
        fetch: async () => json(day),
        prevSnapshot: prev,
        emit: (c) => void items.push(...c),
      });
      expect(r.requests).toBe(1);
      prev = r.snapshot;
      for (const it of items) (it.status === 'completed' ? done : progress).push(`d${i + 1}:${it.providerItemId}:${it.confidence ?? '-'}`);
    }
    expect(done).toEqual(['d2:HS-EP-11:high', 'd3:HS-MOV-1:inferred']);
    expect(progress).toEqual(['d1:HS-EP-11:-', 'd1:HS-MOV-1:-', 'd1:HS-MOV-2:-', 'd2:HS-MOV-1:-', 'd3:HS-EP-12:-']);
    expect(prev!.items.map((i) => i.id)).toEqual(['HS-EP-12']);
  });

  it('Disney+: present >= 85 % completes, extras never count', async () => {
    const items: SvodItem[] = [];
    await runAdapter(disneyplus, { ...base, origin: 'https://www.disneyplus.com', mode: 'incremental', fetch: async () => json(disneyFixture.body), emit: (c) => void items.push(...c) });
    expect(items.map((i) => [i.providerItemId, i.status, i.seriesTitle ?? null])).toEqual([
      ['DP-EP-1', 'completed', 'Synthetic Disney Series'],
      ['DP-MOV-1', 'in_progress', null],
    ]);
  });

  it('reads profile ids only from the configured page global', () => {
    expect(pageValue('nope.missing')).toBeNull();
    expect(pageValue(undefined)).toBeNull();
  });
});
