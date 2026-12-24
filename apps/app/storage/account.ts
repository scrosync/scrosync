import type { Account } from '@scrosync/core';
import { transport } from '@/bridge/transport';
import { confirm } from '@/lib/media';
import { clearImageCache } from './compliance';
import { clearApiKeys } from './metadataKeys';
import { secrets } from './secrets';
import { clearSyncedSecrets } from './secretsSync';
import { REFRESH_KEY, createServices, endSession, ownsLibrary, type Services } from './services';

export interface Credentials {
  email: string;
  password: string;
  register?: boolean;
  inviteCode?: string;
}

/** Opens the library on this device. Without an owner the keys go: iOS keeps the Keychain when an app is uninstalled. */
export async function openServices(onSignedOut: () => void): Promise<Services> {
  const s = await createServices(onSignedOut);
  if ((await s.store.getMeta('account')) == null) {
    await clearApiKeys();
    await secrets.set(REFRESH_KEY, null);
    await s.setMasterKey(null);
  }
  return s;
}

/** Starts over on the same library, so nothing the earlier session still has in flight can write, push or sign out. */
export async function openSession(onSignedOut: () => void, server?: string): Promise<Services> {
  endSession();
  if (server) await secrets.set('serverUrl', server.replace(/\/+$/, ''));
  return openServices(onSignedOut);
}

/** Changes that exist only on this device: not sent yet, refused by the server, or notes that wait for a passphrase. */
export async function unsentChanges(s: Services): Promise<number> {
  const notes = s.keys() ? [] : (await s.store.states()).filter((x) => !x.deleted && x.notes && !x.encryptedNotes);
  return (await s.store.outboxSize()) + (await s.store.allDocs('sync_set_aside')).length + notes.length;
}

/** Signs in on a fresh session. The library stays for its owner; for anyone else the device is emptied first. */
export async function signInTo(s: Services, c: Credentials): Promise<void> {
  try {
    await enter(s, c);
  } catch (e) {
    // The library here still belongs to its server: a mistyped address must not stay for the next start.
    const server = await s.store.getMeta('accountServer');
    if (server) await secrets.set('serverUrl', server);
    throw e;
  }
}

async function enter(s: Services, c: Credentials): Promise<void> {
  await s.api.signIn(c.email, c.password, c.register, c.inviteCode);
  const account = await s.api.request<Account>('GET', '/api/v1/account');
  const owns = await ownsLibrary(s, account);
  if (owns === false) {
    const earlier = await s.store.getMeta('account');
    const unsent = await unsentChanges(s);
    if (unsent > 0 && !(await confirm('Switch account?', `This device holds ${unsent} change(s) of ${earlier} that have not synced yet. They will be lost.`))) {
      await s.api.signOut();
      const server = await s.store.getMeta('accountServer');
      throw new Error(`Nothing was deleted. Sign in as ${earlier}${server ? ` on ${server}` : ''} to sync those changes first.`);
    }
    await emptyDevice(s);
  } else if (owns && ![null, account.id].includes(await s.store.getMeta('accountId'))) {
    // Same person on a server that was set up again: it has none of this library, and its revisions start over.
    await s.store.requeueAll();
    await s.store.setMeta('sinceRev', '0');
  }
  await s.store.setMeta('accountId', account.id);
  await s.store.setMeta('accountServer', s.serverUrl);
  await s.store.setMeta('account', c.email);
}

/** Signs out and empties this device. Works offline too. */
export async function signOutOf(s: Services): Promise<void> {
  await s.api.signOut().catch(() => undefined);
  await emptyDevice(s);
}

async function emptyDevice(s: Services): Promise<void> {
  await clearApiKeys().catch(() => undefined);
  await clearSyncedSecrets(s).catch(() => undefined);
  // The streaming logins live in the app's own browser. On web they are the user's normal tabs and stay.
  if (transport.kind === 'native') await transport.disconnect('').catch(() => undefined);
  await s.setMasterKey(null);
  await s.store.clear();
  await clearImageCache();
}
