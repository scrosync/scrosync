import { Platform } from 'react-native';
import * as Crypto from 'expo-crypto';
import {
  ApiClient,
  Library,
  LocalStore,
  SyncEngine,
  fromBase64,
  keysFromMaster,
  parseCanonicalKey,
  showKeyOf,
  toBase64,
  type Keys,
  type Metadata,
} from '@scrosync/core';
import { openDriver } from './driver';
import { METADATA_MAX_AGE_MS } from './compliance';
import { MetadataUnavailableError } from '@/lib/metadataRetry';
import { refreshMetadata } from './metadata';
import { secrets } from './secrets';

// noble's randomBytes needs crypto.getRandomValues, which Hermes does not provide by itself.
const g = globalThis as { crypto?: { getRandomValues?: unknown; randomUUID?: unknown } };
g.crypto ??= {};
g.crypto.getRandomValues ??= Crypto.getRandomValues;
g.crypto.randomUUID ??= Crypto.randomUUID;

export const isWeb = Platform.OS === 'web';
export const REFRESH_KEY = 'refreshToken';
export const MASTER_KEY = 'secret:e2eeMaster';

export interface Services {
  store: LocalStore;
  api: ApiClient;
  engine: SyncEngine;
  library: Library;
  serverUrl: string;
  deviceId: string;
  keys: () => Keys | null;
  setMasterKey: (master: Uint8Array | null) => Promise<void>;
}

let storePromise: Promise<LocalStore> | null = null;
const sharedStore = () => (storePromise ??= openDriver().then((d) => new LocalStore(d).init()));

export async function defaultServerUrl(): Promise<string> {
  return (await secrets.get('serverUrl')) ?? process.env.EXPO_PUBLIC_SERVER_URL ?? (isWeb ? globalThis.location.origin : 'http://localhost:8080');
}

/** Headless-safe: used by the React tree and by the native background task alike. */
export async function createServices(onSignedOut?: () => void): Promise<Services> {
  const store = await sharedStore();
  const serverUrl = await defaultServerUrl();
  let deviceId = await secrets.get('deviceId');
  if (!deviceId) {
    deviceId = `${Platform.OS}-${Crypto.randomUUID()}`;
    await secrets.set('deviceId', deviceId);
  }
  const masterB64 = await secrets.get(MASTER_KEY);
  let keys: Keys | null = masterB64 ? keysFromMaster(fromBase64(masterB64)) : null;
  const api = new ApiClient({
    baseUrl: serverUrl,
    web: isWeb,
    loadRefreshToken: () => secrets.get(REFRESH_KEY),
    saveRefreshToken: (t) => secrets.set(REFRESH_KEY, t),
    onSignedOut,
  });
  const engine = new SyncEngine(store, api, { deviceId, keys: () => keys });
  return {
    store,
    api,
    engine,
    library: new Library(store),
    serverUrl,
    deviceId,
    keys: () => keys,
    async setMasterKey(master) {
      keys = master ? keysFromMaster(master) : null;
      await secrets.set(MASTER_KEY, master ? toBase64(master) : null);
      await engine.unlockNotes();
    },
  };
}

const DAY = 86_400_000;

/** Fetches metadata on-device for library titles that lack it or are older than 24h. */
export async function ensureMetadata(s: Services, limit = 25): Promise<void> {
  await s.store.purgeMetadataCache(METADATA_MAX_AGE_MS);
  const wanted = new Set<string>();
  for (const st of await s.store.states()) {
    if (st.deleted) continue;
    const key = showKeyOf(st.canonicalKey) ?? st.canonicalKey;
    if (parseCanonicalKey(key)?.scheme === 'tmdb') wanted.add(key);
  }
  const cached = new Map((await s.store.allDocs<Metadata>('media_metadata_cache')).map((d) => [d.key, d.data]));
  let fetched = 0;
  let refused = 0;
  for (const key of wanted) {
    if (fetched >= limit) break;
    const meta = cached.get(key);
    if (meta?.refreshedAt && Date.now() - Date.parse(meta.refreshedAt) < DAY) continue;
    const p = parseCanonicalKey(key)!;
    try {
      await refreshMetadata(s, key, p.kind === 'movie' ? 'movie' : 'tv', Number(p.id));
    } catch (e) {
      // One title the databases refuse must not hold back the rest; three refusals mean they are busy for everyone.
      if (e instanceof MetadataUnavailableError && ++refused < 3) continue;
      if (e instanceof MetadataUnavailableError) return; // the next sync carries on from here
      throw e;
    }
    fetched++;
  }
}
