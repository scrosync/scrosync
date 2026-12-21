import { z } from 'zod';
import { open, seal } from '@stream-sync/core';
import type { Services } from './services';
import { secrets } from './secrets';

export const TMDB_TOKEN = 'secret:tmdbToken';
export const OMDB_KEY = 'secret:omdbKey';
const SYNCED_AT = 'metadataKeysUpdatedAt';
const DIRTY = 'metadataKeysDirty';
const VERSION = 'metadataKeysVersion';

const bump = (s: Services) => s.store.setMeta(VERSION, String(Date.now()));

export interface ApiKeys {
  tmdbToken: string | null;
  omdbKey: string | null;
}

const EnvelopeSchema = z.object({ sealed: z.string().nullish(), updatedAt: z.string().nullish() });
const PayloadSchema = z.object({ tmdbToken: z.string().nullish(), omdbKey: z.string().nullish() });

export async function localApiKeys(): Promise<ApiKeys> {
  return { tmdbToken: await secrets.get(TMDB_TOKEN), omdbKey: await secrets.get(OMDB_KEY) };
}

async function writeLocal(keys: ApiKeys): Promise<void> {
  await secrets.set(TMDB_TOKEN, keys.tmdbToken || null);
  await secrets.set(OMDB_KEY, keys.omdbKey || null);
}

async function push(s: Services, keys: ApiKeys): Promise<void> {
  const enc = s.keys();
  if (!enc) return;
  const saved = await s.api.request(
    'PUT',
    '/api/v1/account/metadata-keys',
    { sealed: seal(enc, JSON.stringify({ tmdbToken: keys.tmdbToken || null, omdbKey: keys.omdbKey || null })) },
    z.object({ updatedAt: z.string() }),
  );
  await s.store.setMeta(SYNCED_AT, saved.updatedAt);
  await s.store.setMeta(DIRTY, null);
  await bump(s);
}

/**
 * Syncs the user's TMDB token and OMDb key through the server. The server only stores the XChaCha20-Poly1305
 * ciphertext sealed with the user's passphrase-derived key; it cannot read either key. Without an unlocked
 * passphrase the keys stay on this device.
 */
export async function syncMetadataKeys(s: Services): Promise<void> {
  const enc = s.keys();
  if (!enc) return;
  const local = await localApiKeys();
  const hasLocal = Boolean(local.tmdbToken || local.omdbKey);
  if ((await s.store.getMeta(DIRTY)) === '1') {
    await push(s, local);
    return;
  }
  const remote = await s.api.request('GET', '/api/v1/account/metadata-keys', undefined, EnvelopeSchema);
  const syncedAt = await s.store.getMeta(SYNCED_AT);
  if (remote.sealed) {
    if (syncedAt && remote.updatedAt && remote.updatedAt <= syncedAt) return;
    try {
      const parsed = PayloadSchema.parse(JSON.parse(open(enc, remote.sealed)));
      await writeLocal({ tmdbToken: parsed.tmdbToken ?? null, omdbKey: parsed.omdbKey ?? null });
      await s.store.setMeta(SYNCED_AT, remote.updatedAt ?? new Date().toISOString());
      await bump(s);
    } catch {
      // Wrong passphrase or an old payload: keep the local keys and leave the server copy untouched.
    }
    return;
  }
  if (hasLocal) await push(s, local);
}

/** Saves one API key on this device and tries to sync it immediately when the passphrase is unlocked. */
export async function saveApiKey(s: Services, field: keyof ApiKeys, value: string | null): Promise<void> {
  const clean = value?.trim() ? value.trim() : null;
  await secrets.set(field === 'tmdbToken' ? TMDB_TOKEN : OMDB_KEY, clean);
  await s.store.setMeta(DIRTY, '1');
  await bump(s);
  if (s.keys()) await syncMetadataKeys(s).catch(() => undefined);
}
