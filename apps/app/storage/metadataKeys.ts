import { z } from 'zod';
import { open, seal } from '@scrosync/core';
import type { Services } from './services';
import { secrets } from './secrets';

export const TMDB_TOKEN = 'secret:tmdbToken';
const SYNCED_AT = 'metadataKeysUpdatedAt';
const DIRTY = 'metadataKeysDirty';
const VERSION = 'metadataKeysVersion';

const bump = (s: Services) => s.store.setMeta(VERSION, String(Date.now()));

export interface ApiKeys {
  tmdbToken: string | null;
}

const EnvelopeSchema = z.object({ sealed: z.string().nullish(), updatedAt: z.string().nullish() });
const PayloadSchema = z.object({ tmdbToken: z.string().nullish() });

export async function localApiKeys(): Promise<ApiKeys> {
  return { tmdbToken: await secrets.get(TMDB_TOKEN) };
}

async function writeLocal(keys: ApiKeys): Promise<void> {
  await secrets.set(TMDB_TOKEN, keys.tmdbToken || null);
}

async function push(s: Services, keys: ApiKeys): Promise<void> {
  const enc = s.keys();
  if (!enc) return;
  const sealed = keys.tmdbToken ? seal(enc, JSON.stringify({ tmdbToken: keys.tmdbToken })) : null;
  const saved = await s.api.request(
    'PUT',
    '/api/v1/account/metadata-keys',
    { sealed },
    z.object({ updatedAt: z.string() }),
  );
  await s.store.setMeta(SYNCED_AT, saved.updatedAt);
  await s.store.setMeta(DIRTY, null);
  await bump(s);
}

/**
 * Syncs the user's TMDB token through the server. The server only stores the XChaCha20-Poly1305
 * ciphertext sealed with the user's passphrase-derived key; it cannot read the token. Without an unlocked
 * passphrase the key stays on this device. Removing the token sends a tombstone that clears the server copy.
 */
export async function syncMetadataKeys(s: Services): Promise<void> {
  const enc = s.keys();
  if (!enc) return;
  const local = await localApiKeys();
  if ((await s.store.getMeta(DIRTY)) === '1') {
    await push(s, local);
    return;
  }
  const remote = await s.api.request('GET', '/api/v1/account/metadata-keys', undefined, EnvelopeSchema);
  const syncedAt = await s.store.getMeta(SYNCED_AT);
  const remoteAt = remote.updatedAt ? Date.parse(remote.updatedAt) : NaN;
  const syncedMs = syncedAt ? Date.parse(syncedAt) : NaN;
  const remoteNewer = Number.isFinite(remoteAt) && (!Number.isFinite(syncedMs) || remoteAt > syncedMs);
  if (remote.sealed == null) {
    if (remote.updatedAt != null) {
      // Tombstone from another device: clear the local key instead of uploading it again.
      if (remoteNewer && local.tmdbToken) {
        await writeLocal({ tmdbToken: null });
        await bump(s);
      }
      if (remoteNewer) await s.store.setMeta(SYNCED_AT, remote.updatedAt);
      return;
    }
    if (local.tmdbToken) await push(s, local);
    return;
  }
  if (remote.updatedAt != null && !remoteNewer) return;
  try {
    const parsed = PayloadSchema.parse(JSON.parse(open(enc, remote.sealed)));
    await writeLocal({ tmdbToken: parsed.tmdbToken ?? null });
    await s.store.setMeta(SYNCED_AT, remote.updatedAt ?? new Date().toISOString());
    await bump(s);
  } catch {
    // Wrong passphrase: keep the local key and leave the server copy untouched.
  }
}

/** Saves the TMDB token on this device and tries to sync it immediately when the passphrase is unlocked. */
export async function saveTmdbToken(s: Services, value: string | null): Promise<void> {
  const clean = value?.trim() ? value.trim() : null;
  await secrets.set(TMDB_TOKEN, clean);
  await s.store.setMeta(DIRTY, '1');
  await bump(s);
  if (s.keys()) await syncMetadataKeys(s).catch(() => undefined);
}

/** Removes the user's API key on sign-out so the next account starts clean. */
export async function clearApiKeys(): Promise<void> {
  await secrets.set(TMDB_TOKEN, null);
}
