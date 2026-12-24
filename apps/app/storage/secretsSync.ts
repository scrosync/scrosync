import * as z from 'zod';
import { openSecret, sealSecret } from '@scrosync/core';
import type { Services } from './services';
import { secrets } from './secrets';

/**
 * Generic client-sealed secret sync.
 *
 * Local secret values live under `secret:user:<name>` (Keychain/Keystore on native, sessionStorage on web).
 * Only passphrase-sealed ciphertext goes to `/api/v1/account/secrets/<name>`; the server never sees the
 * passphrase or plaintext. A null sealed value is a tombstone.
 */

const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const INDEX = 'secretSync:names';
const VERSION = 'secretSyncVersion';
const syncedAtKey = (name: string) => `secretSync:${name}:updatedAt`;
/** Not sent yet: '1' for a new value, 'removed' when the user took it away. */
const dirtyKey = (name: string) => `secretSync:${name}:dirty`;
const localKey = (name: string) => `secret:user:${name}`;

const EntrySchema = z.object({ name: z.string(), sealed: z.string().nullish(), updatedAt: z.string().nullish() });
const ListSchema = z.array(EntrySchema);
export type SecretEntry = z.infer<typeof EntrySchema>;

function assertName(name: string) {
  if (!NAME_RE.test(name)) throw new Error('INVALID_SECRET_NAME');
}

async function bump(s: Services): Promise<void> {
  await s.store.setMeta(VERSION, String(Date.now()));
}

async function localNames(s: Services): Promise<string[]> {
  try {
    const raw = await s.store.getMeta(INDEX);
    return raw ? z.array(z.string()).parse(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

async function remember(s: Services, name: string): Promise<void> {
  const names = new Set(await localNames(s));
  if (!names.has(name)) {
    names.add(name);
    await s.store.setMeta(INDEX, JSON.stringify([...names]));
  }
}

async function writeLocal(s: Services, name: string, value: string | null): Promise<void> {
  s.assertLive();
  await secrets.set(localKey(name), value);
  await remember(s, name);
  await bump(s);
}

async function push(s: Services, name: string, value: string | null): Promise<void> {
  const keys = s.keys();
  if (!keys) return;
  const sealed = value == null ? null : sealSecret(keys, name, value);
  const saved = await s.api.request(
    'PUT',
    `/api/v1/account/secrets/${encodeURIComponent(name)}`,
    { sealed },
    EntrySchema,
  );
  await s.store.setMeta(syncedAtKey(name), saved.updatedAt ?? new Date().toISOString());
  await s.store.setMeta(dirtyKey(name), null);
  await bump(s);
}

/** Reads a synced secret from this device without touching the server. */
export async function getSyncedSecret(name: string): Promise<string | null> {
  assertName(name);
  return secrets.get(localKey(name));
}

/**
 * Saves a secret on this device. When the passphrase is unlocked it is sealed and pushed immediately;
 * otherwise it stays local with a dirty flag until the next sync with keys.
 */
export async function saveSyncedSecret(s: Services, name: string, value: string | null): Promise<void> {
  assertName(name);
  const clean = value == null || value === '' ? null : value;
  await writeLocal(s, name, clean);
  await s.store.setMeta(dirtyKey(name), clean ? '1' : 'removed');
  await bump(s);
  if (s.keys()) await syncSecrets(s).catch(() => undefined);
}

export async function deleteSyncedSecret(s: Services, name: string): Promise<void> {
  await saveSyncedSecret(s, name, null);
}

/** Removes local copies on sign-out; the next account on this device starts clean. */
export async function clearSyncedSecrets(s: Services): Promise<void> {
  for (const name of await localNames(s)) await secrets.set(localKey(name), null);
  await s.store.setMeta(INDEX, null);
  await bump(s);
}

/** Pulls all remote secrets and pushes local dirty ones. Requires an unlocked passphrase. */
export async function syncSecrets(s: Services): Promise<void> {
  const keys = s.keys();
  if (!keys) return;

  const dirty = new Set<string>();
  for (const name of await localNames(s)) {
    const mark = await s.store.getMeta(dirtyKey(name));
    if (!mark) continue;
    const value = await secrets.get(localKey(name));
    if (mark === 'removed' || value != null) {
      dirty.add(name);
      await push(s, name, value);
    } else {
      // A new value that is gone was lost with its browser tab, not removed: take the server's copy.
      await s.store.setMeta(dirtyKey(name), null);
    }
  }

  const remote = await s.api.request('GET', '/api/v1/account/secrets', undefined, ListSchema);
  for (const entry of remote) {
    if (!NAME_RE.test(entry.name) || dirty.has(entry.name)) continue;
    const localAt = await s.store.getMeta(syncedAtKey(entry.name));
    const localValue = await secrets.get(localKey(entry.name));
    const remoteNewer = entry.updatedAt != null && (!localAt || entry.updatedAt > localAt);
    if (entry.sealed != null) {
      if (!remoteNewer && localValue != null) continue;
      try {
        const opened = openSecret(keys, entry.name, entry.sealed);
        await writeLocal(s, entry.name, opened);
        await s.store.setMeta(syncedAtKey(entry.name), entry.updatedAt ?? new Date().toISOString());
      } catch {
        // Wrong passphrase or foreign ciphertext: keep the local copy and leave the server copy untouched.
      }
    } else if (remoteNewer) {
      if (localValue != null) await writeLocal(s, entry.name, null);
      await remember(s, entry.name);
      await s.store.setMeta(syncedAtKey(entry.name), entry.updatedAt ?? new Date().toISOString());
      await s.store.setMeta(dirtyKey(entry.name), null);
    }
  }
}

export const SCROBBLE_TOKEN_PREFIX = 'scrobble-api-token.';

export function scrobbleTokenSecretName(tokenId: string): string {
  return `${SCROBBLE_TOKEN_PREFIX}${tokenId}`;
}
