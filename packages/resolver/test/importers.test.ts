import { afterEach, describe, expect, it, vi } from 'vitest';
import { Library, LocalStore, type Mapping } from '@scrosync/core';
import { nodeDriver } from '../../core/test/nodeDriver';
import { Resolver, applyImport, exportScroSync, importScroSync, ingest, parseCsv, parseImdb, parseImportFile, parseLetterboxd, parseMyDramaList, parseTrakt, rematch, resolveReview, type ReviewEntry, type SearchHit, type TmdbSource } from '../src';

// Synthetic export files in each service's documented column layout.
const TRAKT_HISTORY = [
  { id: 1, watched_at: '2026-11-01T20:00:00.000Z', action: 'watch', type: 'movie', movie: { title: 'The Matrix', year: 1999, ids: { trakt: 481, imdb: 'tt0133093', tmdb: 603 } } },
  { id: 2, watched_at: '2026-11-02T21:00:00.000Z', action: 'scrobble', type: 'episode', episode: { season: 1, number: 2, title: 'The Kingsroad', ids: {} }, show: { title: 'Game of Thrones', year: 2011, ids: { tmdb: 1399, imdb: 'tt0944947' } } },
];
const TRAKT_RATINGS = [{ rated_at: '2026-11-03T10:00:00.000Z', rating: 9, type: 'movie', movie: { title: 'The Matrix', year: 1999, ids: { tmdb: 603 } } }];
const TRAKT_WATCHLIST = [{ listed_at: '2026-11-04T10:00:00.000Z', type: 'show', show: { title: 'Severance', year: 2022, ids: { tmdb: 95396 } } }];
const LB_DIARY = `Date,Name,Year,Letterboxd URI,Rating,Rewatch,Tags,Watched Date
2026-11-05,"Amélie",2001,https://boxd.it/a1,4.5,,,2026-11-05
2026-11-06,"Parasite",2019,https://boxd.it/p1,,Yes,"tag, with comma",2026-11-06
`;
const LB_WATCHLIST = `Date,Name,Year,Letterboxd URI
2026-11-07,"Parasite",2019,https://boxd.it/p1
`;
const MDL = `Title,Status,Episodes watched,Total episodes,Country of Origin,Show type,Rating,Started on,Ended on,Re-watched
Goblin,Completed,16,16,South Korea,Drama,9.0,2016-12-02,2017-01-21,0
Some Movie,Plan to watch,,,,Movie,,,,`;
const IMDB = `Const,Your Rating,Date Rated,Title,Original Title,URL,Title Type,IMDb Rating,Runtime (mins),Year,Genres,Num Votes,Release Date,Directors
tt0133093,10,2026-11-08,The Matrix,The Matrix,https://www.imdb.com/title/tt0133093/,Movie,8.7,136,1999,"Action, Sci-Fi",2000000,1999-03-31,"Lana Wachowski, Lilly Wachowski"
tt0944947,9,2026-11-09,Game of Thrones,Game of Thrones,https://www.imdb.com/title/tt0944947/,TV Series,9.2,57,2011,Drama,2300000,2011-04-17,
tt9999999,7,2026-11-09,Some Episode,Some Episode,https://www.imdb.com/title/tt9999999/,TV Episode,8,50,2012,Drama,1000,2012-01-01,
`;

const l3: TmdbSource = {
  async search(q) {
    const hits: Record<string, SearchHit[]> = { 'Amélie': [{ tmdbId: 194, mediaType: 'movie', title: 'Amélie', year: 2001 }], Parasite: [{ tmdbId: 496243, mediaType: 'movie', title: 'Parasite', year: 2019 }] };
    return hits[q] ?? [];
  },
  async details(_t, id) {
    return { imdbId: id === 194 ? 'tt0211915' : 'tt6751668', tvdbId: null, episodes: [] };
  },
};
const memo = new Map();
const resolver = () => new Resolver({ l1: { get: async (p, i) => memo.get(`${p}|${i}`), put: async (m) => void memo.set(`${m.provider}|${m.providerItemId}`, m) }, l3 });
const fresh = async () => {
  const store = await new LocalStore(nodeDriver()).init();
  return { store, library: new Library(store) };
};

describe('parsers', () => {
  it('CSV handles quotes, embedded commas, BOM and CRLF', () => {
    expect(parseCsv('﻿a,b\r\n"x, y","say ""hi"""\r\n')).toEqual([{ a: 'x, y', b: 'say "hi"' }]);
  });

  it('Trakt history/ratings/watchlist', () => {
    expect(parseTrakt([...TRAKT_HISTORY, ...TRAKT_RATINGS, ...TRAKT_WATCHLIST]).map((r) => [r.kind, r.mediaType, r.tmdbId, r.season ?? null, r.episode ?? null, r.rating ?? null])).toEqual([
      ['play', 'movie', 603, null, null, null],
      ['play', 'episode', 1399, 1, 2, null],
      ['rating', 'movie', 603, null, null, 9],
      ['watchlist', 'show', 95396, null, null, null],
    ]);
  });

  it('Letterboxd: stars x2, watchlist by file name, day precision', () => {
    expect(parseLetterboxd('diary.csv', LB_DIARY).map((r) => [r.kind, r.title, r.year, r.rating ?? null, r.precision])).toEqual([
      ['play', 'Amélie', 2001, null, 'day_only'],
      ['rating', 'Amélie', 2001, 9, 'day_only'],
      ['play', 'Parasite', 2019, null, 'day_only'],
    ]);
    expect(parseLetterboxd('watchlist.csv', LB_WATCHLIST).map((r) => r.kind)).toEqual(['watchlist']);
  });

  it('IMDb: a rating implies an unknown-date watch for movies; episodes without numbers are skipped', () => {
    expect(parseImdb(IMDB).map((r) => [r.kind, r.mediaType, r.imdbId, r.precision])).toEqual([
      ['rating', 'movie', 'tt0133093', 'exact'],
      ['play', 'movie', 'tt0133093', 'unknown'],
      ['rating', 'show', 'tt0944947', 'exact'],
    ]);
  });

  it('MyDramaList: one play per watched episode, show rating and plan-to-watch', () => {
    const rows = parseMyDramaList(MDL);
    expect(rows.filter((r) => r.kind === 'play')).toHaveLength(16);
    expect(rows[0]).toMatchObject({ kind: 'play', mediaType: 'episode', title: 'Goblin', season: 1, episode: 1, precision: 'day_only' });
    expect(rows[15]).toMatchObject({ episode: 16 });
    expect(rows).toContainEqual(expect.objectContaining({ kind: 'rating', rating: 9 }));
    expect(rows).toContainEqual(expect.objectContaining({ kind: 'watchlist', title: 'Some Movie', mediaType: 'movie' }));
  });

  it('detects the format from name and content', () => {
    expect(parseImportFile('history.json', JSON.stringify(TRAKT_HISTORY)).source).toBe('trakt');
    expect(parseImportFile('ratings.csv', IMDB).source).toBe('imdb');
    expect(parseImportFile('dramalist.csv', MDL).source).toBe('mydramalist');
    expect(parseImportFile('diary.csv', LB_DIARY).source).toBe('letterboxd');
    expect(parseImportFile('b.json', JSON.stringify({ format: 'scrosync', version: 1 })).source).toBe('scrosync');
    expect(() => parseImportFile('x.csv', 'foo,bar\n1,2')).toThrow(/unrecognised/);
  });
});

describe('applying imports', () => {
  it('a damaged backup row is left out and counted; the rest is restored', async () => {
    const a = await fresh();
    await a.library.markWatched({ mediaType: 'movie', tmdbId: 1 });
    const good = await exportScroSync(a.store);
    const bad = { ...good.mediaStates[0], canonicalKey: 'movie:tmdb:2', userRating: 55 };
    const damaged = { ...good, mediaStates: [...good.mediaStates, bad], lists: [{ id: 'not-a-uuid' }], listItems: undefined };
    const parsed = parseImportFile('b.json', JSON.stringify(damaged));
    if (parsed.source !== 'scrosync') throw new Error('not read as a backup');
    expect(parsed.skipped).toBe(2);
    const b = await fresh();
    expect(await importScroSync(b.store, parsed.backup)).toBe(2);
    expect((await b.store.states()).map((s) => s.canonicalKey)).toEqual(['movie:tmdb:1']);
  });

  it('Trakt: plays, ratings and watchlist land locally and a re-import changes nothing', async () => {
    const { store, library } = await fresh();
    const rows = parseTrakt([...TRAKT_HISTORY, ...TRAKT_RATINGS, ...TRAKT_WATCHLIST]);
    expect(await applyImport(library, store, 'trakt', rows, { resolver: resolver(), timeZone: 'UTC' })).toEqual({ plays: 2, ratings: 1, watchlist: 1, review: 0, unmatched: 0 });
    expect(await store.get('canonical_media_state', 'movie:tmdb:603')).toMatchObject({ status: 'completed', userRating: 9, playCount: 1 });
    expect((await store.get('canonical_media_state', 'show:tmdb:95396'))?.status).toBe('plan_to_watch');
    const before = (await store.all('watch_events')).length;
    await applyImport(library, store, 'trakt', rows, { resolver: resolver(), timeZone: 'UTC' });
    expect((await store.all('watch_events')).length).toBe(before);
    expect((await store.get('canonical_media_state', 'movie:tmdb:603'))?.playCount).toBe(1);
  });

  it('Letterboxd: titles are resolved; ratings follow the resolved title', async () => {
    const { store, library } = await fresh();
    const report = await applyImport(library, store, 'letterboxd', parseLetterboxd('diary.csv', LB_DIARY), { resolver: resolver(), timeZone: 'UTC' });
    expect(report).toMatchObject({ plays: 2, ratings: 1 });
    expect(await store.get('canonical_media_state', 'movie:tmdb:194')).toMatchObject({ status: 'completed', userRating: 9 });
  });

  it('IMDb: tt ids are mapped to TMDB when a lookup exists, else kept as imdb keys', async () => {
    const { store, library } = await fresh();
    await applyImport(library, store, 'imdb', parseImdb(IMDB), { resolver: resolver(), timeZone: 'UTC', findImdb: async (id) => (id === 'tt0133093' ? 603 : null) });
    expect(await store.get('canonical_media_state', 'movie:tmdb:603')).toMatchObject({ userRating: 10, playCount: 1 });
    expect((await store.get('canonical_media_state', 'show:imdb:tt0944947'))?.userRating).toBe(9);
  });

  it('MyDramaList: episode rows resolve by title and rating attaches to the show', async () => {
    const { store, library } = await fresh();
    const mdlL3: TmdbSource = {
      async search(q) {
        const hits: Record<string, SearchHit[]> = {
          Goblin: [{ tmdbId: 900, mediaType: 'series', title: 'Goblin', year: 2016 }],
          'Some Movie': [{ tmdbId: 500, mediaType: 'movie', title: 'Some Movie', year: 2020 }],
        };
        return hits[q] ?? [];
      },
      async details() { return { imdbId: null, tvdbId: null, episodes: [] }; },
    };
    const r = new Resolver({ l1: { get: async () => undefined, put: async () => undefined }, l3: mdlL3 });
    const report = await applyImport(library, store, 'mydramalist', parseMyDramaList(MDL), { resolver: r, timeZone: 'UTC' });
    expect(report.plays).toBe(16);
    expect(report.watchlist).toBe(1);
    expect(await store.get('canonical_media_state', 'show:tmdb:900:s1:e1')).toMatchObject({ status: 'completed' });
    expect((await store.get('canonical_media_state', 'show:tmdb:900:s1:e16'))?.status).toBe('completed');
    expect(await store.get('canonical_media_state', 'movie:tmdb:500')).toMatchObject({ status: 'plan_to_watch' });
  });

  describe('undated plays only fill gaps', () => {
    afterEach(() => void vi.useRealTimers());
    const LB_WATCHED = 'Date,Name,Year,Letterboxd URI\n2026-11-09,"Amélie",2001,https://boxd.it/f1\n2026-11-09,"Parasite",2019,https://boxd.it/p1\n';
    const live = async (store: LocalStore, key: string) => (await store.eventsFor(key)).filter((e) => !e.deleted);

    it('an IMDb rating adds no second play', async () => {
      const { store, library } = await fresh();
      await library.markWatched({ mediaType: 'movie', tmdbId: 603 }, '2026-10-01T20:00:00Z');
      await applyImport(library, store, 'imdb', parseImdb(IMDB), { resolver: resolver(), timeZone: 'UTC', findImdb: async (id) => (id === 'tt0133093' ? 603 : null) });
      expect(await store.get('canonical_media_state', 'movie:tmdb:603')).toMatchObject({ userRating: 10, playCount: 1 });
      expect(await live(store, 'movie:tmdb:603')).toHaveLength(1);
    });

    it.each([['diary.csv', 'watched.csv'], ['watched.csv', 'diary.csv']])('Letterboxd %s then %s counts one viewing once, on its diary date', async (...files) => {
      const { store, library } = await fresh();
      const text: Record<string, string> = { 'diary.csv': LB_DIARY, 'watched.csv': LB_WATCHED };
      for (const f of [...files, ...files]) await applyImport(library, store, 'letterboxd', parseLetterboxd(f, text[f]!), { resolver: resolver(), timeZone: 'UTC' });
      expect((await live(store, 'movie:tmdb:194')).map((e) => [e.watchedAt, e.timestampPrecision])).toEqual([['2026-11-05T00:00:00.000Z', 'day_only']]);
      expect((await store.get('canonical_media_state', 'movie:tmdb:194'))?.playCount).toBe(1);
    });

    it('undated dramas are not added again by a later import, even after the user removed them', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-01T12:00:00Z') });
      const { store, library } = await fresh();
      const r = new Resolver({ l1: { get: async () => undefined, put: async () => undefined }, l3: { search: async (title) => [{ tmdbId: 900, mediaType: 'series', title, year: 2016 }], details: async () => ({ imdbId: null, tvdbId: null, episodes: [] }) } });
      const run = () => applyImport(library, store, 'mydramalist', parseMyDramaList('Title,Status,Episodes watched,Total episodes,Show type,Rating,Started on,Ended on\nGoblin,Watching,2,16,Drama,,,\n'), { resolver: r, timeZone: 'UTC' });
      await run();
      await library.markUnwatched('show:tmdb:900:s1:e2');
      vi.setSystemTime(Date.parse('2026-12-08T12:00:00Z'));
      expect((await run()).plays).toBe(0);
      expect((await store.all('watch_events')).filter((e) => !e.deleted).map((e) => e.canonicalKey)).toEqual(['show:tmdb:900:s1:e1']);
    });

    const source = (hits: SearchHit[]): TmdbSource => ({ search: async () => hits, details: async () => ({ imdbId: null, tvdbId: null, episodes: [] }) });
    const using = (l3: TmdbSource) => new Resolver({ l1: { get: async () => undefined, put: async () => undefined }, l3 });
    const liveAll = async (store: LocalStore) => (await store.all('watch_events')).filter((e) => !e.deleted);

    it('a drama without a match stays one set of plays, whenever its file is read and whatever is chosen for it', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-01T12:00:00Z') });
      const { store, library } = await fresh();
      const drama = () => parseMyDramaList('Title,Status,Episodes watched,Total episodes,Show type,Rating,Started on,Ended on\nGoblin,Watching,4,16,Drama,,,\n');
      const twins = source([1, 2].map((n) => ({ tmdbId: 900 + n, mediaType: 'series', title: 'Goblin', year: 2010 + n })));
      const run = (l3: TmdbSource) => applyImport(library, store, 'mydramalist', drama(), { resolver: using(l3), timeZone: 'Asia/Kolkata' });
      for (const [day, l3] of [['01', source([])], ['02', source([])], ['03', twins], ['04', twins]] as const) {
        vi.setSystemTime(Date.parse(`2026-12-${day}T12:00:00Z`));
        await run(l3);
        expect(await liveAll(store)).toHaveLength(4);
      }
      const [entry] = await store.allDocs<ReviewEntry>('match_review');
      expect(entry!.data.items).toHaveLength(4);
      const known = new Map<string, Mapping>();
      const l1 = { get: async (p: string, i: string) => known.get(`${p}|${i}`), put: async (m: Mapping) => void known.set(`${m.provider}|${m.providerItemId}`, m) };
      await resolveReview(new Resolver({ l1, l3: twins }), library, store, entry!.key, 901, 'Asia/Kolkata');
      expect((await liveAll(store)).map((e) => e.canonicalKey).sort()).toEqual([1, 2, 3, 4].map((n) => `show:tmdb:901:s1:e${n}`));
      expect((await store.get('canonical_media_state', 'show:tmdb:901:s1:e1'))?.playCount).toBe(1);
    });

    it('files read without a TMDB token count one viewing once when they are matched later', async () => {
      const { store, library } = await fresh();
      const none = { resolver: using(source([])), timeZone: 'UTC' };
      await applyImport(library, store, 'letterboxd', parseLetterboxd('diary.csv', LB_DIARY), none);
      await applyImport(library, store, 'letterboxd', parseLetterboxd('watched.csv', LB_WATCHED), none);
      await rematch(using(l3), library, store, 'UTC');
      expect((await store.get('canonical_media_state', 'movie:tmdb:194'))?.playCount).toBe(1);
      expect((await liveAll(store)).map((e) => [e.canonicalKey, e.timestampPrecision]).sort()).toEqual([['movie:tmdb:194', 'day_only'], ['movie:tmdb:496243', 'day_only']]);
    });

    it.each([['2026-10-01T20:00:00Z', 1], ['2026-11-20T20:00:00Z', 2]])('a streaming play from %s after an IMDb rating makes %i', async (watchedAt, count) => {
      const { store, library } = await fresh();
      await applyImport(library, store, 'imdb', parseImdb(IMDB), { resolver: resolver(), timeZone: 'UTC', findImdb: async (id) => (id === 'tt0133093' ? 603 : null) });
      const film = source([{ tmdbId: 603, mediaType: 'movie', title: 'The Matrix', year: 1999 }]);
      await ingest(library, store, await using(film).resolve([{ provider: 'netflix', providerItemId: 'm', profileHash: 'p', kind: 'movie', title: 'The Matrix', watchedAt, precision: 'exact', status: 'completed' }]), 'UTC');
      expect((await store.get('canonical_media_state', 'movie:tmdb:603'))?.playCount).toBe(count);
      expect(await live(store, 'movie:tmdb:603')).toHaveLength(count);
    });
  });

  it('a play the user removed stays removed when its file is read again', async () => {
    const { store, library } = await fresh();
    const [trakt, lb] = [parseTrakt(TRAKT_HISTORY), parseLetterboxd('diary.csv', LB_DIARY)];
    const both = async () => {
      await applyImport(library, store, 'trakt', trakt, { resolver: resolver(), timeZone: 'UTC' });
      await applyImport(library, store, 'letterboxd', lb, { resolver: resolver(), timeZone: 'UTC' });
      return (await store.all('watch_events')).filter((e) => !e.deleted).map((e) => e.canonicalKey).sort();
    };
    expect(await both()).toHaveLength(4);
    await library.markUnwatched('movie:tmdb:603');
    await library.markUnwatched('movie:tmdb:194');
    expect(await both()).toEqual(['movie:tmdb:496243', 'show:tmdb:1399:s1:e2']);
  });

  describe('ratings', () => {
    const rated = (rated_at: string, rating: number, more = {}) => ({ rated_at, rating, type: 'movie', movie: { title: 'The Matrix', year: 1999, ids: { tmdb: 603 } }, ...more });
    const run = async (f: Awaited<ReturnType<typeof fresh>>, source: 'trakt' | 'letterboxd', rows: ReturnType<typeof parseTrakt>) =>
      applyImport(f.library, f.store, source, rows, { resolver: resolver(), timeZone: 'UTC' });
    const rating = async (f: Awaited<ReturnType<typeof fresh>>, key: string) => (await f.store.get('canonical_media_state', key))?.userRating;

    it('the newest one wins: over older files, whichever file comes first, and never over a later choice here', async () => {
      const f = await fresh();
      await run(f, 'letterboxd', parseLetterboxd('diary.csv', LB_DIARY)); // 4.5 stars on 5 November
      await run(f, 'letterboxd', parseLetterboxd('ratings.csv', 'Date,Name,Year,Letterboxd URI,Rating\n2026-11-20,"Amélie",2001,https://boxd.it/f1,3\n'));
      expect(await rating(f, 'movie:tmdb:194')).toBe(6);
      await run(f, 'letterboxd', parseLetterboxd('diary.csv', LB_DIARY));
      expect(await rating(f, 'movie:tmdb:194')).toBe(6);

      await run(f, 'trakt', parseTrakt([rated('2026-11-03T10:00:00Z', 9), rated('2015-01-01T10:00:00Z', 6)]));
      expect(await rating(f, 'movie:tmdb:603')).toBe(9);
      await f.library.update('movie:tmdb:603', { userRating: 4 });
      expect((await run(f, 'trakt', parseTrakt([rated('2026-11-03T10:00:00Z', 9)]))).ratings).toBe(0);
      expect(await rating(f, 'movie:tmdb:603')).toBe(4);
    });

    it('one of a season is not given to its show', async () => {
      const f = await fresh();
      const show = { title: 'Game of Thrones', year: 2011, ids: { tmdb: 1399 } };
      await run(f, 'trakt', parseTrakt([{ rated_at: '2026-11-03T10:00:00Z', rating: 3, type: 'season', season: { number: 8 }, show }]));
      expect(await rating(f, 'show:tmdb:1399')).toBeUndefined();
    });

    it('one of a drama lands on the show, and an unsure drama is one search and one review', async () => {
      const f = await fresh();
      const searches: string[] = [];
      const r = new Resolver({
        l1: { get: async () => undefined, put: async () => undefined },
        languages: ['en-US'],
        l3: {
          search: async (q) => (searches.push(q), q === 'Goblin' ? [{ tmdbId: 900, mediaType: 'series', title: q, year: 2016 }] : [1, 2].map((tmdbId) => ({ tmdbId, mediaType: 'series' as const, title: q, year: 2010 + tmdbId }))),
          details: async () => ({ imdbId: null, tvdbId: null, episodes: [] }),
        },
      });
      const csv = 'Title,Status,Episodes watched,Total episodes,Show type,Rating,Started on,Ended on\nGoblin,Completed,16,16,Drama,9.0,2016-12-02,2017-01-21\nSame Name,Completed,16,16,Drama,8.0,2016-12-02,2017-01-21\n';
      const report = await applyImport(f.library, f.store, 'mydramalist', parseMyDramaList(csv), { resolver: r, timeZone: 'UTC' });
      expect(await rating(f, 'show:tmdb:900')).toBe(9);
      expect(searches).toEqual(['Goblin', 'Same Name']);
      const reviews = await f.store.allDocs<{ items: unknown[] }>('match_review');
      expect(reviews.map((d) => d.data.items.length)).toEqual([16]);
      expect(report).toMatchObject({ plays: 32, ratings: 1, unmatched: 1 });
    });
  });

  it('Trakt watched-shows.json: one play per episode, at the time it was last watched', async () => {
    const { store, library } = await fresh();
    const show = { title: 'Game of Thrones', year: 2011, ids: { tmdb: 1399 } };
    const watched = [{ plays: 3, last_watched_at: '2026-11-02T21:00:00.000Z', show, seasons: [{ number: 1, episodes: [{ number: 1, plays: 1, last_watched_at: '2026-11-01T21:00:00.000Z' }, { number: 2, plays: 2, last_watched_at: '2026-11-02T21:00:00.000Z' }] }] }];
    await applyImport(library, store, 'trakt', parseTrakt(TRAKT_HISTORY), { resolver: resolver(), timeZone: 'UTC' });
    await applyImport(library, store, 'trakt', parseTrakt(watched), { resolver: resolver(), timeZone: 'UTC' });
    expect((await store.all('watch_events')).map((e) => [e.canonicalKey, e.watchedAt]).sort()).toEqual([
      ['movie:tmdb:603', '2026-11-01T20:00:00.000Z'],
      ['show:tmdb:1399:s1:e1', '2026-11-01T21:00:00.000Z'],
      ['show:tmdb:1399:s1:e2', '2026-11-02T21:00:00.000Z'],
    ]);
  });

  it('IMDb: TV movies, specials, videos and shorts count as movies, and each id is looked up once', async () => {
    const { store, library } = await fresh();
    const types = ['TV Movie', 'TV Special', 'Video', 'Short', 'TV Short', 'TV Mini Series'];
    const csv = `Const,Your Rating,Date Rated,Title,Title Type,Year\n${types.map((t, i) => `tt000000${i},7,2026-11-08,Title ${i},${t},2001`).join('\n')}\n`;
    const asked: string[] = [];
    await applyImport(library, store, 'imdb', parseImdb(csv), { resolver: resolver(), timeZone: 'UTC', findImdb: async (id) => (asked.push(id), null) });
    expect((await store.states()).map((s) => [s.canonicalKey, s.userRating, s.playCount]).sort()).toEqual(types.map((t, i) => [`${t === 'TV Mini Series' ? 'show' : 'movie'}:imdb:tt000000${i}`, 7, t === 'TV Mini Series' ? 0 : 1]).sort());
    expect(asked).toHaveLength(types.length);
  });

  it('ScroSync backup round-trips into another device', async () => {
    const a = await fresh();
    await applyImport(a.library, a.store, 'trakt', parseTrakt(TRAKT_HISTORY), { resolver: resolver(), timeZone: 'UTC' });
    await a.library.saveList({ name: 'Favourites' });
    const backup = JSON.parse(JSON.stringify(await exportScroSync(a.store)));
    const b = await fresh();
    expect(await importScroSync(b.store, backup)).toBeGreaterThan(0);
    expect((await b.store.all('watch_events')).length).toBe(2);
    expect((await b.store.all('custom_lists'))[0]?.name).toBe('Favourites');
    await expect(importScroSync(b.store, { ...backup, version: 2 })).rejects.toThrow(/v1/);
  });
});
