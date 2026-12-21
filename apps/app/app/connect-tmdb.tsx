import { useState } from 'react';
import { Linking } from 'react-native';
import { Redirect, router } from 'expo-router';
import { Button, Card, Field, Screen, Txt } from '@/components/ui';
import { saveTmdbToken } from '@/storage/metadataKeys';
import { useLive, useServices } from '@/storage/ServicesProvider';

export default function ConnectTmdb() {
  const s = useServices();
  const hosted = useLive((x) => x.store.getMeta('hosted'));
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!s.signedIn) return <Redirect href="/login" />;
  if (hosted === '0') return <Redirect href="/" />;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await saveTmdbToken(s, token);
      // HostedTmdbGate sends the token screen home once it observes the saved key.
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    await s.signOut();
    router.replace('/login');
  };

  return (
    <Screen title="Connect TMDB">
      <Txt tone="muted">
        Hosted ScroSync uses your own TMDB key. Add a TMDB read access token to continue. Search, matching, artwork and episode details use TMDB with your token.
      </Txt>
      <Card>
        <Txt variant="sub" tone="muted">
          Your token stays on this device and only syncs encrypted with your passphrase. The server never calls TMDB or reads your token.
        </Txt>
        <Field
          icon="key-round"
          label="TMDB read access token"
          value={token}
          onChangeText={setToken}
          secureTextEntry
          autoCapitalize="none"
          onSubmitEditing={() => void save()}
        />
        {error ? <Txt tone="danger">{error}</Txt> : null}
        <Button label={busy ? 'Saving…' : 'Save token'} disabled={busy || !token.trim()} busy={busy} onPress={() => void save()} className="self-stretch" />
        <Button
          kind="outline"
          icon="external-link"
          label="Get a TMDB token"
          className="self-stretch"
          onPress={() => void Linking.openURL('https://www.themoviedb.org/settings/api')}
        />
      </Card>
      <Txt variant="sub" tone="muted">
        Without a token, self-hosted ScroSync falls back to Wikidata, TVmaze and Wikipedia. Hosted accounts require their own token.
      </Txt>
      <Button kind="ghost" label="Sign out" onPress={() => void signOut()} className="self-stretch" />
    </Screen>
  );
}
