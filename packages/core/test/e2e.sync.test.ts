import { describe, expect, it } from 'vitest';
import { ApiClient } from '../src/api';
import { Library } from '../src/library';
import { LocalStore } from '../src/store';
import { SyncEngine } from '../src/sync';
import { keysFromMaster, toBase64 } from '../src/e2ee';
import { nodeDriver } from './nodeDriver';

/**
 * M2 gate against a real server: STREAMSYNC_E2E_URL=http://localhost:8080 (./gradlew bootTestRun).
 * "Mobile" uses the native body-token flow; "web" uses the HttpOnly cookie flow through a tiny cookie jar.
 */
const BASE = process.env.STREAMSYNC_E2E_URL;

function cookieJarFetch(): typeof fetch {
  let cookie: string | null = null;
  return async (input, init) => {
    const headers = new Headers(init?.headers);
    if (cookie) headers.set('Cookie', cookie);
    const res = await fetch(input, { ...init, headers });
    const set = res.headers.get('set-cookie');
    if (set?.startsWith('ss_refresh=')) cookie = set.split(';')[0]!;
    return res;
  };
}

async function device(web: boolean, email: string, register: boolean) {
  let refresh: string | null = null;
  const api = new ApiClient({
    baseUrl: BASE!,
    web,
    ...(web ? { fetch: cookieJarFetch() } : {}),
    loadRefreshToken: async () => refresh,
    saveRefreshToken: async (t) => void (refresh = t),
  });
  await api.signIn(email, 'correct horse battery', register);
  const store = await new LocalStore(nodeDriver()).init();
  const keys = keysFromMaster(new Uint8Array(32).fill(42));
  return { api, store, lib: new Library(store), engine: new SyncEngine(store, api, { deviceId: web ? 'web' : 'mobile', keys: () => keys }) };
}

describe.skipIf(!BASE)('offline mobile writes reach web through the server', () => {
  it('syncs history, ratings, encrypted notes, lists and later conflicts; then survives a switch to Strict E2EE', async () => {
    const email = `${crypto.randomUUID()}@e2e.streamsync.dev`;
    const mobile = await device(false, email, true);
    const web = await device(true, email, false);

    // Mobile works offline: nothing below touches the network.
    const movie = (await mobile.lib.markWatched({ mediaType: 'movie', tmdbId: 603, imdbId: 'tt0133093' }, '2026-12-01T20:00:00Z'))!;
    await mobile.lib.markWatched({ mediaType: 'episode', tmdbId: 1399, season: 1, episode: 1 }, '2026-12-01T21:00:00Z');
    await mobile.lib.markWatched({ mediaType: 'episode', tmdbId: 1399, season: 1, episode: 2 }, '2026-12-02T21:00:00Z');
    await mobile.lib.update(movie, { userRating: 8, notes: 'Rewatch the lobby scene' });
    const listId = await mobile.lib.saveList({ name: 'Weekend', exposeInStremio: true });
    await mobile.lib.addToList(listId, movie);
    expect(await mobile.store.outboxSize()).toBeGreaterThan(0);

    const pushed = await mobile.engine.sync();
    expect(pushed.pushed).toBeGreaterThan(0);
    expect(await mobile.store.outboxSize()).toBe(0);

    await web.engine.sync();
    const m = await web.store.get('canonical_media_state', movie);
    expect(m).toMatchObject({ status: 'completed', playCount: 1, userRating: 8, notes: 'Rewatch the lobby scene' });
    expect((await web.store.get('canonical_media_state', 'show:tmdb:1399:s1:e2'))?.status).toBe('completed');
    expect((await web.store.get('custom_lists', listId))?.name).toBe('Weekend');
    expect((await web.store.itemsOf(listId)).map((i) => i.canonicalKey)).toEqual([movie]);

    // Notes never reach the server in clear.
    const raw = await mobile.api.request<{ mediaStates: { canonicalKey: string; encryptedNotes: string | null; notes?: string }[] }>('GET', '/api/v1/sync/pull?sinceRev=0&limit=1000');
    const rawMovie = raw.mediaStates.find((s) => s.canonicalKey === movie)!;
    expect(rawMovie.encryptedNotes).toBeTruthy();
    expect(JSON.stringify(raw)).not.toContain('lobby');

    // Concurrent offline edits: web rates later, mobile rewatches. Both survive.
    await web.lib.update(movie, { userRating: 10 });
    await mobile.lib.markWatched({ mediaType: 'movie', tmdbId: 603 }, '2026-12-03T20:00:00Z');
    await mobile.engine.sync();
    await web.engine.sync();
    await mobile.engine.sync();
    for (const d of [mobile, web]) {
      expect(await d.store.get('canonical_media_state', movie)).toMatchObject({ playCount: 2, status: 'completed' });
    }
    expect((await web.store.get('canonical_media_state', movie))?.userRating).toBe(10);

    // Switch to Strict E2EE: server rows become ciphertext under blinded keys; clients re-push and still converge.
    await mobile.api.request('PUT', '/api/v1/account/privacy', { privacyMode: 'E2EE', e2eeSalt: toBase64(new Uint8Array(16).fill(1)) });
    await mobile.engine.sync();
    await web.engine.sync();
    const sealedRaw = await web.api.request<{ mediaStates: { canonicalKey: string; status: string | null; encryptedPayload: string | null }[]; lists: unknown[] }>('GET', '/api/v1/sync/pull?sinceRev=0&limit=1000');
    expect(sealedRaw.mediaStates.length).toBeGreaterThan(0);
    for (const s of sealedRaw.mediaStates) {
      expect(s.canonicalKey).toMatch(/^[0-9a-f]{64}$/);
      expect(s.status).toBeNull();
      expect(s.encryptedPayload).toBeTruthy();
    }
    expect(JSON.stringify(sealedRaw)).not.toMatch(/tmdb:|Weekend|tt0133093|lobby/);

    // Wrong-passphrase guard used by Settings before a device starts writing with its keys.
    expect(await web.engine.checkKeys(keysFromMaster(new Uint8Array(32).fill(7)))).toBe(false);
    expect(await web.engine.checkKeys(keysFromMaster(new Uint8Array(32).fill(42)))).toBe(true);

    const fresh = await device(false, email, false);
    await fresh.engine.sync();
    expect(await fresh.store.get('canonical_media_state', movie)).toMatchObject({ playCount: 2, userRating: 10, notes: 'Rewatch the lobby scene' });
    expect((await fresh.store.itemsOf(listId)).map((i) => i.canonicalKey)).toEqual([movie]);
  }, 60_000);
});
