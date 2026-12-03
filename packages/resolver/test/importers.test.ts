import { describe, expect, it } from 'vitest';
import { Library, LocalStore } from '@stream-sync/core';
import { nodeDriver } from '../../core/test/nodeDriver';
import { Resolver, applyImport, exportStreamSync, importStreamSync, parseCsv, parseImdb, parseImportFile, parseLetterboxd, parseTrakt, type SearchHit, type TmdbSource } from '../src';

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

  it('detects the format from name and content', () => {
    expect(parseImportFile('history.json', JSON.stringify(TRAKT_HISTORY)).source).toBe('trakt');
    expect(parseImportFile('ratings.csv', IMDB).source).toBe('imdb');
    expect(parseImportFile('diary.csv', LB_DIARY).source).toBe('letterboxd');
    expect(parseImportFile('b.json', JSON.stringify({ format: 'streamsync', version: 1 })).source).toBe('streamsync');
    expect(() => parseImportFile('x.csv', 'foo,bar\n1,2')).toThrow(/unrecognised/);
  });
});

describe('applying imports', () => {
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

  it('StreamSync backup round-trips into another device', async () => {
    const a = await fresh();
    await applyImport(a.library, a.store, 'trakt', parseTrakt(TRAKT_HISTORY), { resolver: resolver(), timeZone: 'UTC' });
    await a.library.saveList({ name: 'Favourites' });
    const backup = JSON.parse(JSON.stringify(await exportStreamSync(a.store)));
    const b = await fresh();
    expect(await importStreamSync(b.store, backup)).toBeGreaterThan(0);
    expect((await b.store.all('watch_events')).length).toBe(2);
    expect((await b.store.all('custom_lists'))[0]?.name).toBe('Favourites');
    await expect(importStreamSync(b.store, { ...backup, version: 2 })).rejects.toThrow(/v1/);
  });
});
