import { describe, expect, it } from 'vitest';
import { computeStats } from '../src/stats';
import { matchesFilter, parseSmartFilter } from '../src/smartlist';
import { blind, keysFromMaster, open, openSecret, seal, sealSecret } from '../src/e2ee';
import type { WatchEvent } from '../src/schemas';

const play = (watchedAt: string, provider: string, mediaType: 'movie' | 'episode', key: string): WatchEvent => ({
  clientEventId: `${provider}-${watchedAt}`, canonicalKey: key, provider, mediaType, watchedAt, timestampPrecision: 'exact', status: 'completed', deleted: false, updatedAt: watchedAt,
});

describe('stats', () => {
  const events = [
    play('2026-11-29T15:00:00Z', 'netflix', 'episode', 'show:tmdb:1:s1:e1'),
    play('2026-11-30T15:00:00Z', 'jellyfin', 'movie', 'movie:tmdb:603'),
    play('2026-12-01T15:00:00Z', 'netflix', 'episode', 'show:tmdb:1:s1:e2'),
    play('2026-12-01T16:00:00Z', 'netflix', 'episode', 'show:tmdb:1:s1:e3'),
    play('2026-11-01T15:00:00Z', 'stremio', 'movie', 'movie:tmdb:604'),
    play('2025-06-01T15:00:00Z', 'netflix', 'movie', 'movie:tmdb:605'),
    { ...play('2026-12-02T15:00:00Z', 'netflix', 'movie', 'movie:tmdb:606'), status: 'in_progress' as const },
  ];
  const details = (key: string | null | undefined) =>
    key === 'movie:tmdb:603' ? { runtime: 136, genres: ['Science Fiction'] } : key?.startsWith('show:') ? { runtime: 60, genres: ['Drama'] } : undefined;

  it('totals, provider breakdown, genres and heatmap', () => {
    const s = computeStats(events, { timeZone: 'UTC', today: '2026-12-02', details });
    expect(s).toMatchObject({ plays: 6, movies: 3, episodes: 3, minutes: 60 * 3 + 136 + 110 * 2 });
    expect(s.byProvider.netflix).toEqual({ plays: 4, minutes: 180 + 110 });
    expect(s.byGenre).toEqual({ Drama: 3, 'Science Fiction': 1 });
    expect(s.heatmap['2026-12-01']).toBe(2);
  });

  it('daily streak counts through yesterday; weekly streak spans ISO weeks', () => {
    const s = computeStats(events, { timeZone: 'UTC', today: '2026-12-02', details });
    expect(s.currentDailyStreak).toBe(3);
    expect(s.longestDailyStreak).toBe(3);
    expect(s.currentWeeklyStreak).toBe(2);
    expect(computeStats(events, { timeZone: 'UTC', today: '2026-12-05' }).currentDailyStreak).toBe(0);
  });

  it('year in review filters by local calendar year', () => {
    expect(computeStats(events, { timeZone: 'UTC', today: '2026-12-02', year: 2025 }).plays).toBe(1);
  });

  it('a play known only by its day counts on that day in every time zone', () => {
    const midnight = '2026-05-01T00:00:00.000Z';
    const later = '2026-05-01T03:00:00.000Z'; // the service's own time, in a day-only list
    const plays = [
      { ...play(midnight, 'letterboxd', 'movie', 'movie:tmdb:1'), timestampPrecision: 'day_only' as const },
      { ...play(midnight, 'imdb', 'movie', 'movie:tmdb:2'), timestampPrecision: 'unknown' as const },
      { ...play(later, 'jiohotstar', 'movie', 'movie:tmdb:3'), timestampPrecision: 'day_only' as const },
      play(midnight, 'jellyfin', 'movie', 'movie:tmdb:4'),
    ];
    const heatmap = (timeZone: string) => computeStats(plays, { timeZone, today: '2026-05-02' }).heatmap;
    expect(heatmap('America/Los_Angeles')).toEqual({ '2026-05-01': 2, '2026-04-30': 2 });
    expect(heatmap('Pacific/Auckland')).toEqual({ '2026-05-01': 4 });
  });
});

describe('smart lists', () => {
  const filter = parseSmartFilter(JSON.stringify({
    all: [
      { field: 'status', op: 'neq', value: 'completed' },
      { field: 'runtime', op: 'lte', value: 105 },
      { field: 'genres', op: 'contains', value: 'Science Fiction' },
    ],
  }))!;
  it('unwatched + runtime <= 105 + sci-fi', () => {
    expect(matchesFilter({ key: 'a', status: 'plan_to_watch', runtime: 98, genres: ['Science Fiction'] }, filter)).toBe(true);
    expect(matchesFilter({ key: 'b', status: 'completed', runtime: 98, genres: ['Science Fiction'] }, filter)).toBe(false);
    expect(matchesFilter({ key: 'c', status: null, runtime: 136, genres: ['Science Fiction'] }, filter)).toBe(false);
    expect(matchesFilter({ key: 'd', status: null, runtime: 90, genres: ['Drama'] }, filter)).toBe(false);
  });
  it('rejects malformed filters', () => {
    expect(parseSmartFilter('{"all":[{"field":"nope","op":"eq","value":1}]}')).toBeNull();
    expect(parseSmartFilter('not json')).toBeNull();
  });
});

describe('e2ee', () => {
  const keys = keysFromMaster(new Uint8Array(32).fill(7));
  it('round-trips and rejects tampering or the wrong key', () => {
    const sealed = seal(keys, 'private review ✓');
    expect(open(keys, sealed)).toBe('private review ✓');
    const bytes = Uint8Array.from(atob(sealed), (c) => c.charCodeAt(0));
    bytes[bytes.length - 1]! ^= 1;
    expect(() => open(keys, btoa(String.fromCharCode(...bytes)))).toThrow();
    expect(() => open(keysFromMaster(new Uint8Array(32)), sealed)).toThrow();
  });
  it('seals named secrets with a separate subkey and binds them to the name', () => {
    const sealed = sealSecret(keys, 'scrobble-api-token.1', 'super-secret-token');
    expect(openSecret(keys, 'scrobble-api-token.1', sealed)).toBe('super-secret-token');
    expect(() => openSecret(keys, 'scrobble-api-token.2', sealed)).toThrow();
    expect(() => openSecret(keysFromMaster(new Uint8Array(32)), 'scrobble-api-token.1', sealed)).toThrow();
    expect(() => open(keys, sealed)).toThrow();
  });
  it('blinding is deterministic per key and hides the input', () => {
    expect(blind(keys, 'movie:tmdb:603')).toBe(blind(keys, 'movie:tmdb:603'));
    expect(blind(keys, 'movie:tmdb:603')).not.toContain('603');
    expect(blind(keys, 'movie:tmdb:603')).toHaveLength(64);
  });
});
