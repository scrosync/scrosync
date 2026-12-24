import type { WatchEvent } from './schemas';
import { localDateBucket } from './ids';

export interface Stats {
  plays: number;
  movies: number;
  episodes: number;
  minutes: number;
  byProvider: Record<string, { plays: number; minutes: number }>;
  byGenre: Record<string, number>;
  currentDailyStreak: number;
  longestDailyStreak: number;
  currentWeeklyStreak: number;
  longestWeeklyStreak: number;
  /** YYYY-MM-DD -> plays, for the GitHub-style yearly heatmap. */
  heatmap: Record<string, number>;
}

export interface StatsOptions {
  timeZone: string;
  /** YYYY-MM-DD in timeZone, the anchor for "current" streaks. */
  today: string;
  /** Restrict to one calendar year (Year in Review). */
  year?: number;
  /** Runtime and genres per canonical key; missing runtimes fall back to 45 min (episode) / 110 min (movie). */
  details?: (key: string | null | undefined) => { runtime?: number | null; genres?: string[] } | undefined;
}

const DAY = 86_400_000;
const dayNum = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / DAY);
/** Monday-based week number. Day 0 (1970-01-01) was a Thursday. */
const weekNum = (d: string) => Math.floor((dayNum(d) + 3) / 7);

function streaks(units: number[], current: number): { current: number; longest: number } {
  const set = new Set(units);
  let longest = 0;
  for (const u of set) {
    if (set.has(u - 1)) continue;
    let n = 1;
    while (set.has(u + n)) n++;
    longest = Math.max(longest, n);
  }
  // A streak is still current if it reached today or the unit before (today may not have a play yet).
  let start = set.has(current) ? current : set.has(current - 1) ? current - 1 : null;
  let run = 0;
  while (start != null && set.has(start - run)) run++;
  return { current: run, longest };
}

export function computeStats(events: WatchEvent[], opts: StatsOptions): Stats {
  const s: Stats = { plays: 0, movies: 0, episodes: 0, minutes: 0, byProvider: {}, byGenre: {}, currentDailyStreak: 0, longestDailyStreak: 0, currentWeeklyStreak: 0, longestWeeklyStreak: 0, heatmap: {} };
  const days: number[] = [];
  for (const e of events) {
    if (e.deleted || e.status !== 'completed') continue;
    // A date without a time is stored as midnight UTC, which is the day before in the Americas.
    const dateOnly = e.timestampPrecision !== 'exact' && Date.parse(e.watchedAt) % DAY === 0;
    const day = localDateBucket(e.watchedAt, dateOnly ? 'UTC' : opts.timeZone);
    if (opts.year != null && !day.startsWith(`${opts.year}-`)) continue;
    const detail = opts.details?.(e.canonicalKey);
    const isMovie = e.mediaType === 'movie';
    const minutes = detail?.runtime ?? (isMovie ? 110 : 45);
    s.plays++;
    if (isMovie) s.movies++;
    else s.episodes++;
    s.minutes += minutes;
    const provider = e.provider ?? 'unknown';
    const p = (s.byProvider[provider] ??= { plays: 0, minutes: 0 });
    p.plays++;
    p.minutes += minutes;
    for (const g of detail?.genres ?? []) s.byGenre[g] = (s.byGenre[g] ?? 0) + 1;
    s.heatmap[day] = (s.heatmap[day] ?? 0) + 1;
    days.push(dayNum(day));
  }
  const daily = streaks(days, dayNum(opts.today));
  const weekly = streaks(days.map((d) => Math.floor((d + 3) / 7)), weekNum(opts.today));
  s.currentDailyStreak = daily.current;
  s.longestDailyStreak = daily.longest;
  s.currentWeeklyStreak = weekly.current;
  s.longestWeeklyStreak = weekly.longest;
  return s;
}
