import { useState } from 'react';
import { Redirect } from 'expo-router';
import { ApiError } from '@stream-sync/core';
import { Button, Card, Field, H1, Row, Screen, T } from '@/components/ui';
import { useServices } from '@/storage/ServicesProvider';

export default function Login() {
  const s = useServices();
  const [server, setServer] = useState(s.serverUrl);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (s.signedIn) return <Redirect href="/" />;

  const submit = async (register: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const target = server.trim() !== s.serverUrl ? await s.setServerUrl(server.trim()) : s;
      await target.api.signIn(email.trim(), password, register);
      await s.markSignedIn(email.trim());
    } catch (e) {
      setError(e instanceof ApiError ? e.code : e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <H1>StreamSync</H1>
      <T muted>Your watch history, synced from your own server.</T>
      <Card>
        <Field label="Server URL" value={server} onChangeText={setServer} autoCapitalize="none" autoCorrect={false} keyboardType="url" />
        <Field label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="email" keyboardType="email-address" textContentType="username" />
        <Field label="Password (12+ characters)" value={password} onChangeText={setPassword} secureTextEntry autoComplete="password" textContentType="password" onSubmitEditing={() => void submit(false)} />
        {error ? <T style={{ color: '#c62828' }}>{error}</T> : null}
        <Row>
          <Button label="Sign in" onPress={() => void submit(false)} disabled={busy || !email || !password} />
          <Button label="Create account" kind="plain" onPress={() => void submit(true)} disabled={busy || !email || password.length < 12} />
        </Row>
      </Card>
    </Screen>
  );
}
