import { PROVIDERS, originsOf } from './providers';

export const WATCHDOG_MS = 45_000;
const ORPHAN_MS = 2 * WATCHDOG_MS;

/** Per-invocation state. Lives in chrome.storage.session (invariant 4), never in service-worker globals. */
interface Invocation {
  tabId: number;
  created: boolean;
  provider: string;
  startedAt: number;
}

interface RunMessage {
  type: 'run';
  provider: string;
  mode: 'incremental' | 'backfill';
  checkpointJson: string | null;
  prevSnapshot: unknown;
}

type PageOutcome = { ok: true; result: unknown } | { ok: false; message: string; security: boolean };

/**
 * Runs inside the provider tab's MAIN world, so requests carry the page's own origin, cookies and headers. Must be
 * self-contained: chrome.scripting serialises it. Each chunk waits for the relay's ack, so 'done' never overtakes data.
 */
export function invokeInPage(provider: string, opts: object, nonce: string): Promise<PageOutcome> {
  let seq = 0;
  const emit = (items: unknown[]) =>
    new Promise<void>((resolve) => {
      const id = ++seq;
      const onAck = (e: MessageEvent) => {
        if (e.source !== window || e.data?.__scrosyncAck !== nonce || e.data.seq !== id) return;
        window.removeEventListener('message', onAck);
        resolve();
      };
      window.addEventListener('message', onAck);
      window.postMessage({ __scrosync: nonce, seq: id, items }, location.origin);
    });
  const api = (globalThis as unknown as { ScroSyncAdapters: { run(p: string, o: object): Promise<unknown> } }).ScroSyncAdapters;
  return api.run(provider, { ...opts, emit }).then(
    (result) => ({ ok: true, result }),
    (e: Error) => ({ ok: false, message: String(e?.message ?? e), security: e?.name === 'SecurityViolationError' }),
  );
}

/** Stateless background logic; chrome is injected so tests can drive it with a fake. */
export function createWorker(chrome: typeof globalThis.chrome, deps: { uuid?: () => string; now?: () => number } = {}) {
  const uuid = deps.uuid ?? (() => crypto.randomUUID());
  const now = deps.now ?? Date.now;
  // Live port handles cannot be persisted; everything needed to clean up after a restart is in storage.session.
  const ports = new Map<string, chrome.runtime.Port>();
  const key = (nonce: string) => `inv:${nonce}`;

  const granted = async () => {
    const out: string[] = [];
    for (const [id, p] of Object.entries(PROVIDERS)) if (await chrome.permissions.contains({ origins: originsOf(p) })) out.push(id);
    return out;
  };

  const originOfPattern = (pattern: string) => /^[a-z]+:\/\/[^/]+/i.exec(pattern)?.[0]?.toLowerCase() ?? null;

  /** Origins whose pages may talk to this extension: externally_connectable (Chrome) or content_scripts matches (Firefox, Safari). */
  const appOrigins = () => {
    const m = chrome.runtime.getManifest() as {
      content_scripts?: { matches?: string[] }[];
      externally_connectable?: { matches?: string[] };
    };
    const patterns = m.content_scripts?.flatMap((c) => c.matches ?? []) ?? m.externally_connectable?.matches ?? [];
    return new Set(patterns.map(originOfPattern).filter((o): o is string => !!o));
  };

  const fromApp = (sender: chrome.runtime.MessageSender | undefined) => {
    if (!sender || sender.id !== chrome.runtime.id) return false;
    const url = sender.url ?? sender.tab?.url;
    if (!url) return false;
    try {
      const origin = new URL(url).origin.toLowerCase();
      // Match patterns ignore ports, so http://localhost/* also allows http://localhost:8081.
      const bare = (o: string) => {
        const u = new URL(o);
        return `${u.protocol}//${u.hostname}`;
      };
      const allowed = appOrigins();
      return allowed.has(origin) || [...allowed].some((a) => bare(a) === bare(origin));
    } catch {
      return false;
    }
  };

  const appReply = async (msg: { type?: string; provider?: string }) => {
    const provider = msg?.provider ? PROVIDERS[msg.provider] : undefined;
    if (msg?.type === 'ping') return { ok: true, version: chrome.runtime.getManifest().version, granted: await granted() };
    // Host permission prompts need a user gesture inside the extension, so the app opens the options page.
    if (msg?.type === 'grant' && provider) return (await chrome.tabs.create({ url: chrome.runtime.getURL(`options.html#${msg.provider}`) }), { ok: true });
    if (msg?.type === 'revoke' && provider) return { ok: await chrome.permissions.remove({ origins: originsOf(provider) }) };
    return { ok: false };
  };

  const cleanup = async (nonce: string, inv: Invocation | undefined) => {
    ports.delete(nonce);
    await chrome.storage.session.remove(key(nonce));
    if (inv?.created) await chrome.tabs.remove(inv.tabId).catch(() => undefined);
  };

  /** A worker restart loses its ports: close any tab we opened for an invocation that can no longer report back. */
  const sweep = async () => {
    const all = (await chrome.storage.session.get(null)) as Record<string, Invocation>;
    for (const [k, inv] of Object.entries(all)) {
      if (k.startsWith('inv:') && (!ports.has(k.slice(4)) || now() - inv.startedAt > ORPHAN_MS)) await cleanup(k.slice(4), inv);
    }
  };

  const waitLoaded = (tabId: number) =>
    new Promise<void>((resolve) => {
      const listener = (id: number, info: chrome.tabs.OnUpdatedInfo) => {
        if (id !== tabId || info.status !== 'complete') return;
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      };
      chrome.tabs.onUpdated.addListener(listener);
      void chrome.tabs.get(tabId).then((t) => t.status === 'complete' && listener(tabId, { status: 'complete' }));
    });

  async function run(port: chrome.runtime.Port, req: RunMessage) {
    const post = (m: object) => {
      try {
        port.postMessage(m);
      } catch {
        // the app went away; cleanup still runs
      }
    };
    const provider = PROVIDERS[req.provider];
    if (!provider) return post({ type: 'error', message: `unknown provider ${req.provider}`, security: false });
    if (!(await chrome.permissions.contains({ origins: originsOf(provider) }))) return post({ type: 'error', message: 'NOT_GRANTED: allow access from the extension options', security: false });
    const nonce = uuid();
    ports.set(nonce, port);
    let inv: Invocation | undefined;
    const work = async (): Promise<PageOutcome> => {
      // Reuse a signed-in provider tab only if it is not playing anything; otherwise a muted background tab of our own.
      const existing = (await chrome.tabs.query({ url: originsOf(provider) })).find((t) => t.id != null && !t.audible && !t.discarded && t.status === 'complete');
      if (existing) {
        inv = { tabId: existing.id!, created: false, provider: req.provider, startedAt: now() };
      } else {
        const tab = await chrome.tabs.create({ url: provider.startUrl, active: false });
        inv = { tabId: tab.id!, created: true, provider: req.provider, startedAt: now() };
        await chrome.storage.session.set({ [key(nonce)]: inv });
        await chrome.tabs.update(tab.id!, { muted: true });
        await waitLoaded(tab.id!);
      }
      await chrome.storage.session.set({ [key(nonce)]: inv });
      const target = { tabId: inv.tabId };
      await chrome.scripting.executeScript({ target, world: 'ISOLATED', files: ['relay.js'] });
      await chrome.scripting.executeScript({ target, world: 'MAIN', files: ['adapters.iife.js'] });
      const [res] = await chrome.scripting.executeScript({
        target,
        world: 'MAIN',
        func: invokeInPage,
        args: [req.provider, { mode: req.mode, checkpointJson: req.checkpointJson, prevSnapshot: req.prevSnapshot }, nonce],
      });
      return (res?.result as PageOutcome | undefined) ?? { ok: false, message: 'no result from page', security: false };
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const out = await Promise.race([work(), new Promise<PageOutcome>((resolve) => (timer = setTimeout(() => resolve({ ok: false, message: '45 s watchdog', security: false }), WATCHDOG_MS)))]);
      post(out.ok ? { type: 'done', invocationId: nonce, result: out.result } : { type: 'error', invocationId: nonce, message: out.message, security: out.security });
    } catch (e) {
      post({ type: 'error', invocationId: nonce, message: e instanceof Error ? e.message : String(e), security: false });
    } finally {
      clearTimeout(timer);
      await cleanup(nonce, inv);
    }
  }

  // Without externally_connectable (Firefox, Safari) any installed extension could call these; the content-script bridge serves the app there.
  if ('externally_connectable' in chrome.runtime.getManifest()) {
    chrome.runtime.onMessageExternal?.addListener((msg, _sender, sendResponse) => {
      // externally_connectable already limits callers to the ScroSync app origins.
      void appReply(msg).then(sendResponse);
      return true;
    });

    chrome.runtime.onConnectExternal?.addListener((port) => {
      port.onMessage.addListener((msg: RunMessage) => {
        if (msg?.type === 'run') void run(port, msg);
      });
    });
  }

  // App-page content-script bridge (Firefox, Safari): same request contract, internal port instead of external.
  chrome.runtime.onConnect?.addListener((port) => {
    if (port.name !== 'app-run') return;
    if (!fromApp(port.sender)) return void port.disconnect();
    port.onMessage.addListener((msg: RunMessage) => {
      if (msg?.type === 'run') void run(port, msg);
    });
  });

  // Relay (isolated world of our own tab) -> app port; and app content-script requests. Only the tab recorded
  // for a nonce may speak for it; only configured app origins may make requests.
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg?.__scrosyncApp) {
      if (!fromApp(sender)) return false;
      void appReply(msg).then(sendResponse);
      return true;
    }
    if (typeof msg?.nonce !== 'string' || !msg.__scrosync) return false;
    void (async () => {
      const inv = ((await chrome.storage.session.get(key(msg.nonce))) as Record<string, Invocation>)[key(msg.nonce)];
      if (!inv || sender.id !== chrome.runtime.id || sender.tab?.id !== inv.tabId) return false;
      ports.get(msg.nonce)?.postMessage({ invocationId: msg.nonce, type: 'chunk', items: msg.items });
      return true;
    })().then(sendResponse);
    return true;
  });

  return { sweep, run };
}
