import { useCallback, useEffect, useState } from 'react';
import { Platform } from 'react-native';
import { router } from 'expo-router';
import * as z from 'zod';
import { PROVIDERS, registry } from '@stream-sync/adapters';
import { transport } from '@/bridge/transport';
import type { TransportStatus } from '@/bridge/protocol';
import { Button, Card, Chip, H2, Row, Screen, T } from '@/components/ui';
import { confirm } from '@/components/media';
import { timeZone, useLive, useServices } from '@/storage/ServicesProvider';
import { syncProvider, type SvodReport } from '@/svod/sync';

const Status = z.array(z.object({ provider: z.string(), status: z.string(), cooldownUntil: z.string().nullish(), lastSyncedAt: z.string().nullish() }));
type ProviderStatus = z.infer<typeof Status>[number];

const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString() : '—');

export default function Providers() {
  const s = useServices();
  const [statuses, setStatuses] = useState<Map<string, ProviderStatus>>(new Map());
  const [bridge, setBridge] = useState<TransportStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [report, setReport] = useState<SvodReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const review = useLive((x) => x.store.allDocs('match_review').then((d) => d.length));

  const refresh = useCallback(async () => {
    setBridge(await transport.status());
    try {
      const r = await s.api.request('GET', '/api/v1/providers/status', undefined, Status);
      setStatuses(new Map(r.map((p) => [p.provider, p])));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [s]);
  useEffect(() => void refresh(), [refresh]);

  const act = async (provider: string, f: () => Promise<unknown>) => {
    setBusy(provider);
    try {
      await f();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
      await refresh();
    }
  };
  const resume = (provider: string) => s.api.request('PUT', '/api/v1/providers/status', { provider, status: 'IDLE' });

  return (
    <Screen onRefresh={() => void refresh()}>
      <T muted>
        Syncs run only while StreamSync is open and in front, one service at a time, read-only, at most every 6–12 hours.
        {Platform.OS === 'web' ? ' On the web they run in your own signed-in browser tabs through the StreamSync extension.' : ' Sign-ins stay inside the app’s browser; StreamSync never sees your password.'}
      </T>
      {Platform.OS === 'web' && bridge && !bridge.available ? (
        <Card>
          <H2>Install the StreamSync extension</H2>
          <T muted>Load apps/extension/dist as an unpacked extension in Chrome, then reload this page. ({bridge.detail})</T>
        </Card>
      ) : null}
      {review ? <Button kind="plain" label={`${review} title(s) need a match review`} onPress={() => router.push('/review')} /> : null}
      {error ? <T muted>{error}</T> : null}
      {report ? (
        <Card>
          <T>
            {PROVIDERS[report.provider]?.name}: {report.outcome}
            {report.retryAt ? ` until ${when(report.retryAt)}` : ''} · {report.recorded} plays · {report.review} to review · {report.unmatched} unmatched · {report.requests} requests
          </T>
          {report.error ? <T muted>{report.error}</T> : null}
        </Card>
      ) : null}
      {[...registry.keys()].map((id) => {
        const config = PROVIDERS[id]!;
        const st = statuses.get(id);
        const granted = bridge?.granted.includes(id) ?? false;
        const paused = st?.status === 'NEEDS_REAUTH' || st?.status === 'SCHEMA_DRIFT_PAUSED';
        return (
          <Card key={id}>
            <Row style={{ justifyContent: 'space-between' }}>
              <H2>{config.name}</H2>
              {!config.verified ? <Chip label="Unverified" onPress={() => setError(`${config.name}: built from a synthetic fixture; no real capture has confirmed it yet.`)} /> : null}
            </Row>
            <T muted>
              {st ? `${st.status} · last sync ${when(st.lastSyncedAt)}${st.cooldownUntil ? ` · next after ${when(st.cooldownUntil)}` : ''}` : 'Never synced'}
            </T>
            {st?.status === 'NEEDS_REAUTH' ? <T>Sign in again, then resume.</T> : null}
            {st?.status === 'SCHEMA_DRIFT_PAUSED' ? <T>{config.name} changed its data format. Syncing is paused; export a redacted report from Diagnostics, then resume.</T> : null}
            <Row>
              <Button small kind="plain" label={Platform.OS === 'web' ? (granted ? 'Access granted' : 'Grant access') : 'Sign in'} disabled={busy != null} onPress={() => void act(id, () => transport.connect(id))} />
              {paused ? (
                <Button small kind="plain" label="Resume" disabled={busy != null} onPress={() => void act(id, () => resume(id))} />
              ) : (
                <Button small label={busy === id ? 'Syncing…' : 'Sync now'} disabled={busy != null || !granted} onPress={() => void act(id, async () => setReport(await syncProvider(s, id, timeZone)))} />
              )}
              <Button
                small
                kind="danger"
                label="Disconnect"
                disabled={busy != null}
                onPress={async () => {
                  const msg = Platform.OS === 'web' ? `Remove the extension's access to ${config.name}?` : 'This signs the app’s browser out of every connected streaming service.';
                  if (await confirm('Disconnect', msg)) void act(id, () => transport.disconnect(id));
                }}
              />
            </Row>
          </Card>
        );
      })}
    </Screen>
  );
}
