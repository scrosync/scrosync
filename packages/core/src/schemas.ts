import { z } from 'zod';

/** Wire + local shapes. Mirrors the server DTOs in apps/server/.../sync/SyncService.java. */

export const MediaType = z.enum(['movie', 'series', 'season', 'episode']);
export type MediaType = z.infer<typeof MediaType>;
export const EventStatus = z.enum(['in_progress', 'completed']);
export const StateStatus = z.enum(['plan_to_watch', 'in_progress', 'completed', 'dropped']);
export type StateStatus = z.infer<typeof StateStatus>;
export const Precision = z.enum(['exact', 'day_only', 'unknown']);
export type Precision = z.infer<typeof Precision>;

/** ISO-8601 instant. */
const instant = z.string().refine((s) => !Number.isNaN(Date.parse(s)), 'not an ISO timestamp');
/** Byte fields travel as base64 (Jackson's byte[] encoding). */
const bytes = z.string().refine((s) => s.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(s), 'not base64').nullish();
/** The server's INTEGER columns. */
const int = z.int32();
const isJson = (s: string) => {
  try {
    JSON.parse(s);
    return true;
  } catch {
    return false;
  }
};

export const WatchEventSchema = z.object({
  clientEventId: z.string().min(1).max(64),
  canonicalKey: z.string().max(128).nullish(),
  provider: z.string().max(32).nullish(),
  providerItemId: z.string().max(256).nullish(),
  profileHash: z.string().max(64).nullish(),
  mediaType: MediaType.nullish(),
  title: z.string().nullish(),
  seriesTitle: z.string().nullish(),
  season: int.nullish(),
  episode: int.nullish(),
  watchedAt: instant,
  timestampPrecision: Precision.default('exact'),
  progressPct: z.number().min(0).max(100).nullish(),
  status: EventStatus.nullish(),
  tmdbId: int.nullish(),
  imdbId: z.string().max(16).nullish(),
  tvdbId: int.nullish(),
  encryptedPayload: bytes,
  deleted: z.boolean().default(false),
  updatedAt: instant,
  syncRev: z.number().nullish(),
});
export type WatchEvent = z.infer<typeof WatchEventSchema>;

export const MediaStateSchema = z.object({
  canonicalKey: z.string().min(1).max(128),
  mediaType: MediaType.nullish(),
  tmdbId: int.nullish(),
  imdbId: z.string().max(16).nullish(),
  tvdbId: int.nullish(),
  season: int.nullish(),
  episode: int.nullish(),
  status: StateStatus.nullish(),
  playCount: int.min(0).default(0),
  maxProgressPct: z.number().min(0).max(100).nullish(),
  firstWatchedAt: instant.nullish(),
  lastWatchedAt: instant.nullish(),
  userRating: int.min(1).max(10).nullish(),
  hiddenFromProgress: z.boolean().default(false),
  manualOverrideAt: instant.nullish(),
  encryptedNotes: bytes,
  encryptedPayload: bytes,
  deleted: z.boolean().default(false),
  updatedAt: instant,
  syncRev: z.number().nullish(),
  /** Local-only plaintext; encrypted into encryptedNotes on push and never sent in clear. */
  notes: z.string().nullish(),
  /** Local-only display title (from the resolver or metadata). Travels only inside encryptedPayload. */
  title: z.string().nullish(),
});
export type MediaState = z.infer<typeof MediaStateSchema>;

export const MAX_LIST_NAME = 200;
export const CustomListSchema = z.object({
  id: z.string().uuid(),
  slug: z.string().max(100).nullish(),
  name: z.string().max(MAX_LIST_NAME).nullish(),
  description: z.string().nullish(),
  isSmart: z.boolean().default(false),
  /** JSON-encoded SmartFilter. */
  smartFilterJson: z.string().refine(isJson, 'not JSON').nullish(),
  exposeInStremio: z.boolean().default(false),
  deleted: z.boolean().default(false),
  updatedAt: instant,
  syncRev: z.number().nullish(),
});
export type CustomList = z.infer<typeof CustomListSchema>;

export const ListItemSchema = z.object({
  listId: z.string().uuid(),
  canonicalKey: z.string().min(1).max(128),
  rankOrder: int.nullish(),
  addedAt: instant.nullish(),
  deleted: z.boolean().default(false),
  updatedAt: instant,
  syncRev: z.number().nullish(),
});
export type ListItem = z.infer<typeof ListItemSchema>;

/** What a row must satisfy before it is sent or restored: one bad row makes the server refuse the whole push. */
export const ROW_SCHEMAS = {
  watch_events: WatchEventSchema,
  canonical_media_state: MediaStateSchema,
  custom_lists: CustomListSchema,
  list_items: ListItemSchema,
};

export const MappingSchema = z.object({
  provider: z.string().max(32),
  providerItemId: z.string().max(256),
  tmdbId: z.number().int().nullish(),
  imdbId: z.string().regex(/^tt\d{1,12}$/).nullish(),
  tvdbId: z.number().int().nullish(),
  mediaType: z.enum(['movie', 'series', 'episode']).nullish(),
});
export type Mapping = z.infer<typeof MappingSchema>;

export const LeaseReleaseSchema = z.object({
  provider: z.string().max(32),
  status: z.enum(['IDLE', 'COOLDOWN', 'NEEDS_REAUTH', 'SCHEMA_DRIFT_PAUSED']),
  cooldownUntil: instant.nullish(),
  checkpointJson: z.string().nullish(),
});
export type LeaseRelease = z.infer<typeof LeaseReleaseSchema>;

export interface PushRequest {
  deviceId: string;
  watchEvents?: WatchEvent[];
  mediaStates?: MediaState[];
  lists?: CustomList[];
  listItems?: ListItem[];
  mappings?: Mapping[];
  releaseLease?: LeaseRelease;
}

export const PullResponseSchema = z.object({
  fromRev: z.number(),
  toRev: z.number(),
  currentRev: z.number(),
  hasMore: z.boolean(),
  watchEvents: z.array(WatchEventSchema),
  mediaStates: z.array(MediaStateSchema),
  lists: z.array(CustomListSchema),
  listItems: z.array(ListItemSchema),
});
export type PullResponse = z.infer<typeof PullResponseSchema>;

export const LeaseResultSchema = z.object({
  result: z.enum(['GRANTED', 'SKIP_COOLDOWN', 'NEEDS_REAUTH', 'SCHEMA_DRIFT_PAUSED']),
  leaseExpiresAt: z.string().nullish(),
  retryAt: z.string().nullish(),
  checkpointJson: z.string().nullish(),
});
export type LeaseResult = z.infer<typeof LeaseResultSchema>;

/** Metadata cached on device (fetched from TMDB or the keyless Wikidata/TVmaze/Wikipedia fallback). */
export const EpisodeMetaSchema = z.object({
  season: z.number().int(),
  episode: z.number().int(),
  airDate: z.string().nullish(),
  name: z.string().nullish(),
  runtime: z.number().nullish(),
  stillPath: z.string().nullish(),
  overview: z.string().nullish(),
});
export type EpisodeMeta = z.infer<typeof EpisodeMetaSchema>;

export const MetadataSchema = z.object({
  tmdbId: z.number().int(),
  mediaType: z.enum(['movie', 'tv']),
  imdbId: z.string().nullish(),
  tvdbId: z.number().nullish(),
  title: z.string().nullish(),
  posterPath: z.string().nullish(),
  runtimeMins: z.number().nullish(),
  releaseDate: z.string().nullish(),
  genres: z.array(z.string()).default([]),
  episodes: z.array(EpisodeMetaSchema).default([]),
  nextEpisode: EpisodeMetaSchema.nullish(),
  refreshedAt: z.string().nullish(),
});
export type Metadata = z.infer<typeof MetadataSchema>;

export type Entity = 'watch_events' | 'canonical_media_state' | 'custom_lists' | 'list_items';
export interface EntityRow {
  watch_events: WatchEvent;
  canonical_media_state: MediaState;
  custom_lists: CustomList;
  list_items: ListItem;
}
