import { useEffect, useState } from 'react';
import { router } from 'expo-router';
import { Linking, Platform } from 'react-native';
import { Image } from 'expo-image';
import { rematch } from '@scrosync/resolver';
import type { Account } from '@scrosync/core';
import { Button, Card, Field, Icon, Loading, Row, Screen, Section, Segmented, Txt, useTheme } from '@/components/ui';
import { fetchBillingStatus } from '@/lib/billing';
import { errorText } from '@/lib/errors';
import { confirm } from '@/lib/media';
import { SOURCE_URL, SPONSORS_URL } from '@/lib/links';
import { setPassphrase, setPrivacyMode } from '@/lib/privacy';
import { unsentChanges } from '@/storage/account';
import { localApiKeys, saveTmdbToken } from '@/storage/metadataKeys';
import { timeZone, useLive, useServices } from '@/storage/ServicesProvider';
import { makeResolver } from '@/svod/sources';

export default function Settings() {
  const s = useServices();
  const t = useTheme();
  const [account, setAccount] = useState<Account | null>(null);
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [, rerender] = useState(0);
  const [tmdb, setTmdb] = useState('');
  const [hasTmdb, setHasTmdb] = useState(false);
  const [deletePass, setDeletePass] = useState('');
  const themePref = useLive((x) => x.store.getMeta('themePreference'));
  const themeIndex = themePref === 'light' ? 1 : themePref === 'dark' ? 2 : 0;
  const loadKeys = () =>
    void localApiKeys().then((k) => {
      setHasTmdb(!!k.tmdbToken);
    });
  useEffect(() => loadKeys(), []);

  const load = () => s.engine.account().then(setAccount, (e) => setMsg(errorText(e)));
  useEffect(() => void load(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
    } catch (e) {
      setMsg(errorText(e));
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

      <Section title="Titles and artwork" />
      <Card>
        <Txt variant="sub" tone="muted">
          ScroSync finds titles through Wikidata, TVmaze and Wikipedia. A free TMDB token is optional: it adds movie posters, cast, trailers and better matches. This device asks these databases directly, never your server.
        </Txt>
        {account?.privacyMode === 'E2EE' && !hasTmdb ? (
          <Txt variant="sub" tone="danger">In Strict E2EE, plays from streaming services keep their raw titles until you add a token.</Txt>
        ) : null}
        {!hasTmdb ? (
          <Txt variant="sub" tone="link" weight={600} onPress={() => void Linking.openURL('https://www.themoviedb.org/settings/api')}>
            Get a free token at themoviedb.org
          </Txt>
        ) : null}
        <Field icon="key-round" label={hasTmdb ? 'TMDB token (saved)' : 'TMDB API Read Access Token (optional)'} value={tmdb} onChangeText={setTmdb} secureTextEntry autoCapitalize="none" />
        <Row>
          <Button
            size="sm"
            label={busy ? 'Checking…' : 'Save token'}
            disabled={!tmdb.trim() || busy}
            onPress={() =>
              void run(async () => {
                await saveTmdbToken(s, tmdb.trim());
                setTmdb('');
                loadKeys();
                setMsg('TMDB token saved. Matching your earlier plays…');
                const saved = `TMDB token saved${s.keys() ? ' and synced' : ' on this device. Set an encryption passphrase above to use it on your other devices'}.`;
                // The token is saved either way: a failed rematch must not read as a failed save.
                const matched = await rematch(await makeResolver(s), s.library, s.store, timeZone).catch(() => null);
                setMsg(`${saved}${matched == null ? ' Earlier plays could not be matched now; the next sync tries again.' : matched ? ` ${matched} earlier play${matched === 1 ? '' : 's'} matched.` : ''}`);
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
                  await saveTmdbToken(s, null);
                  loadKeys();
                  setMsg('TMDB token removed.');
                })
              }
            />
          ) : null}
        </Row>
        <Txt variant="sub" tone="muted">
          The token syncs to your other devices encrypted with your passphrase, so the server cannot read it. Without a passphrase it stays on this device.
        </Txt>
      </Card>

      <Section title="Legal & attribution" />
      <Card>
        <Image
          source={require('../assets/images/tmdb-logo.png')}
          style={{ width: 154, height: 20 }}
          contentFit="contain"
          cachePolicy="memory-disk"
          accessibilityLabel="TMDB"
        />
        <Txt variant="sub" tone="muted">
          This application uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.
        </Txt>
        <Txt variant="sub" tone="link" onPress={() => void Linking.openURL('https://www.themoviedb.org/')}>
          themoviedb.org
        </Txt>
        <Txt variant="sub" tone="muted">
          TVmaze and Wikipedia data are used under CC BY-SA 4.0. Wikidata is CC0.
        </Txt>
        <Row>
          <Txt variant="sub" tone="link" onPress={() => void Linking.openURL('https://www.tvmaze.com/')}>
            TVmaze
          </Txt>
          <Txt variant="sub" tone="muted">·</Txt>
          <Txt variant="sub" tone="link" onPress={() => void Linking.openURL('https://creativecommons.org/licenses/by-sa/4.0/')}>
            CC BY-SA 4.0
          </Txt>
          <Txt variant="sub" tone="muted">·</Txt>
          <Txt variant="sub" tone="link" onPress={() => void Linking.openURL('https://www.wikidata.org/')}>
            Wikidata (CC0)
          </Txt>
        </Row>
        <Txt variant="sub" tone="muted">
          Metadata and artwork are cached on this device for display only. TMDB metadata and images are refreshed or purged within 6 months, the image cache is cleared periodically, and local user data is cleared on sign-out or account deletion. OMDb is not used.
        </Txt>
      </Card>

      <Section title="About" />
      <Card>
        <Txt variant="sub" tone="muted">ScroSync is free software under the GNU AGPL v3.</Txt>
        <Txt variant="sub" tone="link" onPress={() => void Linking.openURL(SOURCE_URL)}>
          Source code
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

      {SPONSORS_URL ? (
        <>
          <Section title="Support ScroSync" />
          <Card>
            <Txt variant="sub" tone="muted">
              ScroSync is free to self-host. If it saves you time, support development with GitHub Sponsors.
            </Txt>
            <Button kind="outline" icon="external-link" label="Sponsor on GitHub" className="self-stretch" onPress={() => void Linking.openURL(SPONSORS_URL!)} />
          </Card>
        </>
      ) : null}

      <Section title="Account" />
      <Card>
        <Txt>{account?.email}</Txt>
        <Txt variant="sub" tone="muted">Server: {s.serverUrl}</Txt>
        <Button
          kind="danger"
          label="Sign out"
          className="self-stretch"
          onPress={() =>
            void run(async () => {
              const pending = await unsentChanges(s);
              if (pending > 0 && !(await confirm('Sign out?', `${pending} change(s) have not synced yet and will be lost.`))) return;
              await s.signOut();
              router.replace('/login');
            })
          }
        />
        <Txt variant="sub" tone="muted">
          {Platform.OS === 'web'
            ? 'Signing out removes your library from this browser.'
            : 'Signing out removes your library from this device and signs the app’s browser out of your streaming services.'}
        </Txt>
        <Field icon="key-round" label="Password (to delete account)" value={deletePass} onChangeText={setDeletePass} secureTextEntry autoCapitalize="none" />
        <Button
          kind="danger"
          label="Delete account"
          disabled={busy || !deletePass}
          className="self-stretch"
          onPress={() =>
            void run(async () => {
              const billing = await fetchBillingStatus({ api: s.api });
              const plans = billing?.provider
                ? ' A web plan is cancelled now, with no refund for the time left. A plan from the App Store or Google Play keeps charging until you cancel it in the store.'
                : '';
              const ok = await confirm('Delete account?', `This permanently deletes your account, library, encrypted data, connector credentials and tokens from the server. This device is signed out and its local data is cleared.${plans}`);
              if (!ok) return;
              await s.api.request('DELETE', '/api/v1/account', { password: deletePass });
              setDeletePass('');
              await s.signOut();
              router.replace('/login');
            })
          }
        />
      </Card>
    </Screen>
  );
}
