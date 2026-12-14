import { svodEventId } from '@stream-sync/core/ids';
import type { RailItem, RailSnapshot, SvodItem } from './types';

export const PRESENT_COMPLETE_PCT = 85;
export const VANISHED_COMPLETE_PCT = 70;
export const VANISHED_ABANDONED_PCT = 20;

export interface DiffOptions {
  provider: string;
  profileHash: string;
  now: Date;
  excludeKinds?: readonly string[];
}

const identity = (i: RailItem) => (i.kind === 'episode' && i.seriesId ? `series:${i.seriesId}` : `item:${i.id}`);

/** (S,E) -> (S,E+1) or (S+1,1). Bigger jumps are ambiguous (skipped episodes?) and infer nothing about the old one. */
function advancedByOne(prev: RailItem, cur: RailItem): boolean {
  if (prev.season == null || prev.episode == null || cur.season == null || cur.episode == null) return false;
  return (cur.season === prev.season && cur.episode === prev.episode + 1) || (cur.season === prev.season + 1 && cur.episode === 1);
}

/**
 * Tier 2 inference from two Continue Watching snapshots (T-1 and T0), spec §8B:
 *   1. present and >= 85 %            -> completed (high)
 *   2. vanished and T-1 >= 70 %       -> completed (inferred)
 *   3. series moved to the next ep    -> previous episode completed (inferred), new one in progress
 *   4. vanished and T-1 < 20 %        -> dismissed; nothing
 * Anything else present is in progress. A tile with the provider's own last-watched time keeps it (exact); everything
 * else, and every inference from a vanished or replaced tile, is day_only at "now".
 */
export function diffRails(prev: RailSnapshot | null, railNow: RailItem[], opts: DiffOptions): { items: SvodItem[]; snapshot: RailSnapshot } {
  const keep = (i: RailItem) => !(opts.excludeKinds ?? []).includes(i.kind) && (i.kind === 'movie' || i.kind === 'episode');
  const current = railNow.filter(keep);
  const before = new Map((prev?.items ?? []).filter(keep).map((i) => [identity(i), i]));
  const watchedAt = opts.now.toISOString();
  const items: SvodItem[] = [];
  const emit = (i: RailItem, status: SvodItem['status'], confidence: SvodItem['confidence'], pct: number) => {
    const exact = confidence !== 'inferred' && i.watchedAt != null;
    items.push({
      provider: opts.provider,
      providerItemId: i.id,
      profileHash: opts.profileHash,
      kind: i.kind === 'movie' ? 'movie' : 'episode',
      title: i.kind === 'movie' ? i.title : (i.seriesTitle ?? i.title),
      seriesTitle: i.seriesTitle ?? null,
      seriesId: i.seriesId ?? null,
      season: i.season ?? null,
      episode: i.episode ?? null,
      episodeTitle: i.kind === 'episode' ? i.title : null,
      watchedAt: exact ? i.watchedAt! : watchedAt,
      precision: exact ? 'exact' : 'day_only',
      status,
      progressPct: pct,
      confidence,
    });
  };

  const seen = new Set<string>();
  for (const cur of current) {
    const id = identity(cur);
    seen.add(id);
    const old = before.get(id);
    // An item already seen at >= 85 % was completed then (rule 1); inferring it again would invent a rewatch.
    const oldDone = old != null && old.progressPct >= PRESENT_COMPLETE_PCT;
    if (old && old.id !== cur.id && !oldDone && advancedByOne(old, cur)) emit(old, 'completed', 'inferred', 100); // rule 3
    if (cur.progressPct >= PRESENT_COMPLETE_PCT) {
      if (!(oldDone && old!.id === cur.id)) emit(cur, 'completed', 'high', 100); // rule 1, once per tile
    } else if (cur.progressPct > 0) emit(cur, 'in_progress', null, cur.progressPct);
  }
  for (const [id, old] of before) {
    if (seen.has(id)) continue;
    if (old.progressPct >= VANISHED_COMPLETE_PCT && old.progressPct < PRESENT_COMPLETE_PCT) emit(old, 'completed', 'inferred', 100); // rule 2
    // rule 4 (< 20 %) and the 20–70 % middle: dismissed or unknowable; emit nothing.
  }
  return { items, snapshot: { takenAt: watchedAt, items: current } };
}

/** Deterministic id for a rail-derived item: one per item per local day, like Netflix history rows. */
export const railEventId = (i: SvodItem, timeZone: string) => svodEventId(i.provider, i.providerItemId, i.profileHash, i.watchedAt, timeZone);
