import { useState } from 'react';
import { applyImport, exportStreamSync, importStreamSync, parseImportFile } from '@stream-sync/resolver';
import { Button, Card, H2, Screen, T } from '@/components/ui';
import { pickTextFile, saveTextFile } from '@/storage/files';
import { timeZone, useServices } from '@/storage/ServicesProvider';
import { makeFindImdb, makeResolver } from '@/svod/sources';

/** Imports run on this device and sync like any other change, so they work offline and in Strict E2EE. */
export default function ImportExport() {
  const s = useServices();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const run = async (f: () => Promise<string>) => {
    setBusy(true);
    try {
      setMsg(await f());
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const importFile = () =>
    run(async () => {
      const file = await pickTextFile();
      if (!file) return 'No file chosen.';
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
    <Screen>
      <Card>
        <H2>Import</H2>
        <T muted>
          Trakt JSON (history, watched, ratings, watchlist), Letterboxd CSV (diary, watched, ratings, watchlist), IMDb CSV (ratings,
          watchlist) or a StreamSync backup. One file at a time; importing the same file twice changes nothing.
        </T>
        <Button label={busy ? 'Working…' : 'Choose a file'} disabled={busy} onPress={() => void importFile()} />
      </Card>
      <Card>
        <H2>Export</H2>
        <T muted>Everything on this device as a StreamSync backup (JSON), including private notes in plain text. Keep it safe.</T>
        <Button kind="plain" label="Export backup" disabled={busy} onPress={() => void exportFile()} />
      </Card>
      {msg ? <T>{msg}</T> : null}
    </Screen>
  );
}
