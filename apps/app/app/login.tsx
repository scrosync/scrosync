import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { Redirect } from 'expo-router';
import { ApiError } from '@stream-sync/core';
import { Button, Field, Icon, Illustration, Screen, Segmented, Txt, useTheme } from '@/components/ui';
import { useServices } from '@/storage/ServicesProvider';

export default function Login() {
  const s = useServices();
  const t = useTheme();
  const [server, setServer] = useState(s.serverUrl);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState(0);
  const [advanced, setAdvanced] = useState(false);
  const [created, setCreated] = useState(false);

  if (s.signedIn) return <Redirect href={created ? '/setup' : '/'} />;

  const submit = async (register: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const target = server.trim() !== s.serverUrl ? await s.setServerUrl(server.trim()) : s;
      await target.api.signIn(email.trim(), password, register);
      if (register) setCreated(true);
      await s.markSignedIn(email.trim());
    } catch (e) {
      setError(e instanceof ApiError ? e.code : e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const isDefaultServer = server.trim() === s.serverUrl;

  return (
    <Screen hero={<Illustration name="welcome" />}>
      <Txt variant="largeTitle">StreamSync</Txt>
      <Txt tone="muted">Everything you watch, in one place.</Txt>
      <Segmented items={['Create account', 'Sign in']} value={mode} onChange={setMode} />
      <Field label="Email" icon="mail" value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="email" keyboardType="email-address" textContentType="username" />
      <Field
        label={mode === 0 ? 'Password (12+ characters)' : 'Password'}
        icon="lock-keyhole"
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        autoComplete="password"
        textContentType="password"
        onSubmitEditing={() => void submit(mode === 0)}
      />
      <Pressable
        onPress={() => setAdvanced(!advanced)}
        accessibilityRole="button"
        accessibilityState={{ expanded: advanced }}
        style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 }, pressed && { opacity: 0.7 }]}
      >
        <Icon name="server" color={t.link} size={18} />
        <Txt tone="link" weight={600}>Advanced</Txt>
        <Icon name={advanced ? 'chevron-down' : 'chevron-right'} color={t.link} size={18} />
        <View style={{ flex: 1 }} />
        <Txt variant="sub" tone="muted">{isDefaultServer ? 'Server: default' : server}</Txt>
      </Pressable>
      {advanced ? <Field label="Server URL" icon="server" value={server} onChangeText={setServer} autoCapitalize="none" autoCorrect={false} keyboardType="url" /> : null}
      {error ? <Txt tone="danger">{error}</Txt> : null}
      <Button
        label={mode === 0 ? 'Create account' : 'Sign in'}
        onPress={() => void submit(mode === 0)}
        disabled={busy || !email || (mode === 0 ? password.length < 12 : !password)}
        busy={busy}
      />
    </Screen>
  );
}
