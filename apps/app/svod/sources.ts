import * as z from 'zod';
import { MappingSchema, type Mapping } from '@scrosync/core';
import { Resolver, type MappingCache, type RemoteCatalog, type SearchHit, type TmdbSource } from '@scrosync/resolver';
import type { Services } from '@/storage/services';
import { patiently } from '@/lib/metadataRetry';
import { findTitle, refreshMetadata, searchTitleResults } from '@/storage/metadata';
import { TMDB_TOKEN } from '@/storage/metadataKeys';
import { secrets } from '@/storage/secrets';

export { TMDB_TOKEN };

const Results = z.object({
  results: z.array(
    z.object({
      id: z.number(),
      title: z.string().optional(),
      name: z.string().optional(),
      original_title: z.string().optional(),
      original_name: z.string().optional(),
      release_date: z.string().optional(),
      first_air_date: z.string().optional(),
      poster_path: z.string().nullish(),
    }),
  ),
});

const hits = (r: z.infer<typeof Results>, type: 'movie' | 'tv'): SearchHit[] =>
  r.results.map((x) => ({
    tmdbId: x.id,
    mediaType: type === 'movie' ? 'movie' : 'series',
    title: x.title ?? x.name ?? '',
    originalTitle: x.original_title ?? x.original_name ?? null,
    year: Number((x.release_date ?? x.first_air_date ?? '').slice(0, 4)) || null,
    posterPath: x.poster_path ?? null,
  }));

/** L1: this device's catalog_mappings table. */
export const localMappings = (s: Services): MappingCache => ({
  get: (provider, id) => s.store.getDoc<Mapping>('catalog_mappings', `${provider}|${id}`),
  put: (m) => s.store.putDoc('catalog_mappings', `${m.provider}|${m.providerItemId}`, m),
});

/** L2: the server's shared catalog (Hybrid only). */
export const serverCatalog = (s: Services): RemoteCatalog => ({
  async resolveBatch(items) {
    const r = await s.api.request('POST', '/api/v1/catalog/resolve-batch', { items }, z.object({ mappings: z.array(MappingSchema) }));
    return r.mappings;
  },
  async share(mappings) {
    await s.api.request('POST', '/api/v1/sync/push', { deviceId: s.deviceId, mappings });
  },
});

/**
 * L3 runs on this device: TMDB with the user's token, or Wikidata + TVmaze when no token is set.
 * Lives for one sync: the same lookup is asked once, and a busy database is waited out so no play is stored unmatched for it.
 */
function clientSource(s: Services, keyless: boolean): TmdbSource {
  const asked = new Map<string, Promise<unknown>>();
  const once = <T>(key: string, lookup: () => Promise<T>): Promise<T> => {
    if (!asked.has(key)) asked.set(key, patiently(lookup, { tries: 4, maxWaitMs: 60_000 }));
    return asked.get(key) as Promise<T>;
  };
  return {
    search(q, type, language, year) {
      // The keyless search has no regional variants, so every language gets the same answer.
      return once(keyless ? `${type}|${q}` : `${type}|${language}|${year ?? ''}|${q}`, async () => hits(Results.parse(await searchTitleResults(q, type, language, year)), type));
    },
    async details(type, id) {
      const meta = await once(`${type}#${id}`, () => refreshMetadata(s, `${type === 'movie' ? 'movie' : 'show'}:tmdb:${id}`, type, id));
      return meta && { imdbId: meta.imdbId ?? null, tvdbId: meta.tvdbId ?? null, episodes: meta.episodes };
    },
  };
}

/**
 * Hybrid: L1 -> server catalog -> client metadata (TMDB with own token, else keyless Wikidata/TVmaze).
 * Strict E2EE: L1 -> TMDB with the user's own token, never the server; without a token only L1 resolves.
 */
export async function makeResolver(s: Services): Promise<Resolver> {
  const e2ee = (await s.store.getMeta('privacyMode')) === 'E2EE';
  const token = await secrets.get(TMDB_TOKEN);
  const none: TmdbSource = { search: async () => [], details: async () => null };
  return new Resolver({
    l1: localMappings(s),
    l2: e2ee ? null : serverCatalog(s),
    l3: token || !e2ee ? clientSource(s, !token) : none,
  });
}

/** IMDb id -> TMDB id for IMDb CSV imports, fetched on device (Wikidata fallback in Hybrid without a token). */
export async function makeFindImdb(s: Services): Promise<((imdbId: string, type: 'movie' | 'tv') => Promise<number | null>) | undefined> {
  const token = await secrets.get(TMDB_TOKEN);
  if (!token && (await s.store.getMeta('privacyMode')) === 'E2EE') return undefined;
  return (id, type) => findTitle(id, 'imdb_id', type);
}
