import * as z from 'zod';
import { PROVIDERS, endpoint, pageValue } from '../config';
import { SchemaDriftError } from '../errors';
import type { AdapterContext, HistoryPage, Tier1Adapter } from '../runner';
import type { SvodItem } from '../types';

// verified:false: placeholder shapes until a sanitized capture confirms them.
const Token = z.object({ access_token: z.string().min(10), account_id: z.string().min(1) });
const Entry = z.object({
  id: z.string(),
  date_played: z.string(),
  fully_watched: z.boolean().optional(),
  playhead: z.number().optional(),
  panel: z.object({
    id: z.string(),
    title: z.string(),
    episode_metadata: z.object({
      series_id: z.string(),
      series_title: z.string(),
      season_number: z.number().int().nullish(),
      episode_number: z.number().int().nullish(),
      /** Running number across Crunchyroll's merged seasons. */
      sequence_number: z.number().nullish(),
      duration_ms: z.number().nullish(),
    }),
  }),
});
const History = z.object({ data: z.array(Entry), total: z.number().optional() });

export const PAGE_SIZE = 50;
const COMPLETE = 0.8;

export function toItem(e: z.infer<typeof Entry>, profileHash: string): SvodItem {
  const m = e.panel.episode_metadata;
  const ratio = e.fully_watched ? 1 : m.duration_ms && e.playhead != null ? (e.playhead * 1000) / m.duration_ms : null;
  const pct = ratio == null ? null : Math.min(100, Math.round(ratio * 100));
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
    absoluteEpisode: m.sequence_number != null && Number.isInteger(m.sequence_number) ? m.sequence_number : null,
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
  if (!client) throw new SchemaDriftError([{ path: PROVIDERS.crunchyroll!.clientAuth ?? 'clientAuth', message: 'missing' }], null);
  return ctx.fetchJson(endpoint('crunchyroll', 'token'), Token, {
    method: 'POST',
    body: 'grant_type=etp_rt_cookie',
    headers: { Authorization: `Basic ${client}`, 'Content-Type': 'application/x-www-form-urlencoded' },
  });
}

export const crunchyroll: Tier1Adapter = {
  provider: 'crunchyroll',
  tier: 1,
  profile: () => pageValue(PROVIDERS.crunchyroll!.profile),
  async *history(ctx): AsyncIterable<HistoryPage> {
    const t = await token(ctx);
    const auth = { headers: { Authorization: `Bearer ${t.access_token}` } };
    for (let page = ctx.mode === 'backfill' ? Number(ctx.checkpoint.backfillCursor ?? 1) : 1; ; page++) {
      const r = await ctx.fetchJson(`${endpoint('crunchyroll', 'history', { account: t.account_id })}?page_size=${PAGE_SIZE}&page=${page}`, History, auth);
      const last = r.data.length < PAGE_SIZE;
      yield { items: r.data.map((e) => toItem(e, ctx.profileHash)), next: last ? null : String(page + 1) };
      if (last) return;
    }
  },
};
