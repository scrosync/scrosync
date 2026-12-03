import { z } from 'zod';
import type { Tier1Adapter } from '../src/runner';
import type { SvodItem } from '../src/types';

export const PAGE = z.object({ items: z.array(z.object({ id: z.string(), title: z.string(), date: z.string() })) });

/** Netflix-shaped fake: GET /api/shakti/b1/viewingactivity?pg=N until an empty page. */
export const fakeHistory: Tier1Adapter = {
  provider: 'netflix',
  tier: 1,
  async *history(ctx) {
    for (let pg = 0; ; pg++) {
      const r = await ctx.fetchJson(`/api/shakti/b1/viewingactivity?pg=${pg}`, PAGE);
      if (!r.items.length) return;
      yield r.items.map(
        (i): SvodItem => ({ provider: 'netflix', providerItemId: i.id, profileHash: ctx.profileHash, kind: 'movie', title: i.title, watchedAt: i.date, precision: 'day_only', status: 'completed' }),
      );
    }
  },
};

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
