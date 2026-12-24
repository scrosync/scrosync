import { useEffect, useState } from 'react';
import { Platform, Pressable, View } from 'react-native';
import { Redirect, router } from 'expo-router';
import { PROVIDERS } from '@scrosync/adapters';
import {
  Button, Card, Divider, Field, Icon, Illustration, ListRow, Progress, Row, Screen, Txt, useTheme, type IconName,
} from '@/components/ui';
import { ExtensionCard } from '@/components/ExtensionCard';
import { transport } from '@/bridge/transport';
import { cn } from '@/lib/cn';
import { errorText } from '@/lib/errors';
import { BRAND } from '@/lib/media';
import { importFromFile } from '@/lib/importer';
import { setPassphrase, setPrivacyMode } from '@/lib/privacy';
import { OUTCOME, STREAMING } from '@/lib/streaming';
import { timeZone, useLive, useServices } from '@/storage/ServicesProvider';
import { connectProvider, connectedProviders, syncProvider, type SvodReport } from '@/svod/sync';

/** One of the two privacy options: a radio card. */
function Option({ icon, title, tag, body, selected, onSelect }: {
  icon: IconName; title: string; tag: string; body: string; selected: boolean; onSelect: () => void;
}) {
  const t = useTheme();
  return (
    <Pressable accessibilityRole="radio" accessibilityState={{ selected }} onPress={onSelect} className="active:opacity-80">
      <Card className={cn(selected && 'border-2 border-accent bg-accent-soft')}>
        <Row className="flex-nowrap items-start justify-between">
          <Row className="flex-1 flex-nowrap gap-3">
            <View className={cn('h-10 w-10 items-center justify-center rounded-xl', selected ? 'bg-accent' : 'bg-surface-2')}>
              <Icon name={icon} size={24} color={selected ? t.onAccent : t.text} />
            </View>
            <View className="flex-1 gap-0.5">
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

const IMPORTS: [string, string][] = [
  ['Trakt', 'JSON export'],
  ['Letterboxd', 'CSV export'],
  ['IMDb', 'Ratings or watchlist CSV'],
  ['MyDramaList', 'CSV list export'],
  ['ScroSync backup', 'JSON from another device'],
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
  const [needsExtension, setNeedsExtension] = useState(false);
  const [imported, setImported] = useState<string | null>(null);
  const [importErr, setImportErr] = useState<string | null>(null);
  const [reports, setReports] = useState<Record<string, SvodReport>>({});
  const [done, setDone] = useState(false);
  const review = useLive((x) => x.store.allDocs('match_review').then((d) => d.length));

  useEffect(() => {
    void connectedProviders(s).then(setGranted);
    if (Platform.OS === 'web') void transport.status().then((b) => setNeedsExtension(!b.available));
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
          if (alive) setReports((r) => ({ ...r, [id]: { provider: id, outcome: 'FAILED', recorded: 0, review: 0, unmatched: 0, watchlisted: 0, requests: 0, error: errorText(e) } }));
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
      setError(errorText(e));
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
      setError(errorText(e));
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
      setImportErr(errorText(e));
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
        <Button label="Go to Home" onPress={() => router.replace('/')} className="self-stretch" />
      </Screen>
    );
  }

  const header = (
    <View className="gap-2.5">
      <Row className="flex-nowrap justify-between">
        <Txt variant="label" tone="link">Step {step} of 3</Txt>
        <Pressable onPress={next} accessibilityRole="button" accessibilityLabel="Skip this step" hitSlop={8} className="active:opacity-70">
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
            body="Everything is encrypted on this device, so the server cannot read it. Stremio, media servers and trackers stay off, and matching titles needs your own free TMDB token."
            selected={mode === 'E2EE'}
            onSelect={() => setMode('E2EE')}
          />
          {mode === 'E2EE' ? (
            <>
              <Field icon="key-round" label="Passphrase" value={pass} onChangeText={setPass} secureTextEntry autoCapitalize="none" placeholder="At least 8 characters" />
              <Row className="flex-nowrap items-start gap-2">
                <Icon name="info" size={16} color={t.muted} />
                <Txt variant="sub" tone="muted" className="flex-1">Forget the passphrase and Strict data cannot be recovered.</Txt>
              </Row>
            </>
          ) : null}
          {error ? <Txt tone="danger">{error}</Txt> : null}
          <Button label="Continue" busy={busy} disabled={busy || (mode === 'E2EE' && !pass)} onPress={() => void continuePrivacy()} className="self-stretch" />
        </>
      ) : null}

      {step === 2 ? (
        <>
          <Illustration name="services" />
          <Txt variant="title">Connect services</Txt>
          <Txt tone="muted">Sign in to the services you use. History syncs on its own after that.</Txt>
          {needsExtension ? <ExtensionCard /> : null}
          <View className="flex-row flex-wrap gap-2">
            {(needsExtension ? [] : STREAMING).map((id) => {
              const brand = BRAND[id];
              const name = PROVIDERS[id]?.name ?? id;
              const on = granted.includes(id);
              const mono = brand?.mono ?? name.charAt(0);
              return (
                <Card key={id} className="w-[48%] p-3" accessibilityLabel={name} onPress={() => (on || busyId ? undefined : void connect(id))}>
                  <Row className="flex-nowrap gap-2.5">
                    <View className="h-9 w-9 items-center justify-center rounded-tile" style={{ backgroundColor: brand?.color ?? t.surface2 }}>
                      <Txt tone={brand ? 'white' : 'text'} weight={800} className={mono.length > 1 ? 'text-[13px]' : 'text-[16px]'}>{mono}</Txt>
                    </View>
                    <View className="min-w-0 flex-1 gap-0.5">
                      <Txt variant="headline" numberOfLines={1} className="text-[15px]">{name}</Txt>
                      <Row className="gap-1">
                        {on ? <Icon name="circle-check" size={14} color={t.good} /> : null}
                        <Txt variant="sub" weight={700} tone={on ? 'good' : 'link'}>{on ? 'Connected' : 'Connect'}</Txt>
                      </Row>
                    </View>
                  </Row>
                </Card>
              );
            })}
          </View>
          {error ? <Txt tone="danger">{error}</Txt> : null}
          <Txt variant="sub" tone="muted">Plex, Jellyfin, Emby, Stremio, Trakt, SIMKL and AniList connect later in You › Integrations.</Txt>
          <Button label="Continue" onPress={next} className="self-stretch" />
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
          <Button label="Finish" onPress={() => setStep(4)} className="self-stretch" />
        </>
      ) : null}
    </Screen>
  );
}
