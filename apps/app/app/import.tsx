import { useState } from 'react';
import { applyImport, exportStreamSync, importStreamSync, parseImportFile } from '@stream-sync/resolver';
import { Button, Card, Icon, Row, Screen, Txt, useTheme } from '@/components/ui';
import { pickTextFile, saveTextFile } from '@/storage/files';
import { timeZone, useServices } from '@/storage/ServicesProvider';
import { makeFindImdb, makeResolver } from '@/svod/sources';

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
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const importFile = () =>
    run(async () => {
      const file = await pickTextFile();
      if (!file) return null;
      const parsed = parseImportFile(file.name, file.text);
      if (parsed.source === 'streamsync') return `Restored ${await importStreamSync(s.store, parsed.backup)} rows from the backup.`;
      const r = await applyImport(s.library, s.store, parsed.source, parsed.rows, { resolver: await makeResolver(s), findImdb: await makeFindImdb(s), timeZone });
      return `${file.name}: ${r.plays} plays, ${r.ratings} ratings, ${r.watchlist} watchlist${r.review ? `, ${r.review} to review` : ''}${r.unmatched ? `, ${r.unmatched} unmatched` : ''}.`;
    });

  const exportFile = () =>
    run(async () => {
      const backup = await exportStreamSync(s.store);
      await saveTextFile(`streamsync-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(backup), 'application/json');
      return `Exported ${backup.watchEvents.length} plays, ${backup.mediaStates.length} titles, ${backup.lists.length} lists.`;
    });

  return (
    <Screen back="You" title="Import and export">
      <Card>
        <Txt variant="section">Import</Txt>
        <Txt variant="sub" tone="muted">
          Trakt JSON (history, watched, ratings, watchlist), Letterboxd CSV (diary, watched, ratings, watchlist), IMDb CSV (ratings,
          watchlist) or a StreamSync backup. One file at a time; importing the same file twice changes nothing.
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
        <Txt variant="sub" tone="muted">Everything on this device as a StreamSync backup (JSON), including private notes in plain text. Keep it safe.</Txt>
        <Button kind="outline" icon="download" label="Export backup" disabled={busy} onPress={() => void exportFile()} />
      </Card>
    </Screen>
  );
}
