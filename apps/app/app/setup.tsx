import { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import { Redirect, router } from 'expo-router';
import { ApiError } from '@stream-sync/core';
import { PROVIDERS, registry } from '@stream-sync/adapters';
import {
  alpha, Button, Card, Divider, Field, Icon, Illustration, ListRow, Progress, Row, Screen, Txt, useTheme,
  type IconName,
} from '@/components/ui';
import { BRAND } from '@/components/media';
import { importFromFile } from '@/components/importer';
import { setPassphrase, setPrivacyMode } from '@/components/privacy';
import { isTauri } from '@/storage/runtime';
import { timeZone, useLive, useServices } from '@/storage/ServicesProvider';
import { connectProvider, connectedProviders, syncProvider, type SvodReport } from '@/svod/sync';

const errText = (e: unknown) => (e instanceof ApiError ? e.code : e instanceof Error ? e.message : String(e));

/** One of the two privacy options: a radio card. */
function Option({ icon, title, tag, body, selected, onSelect }: {
  icon: IconName; title: string; tag: string; body: string; selected: boolean; onSelect: () => void;
}) {
  const t = useTheme();
  return (
    <Pressable accessibilityRole="radio" accessibilityState={{ selected }} onPress={onSelect} style={({ pressed }) => pressed && { opacity: 0.8 }}>
      <Card style={selected ? { borderWidth: 2, borderColor: t.accent, backgroundColor: alpha(t.accent, 0.12) } : undefined}>
        <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <Row style={{ gap: 12, flex: 1 }}>
            <View style={{ width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: selected ? t.accent : t.surface2 }}>
              <Icon name={icon} size={24} color={selected ? t.onAccent : t.text} />
            </View>
            <View style={{ gap: 2, flex: 1 }}>
              <Txt variant="headline">{title}</Txt>
              <Txt variant="sub" tone={selected ? 'link' : 'muted'} weight={selected ? 700 : 500}>{tag}</Txt>
            </View>
          </Row>
          <Icon name={selected ? 'circle-check' : 'circle'} size={26} color={selected ? t.link : t.muted} />
        </Row>
        <Txt variant="sub" tone="muted">{body}</Txt>
      </Card>
    </Pressable>
  );
}

const OUTCOME: Record<string, string> = {
  SYNCED: 'Up to date',
  SKIP_COOLDOWN: 'Synced recently',
  NEEDS_REAUTH: 'Needs sign-in',
  SCHEMA_DRIFT_PAUSED: 'Paused: see Streaming services',
  FAILED: 'Sync failed',
  UNAVAILABLE: 'Not available on this device',
};

const IMPORTS: [string, string][] = [
  ['Trakt', 'JSON export'],
  ['Letterboxd', 'CSV export'],
  ['IMDb', 'Ratings or watchlist CSV'],
  ['StreamSync backup', 'JSON from another device'],
];

export default function Setup() {
  const s = useServices();
  const t = useTheme();
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [mode, setMode] = useState<'HYBRID' | 'E2EE'>('HYBRID');
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [granted, setGranted] = useState<string[]>([]);
  const [imported, setImported] = useState<string | null>(null);
  const [importErr, setImportErr] = useState<string | null>(null);
  const [reports, setReports] = useState<Record<string, SvodReport>>({});
  const [done, setDone] = useState(false);
  const review = useLive((x) => x.store.allDocs('match_review').then((d) => d.length));

  useEffect(() => {
    void connectedProviders(s).then(setGranted);
  }, []);

  // Step 4 runs the first sync once; leaving the screen does not cancel it, `alive` only stops state updates.
  useEffect(() => {
    if (step !== 4) return;
    let alive = true;
    void (async () => {
      for (const id of granted) {
        try {
          const report = await syncProvider(s, id, timeZone);
          if (alive) setReports((r) => ({ ...r, [id]: report }));
        } catch (e) {
          if (alive) setReports((r) => ({ ...r, [id]: { provider: id, outcome: 'FAILED', recorded: 0, review: 0, unmatched: 0, watchlisted: 0, requests: 0, error: errText(e) } }));
        }
      }
      await s.sync().catch(() => undefined);
      if (alive) setDone(true);
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  if (!s.signedIn) return <Redirect href="/login" />;

  const next = () => setStep((n) => (n < 4 ? ((n + 1) as 1 | 2 | 3 | 4) : 4));

  const continuePrivacy = async () => {
    setBusy(true);
    setError(null);
    try {
      if (mode === 'E2EE') {
        const acct = await setPassphrase(s, pass);
        await setPrivacyMode(s, 'E2EE', acct.e2eeSalt);
      } else {
        const acct = await s.engine.account();
        if (acct.privacyMode !== 'HYBRID') await setPrivacyMode(s, 'HYBRID', acct.e2eeSalt);
      }
      setStep(2);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const connect = async (id: string) => {
    setBusyId(id);
    setError(null);
    try {
      await connectProvider(s, id);
      setGranted(await connectedProviders(s));
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusyId(null);
    }
  };

  const doImport = async () => {
    if (busy) return;
    setBusy(true);
    setImportErr(null);
    try {
      const r = await importFromFile(s);
      if (r) setImported(r);
    } catch (e) {
      setImportErr(errText(e));
    } finally {
      setBusy(false);
    }
  };

  if (step === 4) {
    const rows = [
      ...granted.map((id) => {
        const r = reports[id];
        const ok = r?.outcome === 'SYNCED' || r?.outcome === 'SKIP_COOLDOWN';
        return (
          <ListRow
            key={id}
            title={PROVIDERS[id]?.name ?? id}
            sub={!r ? 'Syncing…' : r.recorded > 0 ? `${r.recorded} plays imported` : (OUTCOME[r.outcome] ?? r.outcome)}
            icon={!r ? 'refresh-cw' : ok ? 'circle-check' : 'triangle-alert'}
            tile={!r ? 'muted' : ok ? 'good' : 'danger'}
          />
        );
      }),
      ...(imported
        ? [<ListRow key="import" title="History import" sub={imported} icon="circle-check" tile="good" />]
        : []),
      (review ?? 0) > 0 ? (
        <ListRow key="review" title="Matching titles" sub={`${review} need your review`} icon="sparkles" tile="accent" right="chevron" onPress={() => router.push('/review')} />
      ) : (
        <ListRow key="review" title="Matching titles" sub="All matched" icon="circle-check" tile="good" />
      ),
    ];
    return (
      <Screen>
        <Illustration name="sync" />
        <Txt variant="title" center>Setting things up</Txt>
        <Txt tone="muted" center>This takes a minute. You can leave this screen.</Txt>
        <Card padded={false}>
          {rows.map((row, i) => (
            <View key={i}>
              {i > 0 ? <Divider inset={58} /> : null}
              {row}
            </View>
          ))}
        </Card>
        {done ? null : <Txt variant="sub" tone="muted">Syncing your services…</Txt>}
        <Button label="Go to Home" onPress={() => router.replace('/')} style={{ alignSelf: 'stretch' }} />
      </Screen>
    );
  }

  const header = (
    <View style={{ gap: 10 }}>
      <Row style={{ justifyContent: 'space-between' }}>
        <Txt variant="label" tone="link">Step {step} of 3</Txt>
        <Pressable onPress={next} accessibilityRole="button" accessibilityLabel="Skip this step" hitSlop={8} style={({ pressed }) => pressed && { opacity: 0.7 }}>
          <Txt tone="link" weight={600}>Skip</Txt>
        </Pressable>
      </Row>
      <Progress pct={(step * 100) / 3} />
    </View>
  );

  return (
    <Screen header={header}>
      {step === 1 ? (
        <>
          <Illustration name="privacy" />
          <Txt variant="title">Privacy</Txt>
          <Txt tone="muted">Choose what your server can read. You can switch later in Settings.</Txt>
          <Option
            icon="shield-check"
            title="Hybrid"
            tag="Recommended"
            body="Titles and watch status in plain text so the server can match and sync. Notes stay encrypted."
            selected={mode === 'HYBRID'}
            onSelect={() => setMode('HYBRID')}
          />
          <Option
            icon="lock-keyhole"
            title="Strict E2EE"
            tag="Needs a passphrase"
            body="Everything is encrypted on this device. The server stores only ciphertext."
            selected={mode === 'E2EE'}
            onSelect={() => setMode('E2EE')}
          />
          {mode === 'E2EE' ? (
            <>
              <Field icon="key-round" label="Passphrase" value={pass} onChangeText={setPass} secureTextEntry autoCapitalize="none" placeholder="At least 8 characters" />
              <Row style={{ gap: 8, alignItems: 'flex-start' }}>
                <Icon name="info" size={16} color={t.muted} />
                <Txt variant="sub" tone="muted" style={{ flex: 1 }}>Forget the passphrase and Strict data cannot be recovered.</Txt>
              </Row>
            </>
          ) : null}
          {error ? <Txt tone="danger">{error}</Txt> : null}
          <Button label="Continue" busy={busy} disabled={busy || (mode === 'E2EE' && !pass)} onPress={() => void continuePrivacy()} style={{ alignSelf: 'stretch' }} />
        </>
      ) : null}

      {step === 2 ? (
        <>
          <Illustration name="services" />
          <Txt variant="title">Connect services</Txt>
          {isTauri ? (
            <Card>
              <Txt variant="headline">Use the web app or import history</Txt>
              <Txt variant="sub" tone="muted">Streaming service sync runs through the StreamSync browser extension, which the desktop app cannot use yet. You can continue and import your history on the next step.</Txt>
            </Card>
          ) : (
            <>
              <Txt tone="muted">Sign in to the services you use. History syncs on its own after that.</Txt>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {[...registry.keys()].map((id) => {
                  const brand = BRAND[id];
                  const name = PROVIDERS[id]?.name ?? id;
                  const on = granted.includes(id);
                  const mono = brand?.mono ?? name.charAt(0);
                  return (
                    <Card key={id} style={{ width: '48%' }} accessibilityLabel={name} onPress={() => (on || busyId ? undefined : void connect(id))}>
                      <Row style={{ gap: 10 }}>
                        <View style={{ width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: brand?.color ?? t.surface2 }}>
                          <Txt tone={brand ? 'white' : 'text'} weight={800} style={{ fontSize: mono.length > 1 ? 13 : 16 }}>{mono}</Txt>
                        </View>
                        <View style={{ flex: 1, gap: 2 }}>
                          <Txt variant="headline" numberOfLines={1}>{name}</Txt>
                          <Row style={{ gap: 4 }}>
                            {on ? <Icon name="circle-check" size={14} color={t.good} /> : null}
                            <Txt variant="sub" weight={700} tone={on ? 'good' : 'link'}>{on ? 'Connected' : 'Connect'}</Txt>
                          </Row>
                        </View>
                      </Row>
                    </Card>
                  );
                })}
              </View>
            </>
          )}
          {error ? <Txt tone="danger">{error}</Txt> : null}
          <Txt variant="sub" tone="muted">More services in You › Streaming services.</Txt>
          <Button label="Continue" onPress={next} style={{ alignSelf: 'stretch' }} />
        </>
      ) : null}

      {step === 3 ? (
        <>
          <Illustration name="import" />
          <Txt variant="title">Import history</Txt>
          <Txt tone="muted">Bring your history from another tracker. Importing the same file twice changes nothing.</Txt>
          <Card padded={false}>
            {IMPORTS.map(([title, sub], i) => (
              <View key={title}>
                {i > 0 ? <Divider inset={58} /> : null}
                <ListRow title={title} sub={sub} icon="file-down" tile="accent" right="chevron" onPress={() => void doImport()} />
              </View>
            ))}
          </Card>
          {imported ? <Txt variant="sub">{imported}</Txt> : null}
          {importErr ? <Txt variant="sub" tone="danger">{importErr}</Txt> : null}
          <Button label="Finish" onPress={() => setStep(4)} style={{ alignSelf: 'stretch' }} />
        </>
      ) : null}
    </Screen>
  );
}
