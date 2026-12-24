import { useCallback, useEffect, useState } from 'react';
import { Platform, View } from 'react-native';
import { router } from 'expo-router';
import * as z from 'zod';
import { PROVIDERS } from '@scrosync/adapters';
import { transport } from '@/bridge/transport';
import type { TransportStatus } from '@/bridge/protocol';
import { ExtensionCard } from '@/components/ExtensionCard';
import { Badge, Button, Card, ListRow, Row, Screen, Txt } from '@/components/ui';
import { errorText } from '@/lib/errors';
import { confirm } from '@/lib/media';
import { OUTCOME, STREAMING } from '@/lib/streaming';
import { timeZone, useLive, useServices } from '@/storage/ServicesProvider';
import { connectProvider, connectedProviders, disconnectProvider, resumeProvider, syncProvider, type SvodReport } from '@/svod/sync';

const Status = z.array(z.object({ provider: z.string(), status: z.string(), cooldownUntil: z.string().nullish(), lastSyncedAt: z.string().nullish() }));
type ProviderStatus = z.infer<typeof Status>[number];

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function describe(name: string, connected: boolean, st?: ProviderStatus): { label: string; tone: 'muted' | 'danger' | 'good'; detail: string | null } {
  if (st?.status === 'NEEDS_REAUTH') return { label: 'Signed out', tone: 'danger', detail: `${name} signed you out. Sign in again to keep syncing.` };
  if (st?.status === 'SCHEMA_DRIFT_PAUSED') {
    return { label: 'Paused', tone: 'danger', detail: `${name} changed its page, so syncing stopped to keep your history correct. Update ScroSync, then resume.` };
  }
  if (st?.lastSyncedAt) {
    const next = st.cooldownUntil && Date.parse(st.cooldownUntil) > Date.now() ? ` Next sync after ${when(st.cooldownUntil)}.` : '';
    return { label: 'Synced', tone: 'good', detail: `Last sync ${when(st.lastSyncedAt)}.${next}` };
  }
  return connected ? { label: 'Connected', tone: 'good', detail: 'Not synced yet.' } : { label: 'Not connected', tone: 'muted', detail: null };
}

function reportText(r: SvodReport): string {
  const parts = [OUTCOME[r.outcome] ?? r.outcome];
  if (r.retryAt) parts.push(`next sync after ${when(r.retryAt)}`);
  if (r.recorded) parts.push(`${count(r.recorded, 'play')} added`);
  if (r.watchlisted) parts.push(`${count(r.watchlisted, 'title')} added to your watchlist`);
  if (r.review) parts.push(`${count(r.review, 'title')} to match`);
  if (r.unmatched) parts.push(`${count(r.unmatched, 'play')} kept with the original title`);
  return `${PROVIDERS[r.provider]?.name}: ${parts.join(' · ')}`;
}

export default function Providers() {
  const s = useServices();
  const { api, store } = s;
  const [statuses, setStatuses] = useState<Map<string, ProviderStatus>>(new Map());
  const [bridge, setBridge] = useState<TransportStatus | null>(null);
  const [connected, setConnected] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [report, setReport] = useState<SvodReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const review = useLive((x) => x.store.allDocs('match_review').then((d) => d.length));

  const refresh = useCallback(async () => {
    setBridge(await transport.status());
    setConnected(await connectedProviders({ store }));
    const r = await api.request('GET', '/api/v1/providers/status', undefined, Status);
    setStatuses(new Map(r.map((p) => [p.provider, p])));
  }, [api, store]);
  const run = useCallback(
    async (f?: () => Promise<unknown>) => {
      try {
        setError(null);
        await f?.();
      } catch (e) {
        setError(errorText(e));
      }
      await refresh().catch((e) => setError((prev) => prev ?? errorText(e)));
    },
    [refresh],
  );
  useEffect(() => void run(), [run]);

  const act = async (provider: string, f: () => Promise<unknown>) => {
    setBusy(provider);
    await run(f);
    setBusy(null);
  };
  const signIn = async (provider: string) => {
    await connectProvider(s, provider);
    if (statuses.get(provider)?.status === 'NEEDS_REAUTH') await resumeProvider(s, provider);
  };

  const noExtension = Platform.OS === 'web' && bridge != null && !bridge.available;
  // Without the extension this browser cannot sync, but it still shows what another device synced.
  const shown = STREAMING.filter((id) => !noExtension || statuses.has(id));

  return (
    <Screen back="You" title="Streaming services" onRefresh={() => void run()}>
      <Txt tone="muted" className="text-[14px]">
        ScroSync reads your watch history while it is open, every 6 to 12 hours, and never changes anything on the service.
        {Platform.OS === 'web' ? ' It uses the browser tabs you are signed in to.' : ' You sign in inside the app’s browser, so ScroSync never sees your password.'}
      </Txt>
      {noExtension ? <ExtensionCard /> : null}
      {review ? (
        <Card padded={false}>
          <ListRow icon="sparkles" title={`${count(review, 'title')} to match`} right="chevron" onPress={() => router.push('/review')} />
        </Card>
      ) : null}
      {error ? <Txt variant="sub" tone="danger">{error}</Txt> : null}
      {report ? (
        <Card>
          <Txt>{reportText(report)}</Txt>
          {report.outcome === 'FAILED' && report.error ? <Txt variant="sub" tone="muted">{report.error}</Txt> : null}
        </Card>
      ) : null}
      {shown.map((id) => {
        const { name } = PROVIDERS[id]!;
        const st = statuses.get(id);
        const on = connected.includes(id);
        const d = describe(name, on, st);
        const action =
          st?.status === 'NEEDS_REAUTH' ? (
            <Button size="sm" label="Sign in again" disabled={busy != null} onPress={() => void act(id, () => signIn(id))} />
          ) : st?.status === 'SCHEMA_DRIFT_PAUSED' ? (
            <Button size="sm" label="Resume" disabled={busy != null} onPress={() => void act(id, () => resumeProvider(s, id))} />
          ) : on ? (
            <Button size="sm" label={busy === id ? 'Syncing…' : 'Sync now'} disabled={busy != null} onPress={() => void act(id, async () => setReport(await syncProvider(s, id, timeZone)))} />
          ) : (
            <Button size="sm" kind="secondary" label="Connect" accessibilityLabel={`Connect ${name}`} disabled={busy != null} onPress={() => void act(id, () => signIn(id))} />
          );
        return (
          <Card key={id}>
            <Row className="flex-nowrap items-start justify-between gap-3">
              <View className="min-w-0 flex-1 gap-1.5">
                <Txt variant="headline" className="text-[18px]" weight={800} numberOfLines={1}>{name}</Txt>
                <Badge label={d.label} tone={d.tone} />
              </View>
              {noExtension ? null : action}
            </Row>
            {d.detail ? <Txt variant="sub" tone="muted">{d.detail}</Txt> : null}
            {on ? (
              <Row className="flex-nowrap justify-end">
                <Button
                  size="sm"
                  kind="ghost"
                  label="Disconnect"
                  accessibilityLabel={`Disconnect ${name}`}
                  disabled={busy != null}
                  onPress={async () => {
                    const msg = Platform.OS === 'web' ? `Remove the extension's access to ${name}?` : 'This signs the app’s browser out of every connected streaming service.';
                    if (await confirm('Disconnect', msg)) void act(id, () => disconnectProvider(s, id));
                  }}
                />
              </Row>
            ) : null}
          </Card>
        );
      })}
    </Screen>
  );
}
