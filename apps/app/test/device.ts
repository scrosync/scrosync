/// <reference types="node" />
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { vi } from 'vitest';

/**
 * A phone for tests: the native modules the storage code imports (see vitest.config.ts) and a fake ScroSync server.
 * SQLite is real and in memory; everything else keeps its state in `device`.
 */
export const device = {
  keychain: new Map<string, string>(),
  /** Set to make the next database open fail. */
  openError: null as Error | null,
  files: new Map<string, string>(),
  diskFull: false,
  /** What the share sheet read from each shared file. */
  shared: [] as (string | undefined)[],
  cookiesCleared: 0,
  /** Every question asked, and the answer the user gives. */
  asked: [] as string[],
  answer: true,
};

// react-native
export const Platform = { OS: 'ios' };
export const AppState = { currentState: 'active', addEventListener: () => ({ remove() {} }) };
export const Share = {};
export const Alert = {
  alert(title: string, message: string, buttons: { onPress(): void }[]) {
    device.asked.push(`${title} ${message}`);
    buttons[device.answer ? 1 : 0]!.onPress();
  },
};

// expo-secure-store
export const getItemAsync = async (k: string) => device.keychain.get(k) ?? null;
export const setItemAsync = async (k: string, v: string) => void device.keychain.set(k, v);
export const deleteItemAsync = async (k: string) => void device.keychain.delete(k);

// expo-crypto, expo-image
export const getRandomValues = <T extends Uint8Array<ArrayBuffer>>(a: T) => crypto.getRandomValues(a);
export const randomUUID = () => crypto.randomUUID();
export const Image = { clearMemoryCache: async () => true, clearDiskCache: async () => true };

// expo-sqlite
export async function openDatabaseAsync() {
  if (device.openError) throw device.openError;
  const db = new DatabaseSync(':memory:');
  return {
    execAsync: async (sql: string) => db.exec(sql),
    runAsync: async (sql: string, params: SQLInputValue[]) => db.prepare(sql).run(...params),
    getAllAsync: async (sql: string, params: SQLInputValue[]) => db.prepare(sql).all(...params),
  };
}

// expo-file-system, expo-sharing, expo-document-picker
export const Paths = { cache: '/cache' };
export class File {
  uri: string;
  constructor(dir: string, name: string) {
    this.uri = `${dir}/${name}`;
  }
  create() {
    device.files.set(this.uri, '');
  }
  async write(text: string) {
    await new Promise((r) => setTimeout(r, 5));
    if (device.diskFull) throw new Error('No space left on device');
    device.files.set(this.uri, text);
  }
}
export const shareAsync = async (uri: string) => void device.shared.push(device.files.get(uri));
export const getDocumentAsync = async () => ({ canceled: true });

// @preeternal/react-native-cookie-manager
export default {
  clearAll: async () => void device.cookiesCleared++,
  removeSessionCookies: async () => undefined,
};

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const ROWS = ['watchEvents', 'mediaStates', 'lists', 'listItems'];

/** Installs a fake server as global fetch. Accounts are created on first use; any password works. */
export function fakeServer() {
  let rev = 0;
  const accounts = new Map<string, { id: string; rows: { kind: string; row: Json; rev: number }[]; keys: Json; secrets: Map<string, Json> }>();
  const server = {
    /** Every request as "METHOD /path", in order. */
    log: [] as string[],
    /** Accounts whose sessions are over. */
    expired: new Set<string>(),
    /** Answers a request itself, or returns undefined to let the fake server answer. */
    intercept: undefined as ((url: string, init: RequestInit) => Response | Promise<Response> | undefined) | undefined,
    account(email: string) {
      if (!accounts.has(email)) accounts.set(email, { id: `id-of-${email}`, rows: [], keys: { sealed: null, updatedAt: null }, secrets: new Map() });
      return accounts.get(email)!;
    },
    /** Titles of `email` as another device pushed them. */
    addMovie(email: string, tmdbId: number) {
      server.account(email).rows.push({ kind: 'mediaStates', row: movie(tmdbId), rev: ++rev });
    },
    /** Canonical keys the server holds for `email`. */
    movies: (email: string) => server.account(email).rows.filter((r) => r.kind === 'mediaStates').map((r) => r.row.canonicalKey as string),
  };
  let clock = Date.now();
  const stamp = () => new Date((clock += 1000)).toISOString();
  const json = (body: Json, status = 200) => new Response(JSON.stringify(body), { status });
  const session = (email: string) => json({ userId: server.account(email).id, accessToken: `T:${email}`, expiresIn: 900, refreshToken: `R:${email}` });

  const answer = (method: string, url: URL, body: Json, token: string): Response => {
    const path = url.pathname;
    if (path === '/api/v1/auth/login' || path === '/api/v1/auth/register') return session(body.email.toLowerCase());
    if (path === '/api/v1/auth/logout') return new Response(null, { status: 204 });
    if (path === '/api/v1/auth/refresh') {
      const email = String(body.refreshToken ?? '').slice(2);
      return !email || server.expired.has(email) ? json({ error: 'REFRESH_TOKEN_EXPIRED' }, 401) : session(email);
    }
    const email = token.slice(2);
    if (!email || server.expired.has(email)) return json({ error: 'UNAUTHORIZED' }, 401);
    const account = server.account(email);
    if (path === '/api/v1/account') return json({ id: account.id, email, privacyMode: 'HYBRID', e2eeSalt: null });
    if (path === '/api/v1/sync/push') {
      for (const kind of ROWS) for (const row of body[kind] ?? []) account.rows.push({ kind, row, rev: ++rev });
      return json({});
    }
    if (path === '/api/v1/sync/pull') {
      const since = Number(url.searchParams.get('sinceRev'));
      const rows = account.rows.filter((r) => r.rev > since);
      return json({
        currentRev: rev, fromRev: since, toRev: Math.max(since, ...rows.map((r) => r.rev)), hasMore: false,
        ...Object.fromEntries(ROWS.map((kind) => [kind, rows.filter((r) => r.kind === kind).map((r) => ({ ...r.row, syncRev: r.rev }))])),
      });
    }
    if (path === '/api/v1/sync/lease') return json({ result: 'GRANTED', leaseExpiresAt: null, retryAt: null, checkpointJson: null });
    if (path === '/api/v1/catalog/resolve-batch') return json({ mappings: [] });
    if (path === '/api/v1/account/metadata-keys') {
      if (method === 'PUT') account.keys = { sealed: body.sealed, updatedAt: stamp() };
      return json(account.keys);
    }
    if (path === '/api/v1/account/secrets') return json([...account.secrets.values()]);
    if (path.startsWith('/api/v1/account/secrets/')) {
      const name = path.split('/').at(-1)!;
      account.secrets.set(name, { name, sealed: body.sealed, updatedAt: stamp() });
      return json(account.secrets.get(name));
    }
    return json({});
  };

  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const method = init.method ?? 'GET';
    server.log.push(`${method} ${url.pathname}`);
    const own = await server.intercept?.(input, init);
    if (own) return own;
    const token = (init.headers as Record<string, string> | undefined)?.Authorization?.replace('Bearer ', '') ?? '';
    return answer(method, url, init.body ? JSON.parse(init.body as string) : {}, token);
  });
  return server;
}

/** A watched movie as a library row. */
export const movie = (tmdbId: number) =>
  ({ canonicalKey: `movie:tmdb:${tmdbId}`, mediaType: 'movie', tmdbId, status: 'completed', playCount: 1, hiddenFromProgress: false, deleted: false, updatedAt: '2026-01-01T00:00:00.000Z' }) as const;
