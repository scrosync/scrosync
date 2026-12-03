import type { SvodItem } from '@stream-sync/adapters';
import { svodEventId, type Library, type LocalStore, type MediaState, type WatchEvent } from '@stream-sync/core';
import { titleKey, type Candidate, type Resolution, type Resolver } from './resolver';

/** One Match Review inbox entry per provider title, holding every unresolved play of it. */
export interface ReviewEntry {
  provider: string;
  providerItemId: string;
  title: string;
  kind: SvodItem['kind'];
  candidates: Candidate[];
  items: SvodItem[];
}

export const reviewKey = (i: SvodItem) => `${titleKey(i).provider}|${titleKey(i).providerItemId}`;

/**
 * Writes resolved adapter output into the local store (and so the outbox). Every play becomes a watch event, keyed or
 * not: unresolved ones keep the raw title (spec: "< 0.60 retain raw title without guessing") and reviewable ones also
 * land in match_review until the user picks a candidate.
 */
export async function ingest(library: Library, store: LocalStore, results: Resolution[], timeZone: string, now = new Date().toISOString()) {
  const events: WatchEvent[] = [];
  for (const r of results) {
    const i = r.item;
    if (i.status === 'watchlist') continue;
    events.push({
      clientEventId: svodEventId(i.provider, i.providerItemId, i.profileHash, i.watchedAt, timeZone),
      canonicalKey: r.canonicalKey,
      provider: i.provider,
      providerItemId: i.providerItemId,
      profileHash: i.profileHash,
      mediaType: i.kind,
      title: i.kind === 'episode' ? (i.episodeTitle ?? i.title) : i.title,
      seriesTitle: i.seriesTitle ?? null,
      season: r.ids?.season ?? i.season ?? null,
      episode: r.ids?.episode ?? i.episode ?? null,
      watchedAt: i.watchedAt,
      timestampPrecision: i.precision,
      progressPct: i.status === 'completed' ? 100 : (i.progressPct ?? null),
      status: i.status,
      tmdbId: r.ids?.tmdbId ?? null,
      imdbId: r.ids?.imdbId ?? null,
      tvdbId: r.ids?.tvdbId ?? null,
      deleted: false,
      updatedAt: now,
    });
  }
  const recorded = await library.recordEvents(events);
  // After the plays, so a title watched in this same batch never turns back into plan_to_watch.
  let watchlisted = 0;
  for (const r of results) {
    const i = r.item;
    if (i.status !== 'watchlist' || !r.canonicalKey || (await store.get('canonical_media_state', r.canonicalKey))) continue;
    // Imported, not chosen here: no manual override, so a later play or the user's own choice wins.
    const row: MediaState = { canonicalKey: r.canonicalKey, mediaType: i.kind === 'movie' ? 'movie' : 'series', tmdbId: r.ids!.tmdbId, imdbId: r.ids!.imdbId, tvdbId: r.ids!.tvdbId, status: 'plan_to_watch', playCount: 0, hiddenFromProgress: false, deleted: false, title: i.title, updatedAt: now };
    await store.write('canonical_media_state', [row]);
    watchlisted++;
  }
  let review = 0;
  for (const r of results.filter((x) => x.decision === 'review')) {
    const key = reviewKey(r.item);
    const prev = await store.getDoc<ReviewEntry>('match_review', key);
    const items = [...(prev?.items ?? []).filter((p) => p.providerItemId !== r.item.providerItemId || p.watchedAt !== r.item.watchedAt), r.item];
    await store.putDoc('match_review', key, { ...titleKey(r.item), title: r.item.kind === 'episode' ? (r.item.seriesTitle ?? r.item.title) : r.item.title, kind: r.item.kind, candidates: r.candidates, items } satisfies ReviewEntry);
    review++;
  }
  return { recorded, watchlisted, review, unmatched: results.filter((r) => r.decision === 'unmatched').length };
}

/**
 * Match Review decision. With a TMDB id: the mapping is saved (and shared in Hybrid), every pending play of the title is
 * re-keyed in place (same deterministic ids, so no duplicates). Without one: the plays keep their raw title.
 */
export async function resolveReview(resolver: Resolver, library: Library, store: LocalStore, key: string, tmdbId: number | null, timeZone: string) {
  const entry = await store.getDoc<ReviewEntry>('match_review', key);
  if (!entry) return null;
  let report = null;
  if (tmdbId != null) {
    await resolver.confirm(entry.items[0]!, tmdbId);
    report = await ingest(library, store, await resolver.resolve(entry.items), timeZone);
  }
  await store.deleteDoc('match_review', key);
  return report;
}
