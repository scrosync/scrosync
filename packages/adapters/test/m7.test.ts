import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import crunchyFixture from '../__fixtures__/crunchyroll.json';
import appleFixture from '../__fixtures__/appletv.json';
import ytFixture from '../__fixtures__/youtube.json';
import { PROVIDERS } from '../src/config';
import { crunchyroll } from '../src/providers/crunchyroll';
import { appletv, max, sonyliv, zee5 } from '../src/providers/tier2';
import { historyFromPage, sectionDay, seconds, youtube } from '../src/providers/youtube';
import { runAdapter } from '../src/runner';
import type { SvodItem } from '../src/types';
import { base, json, replay } from './helpers';

const g = globalThis as Record<string, unknown>;
afterEach(() => {
  for (const k of ['localStorage', 'document', '__APP_CONFIG__', 'location', 'ytInitialData', 'ytcfg', 'MusicKit']) delete g[k];
});

describe('Crunchyroll (captured shape)', () => {
  const page = () => {
    g.localStorage = { 'PERSISTED_REDUX_STATE_00000000-0000-4000-8000-000000000000': '{}', PERSISTED_REDUX_STATE_ANONYMOUS: '{}' };
    g.document = { cookie: 'c_locale=en-US; device_id=dev-synth' };
    g.__APP_CONFIG__ = { cxApiParams: { accountAuthClientId: 'synth' } };
  };

  it('mints an in-origin ephemeral token, follows the page cursor, never emits the token, keeps safe absolute numbers', async () => {
    page();
    expect(crunchyroll.profile()).toBe('00000000-0000-4000-8000-000000000000');
    const { fetch, calls } = replay(crunchyFixture);
    const inits: (RequestInit | undefined)[] = [];
    const spy = (async (u: string, i?: RequestInit) => (inits.push(i), fetch(u, i))) as typeof globalThis.fetch;
    const items: SvodItem[] = [];
    const r = await runAdapter(crunchyroll, { ...base, origin: 'https://www.crunchyroll.com', mode: 'backfill', fetch: spy, emit: (c) => void items.push(...c) });
    expect(calls.map((u) => new URL(u).pathname + new URL(u).search)).toEqual([
      '/auth/v1/token',
      '/content/v2/acct-synth/watch-history?page_size=100&locale=en-US',
      '/content/v2/acct-synth/watch-history?page_size=100&locale=en-US&page=c3ludGgtY3Vyc29y',
    ]);
    expect(inits[0]).toMatchObject({ method: 'POST', credentials: 'include', body: 'device_id=dev-synth&device_type=ScroSync&grant_type=etp_rt_cookie', headers: { Authorization: 'Basic c3ludGg6' } });
    expect(inits[1]).toMatchObject({ credentials: 'include', headers: { Authorization: 'Bearer SYNTHETIC-EPHEMERAL' } });
    expect(JSON.stringify({ items, r })).not.toMatch(/SYNTHETIC-(EPHEMERAL|REFRESH)|acct-synth/);
    expect(items.map((i) => [i.providerItemId, i.absoluteEpisode, i.episodeTitle, i.season, i.status, i.progressPct])).toEqual([
      ['GLONG181', 181, 'Partner', null, 'completed', 94],
      ['GSEAS203', null, 'Third Night', null, 'in_progress', 21],
      ['GSEAS112', 12, 'Twelve', null, 'completed', 100],
      ['GSEAS1R', null, 'Recap', null, 'in_progress', 42],
    ]);
    expect(JSON.parse(r.release.checkpointJson)).toMatchObject({ backfillDone: true });
  });

  it('without the page client id or device cookie it pauses as drift and sends nothing', async () => {
    page();
    g.document = { cookie: '' };
    const { fetch, calls } = replay(crunchyFixture);
    const r = await runAdapter(crunchyroll, { ...base, origin: 'https://www.crunchyroll.com', mode: 'incremental', fetch, emit: () => {} });
    expect(r.release.status).toBe('SCHEMA_DRIFT_PAUSED');
    expect(calls).toEqual([]);
  });
});

describe('YouTube (captured shape)', () => {
  const now = new Date('2026-12-04T10:00:00Z'); // a Friday
  beforeEach(() => void vi.stubEnv('TZ', 'UTC'));
  afterEach(() => void vi.unstubAllEnvs());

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

  it('dates a header by the calendar of the browser, so every run of one day agrees', () => {
    const today = (iso: string, header = 'Today') => sectionDay(header, new Date(iso))?.toISOString();
    vi.stubEnv('TZ', 'America/Los_Angeles');
    // Friday 10:00 and 20:00, then Saturday 09:00.
    expect([today('2026-12-04T18:00:00Z'), today('2026-12-05T04:00:00Z'), today('2026-12-05T17:00:00Z', 'Yesterday')]).toEqual(Array(3).fill('2026-12-04T00:00:00.000Z'));
    expect(today('2026-12-05T04:00:00Z', 'Thursday')).toBe('2026-12-03T00:00:00.000Z');
    expect(today('2027-01-01T04:00:00Z', 'Dec 31')).toBe('2026-12-31T00:00:00.000Z');
    expect(today('2027-01-01T04:00:00Z', 'Jan 1')).toBe('2026-01-01T00:00:00.000Z');
    vi.stubEnv('TZ', 'Asia/Kolkata');
    expect(today('2026-12-04T22:30:00Z')).toBe('2026-12-05T00:00:00.000Z');
  });

  it('pauses as drift instead of dating plays by a header it cannot read', async () => {
    g.location = { pathname: '/feed/history' };
    g.ytInitialData = JSON.parse(JSON.stringify(ytFixture.ytInitialData).replaceAll('"Today"', '"Heute"'));
    let emitted = 0;
    const r = await runAdapter(youtube, { ...base, origin: 'https://www.youtube.com', mode: 'incremental', now: () => now, fetch: (async () => json({})) as never, emit: (c) => void (emitted += c.length) });
    expect(r.release.status).toBe('SCHEMA_DRIFT_PAUSED');
    expect(emitted).toBe(0);
    expect(JSON.stringify(r.drift)).not.toMatch(/Heute|Synthetic/);
  });

  it('drops Shorts (<= 60 s) and previews (< 15 %) and reads the page with zero requests', async () => {
    expect(historyFromPage(ytFixture.ytInitialData, 'p', now).map((i) => [i.providerItemId, i.watchedAt.slice(0, 10), i.status])).toEqual([
      ['vidLONG0001', '2026-12-04', 'completed'],
      ['vidHALF0001', '2026-11-28', 'in_progress'],
      ['vidNOBAR001', '2026-11-28', 'completed'],
    ]);
    g.location = { pathname: '/feed/history' };
    g.ytInitialData = ytFixture.ytInitialData;
    g.ytcfg = { data_: { LOGGED_IN: true } };
    expect(youtube.profile()).toBe('default');
    let requests = 0;
    const r = await runAdapter(youtube, { ...base, origin: 'https://www.youtube.com', mode: 'incremental', now: () => now, fetch: (async () => (requests++, json({}))) as never, emit: () => {} });
    expect(requests).toBe(0);
    expect(r.emitted).toBe(3);
  });
});

describe('Apple TV+ (captured shape)', () => {
  it('reads Up Next with the page MusicKit tokens; exact times, cursor progress, no profile when signed out', async () => {
    const mk = { isAuthorized: true, developerToken: 'dev-synthetic', musicUserToken: 'user-synthetic' };
    g.MusicKit = { getInstance: () => mk };
    expect(appletv.profile()).toBe('apple-id');
    let sent: RequestInit | undefined;
    const items: SvodItem[] = [];
    const r = await runAdapter(appletv, { ...base, origin: 'https://tv.apple.com', mode: 'incremental', fetch: (async (url: string, init: RequestInit) => ((sent = init), expect(new URL(url).pathname).toBe('/api/uts/v3/shelves/uts.col.ChannelUpNext.tvs.sbd.4000'), json(appleFixture.body))) as never, emit: (c) => void items.push(...c) });
    expect(r.error).toBeNull();
    expect(sent!.headers).toEqual({ authorization: 'Bearer dev-synthetic', 'media-user-token': 'user-synthetic' });
    expect(items.map((i) => [i.providerItemId, i.kind, i.seriesTitle ?? i.title, i.season ?? null, i.episode ?? null, i.status, i.progressPct, i.precision, i.watchedAt.slice(0, 10)])).toEqual([
      ['umc.cmc.synthep1', 'episode', 'Synthetic Spy Show', 6, 1, 'in_progress', 7, 'exact', '2026-11-14'],
      ['umc.cmc.synthep2', 'episode', 'Synthetic Comedy', 1, 1, 'completed', 100, 'exact', '2026-08-27'],
    ]);
    mk.isAuthorized = false;
    expect(appletv.profile()).toBeNull();
  });
});

describe('SonyLIV, ZEE5, Max (placeholder rail shape)', () => {
  it.each([sonyliv, zee5, max])('$provider maps the rail and drops live/sport/clips', async (adapter) => {
    const rail = { items: [{ id: 'm', type: 'MOVIE', title: 'M', progressPct: 90 }, { id: 'l', type: 'LIVE', title: 'L', progressPct: 100 }] };
    const items: SvodItem[] = [];
    await runAdapter(adapter, { ...base, origin: new URL(PROVIDERS[adapter.provider]!.startUrl).origin, mode: 'incremental', fetch: async () => json(rail), emit: (c) => void items.push(...c) });
    expect(items.map((i) => [i.providerItemId, i.status])).toEqual([['m', 'completed']]);
  });
});
