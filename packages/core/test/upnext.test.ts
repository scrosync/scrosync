import { describe, expect, it } from 'vitest';
import { showProgress, upNext } from '../src/upnext';
import { calendar } from '../src/calendar';
import type { EpisodeMeta, MediaState, Metadata } from '../src/schemas';

const episodes: EpisodeMeta[] = [
  { season: 0, episode: 1, airDate: '2010-12-05' },
  { season: 1, episode: 1, airDate: '2011-04-17' },
  { season: 1, episode: 2, airDate: '2011-04-24' },
  { season: 1, episode: 3, airDate: '2011-05-01' },
  { season: 2, episode: 1, airDate: '2012-04-01' },
  { season: 2, episode: 2, airDate: '2012-04-08' },
  { season: 2, episode: 3, airDate: '2099-01-01' },
];
const today = '2026-12-03';

describe('showProgress', () => {
  it('next is the lowest unwatched aired episode after the highest watched; gaps before it are skipped', () => {
    const p = showProgress(episodes, new Set(['1:1', '1:3']), { today });
    expect(p.next).toMatchObject({ season: 2, episode: 1 });
    expect(p.aired).toBe(5);
    expect(p.watched).toBe(2);
    expect(p.pct).toBe(40);
    expect(p.seasons).toEqual([
      { season: 1, aired: 3, watched: 2, pct: 66.7 },
      { season: 2, aired: 2, watched: 0, pct: 0 },
    ]);
  });

  it('specials are excluded unless enabled, and unaired episodes never count', () => {
    expect(showProgress(episodes, new Set(['2:2']), { today }).next).toBeUndefined();
    const withSpecials = showProgress(episodes, new Set(['0:1']), { today, includeSpecials: true });
    expect(withSpecials.next).toMatchObject({ season: 1, episode: 1 });
    expect(withSpecials.aired).toBe(6);
  });
});

describe('upNext', () => {
  const meta = new Map<string, Metadata>([['show:tmdb:1399', { tmdbId: 1399, mediaType: 'tv', title: 'GoT', imdbId: 'tt0944947', genres: [], episodes }]]);
  const ep = (s: number, e: number, at = '2026-11-01T00:00:00Z'): MediaState => ({
    canonicalKey: `show:tmdb:1399:s${s}:e${e}`, status: 'completed', playCount: 1, lastWatchedAt: at, hiddenFromProgress: false, deleted: false, updatedAt: at,
  });

  it('lists shows with a next episode and skips hidden or dropped shows', () => {
    const watched = [ep(1, 1), ep(1, 2)];
    expect(upNext(watched, meta, { today }).map((u) => u.next)).toEqual([expect.objectContaining({ season: 1, episode: 3 })]);
    const hidden: MediaState = { canonicalKey: 'show:tmdb:1399', hiddenFromProgress: true, playCount: 0, deleted: false, updatedAt: '2026-11-01T00:00:00Z' };
    expect(upNext([...watched, hidden], meta, { today })).toEqual([]);
    const dropped: MediaState = { ...hidden, hiddenFromProgress: false, status: 'dropped' };
    expect(upNext([...watched, dropped], meta, { today })).toEqual([]);
  });

  it('calendar shows upcoming episodes of active shows and watchlisted movie releases', () => {
    const movieMeta: Metadata = { tmdbId: 9, mediaType: 'movie', title: 'Upcoming', releaseDate: '2026-12-20', genres: [], episodes: [] };
    const all = new Map([...meta, ['movie:tmdb:9', movieMeta]]);
    const watchlisted: MediaState = { canonicalKey: 'movie:tmdb:9', status: 'plan_to_watch', playCount: 0, hiddenFromProgress: false, deleted: false, updatedAt: today };
    const entries = calendar([ep(1, 1), watchlisted], all, today, 30);
    expect(entries.map((e) => e.key)).toEqual(['movie:tmdb:9']);
    const far = calendar([ep(1, 1)], all, '2098-12-15', 30);
    expect(far).toEqual([expect.objectContaining({ key: 'show:tmdb:1399:s2:e3', date: '2099-01-01' })]);
  });
});
