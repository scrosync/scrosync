import { Fragment, useCallback, useEffect, useState } from 'react';
import { Linking, View } from 'react-native';
import { z } from 'zod';
import { Button, Card, Chip, Divider, Field, ListRow, Row, Screen, Section, Txt } from '@/components/ui';
import { errorText } from '@/lib/errors';
import { confirm } from '@/lib/media';
import { useServices } from '@/storage/ServicesProvider';
import { deleteSyncedSecret, getSyncedSecret, saveSyncedSecret, scrobbleTokenSecretName, syncSecrets } from '@/storage/secretsSync';

const SCOPES = ['STREMIO_ADDON', 'WEBHOOK_JELLYFIN', 'WEBHOOK_PLEX', 'WEBHOOK_EMBY', 'SCROBBLE_API'] as const;
type Scope = (typeof SCOPES)[number];
const LABEL: Record<Scope, string> = { STREMIO_ADDON: 'Stremio addon', WEBHOOK_JELLYFIN: 'Jellyfin webhook', WEBHOOK_PLEX: 'Plex / Tautulli webhook', WEBHOOK_EMBY: 'Emby webhook', SCROBBLE_API: 'Scrobble API (mpv, Kodi)' };
const DIRECTIONS = ['INBOUND', 'TWO_WAY', 'OUTBOUND'] as const;
const DIR_LABEL: Record<string, string> = { INBOUND: 'Import only', TWO_WAY: 'Two-way', OUTBOUND: 'Export only' };
const TRACKER_NAME: Record<string, string> = { TRAKT: 'Trakt', SIMKL: 'SIMKL', ANILIST: 'AniList' };
const pretty = (type: string) => type.charAt(0) + type.slice(1).toLowerCase();

const TokenInfo = z.array(z.object({ id: z.string(), scope: z.string(), label: z.string().nullish(), revoked: z.boolean(), lastUsedAt: z.string().nullish() }));
const Created = z.object({ id: z.string(), scope: z.enum(SCOPES), token: z.string() });
const Connection = z.object({ id: z.string(), type: z.string(), baseUrl: z.string().nullish(), externalUserId: z.string().nullish(), syncDirection: z.string(), lastSyncedAt: z.string().nullish(), status: z.string().nullish() });
const Report = z.object({ imported: z.number(), exported: z.number(), skipped: z.number(), status: z.string() });

export default function Integrations() {
  const s = useServices();
  const [tokens, setTokens] = useState<z.infer<typeof TokenInfo>>([]);
  const [showForm, setShowForm] = useState(false);
  const [servers, setServers] = useState<z.infer<typeof Connection>[]>([]);
  const [created, setCreated] = useState<z.infer<typeof Created> | null>(null);
  const [revealed, setRevealed] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [form, setForm] = useState({ type: 'JELLYFIN', baseUrl: '', token: '', externalUserId: '', syncDirection: 'TWO_WAY' as string });
  const [tracker, setTracker] = useState<{ type: string; userCode?: string | null; verificationUrl: string; deviceCode?: string | null; token: string } | null>(null);
  const [pending, setPending] = useState<{ kind: 'plex'; id: number; authUrl: string } | { kind: 'stremio'; code: string; link: string } | null>(null);

  const run = async (fn: () => Promise<void>) => {
    setMsg(null);
    try {
      await fn();
    } catch (e) {
      setMsg(errorText(e));
    }
  };
  const load = useCallback(
    () =>
      run(async () => {
        setTokens((await s.api.request('GET', '/api/v1/tokens', undefined, TokenInfo)).filter((t) => !t.revoked));
        setServers(await s.api.request('GET', '/api/v1/integrations/servers', undefined, z.array(Connection)));
      }),
    [s.api],
  );
  useEffect(() => void load(), [load]);

  const url = (c: z.infer<typeof Created>) => {
    const base = s.serverUrl.replace(/\/+$/, '');
    switch (c.scope) {
      case 'STREMIO_ADDON':
        return `${base}/stremio/${c.token}/manifest.json`;
      case 'SCROBBLE_API':
        return c.token;
      default:
        return `${base}/api/v1/integrations/webhook/${c.scope.slice('WEBHOOK_'.length).toLowerCase()}/${c.token}`;
    }
  };
  const syncServer = (id: string) =>
    run(async () => {
      const r = await s.api.request('POST', `/api/v1/integrations/servers/${id}/sync`, undefined, Report);
      await s.sync();
      await load();
      setMsg(r.status === 'NEEDS_REAUTH' ? 'This service signed you out. Connect it again to keep syncing.' : `Imported ${r.imported}, pushed ${r.exported}, skipped ${r.skipped}.`);
    });
  const removeServer = (id: string) =>
    run(async () => {
      if (!(await confirm('Remove connection?', 'Its stored credentials are deleted from the server.'))) return;
      await s.api.request('DELETE', `/api/v1/integrations/servers/${id}`);
      await load();
    });
  const connectTracker = (type: string) =>
    run(async () => {
      const r = await s.api.request('POST', `/api/v1/integrations/trackers/${type}/start`, undefined, z.object({ userCode: z.string().nullish(), verificationUrl: z.string(), deviceCode: z.string().nullish() }));
      setTracker({ type, ...r, token: '' });
      await Linking.openURL(r.verificationUrl);
    });
  const statusOf = (c: z.infer<typeof Connection>) =>
    c.status === 'NEEDS_REAUTH' ? 'Signed out. Reconnect to keep syncing.' : `${DIR_LABEL[c.syncDirection] ?? c.syncDirection}${c.lastSyncedAt ? ` · synced ${new Date(c.lastSyncedAt).toLocaleString()}` : ''}${c.status === 'ERROR' ? ' · last sync failed' : ''}`;
  // Connecting the same server again replaces its sign-in and keeps the record of what was already sent there.
  const reconnect = (c: z.infer<typeof Connection>) => {
    if (c.type in TRACKER_NAME) return void connectTracker(c.type);
    setForm({ type: c.type, baseUrl: c.baseUrl ?? '', token: '', externalUserId: c.externalUserId ?? '', syncDirection: c.syncDirection });
    setShowForm(true);
  };
  const serverActions = (c: z.infer<typeof Connection>) => {
    const name = TRACKER_NAME[c.type] ?? `${pretty(c.type)}${c.baseUrl ? ` ${c.baseUrl}` : ''}`;
    return (
      <Row className="gap-2">
        {c.status === 'NEEDS_REAUTH' ? (
          <Button size="sm" label="Reconnect" accessibilityLabel={`Reconnect ${name}`} onPress={() => reconnect(c)} />
        ) : (
          <Button size="sm" kind="outline" label="Sync now" accessibilityLabel={`Sync ${name} now`} onPress={() => void syncServer(c.id)} />
        )}
        <Button size="sm" kind="outline" label="Remove" accessibilityLabel={`Remove ${name}`} onPress={() => void removeServer(c.id)} />
      </Row>
    );
  };

  const mediaServers = servers.filter((c) => c.type !== 'STREMIO' && !(c.type in TRACKER_NAME));
  const stremioServers = servers.filter((c) => c.type === 'STREMIO');

  return (
    <Screen back="You" title="Integrations">
      {msg ? <Txt variant="sub" tone="muted">{msg}</Txt> : null}

      <Section title="Media servers" action={showForm ? 'Close' : 'Add'} onAction={() => setShowForm((v) => !v)} />
      {mediaServers.length ? (
        <Card padded={false}>
          {mediaServers.map((c, i) => (
            <Fragment key={c.id}>
              {i ? <Divider inset={58} /> : null}
              <ListRow icon="server" title={pretty(c.type)} sub={statusOf(c)} right={serverActions(c)} />
            </Fragment>
          ))}
        </Card>
      ) : null}

      {showForm ? (
      <Card>
        <Txt variant="label" tone="muted">Connect a server</Txt>
        <Row>
          {['JELLYFIN', 'EMBY', 'PLEX', 'STREMIO'].map((t) => <Chip key={t} label={pretty(t)} active={form.type === t} onPress={() => setForm({ ...form, type: t })} />)}
        </Row>
        <Row>
          {DIRECTIONS.map((d) => <Chip key={d} label={DIR_LABEL[d] ?? d} active={form.syncDirection === d} onPress={() => setForm({ ...form, syncDirection: d })} />)}
        </Row>
        {form.type !== 'STREMIO' ? <Field label="Server URL" value={form.baseUrl} onChangeText={(baseUrl) => setForm({ ...form, baseUrl })} autoCapitalize="none" keyboardType="url" placeholder="http://192.168.1.10:8096" /> : null}
        {form.type === 'JELLYFIN' || form.type === 'EMBY' ? (
          <>
            <Field label="API key" value={form.token} onChangeText={(token) => setForm({ ...form, token })} autoCapitalize="none" secureTextEntry />
            <Field label="Your user id on that server" value={form.externalUserId} onChangeText={(externalUserId) => setForm({ ...form, externalUserId })} autoCapitalize="none" />
            <Button label="Connect" disabled={!form.baseUrl || !form.token || !form.externalUserId} onPress={() => void run(async () => {
              await s.api.request('POST', '/api/v1/integrations/servers', form);
              setForm({ ...form, token: '' });
              await load();
            })} />
          </>
        ) : null}
        {form.type === 'PLEX' ? (
          <Button label="Sign in with Plex" disabled={!form.baseUrl} onPress={() => void run(async () => {
            const pin = await s.api.request('POST', '/api/v1/integrations/plex/pin', undefined, z.object({ id: z.number(), authUrl: z.string() }));
            setPending({ kind: 'plex', ...pin });
            await Linking.openURL(pin.authUrl);
          })} />
        ) : null}
        {form.type === 'STREMIO' ? (
          <Button label="Link Stremio account" onPress={() => void run(async () => {
            setPending({ kind: 'stremio', ...(await s.api.request('POST', '/api/v1/integrations/stremio/link', undefined, z.object({ code: z.string(), link: z.string() }))) });
          })} />
        ) : null}
        {pending ? (
          <Card>
            {pending.kind === 'stremio' ? (
              <>
                <Txt>Code {pending.code}: confirm it at link.stremio.com while signed in to Stremio.</Txt>
                <Button size="sm" kind="outline" label="Open link.stremio.com" onPress={() => void Linking.openURL(pending.link)} />
              </>
            ) : (
              <Txt>Approve ScroSync in the Plex page that opened, then continue.</Txt>
            )}
            <Button size="sm" label="I've confirmed it" onPress={() => void run(async () => {
              const path = pending.kind === 'plex' ? `/api/v1/integrations/plex/pin/${pending.id}` : `/api/v1/integrations/stremio/link/${pending.code}?syncDirection=${form.syncDirection}`;
              const body = pending.kind === 'plex' ? { baseUrl: form.baseUrl, syncDirection: form.syncDirection } : undefined;
              const r = await s.api.request<{ status?: string }>('POST', path, body);
              if (r?.status === 'PENDING') return setMsg('Not confirmed yet. Try again in a moment.');
              setPending(null);
              await load();
            })} />
          </Card>
        ) : null}
      </Card>
      ) : null}

      {stremioServers.length ? (
        <>
          <Section title="Stremio" />
          <Card padded={false}>
            {stremioServers.map((c, i) => (
              <Fragment key={c.id}>
                {i ? <Divider inset={58} /> : null}
                <ListRow icon="monitor-play" title={pretty(c.type)} sub={statusOf(c)} right={serverActions(c)} />
              </Fragment>
            ))}
          </Card>
        </>
      ) : null}

      <View className="gap-1">
        <Section title="Trackers" />
        <Txt variant="sub" tone="muted">Syncs watch history and episode progress both ways with Trakt, SIMKL or AniList. Off in Strict E2EE.</Txt>
      </View>
      <Card padded={false}>
        {Object.entries(TRACKER_NAME).map(([type, name], i) => {
          const c = servers.find((x) => x.type === type);
          return (
            <Fragment key={type}>
              {i ? <Divider inset={58} /> : null}
              <ListRow
                icon="external-link"
                title={name}
                sub={c ? statusOf(c) : null}
                right={c ? serverActions(c) : <Button size="sm" kind="outline" label="Connect" accessibilityLabel={`Connect ${name}`} onPress={() => void connectTracker(type)} />}
              />
            </Fragment>
          );
        })}
      </Card>
      {tracker ? (
        <Card>
          {tracker.userCode ? <Txt selectable>Enter code {tracker.userCode} at {tracker.verificationUrl}</Txt> : <Txt>Approve ScroSync on the AniList page, then paste the token it shows.</Txt>}
          {tracker.type === 'ANILIST' ? <Field label="AniList token" value={tracker.token} onChangeText={(token) => setTracker({ ...tracker, token })} autoCapitalize="none" secureTextEntry /> : null}
          <Button size="sm" label="I've approved it" onPress={() => void run(async () => {
            const body = tracker.type === 'ANILIST' ? { token: tracker.token } : { deviceCode: tracker.deviceCode };
            const r = await s.api.request<{ status?: string }>('POST', `/api/v1/integrations/trackers/${tracker.type}/complete`, body);
            if (r?.status === 'PENDING') return setMsg('Not approved yet. Try again in a moment.');
            setTracker(null);
            await load();
          })} />
        </Card>
      ) : null}

      <View className="gap-1">
        <Section title="Tokens" />
        <Txt variant="sub" tone="muted">Each token works for one purpose only and can be revoked here. It is shown once. Scrobble API tokens are also sealed with your passphrase and synced encrypted when unlocked.</Txt>
      </View>
      <Row>
        {SCOPES.map((scope) => (
          <Button key={scope} size="sm" kind="outline" label={`+ ${LABEL[scope]}`} onPress={() => void run(async () => {
            const made = await s.api.request('POST', '/api/v1/tokens', { scope, label: LABEL[scope] }, Created);
            setCreated(made);
            if (made.scope === 'SCROBBLE_API') await saveSyncedSecret(s, scrobbleTokenSecretName(made.id), made.token).catch(() => undefined);
            await load();
            if (made.scope === 'SCROBBLE_API') {
              setMsg(s.keys() ? 'Token saved and synced encrypted.' : 'Token saved on this device. Set an encryption passphrase in Settings to sync it encrypted across devices.');
            }
          })} />
        ))}
      </Row>
      {created ? (
        <Card>
          <Txt>{LABEL[created.scope]}</Txt>
          <Txt selectable>{url(created)}</Txt>
          {created.scope === 'STREMIO_ADDON' ? <Button size="sm" label="Install in Stremio" onPress={() => void Linking.openURL(url(created).replace(/^https?:/, 'stremio:'))} /> : null}
          {created.scope.startsWith('WEBHOOK_') ? <Txt variant="sub" tone="muted">If other people use the same media server, add ?user=&lt;your user name there&gt; to the end, so only your plays count.</Txt> : null}
        </Card>
      ) : null}
      {tokens.length ? (
        <Card padded={false}>
          {tokens.map((tok, i) => (
            <Fragment key={tok.id}>
              {i ? <Divider inset={58} /> : null}
              <ListRow
                icon="key-round"
                title={LABEL[tok.scope as Scope] ?? tok.scope}
                sub={tok.lastUsedAt ? `used ${new Date(tok.lastUsedAt).toLocaleDateString()}` : 'never used'}
                right={
                  <Row className="gap-2">
                    {tok.scope === 'SCROBBLE_API' ? (
                      <Button size="sm" kind="outline" label="Show" onPress={() => void run(async () => {
                        await syncSecrets(s).catch(() => undefined);
                        const value = await getSyncedSecret(scrobbleTokenSecretName(tok.id));
                        if (!value) throw new Error(s.keys() ? 'No encrypted copy is synced for this token.' : 'Unlock your passphrase in Settings to view synced tokens.');
                        setRevealed((r) => ({ ...r, [tok.id]: value }));
                      })} />
                    ) : null}
                    <Button size="sm" kind="outline" label="Revoke" onPress={() => void run(async () => {
                      if (!(await confirm('Revoke token?', 'Anything using it stops working immediately.'))) return;
                      await s.api.request('DELETE', `/api/v1/tokens/${tok.id}`);
                      if (tok.scope === 'SCROBBLE_API') await deleteSyncedSecret(s, scrobbleTokenSecretName(tok.id)).catch(() => undefined);
                      setRevealed((r) => {
                        const next = { ...r };
                        delete next[tok.id];
                        return next;
                      });
                      await load();
                    })} />
                  </Row>
                }
              />
            </Fragment>
          ))}
        </Card>
      ) : null}
      {Object.entries(revealed).length ? (
        <Card>
          {Object.entries(revealed).map(([id, value]) => (
            <View key={id} className="gap-1">
              <Txt variant="label" tone="muted">{LABEL.SCROBBLE_API}</Txt>
              <Txt selectable>{value}</Txt>
            </View>
          ))}
        </Card>
      ) : null}
    </Screen>
  );
}
