import * as z from 'zod';
import { PROVIDERS, endpoint, pageCookie, pageValue } from '../config';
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

// Captured 2026-12-13 from www.hotstar.com/in/home (fixture jiohotstar.json): the home page's CWTrayWidget, re-read
// on its own through the widget's refresh URL. The API wants the page's own user token as a header; it is read from
// the page's cookie in-page and goes only back to hotstar.com. Each card carries the last-watched time.
const HotstarCard = z.object({
  cw_card: z.object({
    data: z.object({
      cw_info: z.object({ content_id: z.string(), timestamp: z.string().regex(/^\d+$/), watch_ratio: z.number().min(0).max(1).optional(), parent_content_id: z.string().optional() }),
      meta_info: z.object({ content_type: z.string(), season_number: z.number().int().optional(), episode_number: z.number().int().optional() }),
      footer: z.object({ title: z.string() }),
      alt: z.object({ label: z.string() }),
    }),
  }),
});
const HotstarTray = z.object({ success: z.object({ widget_wrapper: z.object({ widget: z.object({ data: z.object({ items: z.array(HotstarCard) }) }) }) }) });

/** "Show Title, Show, Season 3, Episode 4, 2 minutes left" -> "Show Title". A title with commas is cut at the type word. */
export function hotstarTitle(label: string): string {
  return /^(.*?), (?:Show|Movie), /.exec(label)?.[1] ?? label.split(', ')[0]!;
}

export const jiohotstar: Tier2Adapter = {
  provider: 'jiohotstar',
  tier: 2,
  // The profile picked on the page right now; absent on the profile picker, which pauses the run as signed out.
  // The cookie outlives a profile switch, so the picker page counts as no active profile.
  profile: () => (globalThis.location?.pathname.includes('/onboarding/') ? null : pageCookie('userPID')),
  async rail(ctx) {
    const token = pageCookie('sessionUserUP');
    if (!token) return [];
    const headers = { 'x-hs-platform': 'web', 'x-hs-usertoken': token, 'x-country-code': pageCookie('userCountryCode') ?? 'in' };
    const r = await ctx.fetchJson(endpoint('jiohotstar', 'rail'), HotstarTray, { headers });
    return r.success.widget_wrapper.widget.data.items.map(({ cw_card: { data: d } }) => {
      const kind = kindOf(d.meta_info.content_type);
      return {
        id: d.cw_info.content_id,
        kind,
        // A movie's own title; for an episode "S3 E4" (the card carries no episode name).
        title: d.footer.title,
        seriesId: kind === 'episode' ? (d.cw_info.parent_content_id ?? null) : null,
        seriesTitle: kind === 'episode' ? hotstarTitle(d.alt.label) : null,
        season: d.meta_info.season_number ?? null,
        episode: d.meta_info.episode_number ?? null,
        progressPct: pct((d.cw_info.watch_ratio ?? 0) * 100),
        watchedAt: new Date(Number(d.cw_info.timestamp)).toISOString(),
      };
    });
  },
};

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

// SonyLIV, ZEE5 and Max: no capture of their rail items exists yet, so they share one placeholder rail shape.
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

// Captured 2026-12-13 from tv.apple.com (fixture appletv.json): the "Continue Watching on Apple TV" shelf, read from the
// UTS shelves API with the page's own MusicKit developer and user tokens (read in-page, sent only to tv.apple.com).
// Every tile carries its last-play time and play cursor.
const AppleItem = z.object({
  id: z.string(),
  type: z.string(),
  title: z.string(),
  showId: z.string().optional(),
  showTitle: z.string().optional(),
  seasonNumber: z.number().int().optional(),
  episodeNumber: z.number().int().optional(),
  timestamp: z.number().optional(),
  playable: z.object({ playEvent: z.object({ playCursorInSeconds: z.number(), mediaLengthInSeconds: z.number().positive() }).optional() }).optional(),
});
const AppleShelf = z.object({ data: z.object({ shelf: z.object({ items: z.array(AppleItem) }) }) });

interface MusicKitInstance {
  isAuthorized?: boolean;
  developerToken?: string;
  musicUserToken?: string;
}
const musicKit = () => (globalThis as { MusicKit?: { getInstance?: () => MusicKitInstance | undefined } }).MusicKit?.getInstance?.();

export const appletv: Tier2Adapter = {
  provider: 'appletv',
  tier: 2,
  // tv.apple.com has no profiles: one signed-in Apple ID per browser.
  profile: () => (musicKit()?.isAuthorized ? 'apple-id' : null),
  async rail(ctx) {
    const mk = musicKit();
    if (!mk?.developerToken || !mk.musicUserToken) return [];
    const headers = { authorization: `Bearer ${mk.developerToken}`, 'media-user-token': mk.musicUserToken };
    const r = await ctx.fetchJson(endpoint('appletv', 'rail'), AppleShelf, { headers });
    return r.data.shelf.items.map((i) => {
      const play = i.playable?.playEvent;
      return {
        id: i.id,
        kind: kindOf(i.type),
        title: i.title,
        seriesId: i.showId ?? null,
        seriesTitle: i.showTitle ?? null,
        season: i.seasonNumber ?? null,
        episode: i.episodeNumber ?? null,
        progressPct: play ? pct((play.playCursorInSeconds / play.mediaLengthInSeconds) * 100) : 0,
        watchedAt: i.timestamp != null ? new Date(i.timestamp).toISOString() : null,
      };
    });
  },
};
