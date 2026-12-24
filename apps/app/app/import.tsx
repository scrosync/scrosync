import { useState } from 'react';
import { exportScroSync } from '@scrosync/resolver';
import { Button, Card, Icon, Row, Screen, Txt, useTheme } from '@/components/ui';
import { errorText } from '@/lib/errors';
import { importFromFile } from '@/lib/importer';
import { saveTextFile } from '@/storage/files';
import { useServices } from '@/storage/ServicesProvider';

/** Imports run on this device and sync like any other change, so they work offline and in Strict E2EE. */
export default function ImportExport() {
  const s = useServices();
  const t = useTheme();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const run = async (f: () => Promise<string | null>) => {
    setBusy(true);
    setFailed(false);
    try {
      setMsg(await f());
    } catch (e) {
      setFailed(true);
      setMsg(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const importFile = () => run(() => importFromFile(s));

  const exportFile = () =>
    run(async () => {
      const backup = await exportScroSync(s.store);
      await saveTextFile(`scrosync-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(backup), 'application/json');
      return `Exported ${backup.watchEvents.length} plays, ${backup.mediaStates.length} titles, ${backup.lists.length} lists.`;
    });

  return (
    <Screen back="You" title="Import and export">
      <Card>
        <Txt variant="section">Import</Txt>
        <Txt variant="sub" tone="muted">
          Trakt JSON (history, watched, ratings, watchlist), Letterboxd CSV (diary, watched, ratings, watchlist), IMDb CSV (ratings,
          watchlist), MyDramaList CSV or a ScroSync backup. One file at a time; importing the same file twice changes nothing.
        </Txt>
        <Button icon="upload" label={busy ? 'Working…' : 'Choose a file'} disabled={busy} onPress={() => void importFile()} />
      </Card>
      {msg ? (
        failed ? (
          <Txt tone="danger">{msg}</Txt>
        ) : (
          <Card tone="accent">
            <Row>
              <Icon name="circle-check" color={t.good} />
              <Txt>{msg}</Txt>
            </Row>
          </Card>
        )
      ) : null}
      <Card>
        <Txt variant="section">Export</Txt>
        <Txt variant="sub" tone="muted">Everything on this device as a ScroSync backup (JSON), including private notes in plain text. Keep it safe.</Txt>
        <Button kind="outline" icon="download" label="Export backup" disabled={busy} onPress={() => void exportFile()} />
      </Card>
    </Screen>
  );
}
