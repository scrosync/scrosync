import { useEffect, useState } from 'react';
import { router } from 'expo-router';
import { ApiError, deriveMaster, fromBase64, keysFromMaster, newSalt, toBase64, type Account } from '@stream-sync/core';
import { Button, Card, Field, Icon, Loading, Row, Screen, Section, Txt, useTheme } from '@/components/ui';
import { confirm } from '@/components/media';
import { useServices } from '@/storage/ServicesProvider';
import { secrets } from '@/storage/secrets';
import { TMDB_TOKEN } from '@/svod/sources';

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
  useEffect(() => void secrets.get(TMDB_TOKEN).then((t) => setHasTmdb(!!t)), []);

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
      if (pass.length < 8) throw new Error('Use at least 8 characters.');
      let acct = await s.engine.account();
      if (!acct.e2eeSalt) {
        await s.api.request('PUT', '/api/v1/account/privacy', { privacyMode: acct.privacyMode, e2eeSalt: toBase64(newSalt()) });
        acct = await s.engine.account(); // another device may have won the race; use the stored salt
      }
      const master = await deriveMaster(pass, fromBase64(acct.e2eeSalt!));
      if ((await s.engine.checkKeys(keysFromMaster(master))) === false) throw new Error('Wrong passphrase: it does not decrypt your existing data.');
      await s.setMasterKey(master);
      setPass('');
      setAccount(acct);
      await s.sync();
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
      // Pull everything first: the switch wipes the server copy, and this device re-uploads what it holds.
      await s.engine.sync();
      await s.api.request('PUT', '/api/v1/account/privacy', { privacyMode: mode, e2eeSalt: account!.e2eeSalt });
      await s.engine.sync();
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
            <Row style={{ justifyContent: 'space-between' }}>
              <Txt>Privacy mode</Txt>
              <Txt variant="sub" tone="muted">{account.privacyMode === 'E2EE' ? 'Strict E2EE' : 'Hybrid'}</Txt>
            </Row>
            <Txt>{account.privacyMode === 'E2EE' ? 'Strict E2EE: the server stores only ciphertext.' : 'Hybrid: ids and statuses in plaintext, notes encrypted.'}</Txt>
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
                <Button label={busy ? 'Deriving key…' : account.e2eeSalt ? 'Unlock' : 'Set passphrase'} onPress={() => void unlock()} disabled={busy || !pass} />
              </>
            ) : (
              <Row>
                <Button size="sm" kind="ghost" label="Forget on this device" onPress={() => void run(() => s.setMasterKey(null))} />
              </Row>
            )}
          </Card>
        </>
      ) : null}

      <Section title="Title matching" />
      <Card>
        <Txt variant="sub" tone="muted">
          Streaming history is matched to TMDB titles. With your own TMDB read access token, matching runs from this device and titles never reach your server; in Strict E2EE it is the only way titles get matched.
        </Txt>
        <Field icon="key-round" label={hasTmdb ? 'TMDB token (saved)' : 'TMDB read access token'} value={tmdb} onChangeText={setTmdb} secureTextEntry autoCapitalize="none" />
        <Row>
          <Button size="sm" label="Save token" disabled={!tmdb.trim()} onPress={async () => (await secrets.set(TMDB_TOKEN, tmdb.trim()), setTmdb(''), setHasTmdb(true))} />
          {hasTmdb ? <Button size="sm" kind="outline" label="Remove token" onPress={async () => (await secrets.set(TMDB_TOKEN, null), setHasTmdb(false))} /> : null}
        </Row>
        <Txt variant="sub" tone="muted">
          Metadata from TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB. Servers without a TMDB token use Wikidata and TVmaze (CC BY-SA) instead.
        </Txt>
      </Card>

      <Section title="Account" />
      <Card>
        <Txt>{account?.email}</Txt>
        <Txt variant="sub" tone="muted">Server: {s.serverUrl}</Txt>
        <Button
          kind="danger"
          label="Sign out"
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
