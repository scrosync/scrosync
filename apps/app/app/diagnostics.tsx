import { useState } from 'react';
import { Platform, View } from 'react-native';
import { ENTITIES } from '@scrosync/core';
import { PROVIDERS } from '@scrosync/adapters';
import { Button, Card, Divider, ListRow, Loading, Screen, Section, Txt } from '@/components/ui';
import { errorText } from '@/lib/errors';
import { saveTextFile } from '@/storage/files';
import { useLive, useServices } from '@/storage/ServicesProvider';

export default function Diagnostics() {
  const s = useServices();
  const [error, setError] = useState<string | null>(null);
  const info = useLive(async ({ store }) => {
    const counts = await Promise.all(ENTITIES.map(async (e) => [e, (await store.all(e)).length] as const));
    return {
      counts,
      metadata: (await store.allDocs('media_metadata_cache')).length,
      outbox: await store.outboxSize(),
      setAside: (await store.allDocs('sync_set_aside')).length,
      sinceRev: await store.getMeta('sinceRev'),
      privacyMode: await store.getMeta('privacyMode'),
      lastSyncAt: await store.getMeta('lastSyncAt'),
      lastSyncError: await store.getMeta('lastSyncError'),
      // Drift reports hold only key paths, types and zod messages (adapters' shape()), never values.
      svod: Object.fromEntries(
        await Promise.all(Object.keys(PROVIDERS).map(async (p) => [p, { last: await store.getMeta(`svod:${p}`), drift: await store.getMeta(`drift:${p}`) }] as const)),
      ),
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
    ['Last error', s.lastError?.code ?? info.lastSyncError],
    ['Revision', info.sinceRev],
    ['Pending changes', info.outbox],
    ['Changes that cannot sync', info.setAside],
    ['Metadata cached', info.metadata],
    ...info.counts.map(([e, n]) => [e, n] as [string, number]),
  ];
  return (
    <Screen back="You" title="Diagnostics" onRefresh={() => void s.sync()} refreshing={s.syncing}>
      <Section title="Sync" />
      <Card padded={false}>
        {rows.map(([k, v], i) => (
          <View key={k}>
            {i > 0 ? <Divider inset={16} /> : null}
            <ListRow title={k} right={String(v ?? '—')} />
          </View>
        ))}
      </Card>

      <Section title="Streaming services" />
      <Card>
        <Txt variant="sub" tone="muted">Debug report: last run status and schema-drift shapes per service. No titles, ids, cookies or tokens.</Txt>
        <Button
          size="sm"
          label="Export debug report"
          onPress={() => {
            setError(null);
            void saveTextFile('scrosync-debug.json', JSON.stringify({ platform: Platform.OS, at: new Date().toISOString(), svod: info.svod }, null, 2), 'application/json').catch((e) =>
              setError(`The report was not exported. ${errorText(e)}`),
            );
          }}
        />
        {error ? <Txt variant="sub" tone="danger">{error}</Txt> : null}
      </Card>
    </Screen>
  );
}
