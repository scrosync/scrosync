import { SvodItemSchema, type RunResult } from '@stream-sync/adapters';
import * as z from 'zod';
import { isTauri } from '@/storage/runtime';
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

/** Pinned at build time; the extension's externally_connectable lists this app's origin. */
const EXTENSION_ID = process.env.EXPO_PUBLIC_EXTENSION_ID ?? '';
const runtime = (): Runtime | undefined => (globalThis as { chrome?: { runtime?: Runtime } }).chrome?.runtime;
const Ping = z.object({ ok: z.literal(true), version: z.string(), granted: z.array(z.string()) });

function send(msg: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const rt = runtime();
    if (!EXTENSION_ID || !rt?.sendMessage) return reject(new TransportError('StreamSync extension not installed', 'unavailable'));
    rt.sendMessage(EXTENSION_ID, msg, (r) => (rt.lastError ? reject(new TransportError(rt.lastError.message ?? 'extension error', 'unavailable')) : resolve(r)));
  });
}

const DESKTOP_UNAVAILABLE = 'Streaming service sync needs the StreamSync Chrome extension and is not available in the desktop app yet.';

export const transport: Transport = {
  kind: 'extension',
  async status() {
    if (isTauri) return { available: false, granted: [], detail: DESKTOP_UNAVAILABLE };
    try {
      const r = Ping.parse(await send({ type: 'ping' }));
      return { available: true, granted: r.granted, detail: `extension ${r.version}` };
    } catch (e) {
      return { available: false, granted: [], detail: e instanceof Error ? e.message : String(e) };
    }
  },
  run(req, onChunk) {
    if (isTauri) return Promise.reject(new TransportError(DESKTOP_UNAVAILABLE, 'unavailable'));
    return new Promise<RunResult>((resolve, reject) => {
      const rt = runtime();
      if (!EXTENSION_ID || !rt?.connect) return reject(new TransportError('StreamSync extension not installed', 'unavailable'));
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
    if (isTauri) throw new TransportError(DESKTOP_UNAVAILABLE, 'unavailable');
    await send({ type: 'grant', provider });
  },
  async disconnect(provider) {
    await send({ type: 'revoke', provider });
  },
};
