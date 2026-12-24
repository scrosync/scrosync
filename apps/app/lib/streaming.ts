import { PROVIDERS, registry } from '@scrosync/adapters';
import { parseCanonicalKey, showKeyOf, type Mapping, type WatchEvent } from '@scrosync/core';

/** Services offered in the app: only those whose adapter was checked against the real service. */
export const STREAMING = [...registry.keys()].filter((id) => PROVIDERS[id]!.verified);

/** What one sync ended with, in words. Shared by setup and Streaming services. */
export const OUTCOME: Record<string, string> = {
  SYNCED: 'Up to date',
  SKIP_COOLDOWN: 'Synced recently',
  NEEDS_REAUTH: 'Needs sign-in',
  SCHEMA_DRIFT_PAUSED: 'Paused: the service changed its page',
  FAILED: 'Sync failed',
  UNAVAILABLE: 'Not available on this device',
};

type Link = (id: string, kind: 'movie' | 'episode') => string;
const same = (link: Link) => ({ item: link, show: link });

/** Public pages that accept the ids each adapter stores. On phones they open the service's own app when installed. */
const LINKS: Record<string, { item: Link; show: Link }> = {
  netflix: { item: (id) => `https://www.netflix.com/watch/${id}`, show: (id) => `https://www.netflix.com/title/${id}` },
  primevideo: same((id) => `https://app.primevideo.com/detail?gti=${id}`),
  crunchyroll: { item: (id) => `https://www.crunchyroll.com/watch/${id}`, show: (id) => `https://www.crunchyroll.com/series/${id}` },
  youtube: same((id) => `https://www.youtube.com/watch?v=${id}`),
  jiohotstar: same((id) => `https://www.hotstar.com/${id}`),
  appletv: { item: (id, kind) => `https://tv.apple.com/${kind}/${id}`, show: (id) => `https://tv.apple.com/show/${id}` },
};

export interface OpenIn {
  name: string;
  url: string;
  /** True when the link goes to the video the user stopped in. */
  resumes: boolean;
}

/**
 * Where to continue a movie, show or episode: the streaming service it was last played on. The exact video opens when
 * it is the one asked for or was left unfinished. Otherwise the show's page opens, because the service's id of an
 * episode nobody played yet is not known. Null when this device does not know that page either: another video would
 * start in its place.
 */
export function openIn(key: string, events: WatchEvent[], mappings: Mapping[]): OpenIn | null {
  const title = showKeyOf(key) ?? key;
  let last: WatchEvent | undefined;
  let own: WatchEvent | undefined;
  const later = (a: WatchEvent, b?: WatchEvent) => (!b || Date.parse(a.watchedAt) > Date.parse(b.watchedAt) ? a : b);
  for (const e of events) {
    if (!e.canonicalKey || !e.provider || !e.providerItemId || !LINKS[e.provider]) continue;
    if (e.canonicalKey === key) own = later(e, own);
    if ((showKeyOf(e.canonicalKey) ?? e.canonicalKey) === title) last = later(e, last);
  }
  last = own ?? last;
  if (!last) return null;
  const provider = last.provider!;
  const parsed = parseCanonicalKey(title);
  const resumes = last.status === 'in_progress' && (last === own || key === title);
  const series =
    parsed?.kind === 'show' && !own && !resumes && parsed.scheme === 'tmdb'
      ? mappings.find((m) => m.provider === provider && m.mediaType === 'series' && m.tmdbId === Number(parsed.id))
      : undefined;
  if (!own && !resumes && !series) return null;
  const link = LINKS[provider]!;
  const url = series
    ? link.show(encodeURIComponent(series.providerItemId), 'episode')
    : link.item(encodeURIComponent(last.providerItemId!), parsed?.kind === 'movie' ? 'movie' : 'episode');
  return { name: PROVIDERS[provider]!.name, url, resumes };
}
