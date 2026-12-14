import * as z from 'zod';
import { PROVIDERS, endpoint, pageCookie, pageValue } from '../config';
import { SchemaDriftError } from '../errors';
import type { AdapterContext, HistoryPage, Tier1Adapter } from '../runner';
import type { SvodItem } from '../types';

// Shapes from a sanitized capture of www.crunchyroll.com/history (2026-12-13).
const Token = z.object({ access_token: z.string().min(10), account_id: z.string().min(1) });
const Entry = z.object({
  id: z.string(),
  date_played: z.string(),
  fully_watched: z.boolean().optional(),
  playhead: z.number().optional(),
  /** Missing when the title left the catalog; such entries are skipped. */
  panel: z
    .object({
      id: z.string(),
      title: z.string(),
      episode_metadata: z.object({
        series_id: z.string(),
        series_title: z.string(),
        season_number: z.number().int().nullish(),
        /** The number Crunchyroll shows ("E181"); long runners keep counting across its seasons. */
        episode_number: z.number().nullish(),
        /** Position inside Crunchyroll's season (12.5 for a recap). */
        sequence_number: z.number().nullish(),
        duration_ms: z.number().nullish(),
      }),
    })
    .optional(),
});
const History = z.object({ data: z.array(Entry), meta: z.object({ next_page: z.string().nullish() }).optional() });

export const PAGE_SIZE = 100;
const COMPLETE = 0.8;

export function toItem(e: z.infer<typeof Entry> & { panel: NonNullable<z.infer<typeof Entry>['panel']> }, profileHash: string): SvodItem {
  const m = e.panel.episode_metadata;
  const ratio = e.fully_watched ? 1 : m.duration_ms && e.playhead != null ? (e.playhead * 1000) / m.duration_ms : null;
  const pct = ratio == null ? null : Math.min(100, Math.round(ratio * 100));
  const n = m.episode_number;
  // The shown number is a running count in season 1, or when it runs ahead of the in-season position.
  const absolute = n != null && Number.isInteger(n) && (m.season_number === 1 || n !== m.sequence_number) ? n : null;
  return {
    provider: 'crunchyroll',
    providerItemId: e.panel.id,
    profileHash,
    kind: 'episode',
    title: m.series_title,
    seriesTitle: m.series_title,
    seriesId: m.series_id,
    // Crunchyroll merges and splits seasons differently from TMDB: the resolver matches on absolute number + title.
    season: null,
    episode: null,
    absoluteEpisode: absolute,
    episodeTitle: e.panel.title,
    watchedAt: new Date(e.date_played).toISOString(),
    precision: 'exact',
    status: pct == null || pct >= COMPLETE * 100 ? 'completed' : 'in_progress',
    progressPct: pct,
  };
}

/** One ephemeral bearer per run, minted in-origin from the session cookie. Kept in this closure only. */
async function token(ctx: AdapterContext) {
  const client = pageValue(PROVIDERS.crunchyroll!.clientAuth);
  const device = pageCookie('device_id');
  if (!client || !device) throw new SchemaDriftError([{ path: client ? 'cookie device_id' : (PROVIDERS.crunchyroll!.clientAuth ?? 'clientAuth'), message: 'missing' }], null);
  return ctx.fetchJson(endpoint('crunchyroll', 'token'), Token, {
    method: 'POST',
    // The page's own device id; the type names us honestly instead of copying the browser's label.
    body: new URLSearchParams({ device_id: device, device_type: 'StreamSync', grant_type: 'etp_rt_cookie' }).toString(),
    headers: { Authorization: `Basic ${btoa(`${client}:`)}`, 'Content-Type': 'application/x-www-form-urlencoded' },
  });
}

export const crunchyroll: Tier1Adapter = {
  provider: 'crunchyroll',
  tier: 1,
  // shortcut: the page exposes no profile id, only the account id (in its persisted-state key); profiles of one account share a checkpoint until it does.
  profile: () => Object.keys(globalThis.localStorage ?? {}).find((k) => /^PERSISTED_REDUX_STATE_[0-9a-f-]{36}$/.test(k))?.slice(22) ?? null,
  async *history(ctx): AsyncIterable<HistoryPage> {
    const t = await token(ctx);
    const auth = { headers: { Authorization: `Bearer ${t.access_token}` } };
    const url = (cursor: string | null) =>
      `${endpoint('crunchyroll', 'history', { account: t.account_id })}?page_size=${PAGE_SIZE}&locale=en-US${cursor ? `&page=${encodeURIComponent(cursor)}` : ''}`;
    // The checkpoint (stored server-side) keeps only Crunchyroll's opaque page cursor, never the account id.
    let cursor = (ctx.mode === 'backfill' && ctx.checkpoint.backfillCursor) || null;
    for (;;) {
      const r = await ctx.fetchJson(url(cursor), History, auth);
      const next = r.meta?.next_page ? new URL(r.meta.next_page, 'https://x.invalid').searchParams.get('page') : null;
      yield { items: r.data.flatMap((e) => (e.panel ? [toItem({ ...e, panel: e.panel }, ctx.profileHash)] : [])), next };
      if (!next || !r.data.length) return;
      cursor = next;
    }
  },
};
