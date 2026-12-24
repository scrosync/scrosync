import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import type { MediaType } from './schemas';

export const sha256Hex = (s: string): string => bytesToHex(sha256(utf8ToBytes(s)));

/** Building a formatter costs far more than using one. */
const formatters = new Map<string, Intl.DateTimeFormat>();

/** YYYY-MM-DD of an instant in the user's timezone. */
export function localDateBucket(at: Date | string | number, timeZone: string): string {
  let format = formatters.get(timeZone);
  // en-CA formats as YYYY-MM-DD.
  if (!format) formatters.set(timeZone, (format = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })));
  return format.format(new Date(at));
}

/**
 * Deterministic SVOD play id: the same title seen again on the same local day is the same play,
 * a later day is a genuine rewatch.
 */
export function svodEventId(provider: string, providerItemId: string, profileHash: string | null | undefined, watchedAt: string, timeZone: string): string {
  return sha256Hex([provider, providerItemId, profileHash ?? '', localDateBucket(watchedAt, timeZone)].join('|'));
}

/** Live scrobbles/manual marks: one id per (source, item, minute). The 5-minute window dedupes near-duplicates. */
export function scrobbleEventId(source: string, canonicalKey: string, watchedAt: string): string {
  return sha256Hex([source, canonicalKey, Math.floor(Date.parse(watchedAt) / 60_000)].join('|'));
}

export interface Ids {
  mediaType: MediaType | 'show' | null | undefined;
  tmdbId?: number | null;
  imdbId?: string | null;
  tvdbId?: number | null;
  season?: number | null;
  episode?: number | null;
}

/**
 * Stable cross-device key. Episodes are keyed by their SHOW's ids plus S/E. Preference: tmdb > imdb > tvdb; an IMDb id
 * that is not one counts as missing.
 * Must match CanonicalKeys.java on the server.
 *   movie:tmdb:603   show:tmdb:1399   show:tmdb:1399:s1:e3
 */
export function canonicalKey(ids: Ids): string | null {
  const scheme = ids.tmdbId != null ? `tmdb:${ids.tmdbId}` : ids.imdbId && IMDB.test(ids.imdbId) ? `imdb:${ids.imdbId}` : ids.tvdbId != null ? `tvdb:${ids.tvdbId}` : null;
  if (!scheme || (ids.mediaType === 'episode' && (ids.season == null || ids.episode == null))) return null;
  const key = ids.mediaType === 'movie' ? `movie:${scheme}` : ids.mediaType === 'episode' ? `show:${scheme}:s${ids.season}:e${ids.episode}` : `show:${scheme}`;
  return parseCanonicalKey(key) ? key : null;
}

export interface ParsedKey {
  kind: 'movie' | 'show';
  scheme: 'tmdb' | 'imdb' | 'tvdb';
  id: string;
  season?: number;
  episode?: number;
}

const IMDB = /^tt\d{1,12}$/;

/** The server keeps these numbers in INTEGER columns. */
const fits = (n: string | undefined) => n === undefined || (/^\d+$/.test(n) && Number(n) <= 2147483647);

/** Null for a key with an unknown shape or a number the server cannot hold. Must match CanonicalKeys.java. */
export function parseCanonicalKey(key: string): ParsedKey | null {
  const m = /^(movie|show):(tmdb|imdb|tvdb):([^:]+)(?::s(\d+):e(\d+))?$/.exec(key);
  if (!m || !(m[2] === 'imdb' ? IMDB.test(m[3]!) : fits(m[3])) || !fits(m[4]) || !fits(m[5])) return null;
  return {
    kind: m[1] as 'movie' | 'show',
    scheme: m[2] as 'tmdb' | 'imdb' | 'tvdb',
    id: m[3]!,
    ...(m[4] != null ? { season: Number(m[4]), episode: Number(m[5]) } : {}),
  };
}

/** The show-level key of an episode key (show:tmdb:1399:s1:e3 -> show:tmdb:1399). */
export function showKeyOf(key: string): string | null {
  const p = parseCanonicalKey(key);
  return p?.kind === 'show' ? `show:${p.scheme}:${p.id}` : null;
}

export function uuid(): string {
  return globalThis.crypto.randomUUID();
}
