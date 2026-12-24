import { useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { Button, Field, Screen, Txt } from '@/components/ui';
import { errorText } from '@/lib/errors';
import { useServices } from '@/storage/ServicesProvider';

/** Without a token it asks for the email; the emailed link adds the token and sets the new password. */
export default function ResetPassword() {
  const s = useServices();
  const { token } = useLocalSearchParams<{ token?: string }>();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      setDone(true);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (token) {
    return (
      <Screen title="New password" back="Back">
        {done ? (
          <>
            <Txt>Password changed. Every device was signed out, so sign in again with the new password.</Txt>
            <Button testID="reset-sign-in" label="Sign in" onPress={() => router.replace('/login')} />
          </>
        ) : (
          <>
            <Field
              testID="reset-password"
              label="New password (12+ characters)"
              icon="lock-keyhole"
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoComplete="new-password"
              textContentType="newPassword"
            />
            {error ? <Txt tone="danger">{error}</Txt> : null}
            <Button
              testID="reset-save"
              label="Save password"
              onPress={() => void run(() => s.api.resetPassword(token, password))}
              disabled={busy || password.length < 12}
              busy={busy}
            />
          </>
        )}
      </Screen>
    );
  }

  return (
    <Screen title="Reset password" back="Sign in">
      {done ? (
        <Txt>If an account uses {email.trim()}, an email with a reset link is on its way. The link works for 1 hour.</Txt>
      ) : (
        <>
          <Txt tone="muted">Enter the email of your account. We send a link to choose a new password.</Txt>
          <Field testID="reset-email" label="Email" icon="mail" value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="email" keyboardType="email-address" textContentType="username" />
          {error ? <Txt tone="danger">{error}</Txt> : null}
          <Button
            testID="reset-send"
            label="Send link"
            onPress={() => void run(() => s.api.requestPasswordReset(email.trim()))}
            disabled={busy || !email.includes('@')}
            busy={busy}
          />
        </>
      )}
    </Screen>
  );
}
