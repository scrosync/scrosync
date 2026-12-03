import * as z from 'zod';
import { shape } from '../drift';
import { endpoint } from '../config';
import { SchemaDriftError } from '../errors';
import type { AdapterContext, HistoryPage, Tier1Adapter } from '../runner';
import type { SvodItem } from '../types';

// verified:false: field names follow Netflix's public viewing-activity JSON as documented by its own CSV export
// and community tools; confirm against the one-shot capture before trusting it. Unknown fields are ignored.
const Viewed = z.object({
  movieID: z.number(),
  title: z.string(),
  series: z.number().optional(),
  seriesTitle: z.string().optional(),
  seasonDescriptor: z.string().optional(),
  episodeTitle: z.string().optional(),
  /** Epoch ms; Netflix only resolves the day, so precision is day_only. */
  date: z.number(),
  bookmark: z.number().optional(),
  duration: z.number().optional(),
});
type Viewed = z.infer<typeof Viewed>;
const ViewingActivity = z.object({ viewedItems: z.array(Viewed) });
// Placeholder shape for My List until the capture shows the real one.
const MyList = z.object({ items: z.array(z.object({ id: z.number(), title: z.string(), type: z.enum(['movie', 'show']) })) });

export const PAGE_SIZE = 20;
const COMPLETE_RATIO = 0.8;

interface Models {
  userInfo?: { data?: { guid?: string } };
  serverDefs?: { data?: { BUILD_IDENTIFIER?: string } };
}
const models = (): Models | undefined => (globalThis as { netflix?: { reactContext?: { models?: Models } } }).netflix?.reactContext?.models;

function buildId(): string {
  const id = models()?.serverDefs?.data?.BUILD_IDENTIFIER;
  if (!id) throw new SchemaDriftError([{ path: 'netflix.reactContext.models.serverDefs.data.BUILD_IDENTIFIER', message: 'missing' }], shape(models() ?? null));
  return id;
}

/** "Season 2" -> 2. "Limited Series", "Part 1" and "Volume 3" are not season numbers. */
export function seasonNumber(descriptor: string | undefined): number | null {
  if (!descriptor || /part|vol/i.test(descriptor)) return null;
  const m = /\d+/.exec(descriptor);
  return m ? Number(m[0]) : null;
}

export function toItem(v: Viewed, profileHash: string): SvodItem {
  const isEpisode = v.series != null;
  const pct = v.duration ? Math.min(100, Math.round((100 * (v.bookmark ?? 0)) / v.duration)) : null;
  return {
    provider: 'netflix',
    providerItemId: String(v.movieID),
    profileHash,
    kind: isEpisode ? 'episode' : 'movie',
    title: isEpisode ? (v.seriesTitle ?? v.title) : v.title,
    seriesTitle: isEpisode ? (v.seriesTitle ?? null) : null,
    seriesId: isEpisode ? String(v.series) : null,
    season: isEpisode ? seasonNumber(v.seasonDescriptor) : null,
    // Viewing activity carries no episode number: the resolver matches episodeTitle within the season.
    episode: null,
    episodeTitle: isEpisode ? (v.episodeTitle ?? null) : null,
    watchedAt: new Date(v.date).toISOString(),
    precision: 'day_only',
    status: pct == null || pct >= COMPLETE_RATIO * 100 ? 'completed' : 'in_progress',
    progressPct: pct,
  };
}

export const netflix: Tier1Adapter = {
  provider: 'netflix',
  tier: 1,
  // The profile the page is signed into right now. Never switches or enumerates profiles.
  profile: () => models()?.userInfo?.data?.guid ?? null,
  async *history(ctx: AdapterContext): AsyncIterable<HistoryPage> {
    const build = buildId();
    const start = ctx.mode === 'backfill' ? Number(ctx.checkpoint.backfillCursor ?? 0) : 0;
    for (let pg = start; ; pg++) {
      const r = await ctx.fetchJson(`${endpoint('netflix', 'viewingActivity', { build })}?pg=${pg}&pgSize=${PAGE_SIZE}`, ViewingActivity);
      const last = r.viewedItems.length < PAGE_SIZE;
      yield { items: r.viewedItems.map((v) => toItem(v, ctx.profileHash)), next: last ? null : String(pg + 1) };
      if (last) return;
    }
  },
  async watchlist(ctx) {
    const r = await ctx.fetchJson(endpoint('netflix', 'myList', { build: buildId() }), MyList);
    const at = ctx.now.toISOString();
    return r.items.map((i): SvodItem => ({
      provider: 'netflix',
      // Shows on My List are the series id; episodes never appear there.
      providerItemId: String(i.id),
      profileHash: ctx.profileHash,
      kind: i.type === 'movie' ? 'movie' : 'episode',
      title: i.title,
      seriesTitle: i.type === 'show' ? i.title : null,
      seriesId: i.type === 'show' ? String(i.id) : null,
      watchedAt: at,
      precision: 'unknown',
      status: 'watchlist',
    }));
  },
};
