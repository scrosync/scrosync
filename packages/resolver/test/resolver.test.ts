import { describe, expect, it, vi } from 'vitest';
import type { SvodItem } from '@scrosync/adapters';
import { Library, LocalStore, type Mapping } from '@scrosync/core';
import { nodeDriver } from '../../core/test/nodeDriver';
import { AUTO_ACCEPT, REVIEW, Resolver, ingest, matchEpisode, rematch, resolveReview, normalize, score, type SearchHit, type TitleDetails, type TmdbSource } from '../src';

// Synthetic TMDB catalogue (ids are real-looking but the data is hand-written).
const CATALOG: Record<string, SearchHit[]> = {
  'movie|en-US|The Matrix': [
    { tmdbId: 603, mediaType: 'movie', title: 'The Matrix', year: 1999 },
    { tmdbId: 604, mediaType: 'movie', title: 'The Matrix Reloaded', year: 2003 },
  ],
  'tv|en-US|Synthetic Show': [{ tmdbId: 5000, mediaType: 'series', title: 'Synthetic Show', year: 2020 }],
  'movie|en-US|Dhurandhar Returns': [],
  'movie|en-IN|Dhurandhar Returns': [],
  'movie|hi-IN|Dhurandhar Returns': [{ tmdbId: 7000, mediaType: 'movie', title: 'Dhurandhar Returns', originalTitle: 'धुरंधर रिटर्न्स', year: 2026 }],
  'movie|en-US|Twins': [
    { tmdbId: 8001, mediaType: 'movie', title: 'Twins', year: 1988 },
    { tmdbId: 8002, mediaType: 'movie', title: 'Twins', year: 2026 },
  ],
  'movie|en-US|Matrx Reloded': [{ tmdbId: 604, mediaType: 'movie', title: 'The Matrix Reloaded', year: 2003 }],
};
const DETAILS: Record<string, TitleDetails> = {
  'movie|603': { imdbId: 'tt0133093', tvdbId: null, episodes: [] },
  'movie|7000': { imdbId: 'tt9990000', tvdbId: null, episodes: [] },
  'tv|5000': {
    imdbId: 'tt5000000',
    tvdbId: 50,
    episodes: [
      { season: 0, episode: 1, name: 'Special' },
      { season: 1, episode: 1, name: 'Pilot' },
      { season: 1, episode: 2, name: 'The First Thing' },
      { season: 2, episode: 1, name: 'Return' },
      { season: 2, episode: 2, name: 'The Second Thing' },
      { season: 2, episode: 3, name: 'The Third Thing' },
    ],
  },
};

function tmdb() {
  const calls: string[] = [];
  const source: TmdbSource = {
    async search(q, type, lang) {
      calls.push(`search ${type} ${lang} ${q}`);
      return CATALOG[`${type}|${lang}|${q}`] ?? [];
    },
    async details(type, id) {
      calls.push(`details ${type} ${id}`);
      return DETAILS[`${type}|${id}`] ?? null;
    },
  };
  return { source, calls };
}

function memoryL1() {
  const m = new Map<string, Mapping>();
  return { map: m, cache: { get: async (p: string, id: string) => m.get(`${p}|${id}`), put: async (x: Mapping) => void m.set(`${x.provider}|${x.providerItemId}`, x) } };
}

const item = (over: Partial<SvodItem>): SvodItem => ({ provider: 'netflix', providerItemId: 'x', profileHash: 'p1', kind: 'movie', title: '', watchedAt: '2026-12-03T00:00:00.000Z', precision: 'day_only', status: 'completed', ...over });

describe('scoring', () => {
  it('weights title 0.5, year ±1 0.3, type 0.2 and renormalises when the provider has no year', () => {
    expect(score({ title: 'The Matrix', year: 1999, mediaType: 'movie' }, { title: 'Matrix', year: 2000, mediaType: 'movie' })).toBeCloseTo(1);
    expect(score({ title: 'The Matrix', year: 1999, mediaType: 'movie' }, { title: 'The Matrix', year: 2003, mediaType: 'movie' })).toBeCloseTo(0.7);
    expect(score({ title: 'The Matrix', year: 1999, mediaType: 'movie' }, { title: 'The Matrix', year: 1999, mediaType: 'series' })).toBeCloseTo(0.8);
    expect(score({ title: 'The Matrix', mediaType: 'movie' }, { title: 'The Matrix', year: 1999, mediaType: 'movie' })).toBeCloseTo(1);
    expect(normalize('Amélie & the Café!')).toBe('amelie and the cafe');
  });
});

describe('3-tier resolver', () => {
  it('L3: auto-accepts >= 0.85 and stores both TMDB and IMDb ids in L1 and the shared catalog', async () => {
    const { source, calls } = tmdb();
    const l1 = memoryL1();
    const shared: Mapping[] = [];
    const r = new Resolver({ l1: l1.cache, l2: { resolveBatch: async () => [], share: async (m) => void shared.push(...m) }, l3: source });
    const [res] = await r.resolve([item({ providerItemId: '80000603', title: 'The Matrix' })]);
    expect(res).toMatchObject({ decision: 'auto', canonicalKey: 'movie:tmdb:603', ids: { tmdbId: 603, imdbId: 'tt0133093' } });
    expect(res!.score).toBeGreaterThanOrEqual(AUTO_ACCEPT);
    expect(l1.map.get('netflix|80000603')).toMatchObject({ tmdbId: 603, imdbId: 'tt0133093', mediaType: 'movie' });
    expect(shared).toHaveLength(1);
    // Second run: L1 hit, no TMDB traffic at all.
    calls.length = 0;
    expect((await r.resolve([item({ providerItemId: '80000603', title: 'The Matrix' })]))[0]!.canonicalKey).toBe('movie:tmdb:603');
    expect(calls).toEqual([]);
  });

  it('L2: a server mapping skips TMDB search and is cached locally', async () => {
    const { source, calls } = tmdb();
    const l1 = memoryL1();
    const r = new Resolver({ l1: l1.cache, l2: { resolveBatch: async (keys) => keys.map((k) => ({ ...k, tmdbId: 603, imdbId: 'tt0133093', mediaType: 'movie' as const })), share: async () => {} }, l3: source });
    expect((await r.resolve([item({ providerItemId: 'm1', title: 'Whatever' })]))[0]!.canonicalKey).toBe('movie:tmdb:603');
    expect(calls).toEqual([]);
    expect(l1.map.has('netflix|m1')).toBe(true);
  });

  it('falls back through regional languages (en-IN, hi-IN) before giving up', async () => {
    const { source, calls } = tmdb();
    const [res] = await new Resolver({ l1: memoryL1().cache, l3: source }).resolve([item({ title: 'Dhurandhar Returns' })]);
    expect(res!.canonicalKey).toBe('movie:tmdb:7000');
    expect(calls.filter((c) => c.startsWith('search'))).toEqual(['search movie en-US Dhurandhar Returns', 'search movie en-IN Dhurandhar Returns', 'search movie hi-IN Dhurandhar Returns']);
  });

  it('0.60–0.84 goes to Match Review with the top 3; same-name remakes without a year are never auto-accepted', async () => {
    const { source } = tmdb();
    const r = new Resolver({ l1: memoryL1().cache, l3: source });
    const [typo] = await r.resolve([item({ title: 'Matrx Reloded' })]);
    expect(typo!.decision).toBe('review');
    expect(typo!.score).toBeGreaterThanOrEqual(REVIEW);
    expect(typo!.score).toBeLessThan(AUTO_ACCEPT);
    const [twins] = await r.resolve([item({ providerItemId: 't', title: 'Twins' })]);
    expect(twins).toMatchObject({ decision: 'review', canonicalKey: null });
    expect(twins!.candidates.map((c) => c.tmdbId)).toEqual([8001, 8002]);
  });

  it('sequels: the exact title wins over its neighbours, and another part is never taken for certain', async () => {
    const decide = async (title: string, ...hits: string[]) => {
      const search = async () => hits.map((t, i) => ({ tmdbId: i + 1, mediaType: 'movie' as const, title: t, year: 1980 + i }));
      const [res] = await new Resolver({ l1: memoryL1().cache, l3: { search, details: async () => null } }).resolve([item({ title })]);
      return res!.decision === 'auto' ? hits[res!.ids!.tmdbId - 1] : res!.decision;
    };
    expect(await decide('Synthetic Fighter II', 'Synthetic Fighter III', 'Synthetic Fighter II', 'Synthetic Fighter')).toBe('Synthetic Fighter II');
    expect(await decide('Synthetic Agent: Chapter 2', 'Synthetic Agent: Chapter 3', 'Synthetic Agent: Chapter 2')).toBe('Synthetic Agent: Chapter 2');
    expect(await decide('Keepers of the Synthetic Nebula', 'Keepers of the Synthetic Nebula 2')).toBe('review');
    expect(await decide('Keepers of the Synthetic Nebula V', 'Keepers of the Synthetic Nebula')).toBe('review');
    expect(await decide('Synthetic Dunes: Part One', 'Synthetic Dunes: Part Two')).toBe('review');
    expect(await decide('Synthetic Dunes: Part One', 'Synthetic Dunes: Part 1')).toBe('Synthetic Dunes: Part 1');
    expect(await decide('Synthetic Fighter II', 'Synthetic Fighter II', 'The Synthetic Fighter II')).toBe('review');
  });

  it('< 0.60 keeps the raw title without guessing', async () => {
    const [res] = await new Resolver({ l1: memoryL1().cache, l3: tmdb().source }).resolve([item({ title: 'Completely Unknown Title' })]);
    expect(res).toMatchObject({ decision: 'unmatched', canonicalKey: null, candidates: [] });
  });

  it('maps a show once per series and pins Netflix episodes by title within the season', async () => {
    const { source, calls } = tmdb();
    const ep = (id: string, title: string) => item({ providerItemId: id, kind: 'episode', title: 'Synthetic Show', seriesTitle: 'Synthetic Show', seriesId: 's9', season: 2, episodeTitle: title });
    const res = await new Resolver({ l1: memoryL1().cache, l3: source }).resolve([ep('e2', 'The Second Thing'), ep('e3', 'The Third Thing'), ep('e9', 'Not In TMDB')]);
    expect(res.map((r) => r.canonicalKey)).toEqual(['show:tmdb:5000:s2:e2', 'show:tmdb:5000:s2:e3', null]);
    expect(res[2]).toMatchObject({ decision: 'unmatched', reason: expect.stringContaining('episode') });
    expect(calls.filter((c) => c.startsWith('search'))).toHaveLength(1);
    expect(res[0]!.ids).toMatchObject({ imdbId: 'tt5000000', tvdbId: 50 });
  });
});

describe('episode matcher', () => {
  const eps = DETAILS['tv|5000']!.episodes;
  it('uses explicit numbers, then title, then "Episode N" in single-season shows', () => {
    expect(matchEpisode(eps, { season: 1, episode: 2 })).toMatchObject({ season: 1, episode: 2 });
    expect(matchEpisode(eps, { season: 1, episodeTitle: 'The Second Thing' })).toMatchObject({ season: 2, episode: 2 });
    expect(matchEpisode([{ season: 1, episode: 1, name: 'Uno' }, { season: 1, episode: 2, name: 'Dos' }], { episodeTitle: 'Episode 2' })).toMatchObject({ season: 1, episode: 2 });
    expect(matchEpisode(eps, { episodeTitle: 'Episode 2' })).toBeNull();
  });

  it('Crunchyroll: absolute number across merged seasons, overridden by a matching title', () => {
    expect(matchEpisode(eps, { absoluteEpisode: 4 })).toMatchObject({ season: 2, episode: 2 });
    expect(matchEpisode(eps, { absoluteEpisode: 5, episodeTitle: 'Pilot' })).toMatchObject({ season: 1, episode: 1 });
    expect(matchEpisode(eps, { absoluteEpisode: 99 })).toBeNull();
  });
});

describe('ingest', () => {
  it('records every play with deterministic day ids, files reviews and imports the watchlist without an override', async () => {
    const store = await new LocalStore(nodeDriver()).init();
    const library = new Library(store);
    const r = new Resolver({ l1: memoryL1().cache, l3: tmdb().source });
    const items = [
      item({ providerItemId: '80000603', title: 'The Matrix' }),
      item({ providerItemId: '80000603', title: 'The Matrix', watchedAt: '2026-12-03T00:00:00.000Z' }),
      item({ providerItemId: 't', title: 'Twins' }),
      item({ providerItemId: 'w', title: 'The Matrix', status: 'watchlist' }),
    ];
    const report = await ingest(library, store, await r.resolve(items), 'Asia/Kolkata');
    expect(report).toEqual({ recorded: 3, watchlisted: 0, review: 1, unmatched: 0 });
    const state = await store.get('canonical_media_state', 'movie:tmdb:603');
    expect(state).toMatchObject({ status: 'completed', playCount: 1 });
    expect((await store.allDocs('match_review')).map((d) => d.key)).toEqual(['netflix|t']);

    const store2 = await new LocalStore(nodeDriver()).init();
    const wl = await ingest(new Library(store2), store2, await r.resolve([item({ providerItemId: 'w', title: 'The Matrix', status: 'watchlist' })]), 'UTC');
    expect(wl.watchlisted).toBe(1);
    const wlState = await store2.get('canonical_media_state', 'movie:tmdb:603');
    expect(wlState?.status).toBe('plan_to_watch');
    expect(wlState?.manualOverrideAt ?? null).toBeNull();
  });

  it('a play the user removed stays removed when it is read again, but watching it later that day counts', async () => {
    const store = await new LocalStore(nodeDriver()).init();
    const library = new Library(store);
    const r = new Resolver({ l1: memoryL1().cache, l3: tmdb().source });
    const read = async (at: string, watchedAt: string) => {
      vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(at) });
      await ingest(library, store, await r.resolve([item({ providerItemId: 'm', title: 'The Matrix', watchedAt, precision: 'exact' })]), 'UTC');
      return [(await store.all('watch_events')).filter((e) => !e.deleted).length, (await store.get('canonical_media_state', 'movie:tmdb:603'))?.status];
    };
    expect(await read('2026-12-03T12:00:00Z', '2026-12-03T08:00:00Z')).toEqual([1, 'completed']);
    vi.setSystemTime(Date.parse('2026-12-03T12:05:00Z'));
    await library.markUnwatched('movie:tmdb:603');
    expect(await read('2026-12-03T13:00:00Z', '2026-12-03T08:00:00Z')).toEqual([0, null]);
    expect(await read('2026-12-03T22:00:00Z', '2026-12-03T20:00:00Z')).toEqual([1, 'completed']);
    vi.useRealTimers();
  });

  it('a confirmed review re-keys the same plays instead of duplicating them', async () => {
    const store = await new LocalStore(nodeDriver()).init();
    const library = new Library(store);
    const shared: Mapping[] = [];
    const r = new Resolver({ l1: memoryL1().cache, l2: { resolveBatch: async () => [], share: async (m) => void shared.push(...m) }, l3: tmdb().source });
    const twins = item({ providerItemId: 't', title: 'Twins' });
    await ingest(library, store, await r.resolve([twins]), 'UTC');
    expect(await store.getDoc('match_review', 'netflix|t')).toBeDefined();
    await resolveReview(r, library, store, 'netflix|t', 8002, 'UTC');
    expect(await store.getDoc('match_review', 'netflix|t')).toBeUndefined();
    const events = (await store.all('watch_events')).filter((e) => e.providerItemId === 't');
    expect(events).toHaveLength(1);
    expect(events[0]!.tmdbId).toBe(8002);
    expect((await store.get('canonical_media_state', 'movie:tmdb:8002'))?.playCount).toBe(1);
    expect(shared).toEqual([]); // one person's choice does not decide for everyone
  });

  it('matches plays stored without a token once a source is available, in place', async () => {
    const store = await new LocalStore(nodeDriver()).init();
    const library = new Library(store);
    const plays = [
      item({ providerItemId: 'm', title: 'The Matrix' }),
      item({ providerItemId: 'e', kind: 'episode', title: 'Return', seriesTitle: 'Synthetic Show', seriesId: 's', season: 2, episode: 1, episodeTitle: 'Return' }),
      item({ providerItemId: 'u', title: 'Nobody Knows This One' }),
    ];
    const none: TmdbSource = { search: async () => [], details: async () => null };
    await ingest(library, store, await new Resolver({ l1: memoryL1().cache, l3: none }).resolve(plays), 'UTC');
    expect((await store.all('watch_events')).every((e) => !e.canonicalKey)).toBe(true);

    const l1 = memoryL1();
    expect(await rematch(new Resolver({ l1: l1.cache, l3: tmdb().source }), library, store, 'UTC')).toBe(2);
    const events = await store.all('watch_events');
    expect(events).toHaveLength(3);
    expect(events.map((e) => e.canonicalKey ?? null).sort()).toEqual(['movie:tmdb:603', null, 'show:tmdb:5000:s2:e1'].sort());
    // The movie's id is its own, so its mapping is kept; the episode's show id is unknown, so nothing is kept for it.
    expect([...l1.map.keys()]).toEqual(['netflix|m']);
  });

  it('a play matched again leaves Match Review', async () => {
    const store = await new LocalStore(nodeDriver()).init();
    const library = new Library(store);
    await ingest(library, store, await new Resolver({ l1: memoryL1().cache, l3: tmdb().source }).resolve([item({ providerItemId: 't', title: 'Twins' })]), 'UTC');
    expect(await store.getDoc('match_review', 'netflix|t')).toBeDefined();
    const one: TmdbSource = { search: async () => [{ tmdbId: 8002, mediaType: 'movie', title: 'Twins', year: 2026 }], details: async () => null };
    expect(await rematch(new Resolver({ l1: memoryL1().cache, l3: one }), library, store, 'UTC')).toBe(1);
    expect(await store.allDocs('match_review')).toEqual([]);
    expect((await store.all('watch_events'))[0]!.canonicalKey).toBe('movie:tmdb:8002');
  });

  it('keeping a title unmatched just clears it from the inbox', async () => {
    const store = await new LocalStore(nodeDriver()).init();
    const library = new Library(store);
    const r = new Resolver({ l1: memoryL1().cache, l3: tmdb().source });
    await ingest(library, store, await r.resolve([item({ providerItemId: 't', title: 'Twins' })]), 'UTC');
    expect(await resolveReview(r, library, store, 'netflix|t', null, 'UTC')).toBeNull();
    expect(await store.allDocs('match_review')).toEqual([]);
    expect((await store.all('watch_events'))[0]!.tmdbId ?? null).toBeNull();
  });
});
