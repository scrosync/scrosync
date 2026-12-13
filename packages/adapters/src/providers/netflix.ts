import * as z from 'zod';
import { endpoint } from '../config';
import type { AdapterContext, HistoryPage, Tier1Adapter } from '../runner';
import type { SvodItem } from '../types';

// Captured 2026-12-04 from www.netflix.com/settings/viewed (fixture netflix.json): the page reads history through a
// persisted GraphQL query. Netflix rotates the id on deploys; an unknown id answers without `data`, which fails the
// schema below, so the run pauses as SCHEMA_DRIFT_PAUSED instead of guessing.
const HISTORY_QUERY = { id: 'd17f5a15-6eff-464c-8099-1a1fe5a4d82c', version: 102 };

const Ref = z.object({ title: z.string(), videoId: z.number() });
const Node = z.object({
  /** Epoch ms of the last play. */
  lastWatchedTimeMs: z.number(),
  video: z.object({ title: z.string(), videoId: z.number(), parentSeason: Ref.nullish(), parentShow: Ref.nullish() }),
});
type Node = z.infer<typeof Node>;
// pageInfo.hasNextPage is not read: a short page or a missing cursor ends the history.
const History = z.object({
  data: z.object({
    profile: z.object({
      viewingHistoryPaginated: z.object({ edges: z.array(z.object({ node: Node })), pageInfo: z.object({ endCursor: z.string().nullish() }) }),
    }),
  }),
});

export const PAGE_SIZE = 20;

interface Models {
  userInfo?: { data?: { guid?: string } };
}
const profileGuid = (): string | null =>
  (globalThis as { netflix?: { reactContext?: { models?: Models } } }).netflix?.reactContext?.models?.userInfo?.data?.guid ?? null;

/** "Season 2" -> 2. Named seasons ("Limited Series", "Part 1", a subtitle) are not season numbers. */
export function seasonNumber(descriptor: string | undefined | null): number | null {
  if (!descriptor || /part|vol/i.test(descriptor)) return null;
  const m = /\d+/.exec(descriptor);
  return m ? Number(m[0]) : null;
}

export function toItem(n: Node, profileHash: string): SvodItem {
  const show = n.video.parentShow;
  return {
    provider: 'netflix',
    providerItemId: String(n.video.videoId),
    profileHash,
    kind: show ? 'episode' : 'movie',
    title: show ? show.title : n.video.title,
    seriesTitle: show ? show.title : null,
    seriesId: show ? String(show.videoId) : null,
    season: show ? seasonNumber(n.video.parentSeason?.title) : null,
    // History carries no episode number: the resolver matches the episode title within the season.
    episode: null,
    episodeTitle: show ? n.video.title : null,
    watchedAt: new Date(n.lastWatchedTimeMs).toISOString(),
    precision: 'exact',
    // shortcut: history has no progress, so a started-and-abandoned title counts as completed; read progress if a later capture exposes it.
    status: 'completed',
    progressPct: null,
  };
}

export const netflix: Tier1Adapter = {
  provider: 'netflix',
  tier: 1,
  // The profile the page is signed into right now. Never switches or enumerates profiles.
  profile: profileGuid,
  async *history(ctx: AdapterContext): AsyncIterable<HistoryPage> {
    let after = ctx.mode === 'backfill' ? (ctx.checkpoint.backfillCursor ?? null) : null;
    for (;;) {
      const body = JSON.stringify({
        operationName: 'ViewingHistoryPaginated',
        variables: { profileGuid: profileGuid(), first: PAGE_SIZE, ...(after ? { after } : {}) },
        extensions: { persistedQuery: HISTORY_QUERY },
      });
      const r = await ctx.fetchJson(endpoint('netflix', 'graphql'), History, { method: 'POST', body, headers: { 'content-type': 'application/json' } });
      const page = r.data.profile.viewingHistoryPaginated;
      const next = page.edges.length < PAGE_SIZE || !page.pageInfo.endCursor ? null : page.pageInfo.endCursor;
      yield { items: page.edges.map((e) => toItem(e.node, ctx.profileHash)), next };
      if (!next) return;
      after = next;
    }
  },
};
