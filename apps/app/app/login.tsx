import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { Link, Redirect } from 'expo-router';
import { Button, Field, Icon, Illustration, Screen, Segmented, Txt, useTheme } from '@/components/ui';
import { errorText } from '@/lib/errors';
import { useServices } from '@/storage/ServicesProvider';

export default function Login() {
  const s = useServices();
  const t = useTheme();
  const [initialServer] = useState(s.serverUrl); // s.serverUrl is the typed one after a failed sign-in
  const [server, setServer] = useState(initialServer);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [invite, setInvite] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState(0);
  const [advanced, setAdvanced] = useState(false);
  const [created, setCreated] = useState(false);

  if (s.signedIn) return <Redirect href={created ? '/setup' : '/'} />;

  const submit = async (register: boolean) => {
    if (busy) return; // the keyboard's Enter does not know the disabled button
    setBusy(true);
    setError(null);
    try {
      setCreated(register);
      await s.signIn(server.trim(), { email: email.trim(), password, register, inviteCode: register && invite.trim() ? invite.trim() : undefined });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const isDefaultServer = server.trim() === initialServer;

  return (
    <Screen hero={<Illustration name="welcome" />}>
      <Txt variant="largeTitle">ScroSync</Txt>
      <Txt tone="muted">Everything you watch, in one place.</Txt>
      <Segmented items={['Create account', 'Sign in']} value={mode} onChange={setMode} />
      <Field testID="login-email" label="Email" icon="mail" value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="email" keyboardType="email-address" textContentType="username" />
      <Field
        testID="login-password"
        label={mode === 0 ? 'Password (12+ characters)' : 'Password'}
        icon="lock-keyhole"
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        autoComplete="password"
        textContentType="password"
        onSubmitEditing={() => void submit(mode === 0)}
      />
      {mode === 0 ? (
        <Field
          testID="login-invite"
          label="Invite code (if required)"
          icon="key-round"
          value={invite}
          onChangeText={setInvite}
          autoCapitalize="none"
          autoCorrect={false}
        />
      ) : null}
      <Pressable
        testID="login-advanced"
        onPress={() => setAdvanced(!advanced)}
        accessibilityRole="button"
        accessibilityLabel="Advanced"
        accessibilityState={{ expanded: advanced }}
        className="flex-row items-center gap-2 py-1 active:opacity-70"
      >
        <Icon name="server" color={t.link} size={18} />
        <Txt tone="link" weight={600}>Advanced</Txt>
        <Icon name={advanced ? 'chevron-down' : 'chevron-right'} color={t.link} size={18} />
        <View className="flex-1" />
        <Txt variant="sub" tone="muted">{isDefaultServer ? 'Server: default' : server}</Txt>
      </Pressable>
      {advanced ? <Field testID="login-server-url" label="Server URL" icon="server" value={server} onChangeText={setServer} autoCapitalize="none" autoCorrect={false} keyboardType="url" selectTextOnFocus /> : null}
      {mode === 1 ? (
        <Link href="/reset-password" testID="login-forgot" accessibilityRole="link">
          <Txt tone="link" weight={600}>Forgot password?</Txt>
        </Link>
      ) : null}
      {error ? <Txt tone="danger">{error}</Txt> : null}
      <Button
        testID="login-submit"
        label={mode === 0 ? 'Create account' : 'Sign in'}
        onPress={() => void submit(mode === 0)}
        disabled={busy || !email || (mode === 0 ? password.length < 12 : !password)}
        busy={busy}
      />
      <Txt variant="sub" tone="muted">
        This application uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB. TV data from TVmaze and Wikipedia summaries are licensed under CC BY-SA 4.0; Wikidata data is CC0.
      </Txt>
    </Screen>
  );
}
