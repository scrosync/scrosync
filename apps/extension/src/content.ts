import { ext } from './api';

/**
 * App-page bridge for Firefox and Safari, where web pages cannot call runtime.sendMessage directly.
 * Only injected on StreamSync app origins (content_scripts matches). Uses window.postMessage between
 * the page and this isolated-world content script; the background worker still validates the sender.
 */
interface RunRequest {
  provider: string;
  mode: 'incremental' | 'backfill';
  checkpointJson: string | null;
  prevSnapshot: unknown;
}

const REQUEST = '__streamsyncBridgeRequest';
const MESSAGE = '__streamsyncBridgeMessage';

function post(id: string, payload: Record<string, unknown>) {
  window.postMessage({ [MESSAGE]: true, id, ...payload }, location.origin);
}

const openRuns = new Map<string, () => void>();

window.addEventListener('message', (e) => {
  if (e.source !== window || e.origin !== location.origin) return;
  const m = e.data as
    | { [REQUEST]?: boolean; id?: unknown; type?: string; provider?: string; req?: RunRequest }
    | null;
  if (!m || m[REQUEST] !== true || typeof m.id !== 'string') return;
  const id = m.id;

  if (m.type === 'ping' || m.type === 'grant' || m.type === 'revoke') {
    ext.runtime
      .sendMessage({ __streamsyncApp: true, type: m.type, provider: m.provider })
      .then(
        (value) => post(id, { kind: 'reply', value }),
        (e) => post(id, { kind: 'reply', error: String(e?.message ?? e) }),
      );
    return;
  }

  if (m.type !== 'run' || !m.req) return;
  const port = ext.runtime.connect({ name: 'app-run' });
  const close = () => {
    if (!openRuns.delete(id)) return;
    try {
      port.disconnect();
    } catch {
      // already gone
    }
  };
  openRuns.set(id, close);
  port.onMessage.addListener((msg: { type?: string; items?: unknown[]; result?: unknown; message?: string; security?: boolean }) => {
    if (!openRuns.has(id)) return;
    if (msg.type === 'chunk') post(id, { kind: 'chunk', items: msg.items });
    else if (msg.type === 'done') {
      close();
      post(id, { kind: 'done', result: msg.result });
    } else if (msg.type === 'error') {
      close();
      post(id, { kind: 'error', message: msg.message, security: !!msg.security });
    }
  });
  port.onDisconnect.addListener(() => {
    if (!openRuns.has(id)) return;
    openRuns.delete(id);
    post(id, { kind: 'error', message: 'extension disconnected', security: false });
  });
  try {
    port.postMessage({ type: 'run', ...m.req });
  } catch (e) {
    close();
    post(id, { kind: 'error', message: String((e as Error)?.message ?? e), security: false });
  }
});
