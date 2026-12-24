import { describe, expect, it } from 'vitest';
import { lww, mergeMediaState, mergeWatchEvent } from '../src/merge';
import type { CustomList, MediaState, WatchEvent } from '../src/schemas';

const ev = (p: Partial<WatchEvent>): WatchEvent => ({
  clientEventId: 'e1', watchedAt: '2026-12-01T00:00:00Z', timestampPrecision: 'exact', deleted: false, updatedAt: '2026-12-01T00:00:00Z', ...p,
});
const st = (p: Partial<MediaState>): MediaState => ({
  canonicalKey: 'movie:tmdb:603', playCount: 0, hiddenFromProgress: false, deleted: false, updatedAt: '2026-12-01T00:00:00Z', ...p,
});

describe('watch event merge', () => {
  const netflix = ev({ timestampPrecision: 'day_only', watchedAt: '2026-12-01T00:00:00Z', status: 'completed', progressPct: 100 });
  const jellyfin = ev({ timestampPrecision: 'exact', watchedAt: '2026-12-01T21:13:00Z', status: 'in_progress', progressPct: 40 });
  const stremio = ev({ timestampPrecision: 'unknown', watchedAt: '2026-12-02T00:00:00Z', status: 'completed' });

  it('exact timestamps beat day_only and unknown in either order', () => {
    for (const [a, b] of [[netflix, jellyfin], [jellyfin, netflix], [stremio, jellyfin], [jellyfin, stremio]] as const) {
      const m = mergeWatchEvent(a, b);
      expect(m.watchedAt).toBe('2026-12-01T21:13:00Z');
      expect(m.timestampPrecision).toBe('exact');
    }
    expect(mergeWatchEvent(stremio, netflix).timestampPrecision).toBe('day_only');
  });

  it('status is monotonic and progress takes the max', () => {
    const m = mergeWatchEvent(netflix, jellyfin);
    expect(m.status).toBe('completed');
    expect(m.progressPct).toBe(100);
  });

  it('tombstones follow last-write-wins', () => {
    const deleted = ev({ deleted: true, updatedAt: '2026-12-02T00:00:00Z' });
    expect(mergeWatchEvent(deleted, ev({ updatedAt: '2026-12-01T00:00:00Z' })).deleted).toBe(true);
    expect(mergeWatchEvent(deleted, ev({ updatedAt: '2026-12-03T00:00:00Z' })).deleted).toBe(false);
  });
});

describe('media state merge', () => {
  it('completed beats in_progress from automated sources', () => {
    const done = st({ status: 'completed', playCount: 1, lastWatchedAt: '2026-12-01T22:00:00Z' });
    const stale = st({ status: 'in_progress', playCount: 1, lastWatchedAt: '2026-11-30T22:00:00Z', updatedAt: '2026-12-02T00:00:00Z' });
    expect(mergeMediaState(done, stale).status).toBe('completed');
    expect(mergeMediaState(stale, done).status).toBe('completed');
  });

  it('a manual unmark beats the lattice until genuinely newer activity arrives', () => {
    const done = st({ status: 'completed', playCount: 2, lastWatchedAt: '2026-12-01T22:00:00Z' });
    const unmark = st({ status: null, playCount: 0, manualOverrideAt: '2026-12-02T09:00:00Z', updatedAt: '2026-12-02T09:00:00Z' });
    const afterUnmark = mergeMediaState(done, unmark);
    expect(afterUnmark.status).toBeNull();
    expect(afterUnmark.playCount).toBe(0);

    const staleReplay = st({ status: 'completed', playCount: 2, lastWatchedAt: '2026-12-01T22:00:00Z', updatedAt: '2026-12-03T00:00:00Z' });
    expect(mergeMediaState(afterUnmark, staleReplay).status).toBeNull();

    const rewatch = st({ status: 'completed', playCount: 1, lastWatchedAt: '2026-12-03T20:00:00Z', updatedAt: '2026-12-03T20:00:00Z' });
    const final = mergeMediaState(afterUnmark, rewatch);
    expect(final.status).toBe('completed');
    expect(final.playCount).toBe(1);
  });

  it('a play after a manual unmark wins in either order', () => {
    const unmark = st({ status: null, playCount: 0, manualOverrideAt: '2026-12-02T10:00:00Z', updatedAt: '2026-12-02T10:00:00Z' });
    const play = st({ status: 'completed', playCount: 1, lastWatchedAt: '2026-12-02T11:00:00Z' });
    for (const m of [mergeMediaState(play, unmark), mergeMediaState(unmark, play)]) {
      expect(m).toMatchObject({ status: 'completed', playCount: 1, manualOverrideAt: '2026-12-02T10:00:00Z' });
    }
  });

  it('rating, hidden and notes are last-write-wins while play counts take the max', () => {
    const a = st({ userRating: 7, playCount: 3, updatedAt: '2026-12-01T00:00:00Z' });
    const b = st({ userRating: 9, playCount: 1, hiddenFromProgress: true, updatedAt: '2026-12-02T00:00:00Z' });
    const m = mergeMediaState(a, b);
    expect(m.userRating).toBe(9);
    expect(m.hiddenFromProgress).toBe(true);
    expect(m.playCount).toBe(3);
    expect(mergeMediaState(b, a).userRating).toBe(9);
  });

  it('first/last watched widen to the earliest and latest', () => {
    const m = mergeMediaState(
      st({ firstWatchedAt: '2026-01-05T00:00:00Z', lastWatchedAt: '2026-02-01T00:00:00Z' }),
      st({ firstWatchedAt: '2025-12-31T00:00:00Z', lastWatchedAt: '2026-01-10T00:00:00Z' }),
    );
    expect(m.firstWatchedAt).toBe('2025-12-31T00:00:00Z');
    expect(m.lastWatchedAt).toBe('2026-02-01T00:00:00Z');
  });
});

describe('list LWW', () => {
  const list = (name: string, updatedAt: string, deleted = false): CustomList => ({ id: '00000000-0000-4000-8000-000000000001', name, isSmart: false, exposeInStremio: false, deleted, updatedAt });
  it('newer write wins, including a tombstone', () => {
    expect(lww(list('A', '2026-12-01T00:00:00Z'), list('B', '2026-12-02T00:00:00Z')).name).toBe('B');
    expect(lww(list('B', '2026-12-02T00:00:00Z'), list('A', '2026-12-01T00:00:00Z')).name).toBe('B');
    expect(lww(list('A', '2026-12-01T00:00:00Z'), list('A', '2026-12-03T00:00:00Z', true)).deleted).toBe(true);
  });
});
