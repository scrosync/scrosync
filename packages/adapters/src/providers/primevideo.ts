import * as z from 'zod';
import { PROVIDERS, endpoint, pageValue } from '../config';
import type { HistoryPage, Tier1Adapter } from '../runner';
import type { SvodItem } from '../types';

// verified:false: placeholder shape until a sanitized capture of the watch-history page confirms it.
const Title = z.object({
  title: z.string(),
  /** Prime Video's catalogue is a GTI tree: episode -> season -> series. */
  type: z.string(),
  parentGti: z.string().nullish(),
  number: z.number().int().nullish(),
  releaseYear: z.number().int().nullish(),
  isRental: z.boolean().optional(),
});
const Page = z.object({
  watchHistory: z.array(z.object({ gti: z.string(), watchedAt: z.number(), progressPct: z.number().min(0).max(100).nullish() })),
  titles: z.record(z.string(), Title),
  nextToken: z.string().nullish(),
});
type Page = z.infer<typeof Page>;

const COMPLETE_PCT = 80;

/** Regional routing: keep the page's own /region/xx prefix, and Amazon storefronts serve Prime Video under /gp/video. */
export function pathPrefix(loc: { hostname: string; pathname: string }): string {
  const region = /^\/region\/[a-z]{2}(?=\/|$)/.exec(loc.pathname)?.[0] ?? '';
  return region + (loc.hostname.startsWith('www.amazon.') ? '/gp/video' : '');
}

/** Flattens one page: walks each episode's GTI parents to its season and series, drops trailers, extras and unplayed rentals. */
export function toItems(page: Page, profileHash: string): SvodItem[] {
  const out: SvodItem[] = [];
  for (const h of page.watchHistory) {
    const t = page.titles[h.gti];
    if (!t || (t.type !== 'movie' && t.type !== 'episode')) continue;
    if (t.isRental && !(h.progressPct && h.progressPct > 0)) continue;
    const season = t.type === 'episode' && t.parentGti ? page.titles[t.parentGti] : undefined;
    const seriesGti = season?.type === 'season' ? season.parentGti : t.parentGti;
    const series = seriesGti ? page.titles[seriesGti] : undefined;
    const pct = h.progressPct ?? null;
    out.push({
      provider: 'primevideo',
      providerItemId: h.gti,
      profileHash,
      kind: t.type === 'movie' ? 'movie' : 'episode',
      title: t.type === 'episode' ? (series?.title ?? t.title) : t.title,
      seriesTitle: t.type === 'episode' ? (series?.title ?? null) : null,
      seriesId: t.type === 'episode' ? (seriesGti ?? null) : null,
      season: season?.type === 'season' ? (season.number ?? null) : null,
      episode: t.type === 'episode' ? (t.number ?? null) : null,
      episodeTitle: t.type === 'episode' ? t.title : null,
      year: (t.type === 'movie' ? t.releaseYear : series?.releaseYear) ?? null,
      // The history page shows dates only.
      watchedAt: new Date(h.watchedAt).toISOString(),
      precision: 'day_only',
      status: pct == null || pct >= COMPLETE_PCT ? 'completed' : 'in_progress',
      progressPct: pct,
    });
  }
  return out;
}

export const primevideo: Tier1Adapter = {
  provider: 'primevideo',
  tier: 1,
  profile: () => pageValue(PROVIDERS.primevideo!.profile),
  async *history(ctx): AsyncIterable<HistoryPage> {
    const prefix = pathPrefix(globalThis.location);
    let token = ctx.mode === 'backfill' ? (ctx.checkpoint.backfillCursor ?? null) : null;
    for (;;) {
      const page = await ctx.fetchJson(`${endpoint('primevideo', 'history', { prefix })}${token ? `?nextToken=${encodeURIComponent(token)}` : ''}`, Page);
      token = page.nextToken ?? null;
      yield { items: toItems(page, ctx.profileHash), next: token };
      if (!token) return;
    }
  },
};
