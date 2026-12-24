import { expect, it, vi } from 'vitest';
import { Library, LocalStore, type LeaseRelease, type SqlDriver, type WatchEvent } from '@scrosync/core';
import type { RailSnapshot, SvodItem } from '@scrosync/adapters';
import type { Resolution } from '@scrosync/resolver';
import type { Services } from '../storage/services';
import { syncProvider } from '../svod/sync';

// Loaded by name: this app has no Node types for the driver's own imports.
const { nodeDriver } = await vi.importActual<{ nodeDriver: () => SqlDriver }>('../../../packages/core/test/nodeDriver');
const page = vi.hoisted(() => ({ items: [] as unknown[] }));
vi.mock('@/bridge/protocol', () => import('../bridge/protocol'));
vi.mock('@/lib/errors', () => import('../lib/errors'));
vi.mock('@/lib/metadataRetry', () => import('../lib/metadataRetry'));
vi.mock('@/lib/streaming', () => import('../lib/streaming'));
vi.mock('@/bridge/transport', () => ({
  transport: {
    kind: 'extension',
    status: async () => ({ available: true, granted: ['jiohotstar'] }),
    run: async (_req: unknown, onChunk: (items: unknown[]) => void) => {
      onChunk(page.items);
      return { release: { provider: 'jiohotstar', status: 'COOLDOWN', cooldownUntil: null, checkpointJson: '{}' }, emitted: page.items.length, requests: 1, snapshot: null, drift: null, error: null };
    },
  },
}));
vi.mock('../svod/sources', () => ({
  makeResolver: async () => ({
    resolve: async (items: SvodItem[]) =>
      items.map((item): Resolution => ({ item, decision: 'auto', score: 1, candidates: [], canonicalKey: item.providerItemId === 'raw' ? null : `movie:tmdb:${item.providerItemId}`, ids: null })),
  }),
}));

const T0 = '2026-12-01T20:00:00.000Z';
const finish = (id: string, extra: Partial<SvodItem> = {}): SvodItem => ({ provider: 'jiohotstar', providerItemId: id, profileHash: 'p1', kind: 'movie', title: id, watchedAt: '2026-12-03T20:00:00.000Z', precision: 'day_only', status: 'completed', confidence: 'inferred', progressPct: 100, ...extra });
const play = (id: string, extra: Partial<WatchEvent> = {}): WatchEvent => ({ clientEventId: `other-${id}`, canonicalKey: id === 'raw' ? null : `movie:tmdb:${id}`, provider: 'jiohotstar', providerItemId: id, mediaType: 'movie', watchedAt: '2026-12-02T20:00:00.000Z', timestampPrecision: 'day_only', status: 'completed', progressPct: 100, deleted: false, updatedAt: T0, ...extra });

it('records no finish twice that another device or the user recorded or removed since the last snapshot', async () => {
  const store = await new LocalStore(nodeDriver()).init();
  const pulled = [play('1'), play('raw'), play('2', { watchedAt: '2026-11-20T20:00:00.000Z' }), play('3', { status: 'in_progress', progressPct: 75 }), play('4'), play('5', { deleted: true })];
  const s = {
    store,
    library: new Library(store),
    deviceId: 'd',
    api: { request: async () => ({ result: 'GRANTED', checkpointJson: null }) },
    // The other device's plays arrive only with a pull.
    engine: { sync: async (_release?: LeaseRelease) => void (await store.applyRemote({ watch_events: pulled.splice(0) }, 1)) },
  } as unknown as Services;
  await store.putDoc('rail_snapshots', 'jiohotstar', { profileHash: 'p1', takenAt: T0, items: [] } satisfies RailSnapshot);
  // 2 was watched before the snapshot, 3 was only started, and 4 carries the service's own time: those are plays.
  // The user removed 5: it must not come back.
  page.items = [finish('1'), finish('raw'), finish('2'), finish('3'), finish('5'), finish('4', { precision: 'exact', confidence: 'high' })];
  expect(await syncProvider(s, 'jiohotstar', 'UTC')).toMatchObject({ outcome: 'SYNCED', recorded: 3 });
  const done = (await store.all('watch_events')).filter((e) => e.status === 'completed' && e.watchedAt.startsWith('2026-12-03'));
  expect(done.map((e) => e.providerItemId).sort()).toEqual(['2', '3', '4']);
});
