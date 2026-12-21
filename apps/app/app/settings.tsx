import { useEffect, useState } from 'react';
import { router } from 'expo-router';
import { ApiError, type Account } from '@stream-sync/core';
import { Button, Card, Field, Icon, Loading, Row, Screen, Section, Segmented, Txt, useTheme } from '@/components/ui';
import { confirm } from '@/lib/media';
import { setPassphrase, setPrivacyMode } from '@/lib/privacy';
import { localApiKeys, saveApiKey } from '@/storage/metadataKeys';
import { useLive, useServices } from '@/storage/ServicesProvider';

export default function Settings() {
  const s = useServices();
  const t = useTheme();
  const [account, setAccount] = useState<Account | null>(null);
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [, rerender] = useState(0);
  const [tmdb, setTmdb] = useState('');
  const [omdb, setOmdb] = useState('');
  const [hasTmdb, setHasTmdb] = useState(false);
  const [hasOmdb, setHasOmdb] = useState(false);
  const themePref = useLive((x) => x.store.getMeta('themePreference'));
  const themeIndex = themePref === 'light' ? 1 : themePref === 'dark' ? 2 : 0;
  const loadKeys = () =>
    void localApiKeys().then((k) => {
      setHasTmdb(!!k.tmdbToken);
      setHasOmdb(!!k.omdbKey);
    });
  useEffect(() => loadKeys(), []);

  const load = () => s.engine.account().then(setAccount, (e) => setMsg(e instanceof ApiError ? e.code : 'Server unreachable'));
  useEffect(() => void load(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
    } catch (e) {
      setMsg(e instanceof ApiError ? e.code : e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      rerender((n) => n + 1);
    }
  };

  /** First device picks the salt (set-once on the server); later devices derive from it and must match existing ciphertext. */
  const unlock = () =>
    run(async () => {
      const acct = await setPassphrase(s, pass);
      setPass('');
      setAccount(acct);
      setMsg('Unlocked on this device.');
    });

  const switchMode = (mode: 'HYBRID' | 'E2EE') =>
    run(async () => {
      const ok = await confirm(
        mode === 'E2EE' ? 'Switch to Strict E2EE?' : 'Switch to Hybrid?',
        mode === 'E2EE'
          ? 'The server deletes its copy and devices re-upload everything as ciphertext. Stremio catalogs and media-server webhooks stop working. Losing the passphrase means losing synced data.'
          : 'The server deletes its ciphertext and devices re-upload ids and statuses in plaintext (notes stay encrypted). Stremio catalogs and webhooks work again.',
      );
      if (!ok) return;
      await setPrivacyMode(s, mode, account!.e2eeSalt);
      await load();
      setMsg(`Now in ${mode === 'E2EE' ? 'Strict E2EE' : 'Hybrid'} mode.`);
    });

  if (!account && !msg) return <Loading />;
  const unlocked = s.keys() != null;
  return (
    <Screen back="You" title="Settings">
      {msg ? <Txt variant="sub" tone="muted">{msg}</Txt> : null}
      {account ? (
        <>
          <Section title="Privacy" />
          <Card>
            <Row className="flex-nowrap justify-between">
              <Txt>Privacy mode</Txt>
              <Txt variant="sub" tone="muted">{account.privacyMode === 'E2EE' ? 'Strict E2EE' : 'Hybrid'}</Txt>
            </Row>
            <Txt variant="sub" tone="muted">{account.privacyMode === 'E2EE' ? 'Strict E2EE: the server stores only ciphertext.' : 'Hybrid: ids and statuses in plaintext, notes encrypted.'}</Txt>
            <Button
              size="sm"
              kind="outline"
              label={account.privacyMode === 'HYBRID' ? 'Switch to Strict E2EE' : 'Switch to Hybrid'}
              disabled={busy || !unlocked}
              onPress={() => void switchMode(account.privacyMode === 'HYBRID' ? 'E2EE' : 'HYBRID')}
            />
            {!unlocked ? <Txt variant="sub" tone="muted">Set or enter your passphrase first.</Txt> : null}
          </Card>

          <Section title="Encryption passphrase" />
          <Card>
            {unlocked ? (
              <Row>
                <Icon name="circle-check" size={18} color={t.good} />
                <Txt variant="sub">Unlocked on this device</Txt>
              </Row>
            ) : (
              <Txt variant="sub" tone="muted">{account.e2eeSalt ? 'Enter the passphrase you chose on your other device.' : 'Choose a passphrase. It never leaves this device and cannot be recovered.'}</Txt>
            )}
            {!unlocked ? (
              <>
                <Field icon="key-round" label="Passphrase" value={pass} onChangeText={setPass} secureTextEntry autoCapitalize="none" onSubmitEditing={() => void unlock()} />
                <Button label={busy ? 'Deriving key…' : account.e2eeSalt ? 'Unlock' : 'Set passphrase'} onPress={() => void unlock()} disabled={busy || !pass} className="self-stretch" />
              </>
            ) : (
              <Row>
                <Button size="sm" kind="ghost" label="Forget on this device" onPress={() => void run(() => s.setMasterKey(null))} />
              </Row>
            )}
          </Card>
        </>
      ) : null}

      <Section title="Metadata & API keys" />
      <Card>
        <Txt variant="sub" tone="muted">
          Metadata is fetched on this device, never by your server. With a TMDB read access token, search, matching and details come from TMDB. Without one, search and matching fall back to Wikidata and TVmaze, and title details are hidden.
        </Txt>
        <Field icon="key-round" label={hasTmdb ? 'TMDB token (saved)' : 'TMDB read access token'} value={tmdb} onChangeText={setTmdb} secureTextEntry autoCapitalize="none" />
        <Row>
          <Button
            size="sm"
            label="Save token"
            disabled={!tmdb.trim() || busy}
            onPress={() =>
              void run(async () => {
                await saveApiKey(s, 'tmdbToken', tmdb.trim());
                setTmdb('');
                loadKeys();
                setMsg(s.keys() ? 'TMDB token saved and synced.' : 'TMDB token saved on this device. Set an encryption passphrase above to sync keys across devices.');
              })
            }
          />
          {hasTmdb ? (
            <Button
              size="sm"
              kind="outline"
              label="Remove token"
              disabled={busy}
              onPress={() =>
                void run(async () => {
                  await saveApiKey(s, 'tmdbToken', null);
                  loadKeys();
                  setMsg('TMDB token removed.');
                })
              }
            />
          ) : null}
        </Row>
        <Field icon="key-round" label={hasOmdb ? 'OMDb key (saved)' : 'OMDb key (optional, ratings and awards)'} value={omdb} onChangeText={setOmdb} secureTextEntry autoCapitalize="none" />
        <Row>
          <Button
            size="sm"
            label="Save OMDb key"
            disabled={!omdb.trim() || busy}
            onPress={() =>
              void run(async () => {
                await saveApiKey(s, 'omdbKey', omdb.trim());
                setOmdb('');
                loadKeys();
                setMsg(s.keys() ? 'OMDb key saved and synced.' : 'OMDb key saved on this device. Set an encryption passphrase above to sync keys across devices.');
              })
            }
          />
          {hasOmdb ? (
            <Button
              size="sm"
              kind="outline"
              label="Remove OMDb key"
              disabled={busy}
              onPress={() =>
                void run(async () => {
                  await saveApiKey(s, 'omdbKey', null);
                  loadKeys();
                  setMsg('OMDb key removed.');
                })
              }
            />
          ) : null}
        </Row>
        <Txt variant="sub" tone="muted">
          Keys sync across devices encrypted with your passphrase; the server stores only ciphertext. Without an unlocked passphrase they stay on this device. Metadata from TMDB; this product uses the TMDB API but is not endorsed or certified by TMDB. Keyless fallback uses Wikidata and TVmaze (CC BY-SA). OMDb data is CC BY-NC 4.0.
        </Txt>
      </Card>

      <Section title="Appearance" />
      <Card>
        <Txt variant="sub" tone="muted">Follow the system theme, or keep the app light or dark.</Txt>
        <Segmented
          items={['System', 'Light', 'Dark']}
          value={themeIndex}
          onChange={(i) => void s.store.setMeta('themePreference', i === 0 ? null : i === 1 ? 'light' : 'dark')}
        />
      </Card>

      <Section title="Account" />
      <Card>
        <Txt>{account?.email}</Txt>
        <Txt variant="sub" tone="muted">Server: {s.serverUrl}</Txt>
        <Button
          kind="danger"
          label="Sign out"
          className="self-stretch"
          onPress={async () => {
            const pending = await s.store.outboxSize();
            if (pending > 0 && !(await confirm('Sign out?', `${pending} change(s) have not synced yet and will be lost.`))) return;
            await s.signOut();
            router.replace('/login');
          }}
        />
      </Card>
    </Screen>
  );
}
