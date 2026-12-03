import type { EpisodeMeta, MediaState, Metadata } from './schemas';
import { parseCanonicalKey, showKeyOf } from './ids';

export interface SeasonProgress {
  season: number;
  aired: number;
  watched: number;
  pct: number;
}

export interface ShowProgress {
  aired: number;
  watched: number;
  pct: number;
  seasons: SeasonProgress[];
  lastWatched?: { season: number; episode: number };
  next?: EpisodeMeta;
}

export interface ProgressOptions {
  /** YYYY-MM-DD in the user's timezone; episodes airing on or before it count as aired. */
  today: string;
  includeSpecials?: boolean;
}

const cmp = (a: { season: number; episode: number }, b: { season: number; episode: number }) =>
  a.season - b.season || a.episode - b.episode;
const pct = (w: number, a: number) => (a === 0 ? 0 : Math.round((w / a) * 1000) / 10);

/** watched holds "season:episode" strings. */
export function showProgress(episodes: EpisodeMeta[], watched: Set<string>, opts: ProgressOptions): ShowProgress {
  const isWatched = (e: { season: number; episode: number }) => watched.has(`${e.season}:${e.episode}`);
  const aired = episodes
    .filter((e) => (opts.includeSpecials || e.season > 0) && e.airDate != null && e.airDate <= opts.today)
    .sort(cmp);
  const watchedAired = aired.filter(isWatched);
  const lastWatched = watchedAired.at(-1);
  const seasons = new Map<number, SeasonProgress>();
  for (const e of aired) {
    const s = seasons.get(e.season) ?? { season: e.season, aired: 0, watched: 0, pct: 0 };
    s.aired++;
    if (isWatched(e)) s.watched++;
    seasons.set(e.season, s);
  }
  for (const s of seasons.values()) s.pct = pct(s.watched, s.aired);
  return {
    aired: aired.length,
    watched: watchedAired.length,
    pct: pct(watchedAired.length, aired.length),
    seasons: [...seasons.values()],
    ...(lastWatched ? { lastWatched: { season: lastWatched.season, episode: lastWatched.episode } } : {}),
    // Lowest unwatched aired episode after the highest watched one.
    ...(lastWatched ? { next: aired.find((e) => cmp(e, lastWatched) > 0 && !isWatched(e)) } : {}),
  };
}

export interface UpNextEntry {
  showKey: string;
  title: string;
  posterPath?: string | null;
  imdbId?: string | null;
  next: EpisodeMeta;
  progress: ShowProgress;
  lastWatchedAt: string;
}

/**
 * Up Next across the library. A show qualifies once any of its episodes is completed, unless its show-level
 * state is hidden_from_progress or dropped. Most recently watched first.
 */
export function upNext(states: MediaState[], metadataByShowKey: Map<string, Metadata>, opts: ProgressOptions): UpNextEntry[] {
  const byShow = new Map<string, { watched: Set<string>; lastWatchedAt: string }>();
  const showStates = new Map<string, MediaState>();
  for (const s of states) {
    if (s.deleted) continue;
    const parsed = parseCanonicalKey(s.canonicalKey);
    if (parsed?.kind !== 'show') continue;
    if (parsed.season == null) {
      showStates.set(s.canonicalKey, s);
      continue;
    }
    if (s.status !== 'completed') continue;
    const showKey = showKeyOf(s.canonicalKey)!;
    const entry = byShow.get(showKey) ?? { watched: new Set<string>(), lastWatchedAt: '' };
    entry.watched.add(`${parsed.season}:${parsed.episode}`);
    if ((s.lastWatchedAt ?? '') > entry.lastWatchedAt) entry.lastWatchedAt = s.lastWatchedAt ?? '';
    byShow.set(showKey, entry);
  }
  const out: UpNextEntry[] = [];
  for (const [showKey, { watched, lastWatchedAt }] of byShow) {
    const show = showStates.get(showKey);
    if (show?.hiddenFromProgress || show?.status === 'dropped') continue;
    const meta = metadataByShowKey.get(showKey);
    if (!meta) continue;
    const progress = showProgress(meta.episodes, watched, opts);
    if (!progress.next) continue;
    out.push({ showKey, title: meta.title ?? showKey, posterPath: meta.posterPath, imdbId: meta.imdbId, next: progress.next, progress, lastWatchedAt });
  }
  return out.sort((a, b) => b.lastWatchedAt.localeCompare(a.lastWatchedAt));
}

/** Deep links for an Up Next episode. */
export function stremioLink(imdbId: string, season?: number, episode?: number): string {
  return season != null && episode != null
    ? `stremio:///detail/series/${imdbId}/${imdbId}:${season}:${episode}`
    : `stremio:///detail/series/${imdbId}`;
}
