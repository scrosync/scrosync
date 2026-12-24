import type { SvodItem } from '@scrosync/adapters';
import {
  ROW_SCHEMAS,
  canonicalKey,
  scrobbleEventId,
  type CustomList,
  type Entity,
  type EntityRow,
  type Library,
  type ListItem,
  type LocalStore,
  type MediaState,
  type Precision,
  type WatchEvent,
} from '@scrosync/core';
import { parseCsv } from './csv';
import { wantedPlays, ingest } from './ingest';
import type { Resolver } from './resolver';

export type ImportSource = 'trakt' | 'letterboxd' | 'imdb' | 'mydramalist';

/** One fact from an export file. ids may be partial; titles without ids go through the resolver. */
export interface ImportRow {
  kind: 'play' | 'rating' | 'watchlist';
  mediaType: 'movie' | 'show' | 'episode';
  title: string | null;
  year: number | null;
  tmdbId?: number | null;
  imdbId?: string | null;
  tvdbId?: number | null;
  season?: number | null;
  episode?: number | null;
  at: string;
  precision: Precision;
  /** 1–10 */
  rating?: number;
  /** Stable per-title id for title-only sources (Letterboxd URI). */
  ref?: string;
}

/** ScroSync's own lossless backup format (also served by GET /api/v1/export/json). */
export interface ScroSyncExport {
  format: 'scrosync';
  version: 1;
  exportedAt: string;
  watchEvents: WatchEvent[];
  mediaStates: MediaState[];
  lists: CustomList[];
  listItems: ListItem[];
}

const iso = (s: string | undefined | null): string | null => (s && !Number.isNaN(Date.parse(s)) ? new Date(s).toISOString() : null);
const int = (s: string | undefined): number | null => (s && /^\d+$/.test(s.trim()) ? Number(s) : null);

interface TraktIds { tmdb?: number | null; imdb?: string | null; tvdb?: number | null }
interface TraktMedia { title?: string; year?: number; ids?: TraktIds }
interface TraktEntry {
  type?: string;
  watched_at?: string;
  last_watched_at?: string;
  rated_at?: string;
  listed_at?: string;
  rating?: number;
  movie?: TraktMedia;
  show?: TraktMedia;
  episode?: TraktMedia & { season?: number; number?: number };
  /** watched-shows.json */
  seasons?: { number: number; episodes?: { number: number; last_watched_at?: string }[] }[];
}

/** Trakt JSON exports: history, watched, ratings and watchlist arrays (one file at a time). */
export function parseTrakt(json: unknown): ImportRow[] {
  if (!Array.isArray(json)) throw new Error('not a Trakt export (expected a JSON array)');
  const rows: ImportRow[] = [];
  for (const e of json as TraktEntry[]) {
    const episode = e.episode && e.show && (e.type === 'episode' || e.episode.season != null);
    const media = e.movie ?? e.show;
    if (!media) continue;
    const base = {
      mediaType: episode ? ('episode' as const) : e.movie ? ('movie' as const) : ('show' as const),
      title: media.title ?? null,
      year: media.year ?? null,
      tmdbId: media.ids?.tmdb ?? null,
      imdbId: media.ids?.imdb ?? null,
      tvdbId: media.ids?.tvdb ?? null,
      season: episode ? (e.episode!.season ?? null) : null,
      episode: episode ? (e.episode!.number ?? null) : null,
    };
    const watched = iso(e.watched_at ?? e.last_watched_at);
    if (e.seasons) {
      for (const s of e.seasons) {
        for (const ep of s.episodes ?? []) {
          const at = iso(ep.last_watched_at);
          if (at) rows.push({ ...base, mediaType: 'episode', season: s.number, episode: ep.number, kind: 'play', at, precision: 'exact' });
        }
      }
    } else if (watched) rows.push({ ...base, kind: 'play', at: watched, precision: 'exact' });
    // ScroSync has no season ratings, and a season's rating says little about its show.
    if (e.rating != null && iso(e.rated_at) && e.type !== 'season') rows.push({ ...base, kind: 'rating', at: iso(e.rated_at)!, precision: 'exact', rating: Math.round(e.rating) });
    if (iso(e.listed_at) && !watched && e.rating == null) rows.push({ ...base, kind: 'watchlist', at: iso(e.listed_at)!, precision: 'exact' });
  }
  return rows;
}

/** Letterboxd export CSVs: diary.csv, watched.csv, ratings.csv, watchlist.csv (told apart by file name). Movies only. */
export function parseLetterboxd(fileName: string, text: string): ImportRow[] {
  const name = fileName.toLowerCase();
  const kind = name.includes('watchlist') ? 'watchlist' : name.includes('rating') ? 'rating' : 'play';
  const rows: ImportRow[] = [];
  for (const r of parseCsv(text)) {
    const title = r['Name']?.trim();
    const at = iso(r['Watched Date'] || r['Date']);
    if (!title || !at) continue;
    // Only the diary says when a film was watched; the date in watched.csv is when it was logged.
    const precision: Precision = kind === 'play' && !r['Watched Date'] ? 'unknown' : 'day_only';
    const base = { mediaType: 'movie' as const, title, year: int(r['Year']), ref: r['Letterboxd URI'] || `${title}|${r['Year']}`, at, precision };
    const stars = r['Rating'] ? Number(r['Rating']) : NaN;
    if (kind === 'play') rows.push({ ...base, kind: 'play' });
    if (kind === 'watchlist') rows.push({ ...base, kind: 'watchlist' });
    // Letterboxd rates 0.5–5 stars; ScroSync 1–10.
    if (!Number.isNaN(stars) && stars > 0 && kind !== 'watchlist') rows.push({ ...base, kind: 'rating', rating: Math.max(1, Math.round(stars * 2)) });
  }
  return rows;
}

const IMDB_TYPES: Record<string, 'movie' | 'show'> = { movie: 'movie', tvmovie: 'movie', tvspecial: 'movie', video: 'movie', short: 'movie', tvshort: 'movie', tvseries: 'show', tvminiseries: 'show' };

/** IMDb ratings.csv / watchlist.csv. A rating implies a watch of unknown date, which only fills gaps. */
export function parseImdb(text: string): ImportRow[] {
  const rows: ImportRow[] = [];
  for (const r of parseCsv(text)) {
    const imdbId = /^tt\d+$/.test(r['Const'] ?? '') ? r['Const']! : null;
    const mediaType = IMDB_TYPES[(r['Title Type'] ?? '').replace(/\s/g, '').toLowerCase()];
    if (!imdbId || !mediaType) continue;
    const base = { mediaType, title: r['Title'] ?? null, year: int(r['Year']), imdbId };
    const rating = int(r['Your Rating']);
    const rated = iso(r['Date Rated']);
    if (rating != null && rated) {
      rows.push({ ...base, kind: 'rating', at: rated, precision: 'exact', rating });
      if (mediaType === 'movie') rows.push({ ...base, kind: 'play', at: rated, precision: 'unknown' });
    } else if (iso(r['Created'])) rows.push({ ...base, kind: 'watchlist', at: iso(r['Created'])!, precision: 'exact' });
  }
  return rows;
}

/**
 * MyDramaList CSV exported by exportMDL (or the site's own list export). Columns:
 * Title, Status, Episodes watched, Total episodes, Country of Origin, Show type, Rating, Started on, Ended on, Re-watched.
 * Live sync needs an approved MDL API key (requests are generally declined); this file import needs no key.
 * Dramas are imported episode-by-episode (season 1) so ScroSync keeps episode-level progress; title-only rows use the
 * normal resolver and land in Match Review when unsure.
 */
export function parseMyDramaList(text: string): ImportRow[] {
  const rows: ImportRow[] = [];
  const now = new Date().toISOString();
  for (const r of parseCsv(text)) {
    const title = (r['Title'] ?? '').trim();
    const status = (r['Status'] ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (!title || !status) continue;
    const episodesWatched = int(r['Episodes watched']) ?? 0;
    const totalEpisodes = int(r['Total episodes']) ?? 0;
    const showType = (r['Show type'] ?? '').trim().toLowerCase();
    const isMovie = showType.includes('movie') || (totalEpisodes === 1 && episodesWatched <= 1);
    const finished = iso(r['Ended on'] || undefined);
    const started = iso(r['Started on'] || undefined);
    const at = finished ?? started ?? now;
    const precision: Precision = finished || started ? 'day_only' : 'unknown';
    const ratingRaw = r['Rating'] ? Number(r['Rating']) : NaN;
    const rating = !Number.isNaN(ratingRaw) && ratingRaw > 0 ? Math.min(10, Math.max(1, Math.round(ratingRaw))) : null;
    const base = { title, year: null, at, precision, ref: `mdl|${title}` };
    const effectiveEpisodes = status === 'completed' ? Math.max(episodesWatched, totalEpisodes || 1) : episodesWatched;

    if (status === 'plan_to_watch') {
      rows.push({ ...base, kind: 'watchlist', mediaType: isMovie ? 'movie' : 'show' });
    } else if (status === 'not_interested') {
      continue;
    } else if (effectiveEpisodes > 0) {
      if (isMovie && effectiveEpisodes <= 1) {
        rows.push({ ...base, kind: 'play', mediaType: 'movie' });
      } else {
        // Single-season dramas are the common case; sequential episodes map to S1E1..S1EN.
        for (let episode = 1; episode <= Math.min(effectiveEpisodes, 500); episode++) {
          rows.push({ ...base, kind: 'play', mediaType: 'episode', season: 1, episode, ref: `mdl|${title}|s1e${episode}` });
        }
      }
    } else if (status === 'watching' || status === 'hold' || status === 'dropped') {
      rows.push({ ...base, kind: 'watchlist', mediaType: isMovie ? 'movie' : 'show' });
    }
    if (rating != null) {
      rows.push({ ...base, kind: 'rating', mediaType: isMovie ? 'movie' : 'show', rating });
    }
  }
  return rows;
}

/** Keeps the backup rows that can be stored and synced, and counts the others. */
function parseBackup(json: ScroSyncExport): { backup: ScroSyncExport; skipped: number } {
  let skipped = 0;
  const valid = <E extends Entity>(entity: E, rows: unknown): EntityRow[E][] =>
    (Array.isArray(rows) ? rows : []).flatMap((row) => {
      const r = ROW_SCHEMAS[entity].safeParse(row);
      if (!r.success) skipped++;
      return r.success ? [r.data as EntityRow[E]] : [];
    });
  const backup = {
    ...json,
    watchEvents: valid('watch_events', json.watchEvents),
    mediaStates: valid('canonical_media_state', json.mediaStates),
    lists: valid('custom_lists', json.lists),
    listItems: valid('list_items', json.listItems),
  };
  return { backup, skipped };
}

/** Picks the parser from the file name and content. */
export function parseImportFile(
  fileName: string,
  text: string,
): { source: ImportSource; rows: ImportRow[] } | { source: 'scrosync'; backup: ScroSyncExport; skipped: number } {
  if (fileName.toLowerCase().endsWith('.json')) {
    const json = JSON.parse(text);
    if (json?.format === 'scrosync') return { source: 'scrosync', ...parseBackup(json) };
    return { source: 'trakt', rows: parseTrakt(json) };
  }
  const head = text.slice(0, 500);
  if (head.includes('Const') && head.includes('Title Type')) return { source: 'imdb', rows: parseImdb(text) };
  if (head.includes('Episodes watched') && head.includes('Show type')) return { source: 'mydramalist', rows: parseMyDramaList(text) };
  if (head.includes('Letterboxd URI') || head.includes('Name,Year')) return { source: 'letterboxd', rows: parseLetterboxd(fileName, text) };
  throw new Error('unrecognised file: expected a Trakt/ScroSync .json, or a Letterboxd/IMDb/MyDramaList .csv');
}

export interface ImportReport {
  plays: number;
  ratings: number;
  watchlist: number;
  review: number;
  unmatched: number;
}

/**
 * Writes parsed rows through the normal local paths (outbox -> server), so imports work offline and in Strict E2EE.
 * IMDb ids are mapped to TMDB when a lookup is available; title-only rows (Letterboxd) go through the resolver and
 * land in Match Review when unsure. Re-importing a file is idempotent.
 */
export async function applyImport(
  library: Library,
  store: LocalStore,
  source: ImportSource,
  rows: ImportRow[],
  opts: { resolver: Resolver; findImdb?: (imdbId: string, type: 'movie' | 'tv') => Promise<number | null>; timeZone: string },
): Promise<ImportReport> {
  const report: ImportReport = { plays: 0, ratings: 0, watchlist: 0, review: 0, unmatched: 0 };
  const now = store.now();
  const tmdbOf = new Map<string, number | null>();
  // A rating is stamped when it is imported, so the date its file gave is kept here to compare the next file with.
  const ratedAt: Record<string, { stamp: string; at: string }> = JSON.parse((await store.getMeta('importedRatings')) ?? '{}');
  const rate = async (key: string, row: ImportRow) => {
    const at = row.precision === 'unknown' ? '' : row.at;
    const cur = await store.get('canonical_media_state', key);
    if (cur?.userRating != null && (ratedAt[key]?.stamp === cur.updatedAt ? ratedAt[key].at : cur.updatedAt) > at) return; // the newer rating stays
    await library.update(key, { userRating: Math.min(10, Math.max(1, row.rating!)) });
    ratedAt[key] = { stamp: (await store.get('canonical_media_state', key))!.updatedAt, at };
    report.ratings++;
  };
  const keyed: { row: ImportRow; key: string }[] = [];
  const titleOnly: ImportRow[] = [];
  for (const row of rows) {
    let tmdbId = row.tmdbId ?? null;
    if (tmdbId == null && row.imdbId && opts.findImdb && row.mediaType !== 'episode') {
      const type = row.mediaType === 'movie' ? 'movie' : 'tv';
      const id = `${type}|${row.imdbId}`;
      if (!tmdbOf.has(id)) tmdbOf.set(id, await opts.findImdb(row.imdbId, type));
      tmdbId = tmdbOf.get(id)!;
    }
    const key = canonicalKey({ mediaType: row.mediaType, tmdbId, imdbId: row.imdbId, tvdbId: row.tvdbId, season: row.season, episode: row.episode });
    if (key) keyed.push({ row: { ...row, tmdbId }, key });
    else if (row.title) titleOnly.push(row);
    else report.unmatched++;
  }

  const events: WatchEvent[] = keyed
    .filter(({ row }) => row.kind === 'play')
    .map(({ row, key }) => ({
      clientEventId: scrobbleEventId(source, key, row.at),
      canonicalKey: key,
      provider: source,
      mediaType: row.mediaType === 'show' ? 'series' : row.mediaType,
      title: row.title,
      season: row.season ?? null,
      episode: row.episode ?? null,
      tmdbId: row.tmdbId ?? null,
      imdbId: row.imdbId ?? null,
      tvdbId: row.tvdbId ?? null,
      watchedAt: row.at,
      timestampPrecision: row.precision,
      progressPct: 100,
      status: 'completed',
      deleted: false,
      updatedAt: now,
    }));
  report.plays += await library.recordEvents(await wantedPlays(store, events));
  for (const { row, key } of keyed) {
    if (row.kind === 'rating' && row.rating != null) await rate(key, row);
    else if (row.kind === 'watchlist' && !(await store.get('canonical_media_state', key))) {
      await store.write('canonical_media_state', [{ canonicalKey: key, mediaType: row.mediaType === 'show' ? 'series' : 'movie', tmdbId: row.tmdbId ?? null, imdbId: row.imdbId ?? null, status: 'plan_to_watch', playCount: 0, hiddenFromProgress: false, deleted: false, title: row.title, updatedAt: now }]);
      report.watchlist++;
    }
  }

  if (titleOnly.length) {
    const asItem = (r: ImportRow): SvodItem => ({
      provider: source,
      providerItemId: r.ref ?? `${r.title}|${r.year ?? ''}|s${r.season ?? 0}e${r.episode ?? 0}`,
      profileHash: 'import',
      kind: r.mediaType === 'movie' ? 'movie' : 'episode',
      title: r.title!,
      seriesId: r.mediaType === 'movie' ? null : `${r.title}|${r.year ?? ''}`,
      seriesTitle: r.mediaType === 'movie' ? null : r.title,
      season: r.season ?? null,
      episode: r.episode ?? null,
      year: r.year,
      watchedAt: r.at,
      precision: r.precision,
      status: r.kind === 'watchlist' ? 'watchlist' : 'completed',
    });
    const playable = titleOnly.filter((r) => r.kind !== 'rating');
    const ratings = titleOnly.filter((r) => r.kind === 'rating');
    // A show's rating has no episode to find, so it is looked up like a watchlist entry: by title alone.
    const resolved = await opts.resolver.resolve([...playable.map(asItem), ...ratings.map((r) => asItem(r.mediaType === 'show' ? { ...r, kind: 'watchlist' } : r))]);
    const r = await ingest(library, store, resolved.slice(0, playable.length), opts.timeZone);
    report.plays += r.recorded;
    report.watchlist += r.watchlisted;
    report.review += r.review;
    report.unmatched += r.unmatched;
    for (const [i, row] of ratings.entries()) {
      const key = resolved[playable.length + i]!.canonicalKey;
      if (key) await rate(key, row);
      else report.unmatched++;
    }
  }
  await store.setMeta('importedRatings', JSON.stringify(ratedAt));
  return report;
}

/** Lossless local backup. */
export async function exportScroSync(store: LocalStore): Promise<ScroSyncExport> {
  return {
    format: 'scrosync',
    version: 1,
    exportedAt: new Date().toISOString(),
    watchEvents: await store.all('watch_events'),
    mediaStates: await store.all('canonical_media_state'),
    lists: await store.all('custom_lists'),
    listItems: await store.all('list_items'),
  };
}

/** Restores a backup by merging it like a pull would (lattice/LWW), then queues anything newer than the server's copy. */
export async function importScroSync(store: LocalStore, backup: ScroSyncExport): Promise<number> {
  if (backup.format !== 'scrosync' || backup.version !== 1) throw new Error('not a ScroSync v1 backup');
  const batch = { watch_events: backup.watchEvents, canonical_media_state: backup.mediaStates, custom_lists: backup.lists, list_items: backup.listItems };
  const before = await store.outboxSize();
  await store.write('watch_events', batch.watch_events.map((e) => ({ ...e, syncRev: null })));
  await store.write('canonical_media_state', batch.canonical_media_state.map((s) => ({ ...s, syncRev: null })));
  await store.write('custom_lists', batch.custom_lists.map((l) => ({ ...l, syncRev: null })));
  await store.write('list_items', batch.list_items.map((i) => ({ ...i, syncRev: null })));
  return (await store.outboxSize()) - before;
}
