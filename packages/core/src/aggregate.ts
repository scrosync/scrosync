import type { MediaState, WatchEvent } from './schemas';

/** Live scrobbles/webhooks of the same item within this window are one play, not a rewatch. */
export const DEDUPE_WINDOW_MS = 5 * 60_000;
/** A stop at or past this progress counts as watched. */
export const COMPLETION_THRESHOLD_PCT = 80;

const live = (e: WatchEvent) => !e.deleted;
const isPlay = (e: WatchEvent) => live(e) && e.status === 'completed';

/** True if `candidate` repeats a completed play of the same item less than 5 minutes apart. */
export function isDuplicatePlay(existing: WatchEvent[], candidate: WatchEvent): boolean {
  if (candidate.status !== 'completed' || !candidate.canonicalKey) return false;
  const at = Date.parse(candidate.watchedAt);
  return existing.some(
    (e) =>
      isPlay(e) &&
      e.clientEventId !== candidate.clientEventId &&
      e.canonicalKey === candidate.canonicalKey &&
      Math.abs(Date.parse(e.watchedAt) - at) < DEDUPE_WINDOW_MS,
  );
}

/**
 * The plays decide what is watched and how often, once one of them is newer than the last manual choice: merging two rows
 * cannot count plays that each device saw alone, leave out removed ones, or tell a play from before a choice made
 * elsewhere from one after it. Null when the row stays as merged. Same as SETTLE in SyncService.java.
 */
export function settle(state: MediaState, events: WatchEvent[]): MediaState | null {
  const mine = events.filter((e) => live(e) && e.canonicalKey === state.canonicalKey);
  const since = state.manualOverrideAt ? Date.parse(state.manualOverrideAt) : Number.NEGATIVE_INFINITY;
  if (!mine.some((e) => Date.parse(e.watchedAt) > since)) return null;
  const playCount = mine.filter(isPlay).length;
  const progress = mine.flatMap((e) => e.progressPct ?? []);
  return {
    ...state,
    status: playCount > 0 ? 'completed' : 'in_progress',
    playCount,
    maxProgressPct: playCount > 0 ? 100 : progress.length > 0 ? Math.max(...progress) : null,
  };
}

/**
 * Canonical state implied by an item's plays. Every completed, non-deleted event is one play, so rewatches
 * on later days/sessions raise playCount while same-day SVOD repeats share one deterministic event id.
 */
export function deriveState(key: string, events: WatchEvent[], now: string): MediaState {
  const mine = events.filter((e) => live(e) && e.canonicalKey === key);
  const plays = mine.filter(isPlay);
  const sorted = [...mine].sort((a, b) => Date.parse(a.watchedAt) - Date.parse(b.watchedAt));
  const latest = sorted.at(-1);
  const sample = latest ?? events[0];
  return {
    canonicalKey: key,
    mediaType: sample?.mediaType ?? null,
    tmdbId: sample?.tmdbId ?? null,
    imdbId: sample?.imdbId ?? null,
    tvdbId: sample?.tvdbId ?? null,
    season: sample?.season ?? null,
    episode: sample?.episode ?? null,
    status: plays.length > 0 ? 'completed' : mine.length > 0 ? 'in_progress' : null,
    playCount: plays.length,
    maxProgressPct: plays.length > 0 ? 100 : (latest?.progressPct ?? null),
    firstWatchedAt: sorted[0]?.watchedAt ?? null,
    lastWatchedAt: latest?.watchedAt ?? null,
    hiddenFromProgress: false,
    deleted: false,
    updatedAt: now,
  };
}
