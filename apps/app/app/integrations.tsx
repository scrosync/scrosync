import { useCallback, useEffect, useState } from 'react';
import { Linking } from 'react-native';
import { z } from 'zod';
import { ApiError } from '@stream-sync/core';
import { Button, Card, Chip, Field, H2, Row, Screen, T } from '@/components/ui';
import { confirm } from '@/components/media';
import { useServices } from '@/storage/ServicesProvider';

const SCOPES = ['STREMIO_ADDON', 'WEBHOOK_JELLYFIN', 'WEBHOOK_PLEX', 'WEBHOOK_EMBY', 'SCROBBLE_API'] as const;
type Scope = (typeof SCOPES)[number];
const LABEL: Record<Scope, string> = { STREMIO_ADDON: 'Stremio addon', WEBHOOK_JELLYFIN: 'Jellyfin webhook', WEBHOOK_PLEX: 'Plex / Tautulli webhook', WEBHOOK_EMBY: 'Emby webhook', SCROBBLE_API: 'Scrobble API (mpv, Kodi)' };
const DIRECTIONS = ['INBOUND', 'TWO_WAY', 'OUTBOUND'] as const;

const TokenInfo = z.array(z.object({ id: z.string(), scope: z.string(), label: z.string().nullish(), revoked: z.boolean(), lastUsedAt: z.string().nullish() }));
const Created = z.object({ id: z.string(), scope: z.enum(SCOPES), token: z.string() });
const Connection = z.object({ id: z.string(), type: z.string(), baseUrl: z.string().nullish(), syncDirection: z.string(), lastSyncedAt: z.string().nullish(), status: z.string().nullish() });
const Report = z.object({ imported: z.number(), exported: z.number(), skipped: z.number() });

export default function Integrations() {
  const s = useServices();
  const [tokens, setTokens] = useState<z.infer<typeof TokenInfo>>([]);
  const [servers, setServers] = useState<z.infer<typeof Connection>[]>([]);
  const [created, setCreated] = useState<z.infer<typeof Created> | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [form, setForm] = useState({ type: 'JELLYFIN', baseUrl: '', token: '', externalUserId: '', syncDirection: 'INBOUND' as string });
  const [tracker, setTracker] = useState<{ type: string; userCode?: string | null; verificationUrl: string; deviceCode?: string | null; token: string } | null>(null);
  const [pending, setPending] = useState<{ kind: 'plex'; id: number; authUrl: string } | { kind: 'stremio'; code: string; link: string } | null>(null);

  const run = async (fn: () => Promise<void>) => {
    setMsg(null);
    try {
      await fn();
    } catch (e) {
      setMsg(e instanceof ApiError ? e.code : e instanceof Error ? e.message : String(e));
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
      setMsg(`Imported ${r.imported}, pushed ${r.exported}, skipped ${r.skipped}.`);
      await load();
    });

  return (
    <Screen>
      {msg ? <T muted>{msg}</T> : null}
      <Card>
        <H2>Integration tokens</H2>
        <T muted>Each token works for one purpose only and can be revoked here. It is shown once.</T>
        <Row>
          {SCOPES.map((scope) => (
            <Button key={scope} small kind="plain" label={`+ ${LABEL[scope]}`} onPress={() => void run(async () => {
              setCreated(await s.api.request('POST', '/api/v1/tokens', { scope, label: LABEL[scope] }, Created));
              await load();
            })} />
          ))}
        </Row>
        {created ? (
          <Card>
            <T>{LABEL[created.scope]}</T>
            <T selectable>{url(created)}</T>
            {created.scope === 'STREMIO_ADDON' ? <Button small label="Install in Stremio" onPress={() => void Linking.openURL(url(created).replace(/^https?:/, 'stremio:'))} /> : null}
            {created.scope.startsWith('WEBHOOK_') ? <T muted>Append ?user=&lt;your account name&gt; on shared servers. See docs/integrations.md.</T> : null}
          </Card>
        ) : null}
        {tokens.map((t) => (
          <Row key={t.id} style={{ justifyContent: 'space-between' }}>
            <T>{LABEL[t.scope as Scope] ?? t.scope}{t.lastUsedAt ? ` · used ${new Date(t.lastUsedAt).toLocaleDateString()}` : ' · never used'}</T>
            <Button small kind="plain" label="Revoke" onPress={() => void run(async () => {
              if (!(await confirm('Revoke token?', 'Anything using it stops working immediately.'))) return;
              await s.api.request('DELETE', `/api/v1/tokens/${t.id}`);
              await load();
            })} />
          </Row>
        ))}
      </Card>

      <Card>
        <H2>Servers and accounts</H2>
        {servers.map((c) => (
          <Row key={c.id} style={{ justifyContent: 'space-between' }}>
            <T>{c.type} · {c.syncDirection}{c.lastSyncedAt ? ` · synced ${new Date(c.lastSyncedAt).toLocaleString()}` : ''}{c.status === 'ERROR' ? ' · last sync failed' : ''}</T>
            <Row>
              <Button small label="Sync now" onPress={() => void syncServer(c.id)} />
              <Button small kind="plain" label="Remove" onPress={() => void run(async () => {
                if (!(await confirm('Remove connection?', 'Its stored credentials are deleted from the server.'))) return;
                await s.api.request('DELETE', `/api/v1/integrations/servers/${c.id}`);
                await load();
              })} />
            </Row>
          </Row>
        ))}
        <Row>
          {['JELLYFIN', 'EMBY', 'PLEX', 'STREMIO'].map((t) => <Chip key={t} label={t} active={form.type === t} onPress={() => setForm({ ...form, type: t })} />)}
        </Row>
        <Row>
          {DIRECTIONS.map((d) => <Chip key={d} label={d === 'TWO_WAY' ? 'Two-way' : d === 'INBOUND' ? 'Import only' : 'Export only'} active={form.syncDirection === d} onPress={() => setForm({ ...form, syncDirection: d })} />)}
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
                <T>Code {pending.code}: confirm it at link.stremio.com while signed in to Stremio.</T>
                <Button small kind="plain" label="Open link.stremio.com" onPress={() => void Linking.openURL(pending.link)} />
              </>
            ) : (
              <T>Approve StreamSync in the Plex page that opened, then continue.</T>
            )}
            <Button small label="I've confirmed it" onPress={() => void run(async () => {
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

      <Card>
        <H2>Trackers (push only)</H2>
        <T muted>Copies your watch history to Trakt, SIMKL or AniList. Off in end-to-end encrypted mode.</T>
        <Row>
          {['TRAKT', 'SIMKL', 'ANILIST'].map((type) => (
            <Button key={type} small kind="plain" label={`Connect ${type[0] + type.slice(1).toLowerCase()}`} onPress={() => void run(async () => {
              const r = await s.api.request('POST', `/api/v1/integrations/trackers/${type}/start`, undefined, z.object({ userCode: z.string().nullish(), verificationUrl: z.string(), deviceCode: z.string().nullish() }));
              setTracker({ type, ...r, token: '' });
              await Linking.openURL(r.verificationUrl);
            })} />
          ))}
        </Row>
        {tracker ? (
          <Card>
            {tracker.userCode ? <T selectable>Enter code {tracker.userCode} at {tracker.verificationUrl}</T> : <T>Approve StreamSync on the AniList page, then paste the token it shows.</T>}
            {tracker.type === 'ANILIST' ? <Field label="AniList token" value={tracker.token} onChangeText={(token) => setTracker({ ...tracker, token })} autoCapitalize="none" secureTextEntry /> : null}
            <Button small label="I've approved it" onPress={() => void run(async () => {
              const body = tracker.type === 'ANILIST' ? { token: tracker.token } : { deviceCode: tracker.deviceCode };
              const r = await s.api.request<{ status?: string }>('POST', `/api/v1/integrations/trackers/${tracker.type}/complete`, body);
              if (r?.status === 'PENDING') return setMsg('Not approved yet. Try again in a moment.');
              setTracker(null);
              await load();
            })} />
          </Card>
        ) : null}
      </Card>
    </Screen>
  );
}
