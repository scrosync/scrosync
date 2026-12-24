import type { SvodItem } from '@scrosync/adapters';
import { canonicalKey, type Mapping } from '@scrosync/core';
import { matchEpisode, type EpisodeRef } from './episodes';
import { AUTO_ACCEPT, LANGUAGES, REVIEW, normalize, score, titleNumbers } from './score';

export interface SearchHit {
  tmdbId: number;
  mediaType: 'movie' | 'series';
  title: string;
  originalTitle?: string | null;
  year: number | null;
  posterPath?: string | null;
}

export interface TitleDetails {
  imdbId: string | null;
  tvdbId: number | null;
  episodes: EpisodeRef[];
}

/** L3: metadata fetched on the device (TMDB with the user's key, or the keyless Wikidata/TVmaze fallback). */
export interface TmdbSource {
  search(query: string, type: 'movie' | 'tv', language: string, year?: number | null): Promise<SearchHit[]>;
  details(type: 'movie' | 'tv', tmdbId: number): Promise<TitleDetails | null>;
}

/** L1: this device's catalog_mappings. */
export interface MappingCache {
  get(provider: string, providerItemId: string): Promise<Mapping | undefined>;
  put(mapping: Mapping): Promise<void>;
}

/** L2: the server's shared catalog. Absent in Strict E2EE, where provider ids must not leave the device. */
export interface RemoteCatalog {
  resolveBatch(keys: { provider: string; providerItemId: string }[]): Promise<Mapping[]>;
  share(mappings: Mapping[]): Promise<void>;
}

export type Candidate = SearchHit & { score: number };

export interface Resolution {
  item: SvodItem;
  decision: 'auto' | 'review' | 'unmatched';
  score: number;
  canonicalKey: string | null;
  ids: { tmdbId: number; imdbId: string | null; tvdbId: number | null; season: number | null; episode: number | null } | null;
  /** Top 3 for the Match Review inbox. */
  candidates: Candidate[];
  /** Why an otherwise resolved title stayed unmatched, e.g. the episode could not be pinned down. */
  reason?: string;
}

/** Mapping key: shows are mapped once per series, movies per item. */
export const titleKey = (i: SvodItem) => ({ provider: i.provider, providerItemId: i.kind === 'episode' && i.seriesId ? i.seriesId : i.providerItemId });
const mapKey = (k: { provider: string; providerItemId: string }) => `${k.provider}|${k.providerItemId}`;
const isShow = (i: SvodItem) => i.kind === 'episode';
/** Two auto-grade hits this close (a remake, a same-name show) mean a human must choose, unless only one has the exact title. */
const AMBIGUOUS_GAP = 0.05;

/**
 * 3-tier resolver (spec §7): L1 local mappings -> L2 server resolve-batch -> L3 TMDB search with regional language
 * fallbacks. Always ends with both tmdb_id and imdb_id where TMDB has them (Stremio and Jellyfin match on imdb).
 */
export class Resolver {
  constructor(private deps: { l1: MappingCache; l2?: RemoteCatalog | null; l3: TmdbSource; languages?: readonly string[] }) {}

  /** keep: false looks up and searches only, storing and sharing nothing: for items whose title ids were made up here. */
  async resolve(items: SvodItem[], { keep = true }: { keep?: boolean } = {}): Promise<Resolution[]> {
    const titles = new Map<string, SvodItem>();
    for (const i of items) titles.set(mapKey(titleKey(i)), titles.get(mapKey(titleKey(i))) ?? i);
    const found = new Map<string, Mapping>();
    for (const [k, i] of titles) {
      const m = await this.deps.l1.get(titleKey(i).provider, titleKey(i).providerItemId);
      if (m?.tmdbId != null) found.set(k, m);
    }
    const misses = [...titles].filter(([k]) => !found.has(k)).map(([, i]) => titleKey(i));
    if (keep && this.deps.l2 && misses.length) {
      for (let i = 0; i < misses.length; i += 100) {
        for (const m of await this.deps.l2.resolveBatch(misses.slice(i, i + 100))) {
          if (m.tmdbId == null) continue;
          found.set(mapKey(m), m);
          await this.deps.l1.put(m);
        }
      }
    }
    const searched = new Map<string, { best: Candidate | null; candidates: Candidate[]; decision: Resolution['decision'] }>();
    const shared: Mapping[] = [];
    for (const [k, i] of titles) {
      if (found.has(k)) continue;
      const s = await this.search(i);
      searched.set(k, s);
      if (s.decision === 'auto' && s.best) {
        const m = await this.mapping(i, s.best.tmdbId);
        found.set(k, m);
        if (!keep) continue;
        await this.deps.l1.put(m);
        shared.push(m);
      }
    }
    if (this.deps.l2 && shared.length) await this.deps.l2.share(shared);

    const details = new Map<number, TitleDetails | null>();
    const out: Resolution[] = [];
    for (const item of items) {
      const k = mapKey(titleKey(item));
      const m = found.get(k);
      const s = searched.get(k);
      if (!m || m.tmdbId == null) {
        out.push({ item, decision: s?.decision === 'review' ? 'review' : 'unmatched', score: s?.best?.score ?? 0, canonicalKey: null, ids: null, candidates: s?.candidates ?? [] });
        continue;
      }
      const sc = s?.best?.score ?? 1;
      if (!isShow(item) || item.status === 'watchlist') {
        const mediaType = isShow(item) ? 'show' : 'movie';
        out.push({ item, decision: 'auto', score: sc, candidates: [], canonicalKey: canonicalKey({ mediaType, tmdbId: m.tmdbId }), ids: { tmdbId: m.tmdbId, imdbId: m.imdbId ?? null, tvdbId: m.tvdbId ?? null, season: null, episode: null } });
        continue;
      }
      if (!details.has(m.tmdbId)) details.set(m.tmdbId, await this.deps.l3.details('tv', m.tmdbId));
      const ep = matchEpisode(details.get(m.tmdbId)?.episodes ?? [], item);
      if (!ep) {
        out.push({ item, decision: 'unmatched', score: sc, canonicalKey: null, ids: null, candidates: [], reason: 'episode not found in TMDB season list' });
        continue;
      }
      out.push({
        item,
        decision: 'auto',
        score: sc,
        candidates: [],
        canonicalKey: canonicalKey({ mediaType: 'episode', tmdbId: m.tmdbId, season: ep.season, episode: ep.episode }),
        ids: { tmdbId: m.tmdbId, imdbId: m.imdbId ?? null, tvdbId: m.tvdbId ?? null, season: ep.season, episode: ep.episode },
      });
    }
    return out;
  }

  /** Builds the shared mapping for a confirmed TMDB title, with its IMDb/TVDB ids. Used for user-confirmed reviews too. */
  async mapping(item: SvodItem, tmdbId: number): Promise<Mapping> {
    const d = await this.deps.l3.details(isShow(item) ? 'tv' : 'movie', tmdbId);
    return { ...titleKey(item), tmdbId, imdbId: d?.imdbId ?? null, tvdbId: d?.tvdbId ?? null, mediaType: isShow(item) ? 'series' : 'movie' };
  }

  /** Records a Match Review choice: local mapping now, shared with the server, then resolve() picks it up from L1. */
  async confirm(item: SvodItem, tmdbId: number): Promise<Mapping> {
    const m = await this.mapping(item, tmdbId);
    await this.deps.l1.put(m);
    await this.deps.l2?.share([m]);
    return m;
  }

  private async search(item: SvodItem): Promise<{ best: Candidate | null; candidates: Candidate[]; decision: Resolution['decision'] }> {
    const mediaType = isShow(item) ? 'series' : 'movie';
    const query = { title: isShow(item) ? (item.seriesTitle ?? item.title) : item.title, year: item.year ?? null, mediaType } as const;
    const all = new Map<number, Candidate>();
    for (const lang of this.deps.languages ?? LANGUAGES) {
      for (const hit of await this.deps.l3.search(query.title, isShow(item) ? 'tv' : 'movie', lang, query.year)) {
        const sc = score(query, hit);
        if ((all.get(hit.tmdbId)?.score ?? -1) < sc) all.set(hit.tmdbId, { ...hit, score: sc });
      }
      const ranked = [...all.values()].sort((a, b) => b.score - a.score);
      const names = (c: Candidate) => [c.title, c.originalTitle ?? c.title];
      const good = ranked.filter((c) => c.score >= AUTO_ACCEPT && names(c).some((t) => titleNumbers(t) === titleNumbers(query.title)));
      const exact = good.filter((c) => names(c).some((t) => normalize(t) === normalize(query.title)));
      const clear = good[0] === ranked[0] && !(ranked[1] && ranked[0]!.score - ranked[1].score < AMBIGUOUS_GAP) ? good[0] : null;
      const best = exact.length === 1 ? exact[0] : clear;
      if (best) return { best, candidates: ranked.slice(0, 3), decision: 'auto' };
    }
    const ranked = [...all.values()].sort((a, b) => b.score - a.score);
    const best = ranked[0] ?? null;
    const decision = best && best.score >= REVIEW ? 'review' : 'unmatched';
    return { best, candidates: decision === 'review' ? ranked.slice(0, 3) : [], decision };
  }
}
