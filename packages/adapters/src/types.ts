import * as z from 'zod';

/** One watched (or in-progress) title as the provider reports it, before TMDB resolution. */
export const SvodItemSchema = z.object({
  provider: z.string(),
  providerItemId: z.string().min(1),
  profileHash: z.string().min(1),
  kind: z.enum(['movie', 'episode']),
  title: z.string(),
  seriesTitle: z.string().nullish(),
  seriesId: z.string().nullish(),
  season: z.number().int().nullish(),
  episode: z.number().int().nullish(),
  /** Crunchyroll: matching uses series + absolute number + episode title, not merged season numbers. */
  absoluteEpisode: z.number().int().nullish(),
  episodeTitle: z.string().nullish(),
  year: z.number().int().nullish(),
  watchedAt: z.string(),
  precision: z.enum(['exact', 'day_only', 'unknown']),
  /** watchlist: on the provider's My List / Watchlist, not watched. */
  status: z.enum(['completed', 'in_progress', 'watchlist']),
  progressPct: z.number().min(0).max(100).nullish(),
  /** Tier 2: high = seen at >= 85 %, inferred = deduced from the rail changing. */
  confidence: z.enum(['high', 'inferred']).nullish(),
});
export type SvodItem = z.infer<typeof SvodItemSchema>;

export const RailKind = z.enum(['movie', 'episode', 'live', 'sport', 'clip']);

/** One tile of a Continue Watching rail. id is the current video; seriesId groups episodes of one show. */
export const RailItemSchema = z.object({
  id: z.string().min(1),
  kind: RailKind,
  title: z.string(),
  seriesId: z.string().nullish(),
  seriesTitle: z.string().nullish(),
  season: z.number().int().nullish(),
  episode: z.number().int().nullish(),
  progressPct: z.number().min(0).max(100),
  /** The provider's own last-watched time (ISO), when the rail carries one. */
  watchedAt: z.string().nullish(),
});
export type RailItem = z.infer<typeof RailItemSchema>;

export interface RailSnapshot {
  /** Whose rail this is; another profile's snapshot says nothing about this one. */
  profileHash: string;
  takenAt: string;
  items: RailItem[];
}

/** Stored as provider_leases.checkpoint_json. */
export const CheckpointSchema = z.object({
  profileHash: z.string().nullish(),
  lastWatchedAt: z.string().nullish(),
  /** Backfill resumes here next session (adapter-defined, e.g. a page number); null once history is exhausted. */
  backfillCursor: z.string().nullish(),
  backfillDone: z.boolean().default(false),
  /** Set while a backfill fills a gap: plays older than this are already read. Unset reads to the end of history. */
  backfillUntil: z.string().nullish(),
  strikes: z.number().int().min(0).default(0),
});
export type Checkpoint = z.infer<typeof CheckpointSchema>;
