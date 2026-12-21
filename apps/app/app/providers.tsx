import { useCallback, useEffect, useState } from 'react';
import { Platform, View } from 'react-native';
import { router } from 'expo-router';
import * as z from 'zod';
import { PROVIDERS, registry } from '@stream-sync/adapters';
import { transport } from '@/bridge/transport';
import type { TransportStatus } from '@/bridge/protocol';
import { Badge, Button, Card, Chip, ListRow, Row, Screen, Txt } from '@/components/ui';
import { confirm } from '@/lib/media';
import { timeZone, useLive, useServices } from '@/storage/ServicesProvider';
import { connectProvider, disconnectProvider, syncProvider, type SvodReport } from '@/svod/sync';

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

  const badgeFor = (st?: ProviderStatus) =>
    !st
      ? ({ label: 'Never synced', tone: 'muted' } as const)
      : st.status === 'NEEDS_REAUTH'
        ? ({ label: 'Needs sign-in', tone: 'danger' } as const)
        : st.status === 'SCHEMA_DRIFT_PAUSED'
          ? ({ label: 'Paused', tone: 'danger' } as const)
          : st.lastSyncedAt
            ? ({ label: 'Synced', tone: 'good' } as const)
            : ({ label: 'Connected', tone: 'good' } as const);

  return (
    <Screen back="You" title="Streaming services" onRefresh={() => void refresh()}>
      <Txt tone="muted" className="text-[14px]">
        Syncs run only while StreamSync is open and in front, one service at a time, read-only, at most every 6–12 hours.
        {Platform.OS === 'web' ? ' On the web they run in your own signed-in browser tabs through the StreamSync extension.' : ' Sign-ins stay inside the app’s browser; StreamSync never sees your password.'}
      </Txt>
      {Platform.OS === 'web' && bridge && !bridge.available ? (
        <Card>
          <Txt variant="headline">Install the StreamSync extension</Txt>
          <Txt variant="sub" tone="muted">Load the StreamSync Companion extension for Chrome, Firefox or Safari (see docs/svod.md), then reload this page. ({bridge.detail})</Txt>
        </Card>
      ) : null}
      {review ? (
        <Card padded={false}>
          <ListRow icon="sparkles" title={`${review} title(s) need a match review`} right="chevron" onPress={() => router.push('/review')} />
        </Card>
      ) : null}
      {error ? <Txt variant="sub" tone="danger">{error}</Txt> : null}
      {report ? (
        <Card>
          <Txt>
            {PROVIDERS[report.provider]?.name}: {report.outcome}
            {report.retryAt ? ` until ${when(report.retryAt)}` : ''} · {report.recorded} plays · {report.review} to review · {report.unmatched} unmatched · {report.requests} requests
          </Txt>
          {report.error ? <Txt variant="sub" tone="muted">{report.error}</Txt> : null}
        </Card>
      ) : null}
      {[...registry.keys()].map((id) => {
        const config = PROVIDERS[id]!;
        const st = statuses.get(id);
        const granted = bridge?.granted.includes(id) ?? false;
        const paused = st?.status === 'NEEDS_REAUTH' || st?.status === 'SCHEMA_DRIFT_PAUSED';
        const badge = badgeFor(st);
        const details = st
          ? `${st.status} · last sync ${when(st.lastSyncedAt)}${st.cooldownUntil ? ` · next after ${when(st.cooldownUntil)}` : ''}`
          : 'Never synced';
        return (
          <Card key={id}>
            <Row className="flex-nowrap items-start justify-between gap-3">
              <View className="min-w-0 flex-1 gap-1.5">
                <Txt variant="headline" className="text-[18px]" weight={800} numberOfLines={1}>{config.name}</Txt>
                <Badge label={badge.label} tone={badge.tone} />
              </View>
              {st?.status === 'NEEDS_REAUTH' ? (
                <Button size="sm" kind="primary" label="Sign in again" disabled={busy != null} onPress={() => void act(id, () => connectProvider(s, id))} />
              ) : paused ? (
                <Button size="sm" kind="primary" label="Resume" disabled={busy != null} onPress={() => void act(id, () => resume(id))} />
              ) : granted ? (
                <Button size="sm" kind="primary" label={busy === id ? 'Syncing…' : 'Sync now'} disabled={busy != null} onPress={() => void act(id, async () => setReport(await syncProvider(s, id, timeZone)))} />
              ) : (
                <Button size="sm" kind="secondary" label={Platform.OS === 'web' ? 'Grant access' : 'Sign in'} disabled={busy != null} onPress={() => void act(id, () => connectProvider(s, id))} />
              )}
            </Row>
            <Txt variant="sub" tone="muted">{details}</Txt>
            {st?.status === 'NEEDS_REAUTH' ? <Txt variant="sub">Sign in again, then resume.</Txt> : null}
            {st?.status === 'SCHEMA_DRIFT_PAUSED' ? <Txt variant="sub">{config.name} changed its data format. Syncing is paused; export a redacted report from Diagnostics, then resume.</Txt> : null}
            <Row className="flex-nowrap justify-between gap-2">
              <View>
                {!config.verified ? <Chip label="Unverified" onPress={() => setError(`${config.name}: built from a synthetic fixture; no real capture has confirmed it yet.`)} /> : null}
              </View>
              <Row className="flex-nowrap gap-2">
                {paused && st?.status !== 'NEEDS_REAUTH' ? (
                  <Button size="sm" kind="outline" label="Resume" disabled={busy != null} onPress={() => void act(id, () => resume(id))} />
                ) : null}
                <Button
                  size="sm"
                  kind="ghost"
                  label="Disconnect"
                  disabled={busy != null}
                  onPress={async () => {
                    const msg = Platform.OS === 'web' ? `Remove the extension's access to ${config.name}?` : 'This signs the app’s browser out of every connected streaming service.';
                    if (await confirm('Disconnect', msg)) void act(id, () => disconnectProvider(s, id));
                  }}
                />
              </Row>
            </Row>
          </Card>
        );
      })}
    </Screen>
  );
}
