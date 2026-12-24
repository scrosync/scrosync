import { settle } from '../src/aggregate';
import { ApiClient } from '../src/api';
import type { Keys } from '../src/e2ee';
import { Library } from '../src/library';
import { lww, mergeMediaState, mergeWatchEvent } from '../src/merge';
import type { CustomList, ListItem, MediaState, PushRequest, WatchEvent } from '../src/schemas';
import { LocalStore } from '../src/store';
import { SyncEngine } from '../src/sync';
import { nodeDriver } from './nodeDriver';

/** In-memory stand-in for the sync API: same merge rules, revisions and page limits as SyncService.java. */
export class FakeServer {
  rev = 0;
  mode: 'HYBRID' | 'E2EE' = 'HYBRID';
  email = 'u@example.com';
  pulls = 0;
  /** What the server's clock says; null sends no Date header. */
  now: (() => number) | null = null;
  metadataKey: string | null = null;
  secrets: { name: string; sealed: string | null }[] = [];
  events = new Map<string, WatchEvent>();
  states = new Map<string, MediaState>();
  lists = new Map<string, CustomList>();
  items = new Map<string, ListItem>();
  pushes = 0;

  private push(b: PushRequest) {
    this.pushes++;
    if ([...(b.lists ?? []), ...(b.watchEvents ?? []), ...(b.mediaStates ?? [])].some((r) => ((r as CustomList).name?.length ?? 0) > 200 || ((r as MediaState).tmdbId ?? 0) > 2147483647)) return 400;
    const rev = this.rev + 1;
    const put = <T extends object>(table: Map<string, T>, key: string, row: T) => (table.set(key, { ...row, syncRev: rev }), (this.rev = rev));
    for (const e of b.watchEvents ?? []) put(this.events, e.clientEventId, mergeWatchEvent(this.events.get(e.clientEventId), e));
    for (const s of b.mediaStates ?? []) put(this.states, s.canonicalKey, mergeMediaState(this.states.get(s.canonicalKey), s));
    for (const key of new Set([...(b.watchEvents ?? []), ...(b.mediaStates ?? [])].map((r) => r.canonicalKey ?? ''))) {
      const state = this.states.get(key);
      const settled = state && settle(state, [...this.events.values()]);
      if (settled && JSON.stringify(settled) !== JSON.stringify(state)) this.states.set(key, { ...settled, syncRev: rev });
    }
    for (const l of b.lists ?? []) if (lww(this.lists.get(l.id), l).updatedAt === l.updatedAt) put(this.lists, l.id, l);
    for (const i of b.listItems ?? []) {
      const key = `${i.listId}|${i.canonicalKey}`;
      if (this.lists.has(i.listId) && lww(this.items.get(key), i).updatedAt === i.updatedAt) put(this.items, key, i);
    }
    return 200;
  }

  private pull(since: number, limit: number) {
    this.pulls++;
    const revs = [this.events, this.states, this.lists, this.items].flatMap((t) => [...t.values()].map((r) => r.syncRev!)).filter((r) => r > since).sort((a, b) => a - b);
    const to = revs.length > limit ? revs[limit - 1]! : Math.max(since, this.rev);
    const rows = <T extends { syncRev?: number | null }>(t: Map<string, T>) => [...t.values()].filter((r) => r.syncRev! > since && r.syncRev! <= to);
    return { fromRev: since, toRev: to, currentRev: this.rev, hasMore: revs.length > limit, watchEvents: rows(this.events), mediaStates: rows(this.states), lists: rows(this.lists), listItems: rows(this.items) };
  }

  fetch = async (url: string, init: RequestInit) => {
    const { pathname, searchParams: q } = new URL(url);
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    const answer = (value: unknown, status = 200) =>
      new Response(JSON.stringify(value), { status, headers: this.now ? { Date: new Date(this.now()).toUTCString() } : {} });
    if (pathname === '/api/v1/auth/refresh') return answer({ userId: 'u', accessToken: 'a', expiresIn: 900, refreshToken: 'r' });
    if (pathname === '/api/v1/account') return answer({ id: 'u', email: this.email, privacyMode: this.mode });
    if (pathname === '/api/v1/account/metadata-keys') return answer({ sealed: this.metadataKey });
    if (pathname === '/api/v1/account/secrets') return answer(this.secrets);
    if (pathname === '/api/v1/sync/push') {
      const status = this.push(body);
      return status === 200 ? answer({ rev: this.rev }) : answer({ error: 'VALIDATION' }, status);
    }
    if (pathname === '/api/v1/sync/pull') return answer(this.pull(Number(q.get('sinceRev')), Number(q.get('limit'))));
    return answer({ error: 'NOT_FOUND' }, 404);
  };

  /** Puts the server back to an older revision, like a restored database backup. */
  restoreTo(rev: number) {
    this.rev = rev;
    for (const t of [this.events, this.states, this.lists, this.items]) for (const [k, r] of t) if (r.syncRev! > rev) t.delete(k);
  }

  async device(id: string, keys: Keys | null = null) {
    const unlocked = { keys };
    const store = await new LocalStore(nodeDriver()).init();
    const api = new ApiClient({ baseUrl: 'http://s', web: false, fetch: this.fetch as typeof fetch, loadRefreshToken: async () => 'r' });
    return { unlocked, store, lib: new Library(store), engine: new SyncEngine(store, api, { deviceId: id, keys: () => unlocked.keys }) };
  }
}
