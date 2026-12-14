import * as z from 'zod';
import { validate } from '../drift';
import { endpoint } from '../config';
import type { HistoryPage, Tier1Adapter } from '../runner';
import type { SvodItem } from '../types';

// Captured 2026-12-13 from www.primevideo.com/settings/watch-history (fixture primevideo.json). The first page is
// server-rendered into script#dv-web-page-hydration-data; older pages come from GET /api/getWatchHistorySettingsPage
// with the page's nextToken. Each entry is a season (its watched episodes as children) or a movie, with an epoch-ms
// time per play. No progress is shown: the page lists what was played.
const Leaf = z.object({ gti: z.string(), time: z.number(), title: z.object({ text: z.string() }), titleType: z.string() });
const Entry = Leaf.extend({ children: z.array(Leaf).optional() });
type Entry = z.infer<typeof Entry>;
const History = z.object({ titles: z.array(z.object({ titles: z.array(Entry) })), nextToken: z.string().nullish() });
const Widgets = z.object({ widgets: z.array(z.object({ widgetType: z.string(), content: z.unknown() })) });
const HistoryWidget = z.object({ content: z.object({ content: History }) });

/** The watch-history widget of a page (hydration body or API answer); its absence is drift, not an empty history. */
function historyOf(page: z.infer<typeof Widgets>) {
  return validate(HistoryWidget, page.widgets.find((w) => w.widgetType === 'watch-history')).content.content;
}

/** Regional routing: keep the page's own /region/xx prefix, and Amazon storefronts serve Prime Video under /gp/video. */
export function pathPrefix(loc: { hostname: string; pathname: string }): string {
  const region = /^\/region\/[a-z]{2}(?=\/|$)/.exec(loc.pathname)?.[0] ?? '';
  return region + (loc.hostname.startsWith('www.amazon.') ? '/gp/video' : '');
}

const scriptJson = (id: string): unknown => {
  const text = (globalThis as { document?: { getElementById(id: string): { textContent: string | null } | null } }).document?.getElementById(id)?.textContent;
  return text ? JSON.parse(text) : null;
};

const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];

/**
 * Prime season labels -> [show, season, year]. Seen live: "Show - Season 2", "Show – Season 2", "Show Season 2",
 * "SHOW (TV) - SEASON 01", "Show, S1", "Show: The Complete First Season", "SHOW, THE (2021) - Season 3".
 */
export function seasonOf(text: string): [string, number | null, number | null] {
  const m = /^(.*?)[\s,:–—-]+(?:Season\s*|S)0*(\d+)$/i.exec(text) ?? /^(.*?)[\s,:–—-]+(?:The\s+)?(?:Complete\s+)?(\w+)\s+Season$/i.exec(text);
  const n = m ? (/^\d+$/.test(m[2]!) ? Number(m[2]) : ORDINALS.indexOf(m[2]!.toLowerCase()) + 1 || null) : null;
  let show = m && n ? m[1]! : text;
  const year = /\s*\((\d{4})\)$/.exec(show);
  show = show.replace(/\s*\((?:TV|\d{4})\)$/i, '').replace(/^(.*), (The|A|An)$/i, '$2 $1');
  return [show, m && n ? n : null, year ? Number(year[1]) : null];
}

/** "Episode 3: Title" -> [3, "Title"]. */
export function episodeOf(text: string): [number | null, string] {
  const m = /^Episode (\d+)(?::\s*(.*))?$/.exec(text);
  return m ? [Number(m[1]), m[2] || text] : [null, text];
}

export function toItems(entries: Entry[], profileHash: string): SvodItem[] {
  const out: SvodItem[] = [];
  const base = { provider: 'primevideo', profileHash, precision: 'exact' as const, status: 'completed' as const, progressPct: null };
  for (const e of entries) {
    if (e.titleType === 'movie') {
      out.push({ ...base, providerItemId: e.gti, kind: 'movie', title: e.title.text, watchedAt: new Date(e.time).toISOString() });
    } else if (e.titleType === 'season') {
      const [show, season, year] = seasonOf(e.title.text);
      for (const ep of e.children ?? []) {
        if (ep.titleType !== 'episode') continue;
        const [episode, name] = episodeOf(ep.title.text);
        out.push({ ...base, providerItemId: ep.gti, kind: 'episode', title: show, seriesTitle: show, seriesId: e.gti, year, season, episode, episodeTitle: name, watchedAt: new Date(ep.time).toISOString() });
      }
    }
    // Live events and anything else are not titles to track.
  }
  return out;
}

export const primevideo: Tier1Adapter = {
  provider: 'primevideo',
  tier: 1,
  profile: () => {
    const store = scriptJson('dv-web-global-store-data') as { Profile?: { currentProfileID?: unknown } } | null;
    return typeof store?.Profile?.currentProfileID === 'string' ? store.Profile.currentProfileID : null;
  },
  async *history(ctx): AsyncIterable<HistoryPage> {
    let token = ctx.mode === 'backfill' ? (ctx.checkpoint.backfillCursor ?? null) : null;
    if (!token) {
      // Page one is already in the document: zero requests.
      const page = historyOf(validate(Widgets, (scriptJson('dv-web-page-hydration-data') as { init?: { preparations?: { body?: unknown } } } | null)?.init?.preparations?.body));
      token = page.nextToken ?? null;
      yield { items: toItems(page.titles.flatMap((d) => d.titles), ctx.profileHash), next: token };
    }
    while (token) {
      const url = `${endpoint('primevideo', 'history', { prefix: pathPrefix(globalThis.location) })}?widgetArgs=${encodeURIComponent(JSON.stringify({ nextToken: token }))}`;
      const page = historyOf(await ctx.fetchJson(url, Widgets, { headers: { 'x-requested-with': 'XMLHttpRequest' } }));
      token = page.nextToken ?? null;
      yield { items: toItems(page.titles.flatMap((d) => d.titles), ctx.profileHash), next: token };
    }
  },
};
