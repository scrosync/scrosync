import { z } from 'zod';
import type { Tier1Adapter } from '../src/runner';
import type { SvodItem } from '../src/types';

export const PAGE = z.object({ items: z.array(z.object({ id: z.string(), title: z.string(), date: z.string() })) });

const OP = JSON.stringify({ operationName: 'ViewingHistoryPaginated', variables: {} });

/** Netflix-shaped fake: POST /graphql?pg=N (an allowlisted read) until a page holds fewer than 20. */
export const fakeHistory: Tier1Adapter = {
  provider: 'netflix',
  tier: 1,
  profile: () => 'guid',
  async *history(ctx) {
    for (let pg = ctx.mode === 'backfill' ? Number(ctx.checkpoint.backfillCursor ?? 0) : 0; ; pg++) {
      const r = await ctx.fetchJson(`/graphql?pg=${pg}`, PAGE, { method: 'POST', body: OP });
      const next = r.items.length < 20 ? null : String(pg + 1);
      yield {
        items: r.items.map((i): SvodItem => ({ provider: 'netflix', providerItemId: i.id, profileHash: ctx.profileHash, kind: 'movie', title: i.title, watchedAt: i.date, precision: 'day_only', status: 'completed' })),
        next,
      };
      if (!next) return;
    }
  },
};

/** Serves a committed fixture's entries by method + path + query; anything else is a 404 the test will see. */
const cursor = (b: unknown) => (b as { variables?: { after?: string } } | undefined)?.variables?.after ?? null;

/** Serves fixture entries by method + URL, and for GraphQL bodies also by the `after` cursor. */
export function replay(fixture: { entries: { method: string; url: string; status: number; body: unknown; requestBody?: unknown }[] }) {
  const calls: string[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push(url);
    const u = new URL(url);
    const hit = fixture.entries.find((e) => e.method === (init?.method ?? 'GET') && new URL(e.url).pathname === u.pathname && new URL(e.url).search === u.search && (e.requestBody === undefined || cursor(e.requestBody) === cursor(JSON.parse(init?.body as string))));
    return hit ? json(hit.body, hit.status) : json({ error: 'not in fixture' }, 404);
  }) as unknown as typeof fetch;
  return { fetch: fetchImpl, calls };
}

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

/** fetch double serving a list of responses in order and recording calls. */
export function scripted(...responses: (Response | (() => Response))[]) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const next = responses[Math.min(calls.length - 1, responses.length - 1)]!;
    return typeof next === 'function' ? next() : next.clone();
  }) as unknown as typeof fetch;
  return { fetch: fetchImpl, calls };
}

export const base = { profileHash: 'p1', origin: 'https://www.netflix.com', sleep: async () => {}, now: () => new Date('2026-12-04T12:00:00Z'), random: () => 0.5 };
