import { describe, expect, it } from 'vitest';
import { Library } from '../src/library';
import { LocalStore } from '../src/store';
import { canonicalKey, parseCanonicalKey, svodEventId } from '../src/ids';
import type { WatchEvent } from '../src/schemas';
import { nodeDriver } from './nodeDriver';

const fresh = async () => {
  const store = await new LocalStore(nodeDriver()).init();
  return { store, lib: new Library(store) };
};

const netflixPlay = (watchedAt: string): WatchEvent => ({
  clientEventId: svodEventId('netflix', '80057281', 'profileA', watchedAt, 'Asia/Kolkata'),
  canonicalKey: 'show:tmdb:66732:s1:e1',
  provider: 'netflix',
  providerItemId: '80057281',
  mediaType: 'episode',
  watchedAt,
  timestampPrecision: 'day_only',
  status: 'completed',
  progressPct: 100,
  deleted: false,
  updatedAt: new Date().toISOString(),
});

describe('rewatch play counts', () => {
  it('same SVOD title on the same local day is one play; a later day is a rewatch', async () => {
    const { store, lib } = await fresh();
    await lib.recordEvents([netflixPlay('2026-12-01T05:00:00Z'), netflixPlay('2026-12-01T14:00:00Z')]);
    expect((await store.get('canonical_media_state', 'show:tmdb:66732:s1:e1'))?.playCount).toBe(1);
    await lib.recordEvents([netflixPlay('2026-12-03T14:00:00Z')]);
    const state = await store.get('canonical_media_state', 'show:tmdb:66732:s1:e1');
    expect(state?.playCount).toBe(2);
    // Same id, same precision: the later report wins (server rule: GREATEST(watched_at)).
    expect(state?.firstWatchedAt).toBe('2026-12-01T14:00:00.000Z');
    expect(state?.status).toBe('completed');
  });

  it('live scrobbles of the same item within 5 minutes collapse; 2 hours later is a separate play', async () => {
    const { store, lib } = await fresh();
    const ids = { mediaType: 'movie' as const, tmdbId: 603 };
    await lib.markWatched(ids, '2026-12-01T20:00:00Z', 'jellyfin');
    await lib.markWatched(ids, '2026-12-01T20:03:00Z', 'plex');
    expect((await store.get('canonical_media_state', 'movie:tmdb:603'))?.playCount).toBe(1);
    await lib.markWatched(ids, '2026-12-01T22:00:00Z', 'jellyfin');
    expect((await store.get('canonical_media_state', 'movie:tmdb:603'))?.playCount).toBe(2);
  });

  it('unmarking removes plays and survives stale state; rating survives recomputation', async () => {
    const { store, lib } = await fresh();
    const key = (await lib.markWatched({ mediaType: 'movie', tmdbId: 603 }, '2026-12-01T20:00:00Z'))!;
    await lib.update(key, { userRating: 9 });
    await lib.markUnwatched(key);
    let state = await store.get('canonical_media_state', key);
    expect(state?.status).toBeNull();
    expect(state?.playCount).toBe(0);
    expect(state?.userRating).toBe(9);
    await lib.markWatched({ mediaType: 'movie', tmdbId: 603 }, new Date(Date.now() + 60_000).toISOString());
    state = await store.get('canonical_media_state', key);
    expect(state?.status).toBe('completed');
    expect(state?.playCount).toBe(1);
    expect(state?.userRating).toBe(9);
  });

  it('undo takes back only the play it added and restores the state before it', async () => {
    const { store, lib } = await fresh();
    const ids = { mediaType: 'movie' as const, tmdbId: 603 };
    const live = async () => (await store.eventsFor('movie:tmdb:603')).filter((e) => !e.deleted).map((e) => e.provider);
    const shown = async () => {
      const s = await store.get('canonical_media_state', 'movie:tmdb:603');
      return [s?.status ?? null, s?.playCount, s?.maxProgressPct ?? null];
    };
    const halfWatched = { ...netflixPlay('2026-12-01T20:00:00Z'), clientEventId: 'half', canonicalKey: 'movie:tmdb:603', mediaType: 'movie' as const, status: 'in_progress' as const, progressPct: 45 };
    await lib.recordEvents([halfWatched]);

    // Tapped twice in a row: either undo leaves the film half watched.
    const [first, second] = [await lib.markWatchedWithUndo(ids), await lib.markWatchedWithUndo(ids)];
    expect(await shown()).toEqual(['completed', 1, 100]);
    await second();
    expect(await shown()).toEqual(['in_progress', 0, 45]);
    await first();
    expect(await shown()).toEqual(['in_progress', 0, 45]);
    expect(await live()).toEqual(['netflix']);

    // An older play, a watchlist choice and a rating all survive.
    await lib.markWatched(ids, '2027-01-01T20:00:00Z', 'plex');
    await (await lib.markWatchedWithUndo(ids))();
    expect(await shown()).toEqual(['completed', 1, 100]);
    await lib.setStatus({ mediaType: 'movie', tmdbId: 604 }, 'plan_to_watch');
    const undo = await lib.markWatchedWithUndo({ mediaType: 'movie', tmdbId: 604 });
    await lib.update('movie:tmdb:604', { userRating: 7 });
    await undo();
    expect(await store.get('canonical_media_state', 'movie:tmdb:604')).toMatchObject({ status: 'plan_to_watch', playCount: 0, userRating: 7 });

    // Nothing was added next to a play from another source a moment ago, so nothing is taken back.
    await lib.markWatched({ mediaType: 'movie', tmdbId: 605 }, new Date().toISOString(), 'plex');
    await (await lib.markWatchedWithUndo({ mediaType: 'movie', tmdbId: 605 }))();
    expect(await store.get('canonical_media_state', 'movie:tmdb:605')).toMatchObject({ status: 'completed', playCount: 1 });
  });

  it('rating an unwatched title creates its row without pinning it unwatched', async () => {
    const { store, lib } = await fresh();
    await lib.update('movie:tmdb:27205', { userRating: 7 });
    expect(await store.get('canonical_media_state', 'movie:tmdb:27205')).toMatchObject({ userRating: 7, status: null });
    expect((await store.get('canonical_media_state', 'movie:tmdb:27205'))?.manualOverrideAt ?? null).toBeNull();
    // An older imported play still lands: no manual override shields it.
    await lib.markWatched({ mediaType: 'movie', tmdbId: 27205 }, '2020-01-01T20:00:00Z', 'netflix');
    expect(await store.get('canonical_media_state', 'movie:tmdb:27205')).toMatchObject({ userRating: 7, status: 'completed', playCount: 1 });
  });

  it('every local write is queued in the outbox transactionally', async () => {
    const { store, lib } = await fresh();
    await lib.markWatched({ mediaType: 'movie', tmdbId: 603 });
    const entries = await store.outbox();
    expect(entries.map((e) => e.entity).sort()).toEqual(['canonical_media_state', 'watch_events']);
  });
});

describe('text the server cannot store', () => {
  it('list names are cut to 200 characters and NUL characters are removed', async () => {
    const { store, lib } = await fresh();
    const long = await lib.saveList({ name: `${'x'.repeat(199)}🎬` });
    expect((await store.get('custom_lists', long))?.name).toBe('x'.repeat(199));
    const nul = await lib.saveList({ name: 'a\0b' });
    expect((await store.get('custom_lists', nul))?.name).toBe('ab');
  });
});

describe('canonical keys', () => {
  it('episodes key on the show id plus S/E, preferring tmdb', () => {
    expect(canonicalKey({ mediaType: 'episode', tmdbId: 1399, imdbId: 'tt0944947', season: 1, episode: 3 })).toBe('show:tmdb:1399:s1:e3');
    expect(canonicalKey({ mediaType: 'movie', imdbId: 'tt0133093' })).toBe('movie:imdb:tt0133093');
    expect(canonicalKey({ mediaType: 'episode', tvdbId: 121361 })).toBeNull();
    // Numbers must fit the server's INTEGER columns, in both directions.
    expect(parseCanonicalKey('show:tmdb:2147483647:s2147483647:e0')).toMatchObject({ id: '2147483647', season: 2147483647, episode: 0 });
    for (const key of ['movie:tmdb:2147483648', 'show:tvdb:99999999999', 'movie:tmdb:abc', 'show:tmdb:1:s2147483648:e1', 'show:tmdb:1:s1:e2147483648', 'movie:imdb:tt1234567890123', 'movie:imdb:0133093']) expect(parseCanonicalKey(key)).toBeNull();
    expect(canonicalKey({ mediaType: 'movie', imdbId: 'nonsense', tvdbId: 7 })).toBe('movie:tvdb:7');
    expect(canonicalKey({ mediaType: 'movie', tmdbId: 2147483648 })).toBeNull();
    expect(canonicalKey({ mediaType: 'episode', tmdbId: 1, season: -1, episode: 1 })).toBeNull();
  });
});
