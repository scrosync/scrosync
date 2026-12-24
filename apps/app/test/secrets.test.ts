import { beforeEach, expect, it } from 'vitest';
import { openSession, signInTo } from '../storage/account';
import { localApiKeys, saveTmdbToken, syncMetadataKeys } from '../storage/metadataKeys';
import { deleteSyncedSecret, getSyncedSecret, saveSyncedSecret, syncSecrets } from '../storage/secretsSync';
import { createServices, type Services } from '../storage/services';
import { device, fakeServer } from './device';

const NAME = 'scrobble-api-token.1';
let server: ReturnType<typeof fakeServer>;
let s: Services;
beforeEach(async () => {
  server = fakeServer();
  server.intercept = (url) => (url.startsWith('https://api.themoviedb.org/') ? new Response('{}') : undefined);
  await (await createServices()).store.clear();
  device.keychain.clear();
  s = await openSession(() => undefined);
  await signInTo(s, { email: 'a@x.test', password: 'pw' });
});
const unlock = () => s.setMasterKey(new Uint8Array(32).fill(3));
const sync = async () => {
  await syncMetadataKeys(s);
  await syncSecrets(s);
};
/** On web both live in the tab only: closing it loses them, while the database stays. */
const closeTab = async () => {
  device.keychain.delete('secret.tmdbToken');
  device.keychain.delete(`secret.user.${NAME}`);
  await s.setMasterKey(null);
};
const local = async () => [(await localApiKeys()).tmdbToken, await getSyncedSecret(NAME)];
const onServer = () => [server.account('a@x.test').keys.sealed != null, server.account('a@x.test').secrets.get(NAME)?.sealed != null];

it('unlocking brings tokens back and never deletes them because a tab was closed', async () => {
  await unlock();
  await saveTmdbToken(s, 'TMDB');
  await saveSyncedSecret(s, NAME, 'SCROBBLE');
  expect(onServer()).toEqual([true, true]);

  // Saved again without the passphrase, then the tab is closed before it could sync.
  await s.setMasterKey(null);
  await saveTmdbToken(s, 'TMDB');
  await saveSyncedSecret(s, NAME, 'SCROBBLE');
  await closeTab();
  await unlock();
  await sync();
  expect(onServer()).toEqual([true, true]);
  expect(await local()).toEqual(['TMDB', 'SCROBBLE']);

  // Nothing changed since the last sync: a new tab still gets them.
  await closeTab();
  await unlock();
  await sync();
  expect(await local()).toEqual(['TMDB', 'SCROBBLE']);
});

it('removing a token still removes it on every device, also when it was removed while locked', async () => {
  await unlock();
  await saveTmdbToken(s, 'TMDB');
  await saveSyncedSecret(s, NAME, 'SCROBBLE');
  await s.setMasterKey(null);
  await saveTmdbToken(s, null);
  await deleteSyncedSecret(s, NAME);
  await unlock();
  await sync();
  expect(onServer()).toEqual([false, false]);
  await sync();
  expect(await local()).toEqual([null, null]);
});

it('a token saved while locked reaches the server after unlocking', async () => {
  await saveTmdbToken(s, 'TMDB');
  await saveSyncedSecret(s, NAME, 'SCROBBLE');
  expect(onServer()).toEqual([false, false]);
  await unlock();
  await sync();
  expect(onServer()).toEqual([true, true]);
});
