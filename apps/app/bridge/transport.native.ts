import { AppState, Platform } from 'react-native';
import CookieManager from '@preeternal/react-native-cookie-manager';
import { PROVIDERS, type RunResult, type SvodItem } from '@scrosync/adapters';
import { TransportError, type RunRequest, type Transport } from './protocol';

export interface Job {
  id: string;
  req: RunRequest;
  onChunk: (items: SvodItem[]) => void;
  resolve: (r: RunResult) => void;
  reject: (e: Error) => void;
}

interface HostSnapshot {
  job: Job | null;
  login: { provider: string; done: () => void } | null;
}

// FIFO of adapter runs; <SvodHost/> renders the head as the one hidden WebView. One provider at a time.
const jobs: Job[] = [];
let snapshot: HostSnapshot = { job: null, login: null };
const listeners = new Set<() => void>();
const publish = (patch: Partial<HostSnapshot>) => {
  snapshot = { ...snapshot, job: jobs[0] ?? null, ...patch };
  listeners.forEach((l) => l());
};

export const host = {
  subscribe(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
  snapshot: () => snapshot,
  /** Settles the head job (no-op for a stale id) and starts the next one. */
  settle(id: string, outcome: { result: RunResult } | { error: Error }) {
    const job = jobs[0];
    if (!job || job.id !== id) return;
    jobs.shift();
    if ('result' in outcome) job.resolve(outcome.result);
    else job.reject(outcome.error);
    publish({});
  },
};

let seq = 0;

export const transport: Transport = {
  kind: 'native',
  async status() {
    return { available: true, granted: Object.keys(PROVIDERS) };
  },
  run(req, onChunk) {
    // Invariant 2: foreground only. The background task never reaches this module.
    if (AppState.currentState !== 'active') return Promise.reject(new TransportError('app is not in the foreground', 'backgrounded'));
    return new Promise((resolve, reject) => {
      jobs.push({ id: `inv-${Date.now()}-${seq++}-${Math.random().toString(36).slice(2)}`, req, onChunk, resolve, reject });
      publish({});
    });
  },
  connect(provider) {
    return new Promise((resolve) => publish({ login: { provider, done: () => (publish({ login: null }), resolve()) } }));
  },
  async disconnect() {
    // Invariant 3: the cookie manager is touched only here, to sign the WebViews out; cookies are never read.
    // WebViews share one cookie store, so this signs out of every connected service. Runs stop first: an open page
    // could write its cookies back.
    for (const job of [...jobs]) host.settle(job.id, { error: new TransportError('signed out of the streaming services', 'backgrounded') });
    if (Platform.OS === 'ios') {
      await CookieManager.clearAll({ iosCookieStore: 'webKit' });
    } else {
      await CookieManager.removeSessionCookies();
      // Persistent login cookies (most providers) survive removeSessionCookies().
      await CookieManager.clearAll();
    }
  },
};
