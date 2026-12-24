import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, View } from 'react-native';
import { localDateBucket, type Metadata, type MediaState, type WatchEvent, type CustomList, type ListItem } from '@scrosync/core';
import { Button, Txt } from '@/components/ui';
import { errorCode, errorText } from '@/lib/errors';
import { openServices, openSession, signInTo, signOutOf, type Credentials } from './account';
import { maintainLocalCache } from './compliance';
import { AlreadyOpenError } from './driver';
import { syncMetadataKeys } from './metadataKeys';
import { ensureMetadata, isWeb, type Services } from './services';
import { syncSecrets } from './secretsSync';
import { registerBackgroundSync } from './background';
import { createSyncQueue } from './syncQueue';

interface AppServices extends Services {
  signedIn: boolean;
  signIn: (server: string, credentials: Credentials) => Promise<void>;
  signOut: () => Promise<void>;
  sync: () => Promise<void>;
  syncing: boolean;
  /** Why the last sync failed: the code screens react to, and the sentence they show. */
  lastError: { code: string; text: string } | null;
}

async function syncAll(s: Services): Promise<void> {
  await s.engine.sync();
  await maintainLocalCache(s).catch(() => undefined);
  await syncMetadataKeys(s).catch(() => undefined);
  await syncSecrets(s).catch(() => undefined);
  if ((await s.store.outboxSize()) > 0) return; // changed meanwhile: the queue sends that first and then comes back here
  await ensureMetadata(s);
}

const Ctx = createContext<AppServices | null>(null);

/** Shown in place of the app when the library on this device cannot be opened. */
function OpenFailed({ error, retry }: { error: unknown; retry: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const otherTab = error instanceof AlreadyOpenError;
  return (
    <View className="flex-1 items-center justify-center gap-3 bg-bg p-6">
      <Txt variant="section" center accessibilityRole="header">{otherTab ? 'ScroSync is open in another tab' : 'ScroSync could not open your library'}</Txt>
      <Txt tone="muted" center>{otherTab ? 'Use that tab, or close it and try again here.' : errorText(error)}</Txt>
      <Button
        label="Retry"
        busy={busy}
        onPress={() => {
          setBusy(true);
          void retry().finally(() => setBusy(false));
        }}
      />
    </View>
  );
}

export function ServicesProvider({ children }: { children: ReactNode }) {
  const [services, setServices] = useState<Services | null>(null);
  const [openError, setOpenError] = useState<unknown>(null);
  const [signedIn, setSignedIn] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [lastError, setLastError] = useState<AppServices['lastError']>(null);
  const queue = useRef<ReturnType<typeof createSyncQueue> | null>(null);

  const load = useCallback(async () => {
    try {
      const s = await openServices(() => setSignedIn(false));
      await maintainLocalCache(s).catch(() => undefined);
      // Offline-first: a previous sign-in keeps the local library usable even when the server is unreachable.
      // Resolve it before publishing services so route guards do not redirect deep links while auth loads.
      const signedIn = (await s.store.getMeta('account')) != null;
      setSignedIn(signedIn);
      setServices(s);
    } catch (e) {
      setOpenError(e);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Sync on launch, on foreground, and a few seconds after local writes.
  useEffect(() => {
    if (!services || !signedIn) return;
    let current = true; // a sync that outlives its session must not report into the next one
    const next = createSyncQueue(
      async () => {
        setSyncing(true);
        try {
          await syncAll(services);
          if (current) setLastError(null);
          return null;
        } catch (e) {
          const code = errorCode(e);
          if (current) setLastError({ code, text: errorText(e) });
          await services.store.setMeta('lastSyncError', code).catch(() => undefined); // not when the session ended
          return code;
        } finally {
          if (current) setSyncing(false);
        }
      },
      () => services.store.outboxSize(),
    );
    queue.current = next;
    void next.now();
    void registerBackgroundSync().catch(() => undefined);
    const unsub = services.store.subscribe(next.changed);
    const app = AppState.addEventListener('change', (state) => state === 'active' && void next.now());
    const online = () => void next.now();
    if (isWeb) window.addEventListener('online', online);
    return () => {
      current = false;
      setSyncing(false);
      next.close();
      unsub();
      app.remove();
      if (isWeb) window.removeEventListener('online', online);
    };
  }, [services, signedIn]);
  const sync = useCallback(async () => await queue.current?.now(), []);

  if (!services) return openError ? <OpenFailed error={openError} retry={load} /> : null;
  const value: AppServices = {
    ...services,
    signedIn,
    syncing,
    lastError,
    sync,
    signIn: async (server, credentials) => {
      const s = await openSession(() => setSignedIn(false), server);
      setLastError(null);
      setServices(s); // also when signing in fails: the earlier services no longer work
      await signInTo(s, credentials);
      setSignedIn(true);
    },
    signOut: async () => {
      const s = await openSession(() => setSignedIn(false));
      try {
        await signOutOf(s);
        setSignedIn(false);
      } finally {
        setLastError(null);
        setServices(s);
      }
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useServices(): AppServices {
  const s = useContext(Ctx);
  if (!s) throw new Error('useServices outside ServicesProvider');
  return s;
}

/** Re-runs a store query whenever local data changes. */
export function useLive<T>(query: (s: AppServices) => Promise<T>, deps: unknown[] = []): T | undefined {
  const s = useServices();
  const [value, setValue] = useState<T>();
  useEffect(() => {
    let alive = true;
    const run = () => void query(s).then((v) => alive && setValue(v));
    run();
    const unsub = s.store.subscribe(run);
    return () => {
      alive = false;
      unsub();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.store, ...deps]);
  return value;
}

export const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
export const today = () => localDateBucket(new Date(), timeZone);

export interface LibraryData {
  states: MediaState[];
  events: WatchEvent[];
  meta: Map<string, Metadata>;
  lists: CustomList[];
  items: ListItem[];
}

/** Everything the dashboard screens compute from, loaded in one pass. */
export function useLibrary(): LibraryData | undefined {
  return useLive(async (s) => {
    const [states, events, docs, lists, items] = await Promise.all([
      s.store.states(),
      s.store.all('watch_events'),
      s.store.allDocs<Metadata>('media_metadata_cache'),
      s.store.all('custom_lists'),
      s.store.all('list_items'),
    ]);
    return {
      states: states.filter((x) => !x.deleted),
      events: events.filter((x) => !x.deleted),
      meta: new Map(docs.map((d) => [d.key, d.data])),
      lists: lists.filter((x) => !x.deleted),
      items: items.filter((x) => !x.deleted),
    };
  });
}
