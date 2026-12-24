import type { CustomList, ListItem, MediaState, WatchEvent } from './schemas';

/**
 * Conflict resolution (spec §7). Mirrors the ON CONFLICT clauses in SyncService.java so a row merges to
 * the same value whichever side (client or server) merges it.
 */

const STATUS_RANK: Record<string, number> = { completed: 3, in_progress: 2, dropped: 1, plan_to_watch: 0 };
const PRECISION_RANK: Record<string, number> = { exact: 3, day_only: 2, unknown: 1 };

export const statusRank = (s: string | null | undefined) => (s == null ? -1 : (STATUS_RANK[s] ?? -1));
export const precisionRank = (p: string | null | undefined) => (p == null ? 0 : (PRECISION_RANK[p] ?? 0));

const time = (s: string | null | undefined) => (s == null ? Number.NEGATIVE_INFINITY : Date.parse(s));
const later = (a: string | null | undefined, b: string | null | undefined) => (a == null ? b : b == null ? a : time(b) > time(a) ? b : a);
const earlier = (a: string | null | undefined, b: string | null | undefined) => (a == null ? b : b == null ? a : time(b) < time(a) ? b : a);
const max = (a: number | null | undefined, b: number | null | undefined) => (a == null ? b : b == null ? a : Math.max(a, b));

function coalesce<T>(inc: T, cur: T, keys: (keyof T)[]): Partial<T> {
  const out: Partial<T> = {};
  for (const k of keys) out[k] = (inc[k] ?? cur[k]) as T[keyof T];
  return out;
}

export function mergeWatchEvent(cur: WatchEvent | undefined, inc: WatchEvent): WatchEvent {
  if (!cur) return inc;
  const pi = precisionRank(inc.timestampPrecision);
  const pc = precisionRank(cur.timestampPrecision);
  const incWins = time(inc.updatedAt) >= time(cur.updatedAt);
  return {
    ...cur,
    ...coalesce(inc, cur, ['canonicalKey', 'provider', 'providerItemId', 'profileHash', 'mediaType', 'title', 'seriesTitle', 'season', 'episode', 'tmdbId', 'imdbId', 'tvdbId']),
    watchedAt: pi > pc ? inc.watchedAt : pi < pc ? cur.watchedAt : later(cur.watchedAt, inc.watchedAt)!,
    timestampPrecision: pi > pc ? inc.timestampPrecision : cur.timestampPrecision,
    progressPct: max(cur.progressPct, inc.progressPct),
    status: statusRank(inc.status) > statusRank(cur.status) ? inc.status : cur.status,
    encryptedPayload: incWins ? inc.encryptedPayload : cur.encryptedPayload,
    deleted: incWins ? inc.deleted : cur.deleted,
    updatedAt: later(cur.updatedAt, inc.updatedAt)!,
    syncRev: inc.syncRev ?? cur.syncRev,
  };
}

/**
 * 1: incoming carries the newer manual edit and wins outright; -1: the stored one does; 0: merge normally, because
 * the other row has activity from after that edit. Same as ss_override() in V20__override_before_newer_play.sql.
 */
export function overrideOwner(inc: MediaState, cur: MediaState): 1 | -1 | 0 {
  if (inc.manualOverrideAt != null && time(inc.manualOverrideAt) > time(cur.manualOverrideAt)) return time(cur.lastWatchedAt) > time(inc.manualOverrideAt) ? 0 : 1;
  if (cur.manualOverrideAt != null && time(inc.lastWatchedAt) <= time(cur.manualOverrideAt)) return -1;
  return 0;
}

export function mergeMediaState(cur: MediaState | undefined, inc: MediaState): MediaState {
  if (!cur) return inc;
  const owner = overrideOwner(inc, cur);
  const pick = <T>(incV: T, curV: T, merged: T): T => (owner === 1 ? incV : owner === -1 ? curV : merged);
  const incWins = time(inc.updatedAt) >= time(cur.updatedAt);
  return {
    ...cur,
    ...coalesce(inc, cur, ['mediaType', 'tmdbId', 'imdbId', 'tvdbId', 'season', 'episode', 'title']),
    status: pick(inc.status, cur.status, statusRank(inc.status) > statusRank(cur.status) ? inc.status : cur.status),
    playCount: pick(inc.playCount, cur.playCount, Math.max(cur.playCount, inc.playCount)),
    maxProgressPct: pick(inc.maxProgressPct, cur.maxProgressPct, max(cur.maxProgressPct, inc.maxProgressPct)),
    firstWatchedAt: earlier(cur.firstWatchedAt, inc.firstWatchedAt),
    lastWatchedAt: later(cur.lastWatchedAt, inc.lastWatchedAt),
    manualOverrideAt: later(cur.manualOverrideAt, inc.manualOverrideAt),
    userRating: incWins ? inc.userRating : cur.userRating,
    hiddenFromProgress: incWins ? inc.hiddenFromProgress : cur.hiddenFromProgress,
    // Pulled rows arrive with notes already decrypted from encryptedNotes (see sync.ts). Without readable text, the local
    // note goes only when another device wrote, changed or cleared the synced copy after it.
    notes: incWins ? (inc.notes ?? ((cur.encryptedNotes ?? null) === (inc.encryptedNotes ?? null) ? cur.notes : null)) : cur.notes,
    encryptedNotes: incWins ? inc.encryptedNotes : cur.encryptedNotes,
    encryptedPayload: incWins ? inc.encryptedPayload : cur.encryptedPayload,
    deleted: incWins ? inc.deleted : cur.deleted,
    updatedAt: later(cur.updatedAt, inc.updatedAt)!,
    syncRev: inc.syncRev ?? cur.syncRev,
  };
}

/** Last-write-wins with tombstones, for custom_lists and list_items. Ties go to the incoming row. */
export function lww<T extends CustomList | ListItem>(cur: T | undefined, inc: T): T {
  if (!cur) return inc;
  return time(inc.updatedAt) >= time(cur.updatedAt) ? { ...inc, syncRev: inc.syncRev ?? cur.syncRev } : cur;
}
