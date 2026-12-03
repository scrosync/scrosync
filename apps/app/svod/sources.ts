import * as z from 'zod';
import { ApiError, MappingSchema, type Mapping, type Metadata } from '@stream-sync/core';
import { Resolver, type MappingCache, type RemoteCatalog, type SearchHit, type TmdbSource } from '@stream-sync/resolver';
import type { Services } from '@/storage/services';
import { secrets } from '@/storage/secrets';

export const TMDB_TOKEN = 'secret:tmdbToken';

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

/** L3 through the server's TMDB proxy and metadata cache. */
export const tmdbViaServer = (s: Services): TmdbSource => ({
  async search(q, type, language, year) {
    const qs = new URLSearchParams({ q, type, language, ...(year ? { year: String(year) } : {}) });
    try {
      return hits(await s.api.request('GET', `/api/v1/metadata/search?${qs}`, undefined, Results), type);
    } catch (e) {
      // No TMDB key on the server: everything stays unmatched (raw titles kept), nothing is guessed.
      if (e instanceof ApiError && e.code === 'TMDB_NOT_CONFIGURED') return [];
      throw e;
    }
  },
  async details(type, id) {
    const meta: Metadata | null = await s.engine.refreshMetadata(`${type === 'movie' ? 'movie' : 'show'}:tmdb:${id}`, type, id);
    return meta && { imdbId: meta.imdbId ?? null, tvdbId: meta.tvdbId ?? null, episodes: meta.episodes };
  },
});

const Details = z.object({
  external_ids: z.object({ imdb_id: z.string().nullish(), tvdb_id: z.number().nullish() }).optional(),
  seasons: z.array(z.object({ season_number: z.number() })).optional(),
});
const Season = z.object({ episodes: z.array(z.object({ season_number: z.number(), episode_number: z.number(), name: z.string().nullish() })) });

/** L3 straight from the device with the user's own TMDB read token: titles never reach the StreamSync server. */
export function tmdbDirect(token: string): TmdbSource {
  const get = async <T,>(path: string, schema: z.ZodType<T>) => {
    const res = await fetch(`https://api.themoviedb.org/3${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
    if (!res.ok) throw new Error(`TMDB ${res.status}`);
    return schema.parse(await res.json());
  };
  return {
    async search(q, type, language, year) {
      const qs = new URLSearchParams({ query: q, language, ...(year ? { [type === 'movie' ? 'year' : 'first_air_date_year']: String(year) } : {}) });
      return hits(await get(`/search/${type}?${qs}`, Results), type);
    },
    async details(type, id) {
      const d = await get(`/${type}/${id}?append_to_response=external_ids`, Details);
      const episodes = [];
      for (const s of type === 'tv' ? (d.seasons ?? []) : []) {
        const season = await get(`/tv/${id}/season/${s.season_number}`, Season);
        episodes.push(...season.episodes.map((e) => ({ season: e.season_number, episode: e.episode_number, name: e.name ?? null })));
      }
      return { imdbId: d.external_ids?.imdb_id ?? null, tvdbId: d.external_ids?.tvdb_id ?? null, episodes };
    },
  };
}

/**
 * Hybrid: L1 -> server catalog -> TMDB via the server. Strict E2EE: L1 -> TMDB with the user's own token, never the
 * server (provider ids and titles would reveal the history). E2EE without a token resolves from L1 only.
 */
export async function makeResolver(s: Services): Promise<Resolver> {
  const e2ee = (await s.store.getMeta('privacyMode')) === 'E2EE';
  const token = await secrets.get(TMDB_TOKEN);
  const none: TmdbSource = { search: async () => [], details: async () => null };
  return new Resolver({
    l1: localMappings(s),
    l2: e2ee ? null : serverCatalog(s),
    l3: token ? tmdbDirect(token) : e2ee ? none : tmdbViaServer(s),
  });
}

/** IMDb id -> TMDB id for IMDb CSV imports, through the same privacy routing as makeResolver(). */
export async function makeFindImdb(s: Services): Promise<((imdbId: string, type: 'movie' | 'tv') => Promise<number | null>) | undefined> {
  const token = await secrets.get(TMDB_TOKEN);
  if (token) {
    return async (id, type) => {
      const res = await fetch(`https://api.themoviedb.org/3/find/${id}?external_source=imdb_id`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
      if (!res.ok) return null;
      const r = (await res.json()) as { movie_results?: { id: number }[]; tv_results?: { id: number }[] };
      return (type === 'movie' ? r.movie_results : r.tv_results)?.[0]?.id ?? null;
    };
  }
  if ((await s.store.getMeta('privacyMode')) === 'E2EE') return undefined;
  return async (id, type) => {
    try {
      return (await s.api.request('GET', `/api/v1/metadata/find/${id}?type=${type}`, undefined, z.object({ tmdbId: z.number() }))).tmdbId;
    } catch {
      return null;
    }
  };
}
