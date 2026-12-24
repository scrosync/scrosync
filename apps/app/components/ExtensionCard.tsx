import { Linking } from 'react-native';
import { PROVIDERS } from '@scrosync/adapters';
import { Button, Card, Txt } from '@/components/ui';
import { EXTENSION_URL } from '@/lib/links';
import { STREAMING } from '@/lib/streaming';

/** Web only: streaming services can be read only from the user's own signed-in browser, through the extension. */
export function ExtensionCard() {
  return (
    <Card>
      <Txt variant="headline">Add the ScroSync browser extension</Txt>
      <Txt variant="sub" tone="muted">
        {STREAMING.map((id) => PROVIDERS[id]!.name).join(', ')} show your history only to your own browser. The extension reads it there, on a computer, and passes it to ScroSync. It never sees your passwords.
      </Txt>
      {EXTENSION_URL ? (
        <>
          <Button icon="external-link" label="Get the extension" className="self-stretch" onPress={() => void Linking.openURL(EXTENSION_URL!)} />
          <Txt variant="sub" tone="muted">Reload this page after you add it.</Txt>
        </>
      ) : (
        <Txt variant="sub" tone="muted">This server does not link to a store page. Ask the person who runs it for the extension, add it, then reload this page.</Txt>
      )}
    </Card>
  );
}
