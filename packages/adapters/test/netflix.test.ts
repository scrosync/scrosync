import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fixture from '../__fixtures__/netflix.json';
import { PAGE_SIZE, netflix, seasonNumber } from '../src/providers/netflix';
import { runAdapter } from '../src/runner';
import type { SvodItem } from '../src/types';
import { base, replay } from './helpers';

const g = globalThis as { netflix?: unknown };
const sent = (body: unknown) => JSON.parse(String(body)) as { operationName: string; variables: Record<string, unknown> };

describe('Netflix adapter (sanitized capture of /settings/viewed)', () => {
  beforeEach(() => {
    g.netflix = { reactContext: { models: { userInfo: { data: { guid: 'PROFILE-GUID' } } } } };
  });
  afterEach(() => delete g.netflix);

  it('reads the active profile from the page and nothing else', () => {
    expect(netflix.profile()).toBe('PROFILE-GUID');
    delete g.netflix;
    expect(netflix.profile()).toBeNull();
  });

  it('maps one page of the persisted history query into exact-time items', async () => {
    const calls: unknown[] = [];
    const { fetch } = replay(fixture);
    const items: SvodItem[] = [];
    const spy = (async (u: string, init?: RequestInit) => (calls.push(init?.body), fetch(u, init))) as typeof globalThis.fetch;
    const r = await runAdapter(netflix, { ...base, mode: 'incremental', fetch: spy, emit: (c) => void items.push(...c) });
    expect(r.release.status).toBe('COOLDOWN');
    expect(calls.map(sent)).toEqual([{ operationName: 'ViewingHistoryPaginated', variables: { profileGuid: 'PROFILE-GUID', first: PAGE_SIZE }, extensions: expect.anything() }]);
    const nodes = fixture.entries[0]!.body.data.profile.viewingHistoryPaginated.edges.map((e) => e.node);
    expect(items).toHaveLength(nodes.length);
    expect(new Set(items.map((i) => i.kind))).toEqual(new Set(['episode', 'movie']));
    for (const [i, n] of items.map((it, k) => [it, nodes[k]!] as const)) {
      expect(i).toMatchObject({ providerItemId: String(n.video.videoId), precision: 'exact', status: 'completed', watchedAt: new Date(n.lastWatchedTimeMs).toISOString() });
      if (i.kind === 'episode') expect(i).toMatchObject({ title: i.seriesTitle, episodeTitle: n.video.title, episode: null });
      else expect(i).toMatchObject({ title: n.video.title, seriesId: null, season: null });
    }
  });

  it('follows the cursor while pages are full', async () => {
    const page1 = structuredClone(fixture.entries[0]!);
    const edges = page1.body.data.profile.viewingHistoryPaginated.edges;
    page1.body.data.profile.viewingHistoryPaginated.edges = Array.from({ length: PAGE_SIZE }, (_, k) => edges[k % edges.length]!);
    const { fetch, calls } = replay({ entries: [page1, fixture.entries[1]!] });
    const r = await runAdapter(netflix, { ...base, mode: 'backfill', fetch, emit: () => {} });
    expect(calls).toHaveLength(2);
    expect(JSON.parse(r.release.checkpointJson)).toMatchObject({ backfillCursor: null, backfillDone: true });
  });

  it('a GraphQL error without data is schema drift, not a guess', async () => {
    const { fetch } = replay({ entries: [{ ...fixture.entries[0]!, body: { errors: [{ message: 'PersistedQueryNotFound' }] } as never }] });
    const r = await runAdapter(netflix, { ...base, mode: 'incremental', fetch, emit: () => {} });
    expect(r.release.status).toBe('SCHEMA_DRIFT_PAUSED');
  });

  it('parses season titles conservatively', () => {
    expect([seasonNumber('Season 3'), seasonNumber('Staffel 2'), seasonNumber('Limited Series'), seasonNumber('Part 2'), seasonNumber('A Named Season'), seasonNumber(undefined)]).toEqual([3, 2, null, null, null, null]);
  });
});
