import { Platform } from 'react-native';
import { ENTITIES } from '@stream-sync/core';
import { Card, H2, Loading, Screen, T } from '@/components/ui';
import { useLive, useServices } from '@/storage/ServicesProvider';

export default function Diagnostics() {
  const s = useServices();
  const info = useLive(async ({ store }) => {
    const counts = await Promise.all(ENTITIES.map(async (e) => [e, (await store.all(e)).length] as const));
    return {
      counts,
      metadata: (await store.allDocs('media_metadata_cache')).length,
      outbox: await store.outboxSize(),
      sinceRev: await store.getMeta('sinceRev'),
      privacyMode: await store.getMeta('privacyMode'),
      lastSyncAt: await store.getMeta('lastSyncAt'),
      lastSyncError: await store.getMeta('lastSyncError'),
    };
  });
  if (!info) return <Loading />;
  const rows: [string, string | number | null | undefined][] = [
    ['Platform', Platform.OS],
    ['Device id', s.deviceId],
    ['Server', s.serverUrl],
    ['Privacy mode', info.privacyMode],
    ['Keys unlocked', s.keys() ? 'yes' : 'no'],
    ['Last sync', info.lastSyncAt],
    ['Last error', s.lastError ?? info.lastSyncError],
    ['Revision', info.sinceRev],
    ['Pending changes', info.outbox],
    ['Metadata cached', info.metadata],
    ...info.counts.map(([e, n]) => [e, n] as [string, number]),
  ];
  return (
    <Screen onRefresh={() => void s.sync()} refreshing={s.syncing}>
      <Card>
        <H2>Sync</H2>
        {rows.map(([k, v]) => (
          <T key={k}>
            <T muted>{k}: </T>
            {v ?? '—'}
          </T>
        ))}
      </Card>
    </Screen>
  );
}
