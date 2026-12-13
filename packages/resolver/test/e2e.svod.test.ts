import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { netflix, runAdapter } from '@stream-sync/adapters';
import { ApiClient, Library, LeaseResultSchema, LocalStore, MappingSchema, SyncEngine, type Mapping } from '@stream-sync/core';
import * as z from 'zod';
import { replay } from '../../adapters/test/helpers';
import { nodeDriver } from '../../core/test/nodeDriver';
import { Resolver, ingest, type TmdbSource } from '../src';

/**
 * M5 gate, offline half, against a real server: STREAMSYNC_E2E_URL=http://localhost:8080 (./gradlew bootTestRun).
 * The live half (one real 1-page Netflix sync in the browser) needs the user's own signed-in session and is not automated.
 * Here the adapter reads a synthetic page, in the shape of the 2026-12-04 capture, through the same runner the in-page
 * bundle uses. Netflix history carries no progress and My List is not read, so the Stremio Continue Watching and
 * Watchlist catalogs are covered by the server's StremioAddonTest instead.
 */
const BASE = process.env.STREAMSYNC_E2E_URL;

// Synthetic TMDB answers for the fixture's synthetic titles.
const l3: TmdbSource = {
  async search(q) {
    const hits: Record<string, { tmdbId: number; mediaType: 'movie' | 'series'; title: string; year: number }> = {
      'Synthetic Movie': { tmdbId: 603, mediaType: 'movie', title: 'Synthetic Movie', year: 1999 },
      'Synthetic Show': { tmdbId: 1399, mediaType: 'series', title: 'Synthetic Show', year: 2011 },
    };
    return hits[q] ? [hits[q]] : [];
  },
  async details(type, id) {
    if (type === 'movie') return { imdbId: 'tt0133093', tvdbId: null, episodes: [] };
    return { imdbId: 'tt0944947', tvdbId: 121361, episodes: [{ season: 2, episode: 2, name: 'The Second Thing' }, { season: 2, episode: 3, name: 'The Third Thing' }] };
  },
};

const show = { title: 'Synthetic Show', videoId: 90000000 };
const season = { title: 'Season 2', videoId: 90000002 };
const node = (videoId: number, title: string, at: string, parents = {}) => ({ node: { lastWatchedTimeMs: Date.parse(at), video: { title, videoId, ...parents } } });
const fixture = {
  entries: [
    {
      method: 'POST',
      url: 'https://www.netflix.com/graphql',
      status: 200,
      body: {
        data: {
          profile: {
            viewingHistoryPaginated: {
              edges: [
                node(90000003, 'The Third Thing', '2026-12-03T21:00:00Z', { parentShow: show, parentSeason: season }),
                node(90000002, 'The Second Thing', '2026-12-03T20:00:00Z', { parentShow: show, parentSeason: season }),
                node(90000010, 'Synthetic Movie', '2026-12-02T19:00:00Z'),
                node(90000099, 'Nothing Matches This', '2026-12-01T19:00:00Z'),
              ],
              pageInfo: { endCursor: 'c1' },
            },
          },
        },
      },
    },
  ],
};

async function device(email: string, register: boolean, id: string) {
  let refresh: string | null = null;
  const api = new ApiClient({ baseUrl: BASE!, web: false, loadRefreshToken: async () => refresh, saveRefreshToken: async (t) => void (refresh = t) });
  await api.signIn(email, 'correct horse battery', register);
  const store = await new LocalStore(nodeDriver()).init();
  return { id, api, store, library: new Library(store), engine: new SyncEngine(store, api, { deviceId: id, keys: () => null }) };
}

describe.skipIf(!BASE)('M5: SVOD sync on one device, SKIP_COOLDOWN + pull on the other, Stremio catalogs', () => {
  const g = globalThis as { netflix?: unknown };
  beforeAll(() => void (g.netflix = { reactContext: { models: { userInfo: { data: { guid: 'SYNTH-PROFILE' } } } } }));
  afterAll(() => void delete g.netflix);

  it('runs end to end', async () => {
    const email = `${crypto.randomUUID()}@e2e.streamsync.dev`;
    const web = await device(email, true, 'web');
    const mobile = await device(email, false, 'mobile');

    const lease = await web.api.request('POST', '/api/v1/sync/lease', { provider: 'netflix', deviceId: web.id }, LeaseResultSchema);
    expect(lease.result).toBe('GRANTED');

    const local = new Map<string, Mapping>();
    const resolver = new Resolver({
      l1: { get: async (p, i) => local.get(`${p}|${i}`), put: async (m) => void local.set(`${m.provider}|${m.providerItemId}`, m) },
      l2: {
        resolveBatch: async (items) => (await web.api.request('POST', '/api/v1/catalog/resolve-batch', { items }, z.object({ mappings: z.array(MappingSchema) }))).mappings,
        share: async (mappings) => void (await web.api.request('POST', '/api/v1/sync/push', { deviceId: web.id, mappings })),
      },
      l3,
    });
    const { fetch } = replay(fixture);
    let chain = Promise.resolve();
    const result = await runAdapter(netflix, {
      mode: 'incremental',
      profileHash: 'synthetic-profile-hash',
      origin: 'https://www.netflix.com',
      fetch,
      checkpointJson: lease.checkpointJson,
      sleep: async () => {},
      emit: (items) => void (chain = chain.then(async () => void (await ingest(web.library, web.store, await resolver.resolve(items), 'UTC')))),
    });
    await chain;
    expect(result.requests).toBe(1);
    await web.engine.sync(result.release);

    // The other device is locked out by the cooldown and gets the history through the server instead.
    const second = await mobile.api.request('POST', '/api/v1/sync/lease', { provider: 'netflix', deviceId: mobile.id }, LeaseResultSchema);
    expect(second.result).toBe('SKIP_COOLDOWN');
    expect(Date.parse(second.retryAt!) - Date.now()).toBeGreaterThan(5 * 3_600_000);
    await mobile.engine.sync();
    const keys = (await mobile.store.all('watch_events')).map((e) => e.canonicalKey);
    expect(keys).toEqual(expect.arrayContaining(['movie:tmdb:603', 'show:tmdb:1399:s2:e2', 'show:tmdb:1399:s2:e3', null]));
    expect((await mobile.store.get('canonical_media_state', 'show:tmdb:1399:s2:e3'))?.status).toBe('completed');

    // Shared catalog learned the mapping for everyone.
    const shared = await mobile.api.request('POST', '/api/v1/catalog/resolve-batch', { items: [{ provider: 'netflix', providerItemId: '90000010' }] }, z.object({ mappings: z.array(MappingSchema) }));
    expect(shared.mappings[0]).toMatchObject({ tmdbId: 603, imdbId: 'tt0133093' });
  });
});
