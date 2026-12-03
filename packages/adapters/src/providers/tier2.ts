import * as z from 'zod';
import { PROVIDERS, endpoint, pageValue } from '../config';
import type { Tier2Adapter } from '../runner';
import type { RailItem } from '../types';

/** Provider content types -> rail kinds. Live, sport and clips are filtered later by the provider's excludeKinds. */
export function kindOf(type: string): RailItem['kind'] {
  const t = type.toLowerCase();
  if (t === 'movie' || t === 'film') return 'movie';
  if (t === 'episode') return 'episode';
  if (t.includes('live') || t === 'channel' || t === 'news') return 'live';
  if (t.includes('sport') || t === 'match' || t === 'highlight') return 'sport';
  return 'clip';
}

/** A Continue Watching rail read with one GET; the mapper turns the provider's JSON into rail tiles. */
export function railAdapter<T>(provider: string, schema: z.ZodType<T>, map: (r: T) => RailItem[]): Tier2Adapter {
  return {
    provider,
    tier: 2,
    profile: () => pageValue(PROVIDERS[provider]!.profile),
    rail: async (ctx) => map(await ctx.fetchJson(endpoint(provider, 'rail'), schema)),
  };
}

const pct = (x: number) => Math.max(0, Math.min(100, Math.round(x)));

// verified:false: placeholder shapes until sanitized captures confirm them.
const Hotstar = z.object({
  items: z.array(
    z.object({
      contentId: z.string(),
      contentType: z.string(),
      title: z.string(),
      showId: z.string().nullish(),
      showName: z.string().nullish(),
      seasonNo: z.number().int().nullish(),
      episodeNo: z.number().int().nullish(),
      /** 0..1 */
      watchedRatio: z.number().min(0).max(1),
    }),
  ),
});

export const jiohotstar = railAdapter('jiohotstar', Hotstar, (r) =>
  r.items.map((i) => ({ id: i.contentId, kind: kindOf(i.contentType), title: i.title, seriesId: i.showId, seriesTitle: i.showName, season: i.seasonNo, episode: i.episodeNo, progressPct: pct(i.watchedRatio * 100) })),
);

const Disney = z.object({
  data: z.object({
    continueWatching: z.object({
      items: z.array(
        z.object({
          id: z.string(),
          programType: z.string(),
          title: z.string(),
          seriesId: z.string().nullish(),
          seriesTitle: z.string().nullish(),
          seasonNumber: z.number().int().nullish(),
          episodeNumber: z.number().int().nullish(),
          progress: z.object({ percentageWatched: z.number().min(0).max(100) }),
        }),
      ),
    }),
  }),
});

export const disneyplus = railAdapter('disneyplus', Disney, (r) =>
  r.data.continueWatching.items.map((i) => ({ id: i.id, kind: kindOf(i.programType), title: i.title, seriesId: i.seriesId, seriesTitle: i.seriesTitle, season: i.seasonNumber, episode: i.episodeNumber, progressPct: pct(i.progress.percentageWatched) })),
);

// SonyLIV, ZEE5, Max and Apple TV+: no capture of any of them exists yet, so they share one placeholder rail shape.
// Each gets its own mapper as soon as a sanitized capture shows the real response.
const Generic = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      type: z.string(),
      title: z.string(),
      seriesId: z.string().nullish(),
      seriesTitle: z.string().nullish(),
      season: z.number().int().nullish(),
      episode: z.number().int().nullish(),
      progressPct: z.number().min(0).max(100),
    }),
  ),
});
const generic = (provider: string) =>
  railAdapter(provider, Generic, (r) => r.items.map((i) => ({ id: i.id, kind: kindOf(i.type), title: i.title, seriesId: i.seriesId, seriesTitle: i.seriesTitle, season: i.season, episode: i.episode, progressPct: pct(i.progressPct) })));

export const sonyliv = generic('sonyliv');
export const zee5 = generic('zee5');
export const max = generic('max');
export const appletv = generic('appletv');
