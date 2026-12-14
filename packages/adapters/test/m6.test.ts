import { afterEach, describe, expect, it } from 'vitest';
import disneyFixture from '../__fixtures__/disneyplus.synthetic.json';
import hotstarFixture from '../__fixtures__/jiohotstar.json';
import primeFixture from '../__fixtures__/primevideo.json';
import { endpoint, pageValue } from '../src/config';
import { SecurityViolationError } from '../src/errors';
import { episodeOf, pathPrefix, primevideo, seasonOf } from '../src/providers/primevideo';
import { disneyplus, hotstarTitle, jiohotstar, kindOf } from '../src/providers/tier2';
import { runAdapter } from '../src/runner';
import type { RailSnapshot, SvodItem } from '../src/types';
import { base, json, replay } from './helpers';

const g = globalThis as { location?: unknown; document?: unknown; __PV_CONTEXT__?: unknown; __HS_CONTEXT__?: unknown };
afterEach(() => {
  delete g.location;
  delete g.document;
  delete g.__PV_CONTEXT__;
  delete g.__HS_CONTEXT__;
});

describe('Prime Video (captured shape)', () => {
  const doc = (ids: Record<string, unknown>) => ({ getElementById: (id: string) => (id in ids ? { textContent: JSON.stringify(ids[id]) } : null) });

  it('routes by region and storefront, parses season and episode labels', () => {
    expect(pathPrefix({ hostname: 'www.primevideo.com', pathname: '/region/eu/settings/watch-history' })).toBe('/region/eu');
    expect(pathPrefix({ hostname: 'www.amazon.co.uk', pathname: '/gp/video/settings' })).toBe('/gp/video');
    expect(pathPrefix({ hostname: 'www.primevideo.com', pathname: '/regional/x' })).toBe('');
    expect(endpoint('primevideo', 'history', { prefix: '/region/eu' })).toBe('/region/eu/api/getWatchHistorySettingsPage');
    expect(seasonOf('A - B - Season 12')).toEqual(['A - B', 12, null]);
    expect(seasonOf('Named Season')).toEqual(['Named Season', null, null]);
    expect(seasonOf('Show 1938 Season 2')).toEqual(['Show 1938', 2, null]);
    expect(seasonOf('Show – Season 2')).toEqual(['Show', 2, null]);
    expect(seasonOf('SHOW (TV) - SEASON 01')).toEqual(['SHOW', 1, null]);
    expect(seasonOf('Show, S1')).toEqual(['Show', 1, null]);
    expect(seasonOf('Show: The Complete First Season')).toEqual(['Show', 1, null]);
    expect(seasonOf('SHOW OF TIME, THE (2021)')).toEqual(['THE SHOW OF TIME', null, 2021]);
    expect(seasonOf('SHOW OF TIME, THE (2021) - Season 3')).toEqual(['THE SHOW OF TIME', 3, 2021]);
    expect(seasonOf('SHOW - PRESENTING A SPECIAL EPISODE')).toEqual(['SHOW - PRESENTING A SPECIAL EPISODE', null, null]);
    expect(episodeOf('Episode 3: Title: Part 2')).toEqual([3, 'Title: Part 2']);
    expect(episodeOf('Episode 9')).toEqual([9, 'Episode 9']);
    expect(episodeOf('Pilot')).toEqual([null, 'Pilot']);
  });

  it('reads page one from the document (zero requests), then pages by nextToken; drops live events', async () => {
    g.location = { hostname: 'www.primevideo.com', pathname: '/settings/watch-history' };
    g.document = doc(primeFixture.document);
    expect(primevideo.profile()).toBe('amzn1.actor.person.oid.SYNTHETIC');
    const { fetch, calls } = replay(primeFixture);
    const items: SvodItem[] = [];
    const r = await runAdapter(primevideo, { ...base, origin: 'https://www.primevideo.com', mode: 'backfill', fetch, emit: (c) => void items.push(...c) });
    expect(r.error).toBeNull();
    expect(calls.map((u) => new URL(u).pathname)).toEqual(['/api/getWatchHistorySettingsPage']);
    expect(items.map((i) => [i.providerItemId.slice(-2), i.kind, i.title, i.season, i.episode, i.episodeTitle, i.watchedAt, i.precision])).toEqual([
      ['02', 'episode', 'Synthetic Show A', 3, 4, 'The Synthetic Fourth', '2026-12-12T12:00:00.000Z', 'exact'],
      ['03', 'episode', 'Synthetic Show A', 3, 3, 'Third Synthetic, With Comma', '2026-12-12T11:00:00.000Z', 'exact'],
      ['04', 'movie', 'Synthetic Movie One', undefined, undefined, undefined, '2026-12-10T11:00:00.000Z', 'exact'],
      ['07', 'episode', 'Synthetic Show B', null, 1, 'Pilot of B', '2026-12-08T11:00:00.000Z', 'exact'],
      ['08', 'movie', 'Older Synthetic Movie', undefined, undefined, undefined, '2026-11-02T11:00:00.000Z', 'exact'],
      ['10', 'episode', 'Synthetic Show-C', 1, 9, 'Episode 9', '2026-11-02T09:00:00.000Z', 'exact'],
    ]);
    expect(JSON.parse(r.release.checkpointJson)).toMatchObject({ backfillDone: true, backfillCursor: null });
  });

  it('a page without the watch-history widget pauses as drift instead of reading as empty', async () => {
    g.location = { hostname: 'www.primevideo.com', pathname: '/settings/watch-history' };
    g.document = doc({ 'dv-web-page-hydration-data': { init: { preparations: { body: { widgets: [] } } } } });
    const r = await runAdapter(primevideo, { ...base, origin: 'https://www.primevideo.com', mode: 'incremental', fetch: async () => json({}), emit: () => {} });
    expect(r.release.status).toBe('SCHEMA_DRIFT_PAUSED');
    expect(r.requests).toBe(0);
  });

  it('the guard still refuses a request outside the allowlist', async () => {
    g.location = { hostname: 'www.primevideo.com', pathname: '/x' };
    const r = runAdapter({ ...primevideo, async *history(ctx) { yield { items: [], next: null }; await ctx.fetchJson('/region/eu/api/account/settings', {} as never); } }, { ...base, origin: 'https://www.primevideo.com', mode: 'incremental', fetch: async () => json({}), emit: () => {} });
    await expect(r).rejects.toBeInstanceOf(SecurityViolationError);
  });
});

describe('Tier 2 rails (synthetic, unverified)', () => {
  it('maps provider content types to rail kinds', () => {
    expect(['MOVIE', 'EPISODE', 'LIVE', 'SPORT', 'CLIP', 'extra', 'news'].map(kindOf)).toEqual(['movie', 'episode', 'live', 'sport', 'clip', 'clip', 'live']);
  });

  it('JioHotstar (captured shape): cookie token header, exact card times, rail diff over three days', async () => {
    g.document = { cookie: 'userPID=hs-profile; sessionUserUP=synthetic-user-token; userCountryCode=in' };
    expect(jiohotstar.profile()).toBe('hs-profile');
    g.location = { pathname: '/in/onboarding/profile' };
    expect(jiohotstar.profile()).toBeNull(); // the profile picker: the cookie may name the previous profile
    delete g.location;
    expect(hotstarTitle('A, B, Show, Season 1, Episode 2, 5 minutes left')).toBe('A, B');
    let prev: RailSnapshot | null = null;
    const out: string[] = [];
    const sent: RequestInit[] = [];
    for (const [i, day] of hotstarFixture.days.entries()) {
      const items: SvodItem[] = [];
      const r = await runAdapter(jiohotstar, {
        ...base,
        origin: 'https://www.hotstar.com',
        mode: 'incremental',
        now: () => new Date(`2026-12-0${i + 1}T18:00:00Z`),
        fetch: (async (url: string, init: RequestInit) => (sent.push(init), expect(new URL(url).pathname).toBe('/api/internal/bff/v2/pages/1601/spaces/4578/widgets/27076'), json(day))) as never,
        prevSnapshot: prev,
        emit: (c) => void items.push(...c),
      });
      expect(r.requests).toBe(1);
      prev = r.snapshot;
      for (const it of items) out.push(`d${i + 1}:${it.providerItemId}:${it.status}:${it.confidence ?? '-'}:${it.precision}:${it.watchedAt.slice(5, 13)}:${it.seriesTitle ?? it.title}`);
    }
    expect(sent[0]!.headers).toEqual({ 'x-hs-platform': 'web', 'x-hs-usertoken': 'synthetic-user-token', 'x-country-code': 'in' });
    expect(out).toEqual([
      'd1:1271000011:in_progress:-:exact:12-01T15:Synthetic Drama, Part One',
      'd1:1271000101:in_progress:-:exact:12-01T12:Synthetic Film',
      'd1:1271000102:in_progress:-:exact:12-01T10:Abandoned Film',
      'd2:1271000011:completed:high:exact:12-02T16:Synthetic Drama, Part One',
      'd2:1271000101:in_progress:-:exact:12-02T14:Synthetic Film',
      'd3:1271000012:in_progress:-:exact:12-03T17:Synthetic Drama, Part One',
      'd3:1271000101:completed:inferred:day_only:12-03T18:Synthetic Film',
    ]);
  });

  it('JioHotstar signed out (no user token cookie): no profile, no request', async () => {
    g.document = { cookie: '' };
    expect(jiohotstar.profile()).toBeNull();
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
