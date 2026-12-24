import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain build script without types
import { manifest } from '../build.mjs';
import { WATCHDOG_MS, createWorker, invokeInPage } from '../src/worker';

type Listener = (...args: any[]) => unknown;
const event = () => {
  const ls: Listener[] = [];
  return { addListener: (l: Listener) => ls.push(l), removeListener: (l: Listener) => ls.splice(ls.indexOf(l), 1), fire: (...a: unknown[]) => ls.map((l) => l(...a)), ls };
};

interface Tab { id: number; url: string; audible?: boolean; status: string; discarded?: boolean; muted?: boolean; active?: boolean }

/** Just enough of chrome.* for the worker, recording every privileged call. */
function fakeChrome(opts: { tabs?: Tab[]; granted?: boolean; page?: (args: unknown[]) => unknown; browser?: 'chrome' | 'firefox' | 'safari' }) {
  const session = new Map<string, unknown>();
  const tabs = new Map((opts.tabs ?? []).map((t) => [t.id, { ...t }]));
  const log: string[] = [];
  let nextId = 100;
  const ev = { onMessageExternal: event(), onConnectExternal: event(), onConnect: event(), onMessage: event(), onUpdated: event() };
  const chrome = {
    runtime: {
      id: 'ext',
      getManifest: () => manifest(opts.browser ?? 'chrome', { origins: [] }),
      getURL: (p: string) => `chrome-extension://ext/${p}`,
      onMessageExternal: ev.onMessageExternal,
      onConnectExternal: ev.onConnectExternal,
      onConnect: ev.onConnect,
      onMessage: ev.onMessage,
    },
    permissions: { contains: async () => opts.granted ?? true, remove: async () => true },
    storage: {
      session: {
        get: async (k: string | null) => (k == null ? Object.fromEntries(session) : session.has(k) ? { [k]: session.get(k) } : {}),
        set: async (o: Record<string, unknown>) => void Object.entries(o).forEach(([k, v]) => session.set(k, v)),
        remove: async (k: string) => void session.delete(k),
      },
    },
    tabs: {
      query: async () => [...tabs.values()],
      get: async (id: number) => tabs.get(id)!,
      create: async (p: { url: string; active: boolean }) => {
        const t = { id: nextId++, url: p.url, status: 'loading', active: p.active };
        tabs.set(t.id, t);
        log.push(`create ${p.url} active=${p.active}`);
        setTimeout(() => ((t.status = 'complete'), ev.onUpdated.fire(t.id, { status: 'complete' })), 0);
        return t;
      },
      update: async (id: number, p: { muted: boolean }) => (log.push(`update ${id} muted=${p.muted}`), Object.assign(tabs.get(id)!, p)),
      remove: async (id: number) => (log.push(`remove ${id}`), tabs.delete(id)),
      onUpdated: ev.onUpdated,
    },
    scripting: {
      executeScript: async (i: { target: { tabId: number }; world: string; files?: string[]; func?: unknown; args?: unknown[] }) => {
        log.push(`exec ${i.target.tabId} ${i.world} ${i.files?.join(',') ?? 'func'}`);
        return i.func ? [{ result: await opts.page?.(i.args!) }] : [{ result: undefined }];
      },
    },
  };
  const port = () => {
    const sent: any[] = [];
    const onMessage = event();
    return { sent, onMessage, p: { postMessage: (m: unknown) => sent.push(m), onMessage, onDisconnect: event() } };
  };
  return { chrome: chrome as unknown as typeof globalThis.chrome, ev, log, session, tabs, port };
}

const runMsg = { type: 'run', provider: 'netflix', mode: 'incremental', checkpointJson: null, prevSnapshot: null };
const ok = { ok: true, result: { release: { status: 'COOLDOWN' } } };

describe('MV3 service worker', () => {
  afterEach(() => vi.useRealTimers());

  it('reuses a silent signed-in tab, injects relay (isolated) + bundle and invocation (MAIN), never closes it', async () => {
    const f = fakeChrome({ tabs: [{ id: 7, url: 'https://www.netflix.com/browse', status: 'complete' }], page: async () => ok });
    const w = createWorker(f.chrome, { uuid: () => 'n1' });
    const { p, sent } = f.port();
    await w.run(p as never, runMsg as never);
    expect(f.log).toEqual(['exec 7 ISOLATED relay.js', 'exec 7 MAIN adapters.iife.js', 'exec 7 MAIN func']);
    expect(sent).toEqual([{ type: 'done', invocationId: 'n1', result: ok.result }]);
    expect(f.tabs.has(7)).toBe(true);
    expect(f.session.size).toBe(0);
  });

  it('never borrows an audible tab: opens a muted inactive one and closes it even when the page fails', async () => {
    const f = fakeChrome({ tabs: [{ id: 7, url: 'https://www.netflix.com/watch/1', status: 'complete', audible: true }], page: async () => ({ ok: false, message: 'boom', security: true }) });
    const w = createWorker(f.chrome, { uuid: () => 'n2' });
    const { p, sent } = f.port();
    await w.run(p as never, runMsg as never);
    expect(f.log[0]).toBe('create https://www.netflix.com/settings/viewed active=false');
    expect(f.log[1]).toBe('update 100 muted=true');
    expect(f.log.at(-1)).toBe('remove 100');
    expect(sent).toEqual([{ type: 'error', invocationId: 'n2', message: 'boom', security: true }]);
    expect(f.tabs.has(7)).toBe(true);
  });

  it('keeps in-flight state in storage.session and relays chunks only from the recorded tab', async () => {
    let release!: () => void;
    const f = fakeChrome({ tabs: [{ id: 7, url: 'https://www.netflix.com/browse', status: 'complete' }], page: () => new Promise((r) => (release = () => r(ok))) });
    const w = createWorker(f.chrome, { uuid: () => 'n3' });
    const { p, sent } = f.port();
    const running = w.run(p as never, runMsg as never);
    await vi.waitFor(() => expect(f.session.get('inv:n3')).toMatchObject({ tabId: 7, created: false, provider: 'netflix' }));
    const relay = (tabId: number, nonce: string) => new Promise((r) => f.ev.onMessage.fire({ __scrosync: true, nonce, items: [{ i: tabId }] }, { id: 'ext', tab: { id: tabId } }, r));
    expect(await relay(9, 'n3')).toBe(false);
    expect(await relay(7, 'other')).toBe(false);
    expect(await relay(7, 'n3')).toBe(true);
    release();
    await running;
    expect(sent.map((m) => m.type)).toEqual(['chunk', 'done']);
    expect(sent[0]).toEqual({ invocationId: 'n3', type: 'chunk', items: [{ i: 7 }] });
  });

  it('refuses to run without host permission and touches no tab', async () => {
    const f = fakeChrome({ granted: false });
    const { p, sent } = f.port();
    await createWorker(f.chrome).run(p as never, runMsg as never);
    expect(sent[0].message).toMatch(/^NOT_GRANTED/);
    expect(f.log).toEqual([]);
  });

  it('45 s watchdog ends a stuck run and closes the tab it opened', async () => {
    vi.useFakeTimers();
    const f = fakeChrome({ page: () => new Promise(() => {}) });
    const { p, sent } = f.port();
    const running = createWorker(f.chrome, { uuid: () => 'n4' }).run(p as never, runMsg as never);
    await vi.advanceTimersByTimeAsync(WATCHDOG_MS + 1);
    await running;
    expect(sent).toEqual([{ type: 'error', invocationId: 'n4', message: '45 s watchdog', security: false }]);
    expect(f.log.at(-1)).toBe('remove 100');
    expect(f.session.size).toBe(0);
  });

  it('after a worker restart, sweeps orphaned invocations and closes only tabs it created', async () => {
    const f = fakeChrome({ tabs: [{ id: 5, url: 'https://www.netflix.com/', status: 'complete' }, { id: 6, url: 'https://www.netflix.com/', status: 'complete' }] });
    f.session.set('inv:a', { tabId: 5, created: true, provider: 'netflix', startedAt: 0 });
    f.session.set('inv:b', { tabId: 6, created: false, provider: 'netflix', startedAt: 0 });
    await createWorker(f.chrome).sweep();
    expect(f.log).toEqual(['remove 5']);
    expect(f.session.size).toBe(0);
  });

  it('answers ping with granted providers and opens the options page for a grant', async () => {
    const f = fakeChrome({});
    createWorker(f.chrome);
    const ask = (msg: unknown) => new Promise<any>((r) => f.ev.onMessageExternal.fire(msg, {}, r));
    expect((await ask({ type: 'ping' })).granted).toContain('netflix');
    expect(await ask({ type: 'grant', provider: 'netflix' })).toEqual({ ok: true });
    expect(f.log).toEqual(['create chrome-extension://ext/options.html#netflix active=undefined']);
    expect(await ask({ type: 'grant', provider: 'nope' })).toEqual({ ok: false });
  });

  it('listens to outside callers only where the manifest limits who they are', () => {
    const outside = (browser: 'chrome' | 'firefox' | 'safari') => {
      const f = fakeChrome({ browser });
      createWorker(f.chrome);
      return f.ev.onMessageExternal.ls.length + f.ev.onConnectExternal.ls.length;
    };
    expect([outside('chrome'), outside('firefox'), outside('safari')]).toEqual([2, 0, 0]);
  });

  it.each(['chrome', 'firefox', 'safari'] as const)('answers app content-script requests only from configured app origins (%s)', async (browser) => {
    const f = fakeChrome({ browser });
    createWorker(f.chrome);
    const sender = { id: 'ext', url: 'http://localhost:8081/' };
    const ask = (msg: unknown, from: unknown) => new Promise<any>((r) => f.ev.onMessage.fire(msg, from, r));
    expect((await ask({ __scrosyncApp: true, type: 'ping' }, sender)).ok).toBe(true);
    expect(await ask({ __scrosyncApp: true, type: 'grant', provider: 'netflix' }, sender)).toEqual({ ok: true });
    expect(f.ev.onMessage.fire({ __scrosyncApp: true, type: 'ping' }, { id: 'ext', url: 'https://evil.example/' })).toEqual([false]);
    expect(f.ev.onMessage.fire({ __scrosyncApp: true, type: 'ping' }, { id: 'other', url: 'http://localhost:8081/' })).toEqual([false]);
  });

  it('runs a provider from an app content-script port after checking its origin', async () => {
    const f = fakeChrome({ tabs: [{ id: 7, url: 'https://www.netflix.com/browse', status: 'complete' }], page: async () => ok });
    createWorker(f.chrome, { uuid: () => 'n5' });
    const onMessage = event();
    const port = { name: 'app-run', sender: { id: 'ext', url: 'http://localhost:8081/' }, postMessage: vi.fn(), disconnect: vi.fn(), onMessage, onDisconnect: event() };
    f.ev.onConnect.fire(port);
    onMessage.fire(runMsg);
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledWith({ type: 'done', invocationId: 'n5', result: ok.result }));

    const bad = { name: 'app-run', sender: { id: 'ext', url: 'https://evil.example/' }, postMessage: vi.fn(), disconnect: vi.fn(), onMessage: event(), onDisconnect: event() };
    f.ev.onConnect.fire(bad);
    expect(bad.disconnect).toHaveBeenCalled();
  });
});

describe('in-page invocation', () => {
  it('posts nonced chunks to the page origin and waits for each ack before finishing', async () => {
    const target = new EventTarget();
    const posted: any[] = [];
    const win = Object.assign(target, {
      postMessage(data: any, origin: string) {
        posted.push({ data, origin });
        // The relay acks in a later task, like the real isolated-world script.
        if (data.__scrosync) setTimeout(() => target.dispatchEvent(Object.assign(new Event('message'), { data: { __scrosyncAck: data.__scrosync, seq: data.seq }, source: win })), 5);
      },
    });
    const g = globalThis as any;
    g.window = win;
    g.location = { origin: 'https://www.netflix.com' };
    const order: string[] = [];
    g.ScroSyncAdapters = {
      run: async (_p: string, o: { emit: (i: unknown[]) => Promise<void> }) => {
        await o.emit([1]);
        order.push('acked 1');
        await o.emit([2]);
        order.push('acked 2');
        return { release: {} };
      },
    };
    const out = await invokeInPage('netflix', {}, 'nonce');
    expect(out.ok).toBe(true);
    expect(order).toEqual(['acked 1', 'acked 2']);
    expect(posted.map((p) => [p.data.__scrosync, p.data.seq, p.origin])).toEqual([['nonce', 1, 'https://www.netflix.com'], ['nonce', 2, 'https://www.netflix.com']]);
    g.ScroSyncAdapters = { run: async () => { throw Object.assign(new Error('blocked /login'), { name: 'SecurityViolationError' }); } };
    expect(await invokeInPage('netflix', {}, 'n')).toEqual({ ok: false, message: 'blocked /login', security: true });
    delete g.window;
    delete g.location;
    delete g.ScroSyncAdapters;
  });
});
