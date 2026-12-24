import type { SvodItem } from '@scrosync/adapters';
import { svodEventId, type Library, type LocalStore, type MediaState, type WatchEvent } from '@scrosync/core';
import type { ImportSource } from './importers';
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

/** Sources that are files. Their undated plays only say "watched at some time". */
const FILES = new Set<string | null | undefined>(['trakt', 'letterboxd', 'imdb', 'mydramalist'] satisfies ImportSource[]);

/**
 * The plays worth recording. One the user removed stays removed until it is watched again. Undated plays from files only
 * fill gaps: one is left out when its title has a play or the user removed it, and makes way for a dated one.
 */
export async function wantedPlays(store: LocalStore, events: WatchEvent[]): Promise<WatchEvent[]> {
  const out: WatchEvent[] = [];
  for (const e of events) {
    const stored = await store.get('watch_events', e.clientEventId);
    if (stored?.deleted && Date.parse(e.watchedAt) <= Date.parse(stored.updatedAt)) continue;
    const others = e.canonicalKey && FILES.has(e.provider) ? (await store.eventsFor(e.canonicalKey)).filter((o) => o.clientEventId !== e.clientEventId) : [];
    const undated = others.filter((o) => FILES.has(o.provider) && o.timestampPrecision === 'unknown');
    if (e.timestampPrecision !== 'unknown') {
      await store.write('watch_events', undated.filter((o) => !o.deleted).map((o) => ({ ...o, deleted: true, updatedAt: store.now(o.updatedAt) })));
    } else if (others.some((o) => !o.deleted && o.status === 'completed') || undated.some((o) => o.deleted && o.provider === e.provider)) continue;
    out.push(e);
  }
  return out;
}

/**
 * Writes resolved adapter output into the local store (and so the outbox). Every play becomes a watch event, keyed or
 * not: unresolved ones keep the raw title (spec: "< 0.60 retain raw title without guessing") and reviewable ones also
 * land in match_review until the user picks a candidate.
 */
export async function ingest(library: Library, store: LocalStore, results: Resolution[], timeZone: string, now = store.now()) {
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
  const recorded = await library.recordEvents(await wantedPlays(store, events));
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
 * Tries again to match plays that kept their raw title, e.g. after the user adds a TMDB token. Plays that match for
 * certain are re-keyed in place and leave Match Review; the rest stay as they are. Returns how many matched.
 */
export async function rematch(resolver: Resolver, library: Library, store: LocalStore, timeZone: string): Promise<number> {
  const items = (await store.all('watch_events'))
    .filter((e) => !e.canonicalKey && !e.deleted && e.provider && e.providerItemId && e.profileHash && (e.seriesTitle || e.title))
    .map((e): SvodItem => {
      const episode = e.mediaType === 'episode';
      return {
        provider: e.provider!, providerItemId: e.providerItemId!, profileHash: e.profileHash!, kind: episode ? 'episode' : 'movie',
        title: e.title ?? e.seriesTitle!, episodeTitle: episode ? e.title : null, seriesTitle: e.seriesTitle, season: e.season, episode: e.episode,
        // A play does not keep its show's id: group the show's episodes by name, for this run only (resolve keeps nothing).
        seriesId: episode ? `~${e.seriesTitle ?? e.title}` : null,
        watchedAt: e.watchedAt, precision: e.timestampPrecision, status: e.status === 'in_progress' ? 'in_progress' : 'completed', progressPct: e.progressPct,
      };
    });
  const done = new Set<string>();
  for (let i = 0; i < items.length; i += 50) {
    const chunk = items.slice(i, i + 50);
    const sure = [
      ...(await resolver.resolve(chunk.filter((x) => x.kind !== 'episode'))),
      ...(await resolver.resolve(chunk.filter((x) => x.kind === 'episode'), { keep: false })),
    ].filter((r) => r.decision === 'auto');
    await ingest(library, store, sure, timeZone);
    for (const r of sure) done.add(`${r.item.provider}|${r.item.providerItemId}|${r.item.watchedAt}`);
  }
  for (const { key, data } of await store.allDocs<ReviewEntry>('match_review')) {
    const left = data.items.filter((p) => !done.has(`${p.provider}|${p.providerItemId}|${p.watchedAt}`));
    if (!left.length) await store.deleteDoc('match_review', key);
    else if (left.length < data.items.length) await store.putDoc('match_review', key, { ...data, items: left });
  }
  return done.size;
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
