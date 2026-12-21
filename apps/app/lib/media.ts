import { Alert, Platform, Share } from 'react-native';
import { computeStats, parseCanonicalKey, showKeyOf, showProgress, type Ids, type MediaState, type Metadata, type SmartItem } from '@stream-sync/core';
import type { LibraryData } from '@/storage/ServicesProvider';

/** Shared by Stats and the You summary: full or one-year stats with runtimes and genres per event. */
export function statsOf(data: LibraryData, today: string, timeZone: string, year?: number) {
  return computeStats(data.events, {
    timeZone,
    today,
    ...(year != null ? { year } : {}),
    details: (key) => {
      if (!key) return undefined;
      const meta = data.meta.get(showKeyOf(key) ?? key);
      if (!meta) return undefined;
      const p = parseCanonicalKey(key);
      const ep = p?.season != null ? meta.episodes.find((e) => e.season === p.season && e.episode === p.episode) : undefined;
      return { runtime: ep?.runtime ?? meta.runtimeMins, genres: meta.genres };
    },
  });
}

export function idsOf(key: string, meta?: Metadata): (Ids & { title?: string | null }) | null {
  const p = parseCanonicalKey(key);
  if (!p) return null;
  return {
    mediaType: p.kind === 'movie' ? 'movie' : p.season != null ? 'episode' : 'show',
    tmdbId: p.scheme === 'tmdb' ? Number(p.id) : null,
    imdbId: p.scheme === 'imdb' ? p.id : (meta?.imdbId ?? null),
    tvdbId: p.scheme === 'tvdb' ? Number(p.id) : null,
    season: p.season ?? null,
    episode: p.episode ?? null,
    title: meta?.title ?? null,
  };
}

export function titleOf(key: string, state: MediaState | undefined, meta: Map<string, Metadata>): string {
  const p = parseCanonicalKey(key);
  const base = meta.get(showKeyOf(key) ?? key)?.title ?? state?.title ?? key;
  return p?.season != null ? `${base} · S${p.season}E${p.episode}` : base;
}

export interface Entry extends SmartItem {
  key: string;
  title: string;
  kind: 'movie' | 'show';
  status: MediaState['status'] | null;
  posterPath?: string | null;
  lastWatchedAt: string;
  playCount: number;
  progressPct?: number;
}

/** Movies and shows (episodes folded into their show) for Library and smart lists. */
export function libraryEntries(data: LibraryData, today: string): Entry[] {
  const byKey = new Map<string, MediaState>();
  const episodes = new Map<string, MediaState[]>();
  for (const s of data.states) {
    const p = parseCanonicalKey(s.canonicalKey);
    // `showKeyOf` returns the same key for a show and its episodes, so only fold keys that carry an episode.
    const show = p?.kind === 'show' && p.season != null ? showKeyOf(s.canonicalKey) : null;
    if (show) episodes.set(show, [...(episodes.get(show) ?? []), s]);
    else byKey.set(s.canonicalKey, s);
  }
  const keys = new Set([...byKey.keys(), ...episodes.keys()]);
  const out: Entry[] = [];
  for (const key of keys) {
    const p = parseCanonicalKey(key);
    if (!p) continue;
    const st = byKey.get(key);
    const meta = data.meta.get(key);
    const eps = (episodes.get(key) ?? []).filter((e) => e.status === 'completed');
    let status = st?.status ?? null;
    let progressPct: number | undefined;
    if (p.kind === 'show' && eps.length > 0) {
      const prog = meta ? showProgress(meta.episodes, new Set(eps.map((e) => `${e.season}:${e.episode}`)), { today }) : null;
      progressPct = prog?.pct;
      // A deliberate show-level choice (watchlist excluded: watching an episode moves it on) wins over derived progress.
      if (status == null || status === 'plan_to_watch') status = prog && prog.aired > 0 && prog.watched >= prog.aired ? 'completed' : 'in_progress';
    }
    if (status == null && !st?.userRating && eps.length === 0) continue;
    const last = [st?.lastWatchedAt, ...eps.map((e) => e.lastWatchedAt)].filter(Boolean).sort().at(-1) ?? st?.updatedAt ?? '';
    out.push({
      key,
      title: meta?.title ?? st?.title ?? key,
      kind: p.kind,
      mediaType: p.kind === 'movie' ? 'movie' : 'show',
      status,
      posterPath: meta?.posterPath,
      lastWatchedAt: last,
      playCount: p.kind === 'movie' ? (st?.playCount ?? 0) : eps.length,
      rating: st?.userRating ?? null,
      runtime: meta?.runtimeMins ?? null,
      genres: meta?.genres ?? [],
      year: meta?.releaseDate ? Number(meta.releaseDate.slice(0, 4)) : null,
      ...(progressPct != null ? { progressPct } : {}),
    });
  }
  return out.sort((a, b) => b.lastWatchedAt.localeCompare(a.lastWatchedAt));
}

/** Monogram tiles stand in for service logos (design/figcraft/directions/s_onboarding.py SERVICES), keyed by registry provider id. */
export const BRAND: Record<string, { mono: string; color: string }> = {
  netflix: { mono: 'N', color: '#E50914' },
  primevideo: { mono: 'P', color: '#1A98FF' },
  jiohotstar: { mono: 'JH', color: '#2438B8' },
  crunchyroll: { mono: 'CR', color: '#F47521' },
  youtube: { mono: 'YT', color: '#FF0033' },
  disneyplus: { mono: 'D', color: '#113CCF' },
  sonyliv: { mono: 'S', color: '#E4002B' },
  zee5: { mono: 'Z', color: '#8230C6' },
  max: { mono: 'M', color: '#002BE7' },
  appletv: { mono: 'tv', color: '#3A3A3C' },
};

export const STATUS_LABEL: Record<string, string> = {
  plan_to_watch: 'Watchlist',
  in_progress: 'Watching',
  completed: 'Completed',
  dropped: 'Dropped',
};

/** RN-web's Alert.alert is a no-op, so the web build falls back to window.confirm. */
export function confirm(title: string, message: string): Promise<boolean> {
  if (Platform.OS === 'web') return Promise.resolve(globalThis.confirm(`${title}\n\n${message}`));
  return new Promise((resolve) =>
    Alert.alert(title, message, [
      { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
      { text: 'Continue', style: 'destructive', onPress: () => resolve(true) },
    ]),
  );
}

/** Stremio deep link on native; the web app on web. */
export function stremioUrl(imdbId: string, season?: number, episode?: number): string {
  const path = season != null && episode != null ? `detail/series/${imdbId}/${imdbId}:${season}:${episode}` : `detail/series/${imdbId}`;
  return Platform.OS === 'web' ? `https://web.stremio.com/#/${path}` : `stremio:///${path}`;
}

/** Shares a title from the detail hero; on web without Web Share it copies the text instead. */
export async function shareTitle(title: string, subtitle?: string | null): Promise<'shared' | 'copied' | 'failed'> {
  const text = [title, subtitle].filter(Boolean).join(' · ');
  if (Platform.OS === 'web') {
    const nav = globalThis.navigator as (Navigator & { share?: (data: { title: string; text: string }) => Promise<void> }) | undefined;
    try {
      if (nav?.share) {
        await nav.share({ title, text });
        return 'shared';
      }
      if (nav?.clipboard) {
        await nav.clipboard.writeText(text);
        return 'copied';
      }
    } catch {
      return 'failed';
    }
    return 'failed';
  }
  try {
    await Share.share({ title, message: text });
    return 'shared';
  } catch {
    return 'failed';
  }
}
