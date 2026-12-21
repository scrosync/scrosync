import { SvodItemSchema, type RunResult, type SvodItem } from '@stream-sync/adapters';
import * as z from 'zod';
import { TransportError, WATCHDOG_MS, type BridgeMessage, type Transport } from './protocol';

interface Port {
  postMessage(m: unknown): void;
  disconnect(): void;
  onMessage: { addListener(f: (m: BridgeMessage) => void): void };
  onDisconnect: { addListener(f: () => void): void };
}
interface Runtime {
  sendMessage(id: string, msg: unknown, cb: (r: unknown) => void): void;
  connect(id: string, info: { name: string }): Port;
  lastError?: { message?: string };
}

/** Pinned at build time; Chrome matches this extension id, Safari uses browser.runtime with it. */
const EXTENSION_ID = process.env.EXPO_PUBLIC_EXTENSION_ID ?? '';
const chromeRuntime = (): Runtime | undefined => (globalThis as { chrome?: { runtime?: Runtime } }).chrome?.runtime;
const Ping = z.object({ ok: z.literal(true), version: z.string(), granted: z.array(z.string()) });

// Firefox and Safari bridge app pages through a content script using window.postMessage.
const BRIDGE_REQUEST = '__streamsyncBridgeRequest';
const BRIDGE_MESSAGE = '__streamsyncBridgeMessage';
interface Pending {
  resolve: (value: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  onChunk?: (items: SvodItem[]) => void;
}
const pending = new Map<string, Pending>();
let listening = false;

function newId() {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  return c?.randomUUID?.() ?? `bridge-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function settle(id: string, fn: (p: Pending) => void) {
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  clearTimeout(p.timer);
  fn(p);
}

function ensureBridgeListener() {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.origin !== globalThis.location.origin) return;
    const m = e.data as {
      [BRIDGE_MESSAGE]?: boolean;
      id?: unknown;
      kind?: string;
      value?: unknown;
      error?: string;
      items?: unknown[];
      result?: RunResult;
      message?: string;
      security?: boolean;
    } | null;
    if (!m || m[BRIDGE_MESSAGE] !== true || typeof m.id !== 'string') return;
    const id = m.id;
    if (m.kind === 'chunk') {
      const p = pending.get(id);
      if (!p) return;
      const items = z.array(SvodItemSchema).safeParse(m.items);
      if (items.success) p.onChunk?.(items.data);
      else settle(id, (x) => x.reject(new TransportError('malformed chunk', 'page')));
    } else if (m.kind === 'reply') {
      settle(id, (p) => (m.error ? p.reject(new TransportError(m.error, 'unavailable')) : p.resolve(m.value)));
    } else if (m.kind === 'done') {
      settle(id, (p) => p.resolve(m.result));
    } else if (m.kind === 'error') {
      const message = String(m.message ?? 'extension error');
      settle(id, (p) => p.reject(new TransportError(message, m.security ? 'security' : message.startsWith('NOT_GRANTED') ? 'not_granted' : 'page')));
    }
  });
}

function bridgeSend(msg: { type: 'ping' | 'grant' | 'revoke'; provider?: string }): Promise<unknown> {
  ensureBridgeListener();
  if (typeof window === 'undefined') return Promise.reject(new TransportError('StreamSync extension not installed', 'unavailable'));
  const id = newId();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new TransportError('StreamSync extension not installed', 'unavailable'));
    }, 1200);
    pending.set(id, { resolve, reject, timer });
    window.postMessage({ [BRIDGE_REQUEST]: true, id, ...msg }, globalThis.location.origin);
  });
}

function bridgeRun(req: Parameters<Transport['run']>[0], onChunk: (items: SvodItem[]) => void): Promise<RunResult> {
  ensureBridgeListener();
  if (typeof window === 'undefined') return Promise.reject(new TransportError('StreamSync extension not installed', 'unavailable'));
  const id = newId();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new TransportError('extension watchdog', 'timeout'));
    }, WATCHDOG_MS + 15_000);
    pending.set(id, { resolve: (v) => resolve(v as RunResult), reject, onChunk, timer });
    window.postMessage({ [BRIDGE_REQUEST]: true, id, type: 'run', req }, globalThis.location.origin);
  });
}

function send(msg: { type: string; provider?: string }): Promise<unknown> {
  const rt = chromeRuntime();
  if (EXTENSION_ID && rt?.sendMessage) {
    return new Promise((resolve, reject) => {
      rt.sendMessage(EXTENSION_ID, msg, (r) => (rt.lastError ? reject(new TransportError(rt.lastError.message ?? 'extension error', 'unavailable')) : resolve(r)));
    });
  }
  return bridgeSend(msg as { type: 'ping' | 'grant' | 'revoke'; provider?: string });
}

export const transport: Transport = {
  kind: 'extension',
  async status() {
    try {
      const r = Ping.parse(await send({ type: 'ping' }));
      return { available: true, granted: r.granted, detail: `extension ${r.version}` };
    } catch (e) {
      return { available: false, granted: [], detail: e instanceof Error ? e.message : String(e) };
    }
  },
  run(req, onChunk) {
    const rt = chromeRuntime();
    if (!EXTENSION_ID || !rt?.connect) return bridgeRun(req, onChunk);
    return new Promise<RunResult>((resolve, reject) => {
      const port = rt.connect(EXTENSION_ID, { name: 'run' });
      let settled = false;
      const finish = (f: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        f();
        port.disconnect();
      };
      // The extension has its own 45 s watchdog; this one also covers a wedged service worker.
      const timer = setTimeout(() => finish(() => reject(new TransportError('extension watchdog', 'timeout'))), WATCHDOG_MS + 15_000);
      port.onMessage.addListener((m) => {
        if (m.type === 'chunk') {
          const items = z.array(SvodItemSchema).safeParse(m.items);
          if (items.success) onChunk(items.data);
          else finish(() => reject(new TransportError('malformed chunk', 'page')));
        } else if (m.type === 'done') finish(() => resolve(m.result));
        else finish(() => reject(new TransportError(m.message, m.security ? 'security' : (m.message as string).startsWith('NOT_GRANTED') ? 'not_granted' : 'page')));
      });
      port.onDisconnect.addListener(() => finish(() => reject(new TransportError('extension disconnected', 'page'))));
      port.postMessage({ type: 'run', ...req });
    });
  },
  async connect(provider) {
    await send({ type: 'grant', provider });
  },
  async disconnect(provider) {
    await send({ type: 'revoke', provider });
  },
};
