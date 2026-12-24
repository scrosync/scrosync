import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalStore } from '../src';
import { nodeDriver } from './nodeDriver';

const DAY = 24 * 60 * 60 * 1000;
const MAX_AGE = 180 * DAY;

describe('LocalStore metadata cache', () => {
  it('purges metadata entries older than the retention window and keeps fresh ones', async () => {
    const store = await new LocalStore(nodeDriver()).init();
    const now = Date.now();
    await store.putDoc('media_metadata_cache', 'movie:tmdb:1', { tmdbId: 1, mediaType: 'movie' });
    await store.putDoc('media_metadata_cache', 'movie:tmdb:2', { tmdbId: 2, mediaType: 'movie' });
    const old = new Date(now - MAX_AGE - DAY).toISOString();
    await store.db.run('UPDATE media_metadata_cache SET refreshed_at = ? WHERE key = ?', [old, 'movie:tmdb:2']);

    expect(await store.purgeMetadataCache(MAX_AGE, now)).toBe(1);
    expect(await store.getDoc('media_metadata_cache', 'movie:tmdb:1')).toBeDefined();
    expect(await store.getDoc('media_metadata_cache', 'movie:tmdb:2')).toBeUndefined();
  });

  it('treats exactly six months old as expired', async () => {
    const store = await new LocalStore(nodeDriver()).init();
    const now = Date.now();
    await store.putDoc('media_metadata_cache', 'movie:tmdb:3', { tmdbId: 3, mediaType: 'movie' });
    await store.db.run('UPDATE media_metadata_cache SET refreshed_at = ? WHERE key = ?', [new Date(now - MAX_AGE).toISOString(), 'movie:tmdb:3']);

    expect(await store.purgeMetadataCache(MAX_AGE, now)).toBe(1);
    expect(await store.getDoc('media_metadata_cache', 'movie:tmdb:3')).toBeUndefined();
  });

  it('purges entries that have no refresh timestamp', async () => {
    const store = await new LocalStore(nodeDriver()).init();
    await store.db.run("INSERT INTO media_metadata_cache (key, data, refreshed_at) VALUES ('movie:tmdb:4', '{}', NULL)");

    expect(await store.purgeMetadataCache(MAX_AGE)).toBe(1);
    expect(await store.getDoc('media_metadata_cache', 'movie:tmdb:4')).toBeUndefined();
  });
});

describe('LocalStore notifications', () => {
  afterEach(() => void vi.useRealTimers());

  it('groups a burst: one at once, one after it ends, and none after sign-out', async () => {
    vi.useFakeTimers();
    const store = await new LocalStore(nodeDriver()).init();
    let seen: (string | null)[] = [];
    store.subscribe(() => void store.getMeta('n').then((v) => seen.push(v)));
    for (let i = 1; i <= 100; i++) await store.setMeta('n', String(i));
    expect(seen).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(seen).toHaveLength(2);
    expect(seen.at(-1)).toBe('100');

    await store.setMeta('n', '101');
    await store.clear();
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.at(-1)).toBeNull();
    seen = [];
    await vi.advanceTimersByTimeAsync(1000);
    expect(seen).toEqual([]);
  });
});
