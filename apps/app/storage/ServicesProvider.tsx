import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, Text, View } from 'react-native';
import { localDateBucket, type Metadata, type MediaState, type WatchEvent, type CustomList, type ListItem } from '@stream-sync/core';
import { createServices, ensureMetadata, type Services } from './services';
import { secrets } from './secrets';
import { registerBackgroundSync } from './background';

interface AppServices extends Services {
  signedIn: boolean;
  /** Points the app at another server; returns the rebuilt services to sign in with. Only while signed out. */
  setServerUrl: (url: string) => Promise<Services>;
  markSignedIn: (email: string) => Promise<void>;
  signOut: () => Promise<void>;
  sync: () => Promise<void>;
  syncing: boolean;
  lastError: string | null;
}

const Ctx = createContext<AppServices | null>(null);

export function ServicesProvider({ children }: { children: ReactNode }) {
  const [services, setServices] = useState<Services | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [signedIn, setSignedIn] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const busy = useRef(false);

  const load = useCallback(async () => {
    const s = await createServices(() => setSignedIn(false));
    setServices(s);
    return s;
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const s = await load();
        // Offline-first: a previous sign-in keeps the local library usable even when the server is unreachable.
        setSignedIn((await s.store.getMeta('account')) != null);
      } catch (e) {
        setBootError(e instanceof Error ? e.message : String(e));
      }
    })();
  }, [load]);

  const sync = useCallback(async () => {
    if (!services || busy.current) return;
    busy.current = true;
    setSyncing(true);
    try {
      await services.engine.sync();
      await ensureMetadata(services);
      setLastError(null);
    } catch (e) {
      setLastError(e instanceof Error ? e.message : String(e));
      await services.store.setMeta('lastSyncError', e instanceof Error ? e.message : String(e));
    } finally {
      busy.current = false;
      setSyncing(false);
    }
  }, [services]);

  // Sync on launch, on foreground, and a few seconds after local writes.
  useEffect(() => {
    if (!services || !signedIn) return;
    void sync();
    void registerBackgroundSync().catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = services.store.subscribe(() => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        if ((await services.store.outboxSize()) > 0) void sync();
      }, 3000);
    });
    const app = AppState.addEventListener('change', (state) => state === 'active' && void sync());
    return () => {
      unsub();
      app.remove();
      clearTimeout(timer);
    };
  }, [services, signedIn, sync]);

  if (!services) {
    return bootError ? (
      <View style={{ flex: 1, padding: 24, justifyContent: 'center', gap: 8, backgroundColor: '#0B0B0D' }}>
        <Text style={{ color: '#F4F4F5', fontSize: 18, fontWeight: '700' }}>StreamSync could not start</Text>
        <Text style={{ color: '#9A9AA3', fontSize: 14 }}>{bootError}</Text>
      </View>
    ) : null;
  }
  const value: AppServices = {
    ...services,
    signedIn,
    syncing,
    lastError,
    sync,
    setServerUrl: async (url) => {
      await secrets.set('serverUrl', url.replace(/\/+$/, ''));
      const next = await load();
      setBootError(null);
      return next;
    },
    markSignedIn: async (email) => {
      await services.store.setMeta('account', email);
      setSignedIn(true);
    },
    signOut: async () => {
      await services.api.signOut().catch(() => undefined); // offline sign-out still clears this device
      await services.setMasterKey(null);
      await services.store.clear();
      setSignedIn(false);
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
