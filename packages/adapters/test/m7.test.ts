import { afterEach, describe, expect, it } from 'vitest';
import crunchyFixture from '../__fixtures__/crunchyroll.synthetic.json';
import ytFixture from '../__fixtures__/youtube.synthetic.json';
import { PROVIDERS } from '../src/config';
import { crunchyroll } from '../src/providers/crunchyroll';
import { appletv, max, sonyliv, zee5 } from '../src/providers/tier2';
import { historyFromPage, sectionDay, seconds, youtube } from '../src/providers/youtube';
import { runAdapter } from '../src/runner';
import type { SvodItem } from '../src/types';
import { base, json, replay } from './helpers';

const g = globalThis as Record<string, unknown>;
afterEach(() => {
  for (const k of ['__CR_CONTEXT__', '__APP_CONFIG__', 'location', 'ytInitialData', 'ytcfg']) delete g[k];
});

describe('Crunchyroll (synthetic, unverified)', () => {
  it('mints an in-origin ephemeral token, reads history with it, never emits it, keeps absolute numbers', async () => {
    g.__CR_CONTEXT__ = { profile: { id: 'cr-prof' } };
    g.__APP_CONFIG__ = { cxApiParams: { accountAuthClientId: 'c3ludGg6' } };
    const { fetch, calls } = replay(crunchyFixture);
    const inits: (RequestInit | undefined)[] = [];
    const spy = (async (u: string, i?: RequestInit) => (inits.push(i), fetch(u, i))) as typeof globalThis.fetch;
    const items: SvodItem[] = [];
    const r = await runAdapter(crunchyroll, { ...base, origin: 'https://www.crunchyroll.com', mode: 'incremental', fetch: spy, emit: (c) => void items.push(...c) });
    expect(calls.map((u) => new URL(u).pathname)).toEqual(['/auth/v1/token', '/content/v2/acct-synth/watch-history']);
    expect(inits[0]).toMatchObject({ method: 'POST', credentials: 'include', headers: { Authorization: 'Basic c3ludGg6' } });
    expect(inits[1]).toMatchObject({ credentials: 'include', headers: { Authorization: 'Bearer SYNTHETIC-EPHEMERAL' } });
    expect(JSON.stringify({ items, r })).not.toContain('SYNTHETIC-EPHEMERAL');
    expect(items.map((i) => [i.providerItemId, i.absoluteEpisode, i.episodeTitle, i.season, i.precision, i.status, i.progressPct])).toEqual([
      ['GSYNTH13', 13, 'The Thirteenth Night', null, 'exact', 'completed', 100],
      ['GSYNTH12', 12, 'Twelve', null, 'exact', 'in_progress', 21],
      ['GSYNTH12.5', null, 'Recap', null, 'exact', 'in_progress', 42],
    ]);
  });

  it('without the page client id it pauses as drift and sends nothing', async () => {
    g.__CR_CONTEXT__ = { profile: { id: 'p' } };
    const { fetch, calls } = replay(crunchyFixture);
    const r = await runAdapter(crunchyroll, { ...base, origin: 'https://www.crunchyroll.com', mode: 'incremental', fetch, emit: () => {} });
    expect(r.release.status).toBe('SCHEMA_DRIFT_PAUSED');
    expect(calls).toEqual([]);
  });
});

describe('YouTube (synthetic, unverified)', () => {
  const now = new Date('2026-12-04T10:00:00Z'); // a Friday

  it('parses durations and English day headers', () => {
    expect([seconds('1:02:03'), seconds('0:45'), seconds('LIVE'), seconds(undefined)]).toEqual([3723, 45, null, null]);
    expect(sectionDay('Today', now)?.toISOString().slice(0, 10)).toBe('2026-12-04');
    expect(sectionDay('Yesterday', now)?.toISOString().slice(0, 10)).toBe('2026-12-03');
    expect(sectionDay('Monday', now)?.toISOString().slice(0, 10)).toBe('2026-11-30');
    expect(sectionDay('Friday', now)?.toISOString().slice(0, 10)).toBe('2026-11-27');
    expect(sectionDay('Nov 28', now)?.toISOString().slice(0, 10)).toBe('2026-11-28');
    expect(sectionDay('Dec 25', now)?.toISOString().slice(0, 10)).toBe('2025-12-25');
    expect(sectionDay('28 Nov 2024', now)?.toISOString().slice(0, 10)).toBe('2024-11-28');
    expect(sectionDay('Heute', now)).toBeNull();
  });

  it('drops Shorts (<= 60 s) and previews (< 15 %) and reads the page with zero requests', async () => {
    expect(historyFromPage(ytFixture.ytInitialData, 'p', now).map((i) => [i.providerItemId, i.watchedAt.slice(0, 10), i.status])).toEqual([
      ['vidLONG0001', '2026-12-04', 'completed'],
      ['vidHALF0001', '2026-11-28', 'in_progress'],
    ]);
    g.location = { pathname: '/feed/history' };
    g.ytInitialData = ytFixture.ytInitialData;
    g.ytcfg = { data_: { LOGGED_IN: true } };
    expect(youtube.profile()).toBe('default');
    let requests = 0;
    const r = await runAdapter(youtube, { ...base, origin: 'https://www.youtube.com', mode: 'incremental', now: () => now, fetch: (async () => (requests++, json({}))) as never, emit: () => {} });
    expect(requests).toBe(0);
    expect(r.emitted).toBe(2);
  });
});

describe('SonyLIV, ZEE5, Max, Apple TV+ (placeholder rail shape)', () => {
  it.each([sonyliv, zee5, max, appletv])('$provider maps the rail and drops live/sport/clips', async (adapter) => {
    const rail = { items: [{ id: 'm', type: 'MOVIE', title: 'M', progressPct: 90 }, { id: 'l', type: 'LIVE', title: 'L', progressPct: 100 }] };
    const items: SvodItem[] = [];
    await runAdapter(adapter, { ...base, origin: new URL(PROVIDERS[adapter.provider]!.startUrl).origin, mode: 'incremental', fetch: async () => json(rail), emit: (c) => void items.push(...c) });
    expect(items.map((i) => [i.providerItemId, i.status])).toEqual([['m', 'completed']]);
  });
});
