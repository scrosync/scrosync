import { describe, expect, it } from 'vitest';
import { svodEventId } from '@scrosync/core/ids';
import { diffRails } from '../src/raildiff';
import { runAdapter, type Tier2Adapter } from '../src/runner';
import type { RailItem, RailSnapshot, SvodItem } from '../src/types';
import { base } from './helpers';

const day = (d: number) => new Date(`2026-12-0${d}T20:00:00Z`);
const opts = (d: number) => ({ provider: 'jiohotstar', profileHash: 'p1', now: day(d), excludeKinds: ['live', 'sport', 'clip'] });
const ep = (id: string, season: number, episode: number, progressPct: number): RailItem => ({ id, kind: 'episode', title: `Ep ${episode}`, seriesId: 'show1', seriesTitle: 'Show', season, episode, progressPct });
const movie = (id: string, progressPct: number): RailItem => ({ id, kind: 'movie', title: id, progressPct });
const snap = (items: RailItem[]): RailSnapshot => ({ profileHash: 'p1', takenAt: day(1).toISOString(), items });

describe('Tier 2 rail diff', () => {
  it('rule 1: present at >= 85 % is completed with high confidence', () => {
    const { items } = diffRails(null, [movie('m1', 90)], opts(1));
    expect(items).toMatchObject([{ providerItemId: 'm1', status: 'completed', confidence: 'high', precision: 'day_only' }]);
  });

  it('rule 2: vanished after >= 70 % is completed (inferred)', () => {
    const { items } = diffRails(snap([movie('m1', 75)]), [], opts(2));
    expect(items).toMatchObject([{ providerItemId: 'm1', status: 'completed', confidence: 'inferred', watchedAt: day(2).toISOString() }]);
  });

  it('rule 3: the series moved one episode on, so the previous one is done and the new one in progress', () => {
    const { items } = diffRails(snap([ep('e3', 1, 3, 40)]), [ep('e4', 1, 4, 10)], opts(2));
    expect(items).toMatchObject([
      { providerItemId: 'e3', status: 'completed', confidence: 'inferred', season: 1, episode: 3 },
      { providerItemId: 'e4', status: 'in_progress', progressPct: 10 },
    ]);
  });

  it('rule 3 also covers the season finale -> (S+1, E1), but not a skip of several episodes', () => {
    expect(diffRails(snap([ep('f', 1, 10, 50)]), [ep('s2e1', 2, 1, 5)], opts(2)).items.map((i) => i.providerItemId)).toEqual(['f', 's2e1']);
    expect(diffRails(snap([ep('e3', 1, 3, 50)]), [ep('e6', 1, 6, 5)], opts(2)).items.map((i) => i.providerItemId)).toEqual(['e6']);
    expect(diffRails(snap([ep('e3', 1, 3, 50)]), [ep('s3e1', 3, 1, 5)], opts(2)).items.map((i) => i.providerItemId)).toEqual(['s3e1']);
  });

  it('a tile that stays at >= 85 % or then vanishes completes exactly once', () => {
    const d1 = diffRails(null, [movie('m1', 95)], opts(1));
    const d2 = diffRails(d1.snapshot, [movie('m1', 97)], opts(2));
    const d3 = diffRails(d2.snapshot, [], opts(3));
    expect([...d1.items, ...d2.items, ...d3.items].filter((i) => i.status === 'completed')).toHaveLength(1);
  });

  it('rule 4: vanished below 20 % was dismissed; 20–70 % is unknowable; both emit nothing', () => {
    expect(diffRails(snap([movie('m1', 10), movie('m2', 50)]), [], opts(2)).items).toEqual([]);
  });

  it('ignores a snapshot of another profile, and one that does not say whose it is', () => {
    const { items, snapshot } = diffRails({ ...snap([movie('m1', 75)]), profileHash: 'p2' }, [], opts(2));
    expect(items).toEqual([]);
    expect(snapshot.profileHash).toBe('p1');
    const { profileHash: _, ...old } = snap([movie('m1', 75)]);
    expect(diffRails(old as RailSnapshot, [], opts(2)).items).toEqual([]);
  });

  it('live, sport and clip tiles never produce plays', () => {
    const live: RailItem = { id: 'ipl', kind: 'sport', title: 'Match', progressPct: 99 };
    expect(diffRails(snap([{ ...live, progressPct: 80 }]), [live], opts(2)).items).toEqual([]);
    expect(diffRails(null, [live], opts(1)).snapshot.items).toEqual([]);
  });

  it('three days of snapshots yield one completed play per title and a stable id per local day', () => {
    const d1 = diffRails(null, [ep('e1', 1, 1, 30), movie('m1', 40)], opts(1));
    const d2 = diffRails(d1.snapshot, [ep('e1', 1, 1, 88), movie('m1', 72)], opts(2));
    const d3 = diffRails(d2.snapshot, [ep('e2', 1, 2, 5)], opts(3));
    const done = [...d1.items, ...d2.items, ...d3.items].filter((i) => i.status === 'completed');
    // e1 completes once on day 2 (88 %, high); moving on to e2 on day 3 must not complete it again (no phantom rewatch).
    expect(done.map((i) => `${i.providerItemId}@${i.watchedAt.slice(0, 10)}:${i.confidence}`)).toEqual(['e1@2026-12-02:high', 'm1@2026-12-03:inferred']);
    const again = diffRails(d1.snapshot, [ep('e1', 1, 1, 88), movie('m1', 72)], { ...opts(2), now: new Date('2026-12-02T23:00:00Z') });
    const id = (i: SvodItem) => svodEventId(i.provider, i.providerItemId, i.profileHash, i.watchedAt, 'UTC');
    expect(id(again.items[0]!)).toBe(id(d2.items[0]!));
  });

  it('runs through runAdapter with the provider config exclusions and returns the new snapshot', async () => {
    const adapter: Tier2Adapter = { provider: 'jiohotstar', tier: 2, profile: () => 'p', rail: async () => [movie('m9', 95), { id: 'news', kind: 'live', title: 'News', progressPct: 100 }] };
    const emitted: string[] = [];
    const r = await runAdapter(adapter, { ...base, origin: 'https://www.hotstar.com', mode: 'incremental', fetch: (() => { throw new Error('no network'); }) as unknown as typeof fetch, emit: (c) => void emitted.push(...c.map((i) => i.providerItemId)) });
    expect(emitted).toEqual(['m9']);
    expect(r.snapshot?.items.map((i) => i.id)).toEqual(['m9']);
  });
});
