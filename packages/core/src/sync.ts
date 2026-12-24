import { z } from 'zod';
import type { ApiClient } from './api';
import { blind, open, openSecret, seal, type Keys } from './e2ee';
import { ENTITIES, keyOf, type LocalStore, type SetAside } from './store';
import {
  CustomListSchema,
  ListItemSchema,
  MediaStateSchema,
  PullResponseSchema,
  ROW_SCHEMAS,
  WatchEventSchema,
  type CustomList,
  type Entity,
  type EntityRow,
  type LeaseRelease,
  type ListItem,
  type MediaState,
  type PushRequest,
  type WatchEvent,
} from './schemas';

/** Server caps each entity array at 500 (lists at 100) per push. */
const BATCH = 100;
const EPOCH = '1970-01-01T00:00:00Z';
const E2EE_LIST_PREFIX = 'e2ee:';

const AccountSchema = z.object({ id: z.string(), email: z.string(), privacyMode: z.enum(['HYBRID', 'E2EE']), e2eeSalt: z.string().nullish() });
export type Account = z.infer<typeof AccountSchema>;

const SealedSchema = z.object({ sealed: z.string().nullish() });

export interface SyncReport {
  pushed: number;
  pulled: number;
  rev: number;
  privacyMode: 'HYBRID' | 'E2EE';
}

/**
 * Offline-first delta sync: drain sync_outbox to /sync/push, then page /sync/pull from the stored revision.
 * Hybrid mode sends plaintext ids/status and encrypts notes; Strict E2EE seals whole rows and blinds their keys.
 */
export class SyncEngine {
  constructor(
    private store: LocalStore,
    private api: ApiClient,
    private opts: { deviceId: string; keys: () => Keys | null },
  ) {}

  async account(): Promise<Account> {
    return this.api.request('GET', '/api/v1/account', undefined, AccountSchema);
  }

  async sync(releaseLease?: LeaseRelease): Promise<SyncReport> {
    const { privacyMode, email } = await this.account();
    await this.correctClock();
    const known = await this.store.getMeta('privacyMode');
    const syncedAs = await this.store.getMeta('syncedAs');
    const sameAccount = (syncedAs ?? email) === email;
    if (known !== privacyMode || !sameAccount) {
      // The server dropped its copy on the switch: push everything again and pull from scratch.
      if (known != null && sameAccount) await this.store.requeueAll();
      await this.store.setMeta('sinceRev', '0');
      await this.store.setMeta('privacyMode', privacyMode);
    }
    if (syncedAs !== email) await this.store.setMeta('syncedAs', email);
    const keys = this.opts.keys();
    if (privacyMode === 'E2EE' && !keys) throw new Error('E2EE_LOCKED');
    const since = Number((await this.store.getMeta('sinceRev')) ?? 0);
    // Look before the push raises it: a server behind this device was restored from a backup.
    const currentRev = await this.serverRev(since);
    if (currentRev < since) await this.refill(currentRev, since, privacyMode, keys);
    const pushed = await this.push(privacyMode, keys, releaseLease);
    const { pulled, rev } = pushed === 0 && currentRev === since ? { pulled: 0, rev: since } : await this.pull(privacyMode, keys);
    await this.store.setMeta('lastSyncAt', new Date().toISOString());
    return { pushed, pulled, rev, privacyMode };
  }

  /**
   * The server's clock decides, unless it went back since the last sync and this device does not agree with it: then it
   * may be the wrong one and would move true dates. When both agree, the earlier server time was wrong.
   */
  private async correctClock(): Promise<void> {
    if (this.api.clockSkewMs == null) return;
    const serverNow = Date.now() + this.api.clockSkewMs;
    const wentBack = serverNow < Number((await this.store.getMeta('serverTime')) ?? 0) - 60_000;
    if (wentBack && Math.abs(this.api.clockSkewMs) > 60_000) return;
    this.store.setClockSkew(this.api.clockSkewMs);
    await this.store.clampUnsent();
    await this.store.setMeta('serverTime', String(serverNow));
  }

  private async serverRev(since: number): Promise<number> {
    return (await this.api.request('GET', `/api/v1/sync/pull?sinceRev=${since}&limit=1`, undefined, PullResponseSchema.pick({ currentRev: true }))).currentRev;
  }

  /** Sends everything until one full round landed above `since`: the other devices read on from about there. */
  private async refill(rev: number, since: number, mode: 'HYBRID' | 'E2EE', keys: Keys | null): Promise<void> {
    for (let before = -1; before < since && rev > before; ) {
      before = rev;
      await this.store.requeueAll();
      await this.push(mode, keys);
      rev = await this.serverRev(since);
    }
  }

  async push(mode: 'HYBRID' | 'E2EE', keys: Keys | null, releaseLease?: LeaseRelease): Promise<number> {
    let pushed = 0;
    await this.retrySetAside();
    for (;;) {
      const entries = await this.store.outbox(BATCH);
      if (entries.length === 0) break;
      const byEntity = new Map<Entity, Set<string>>();
      for (const e of entries) {
        // E2EE list items ride inside their list's sealed payload.
        const [entity, key] = mode === 'E2EE' && e.entity === 'list_items' ? (['custom_lists', e.key.split('|')[0]!] as const) : [e.entity, e.key];
        (byEntity.get(entity) ?? byEntity.set(entity, new Set()).get(entity)!).add(key);
      }
      const body: PushRequest = { deviceId: this.opts.deviceId };
      for (const [entity, keySet] of byEntity) {
        const rows = await this.sendable(entity, (await Promise.all([...keySet].map((k) => this.store.get(entity, k)))).filter((r) => r != null));
        const wire = await Promise.all(rows.map((r) => this.toWire(entity, r as never, mode, keys)));
        if (entity === 'watch_events') body.watchEvents = wire as WatchEvent[];
        if (entity === 'canonical_media_state') body.mediaStates = wire as MediaState[];
        if (entity === 'custom_lists') body.lists = wire as CustomList[];
        if (entity === 'list_items') body.listItems = wire as ListItem[];
      }
      const last = entries.length < BATCH;
      if (last && releaseLease) body.releaseLease = releaseLease;
      await this.api.request('POST', '/api/v1/sync/push', body);
      await this.store.ackOutbox(entries.at(-1)!.seq);
      pushed += entries.length;
      if (last) return pushed;
    }
    if (releaseLease) await this.api.request('POST', '/api/v1/sync/push', { deviceId: this.opts.deviceId, releaseLease });
    return pushed;
  }

  /** Leaves out rows the server or the other devices would refuse, and sets them aside so the rest still syncs. */
  private async sendable<E extends Entity>(entity: E, rows: EntityRow[E][]): Promise<EntityRow[E][]> {
    const ok: EntityRow[E][] = [];
    for (const row of rows) {
      const reason = problem(entity, row);
      if (!reason) ok.push(row);
      else await this.store.putDoc('sync_set_aside', `${entity}|${keyOf[entity](row)}`, { entity, key: keyOf[entity](row), reason } satisfies SetAside);
    }
    return ok;
  }

  /** A row set aside earlier goes out once it was edited, or once this version accepts it. */
  private async retrySetAside(): Promise<void> {
    for (const { key: id, data } of await this.store.allDocs<SetAside>('sync_set_aside')) {
      const row = await this.store.get(data.entity, data.key);
      if (!row || problem(data.entity, row)) continue;
      await this.store.write(data.entity, [row]);
      // The server ignored the items while it did not know their list.
      if (data.entity === 'custom_lists') await this.store.write('list_items', await this.store.itemsOf(data.key));
      await this.store.deleteDoc('sync_set_aside', id);
    }
  }

  async pull(mode: 'HYBRID' | 'E2EE', keys: Keys | null): Promise<{ pulled: number; rev: number }> {
    let since = Number((await this.store.getMeta('sinceRev')) ?? 0);
    let pulled = 0;
    for (;;) {
      const page = await this.api.request('GET', `/api/v1/sync/pull?sinceRev=${since}&limit=500`, undefined, PullResponseSchema);
      const batch: { [E in Entity]?: EntityRow[E][] } = {
        watch_events: page.watchEvents.map((r) => this.fromWire('watch_events', r, mode, keys)).filter((r) => r != null),
        canonical_media_state: page.mediaStates.map((r) => this.fromWire('canonical_media_state', r, mode, keys)).filter((r) => r != null),
        custom_lists: [],
        list_items: page.listItems.map((r) => this.fromWire('list_items', r, mode, keys)).filter((r) => r != null),
      };
      for (const l of page.lists) {
        const opened = this.openList(l, mode, keys);
        if (!opened) continue;
        batch.custom_lists!.push(opened.list);
        batch.list_items!.push(...opened.items);
        if (mode === 'HYBRID') continue;
        // The list came with all its items: one it lacks was added here and lost to another device's push, so it goes out again.
        const sent = new Set(opened.items.map((i) => i.canonicalKey));
        await this.store.write('list_items', (await this.store.itemsOf(l.id)).filter((i) => !sent.has(i.canonicalKey) && !problem('list_items', i)));
      }
      await this.store.applyRemote(batch, page.toRev);
      pulled += ENTITIES.reduce((n, e) => n + (batch[e]?.length ?? 0), 0);
      since = page.toRev;
      if (!page.hasMore) return { pulled, rev: since };
    }
  }

  private async toWire<E extends Entity>(entity: E, row: EntityRow[E], mode: 'HYBRID' | 'E2EE', keys: Keys | null): Promise<unknown> {
    if (mode === 'HYBRID') {
      if (entity !== 'canonical_media_state') return { ...row, syncRev: undefined };
      const { notes, title: _title, ...rest } = row as MediaState;
      const encryptedNotes = keys && notes ? seal(keys, notes) : notes === '' ? null : rest.encryptedNotes;
      // Remembered so a later pull can tell a note cleared elsewhere from one that was never sent.
      if (encryptedNotes !== rest.encryptedNotes) await this.store.patchNote(rest.canonicalKey, 'encryptedNotes', encryptedNotes ?? null);
      return { ...rest, syncRev: undefined, encryptedNotes };
    }
    const k = keys!;
    const sealed = seal(k, JSON.stringify(row));
    switch (entity) {
      case 'watch_events': {
        const e = row as WatchEvent;
        return { clientEventId: blind(k, e.clientEventId), watchedAt: EPOCH, timestampPrecision: 'exact', deleted: e.deleted, updatedAt: e.updatedAt, encryptedPayload: sealed };
      }
      case 'canonical_media_state': {
        const s = row as MediaState;
        return { canonicalKey: blind(k, s.canonicalKey), playCount: 0, hiddenFromProgress: false, deleted: s.deleted, updatedAt: s.updatedAt, encryptedPayload: sealed };
      }
      default: {
        // custom_lists has no payload column: the sealed list and its items travel in description.
        const l = row as CustomList;
        const items = await this.sendable('list_items', await this.store.itemsOf(l.id));
        return { id: l.id, deleted: l.deleted, updatedAt: l.updatedAt, description: E2EE_LIST_PREFIX + seal(k, JSON.stringify({ list: l, items })) };
      }
    }
  }

  private fromWire<E extends 'watch_events' | 'canonical_media_state' | 'list_items'>(entity: E, row: EntityRow[E], mode: 'HYBRID' | 'E2EE', keys: Keys | null): EntityRow[E] | null {
    if (mode === 'HYBRID') {
      if (entity !== 'canonical_media_state') return row;
      const s = row as MediaState;
      const notes = s.encryptedNotes && keys ? tryOpen(keys, s.encryptedNotes) : undefined;
      return (notes != null ? { ...s, notes } : s) as EntityRow[E];
    }
    const sealed = (row as WatchEvent | MediaState).encryptedPayload;
    if (entity === 'list_items' || !sealed || !keys) return null;
    const json = tryOpen(keys, sealed);
    if (json == null) return null;
    const schema = entity === 'watch_events' ? WatchEventSchema : MediaStateSchema;
    return { ...schema.parse(JSON.parse(json)), syncRev: row.syncRev } as EntityRow[E];
  }

  private openList(l: CustomList, mode: 'HYBRID' | 'E2EE', keys: Keys | null): { list: CustomList; items: ListItem[] } | null {
    if (mode === 'HYBRID') return { list: l, items: [] };
    if (!keys || !l.description?.startsWith(E2EE_LIST_PREFIX)) return null;
    const json = tryOpen(keys, l.description.slice(E2EE_LIST_PREFIX.length));
    if (json == null) return null;
    const parsed = z.object({ list: CustomListSchema, items: z.array(ListItemSchema) }).parse(JSON.parse(json));
    return { list: { ...parsed.list, syncRev: l.syncRev }, items: parsed.items };
  }

  /** Call once a passphrase is set here: opens notes that arrived while locked and queues those written without it. */
  async unlockNotes(): Promise<void> {
    const keys = this.opts.keys();
    // Strict E2EE carries notes inside each sealed row and never syncs while locked.
    if (!keys || (await this.store.getMeta('privacyMode')) === 'E2EE') return;
    for (const s of await this.store.states()) {
      const sent = s.encryptedNotes ? tryOpen(keys, s.encryptedNotes) : null;
      if (s.notes != null && s.notes !== (sent ?? '')) await this.store.write('canonical_media_state', [s]);
      else if (s.notes == null && sent != null) await this.store.patchNote(s.canonicalKey, 'notes', sent);
    }
  }

  /**
   * Wrong-passphrase guard: tries the keys on the first sealed value the server holds.
   * false = they do not open it; null = nothing sealed yet (any passphrase becomes the account's).
   */
  async checkKeys(keys: Keys): Promise<boolean | null> {
    const metadata = await this.api.request('GET', '/api/v1/account/metadata-keys', undefined, SealedSchema);
    if (metadata.sealed) return tryOpen(keys, metadata.sealed) != null;
    const secret = (await this.api.request('GET', '/api/v1/account/secrets', undefined, z.array(SealedSchema.extend({ name: z.string() })))).find((x) => x.sealed);
    if (secret) return attempt(() => openSecret(keys, secret.name, secret.sealed!)) != null;
    for (let since = 0; ; ) {
      const page = await this.api.request('GET', `/api/v1/sync/pull?sinceRev=${since}&limit=1000`, undefined, PullResponseSchema);
      const sealed =
        page.mediaStates.map((s) => s.encryptedPayload ?? s.encryptedNotes).find((x) => x) ??
        page.watchEvents.map((e) => e.encryptedPayload).find((x) => x) ??
        page.lists.map((l) => (l.description?.startsWith(E2EE_LIST_PREFIX) ? l.description.slice(E2EE_LIST_PREFIX.length) : null)).find((x) => x);
      if (sealed) return tryOpen(keys, sealed) != null;
      if (!page.hasMore) return null;
      since = page.toRev;
    }
  }
}

/** Why the server would refuse this row, or null when it would not. */
function problem(entity: Entity, row: EntityRow[Entity]): string | null {
  const issue = ROW_SCHEMAS[entity].safeParse(row).error?.issues[0];
  return issue ? `${issue.path.join('.')}: ${issue.message}` : null;
}

const tryOpen = (keys: Keys, sealed: string) => attempt(() => open(keys, sealed));

function attempt(unseal: () => string): string | null {
  try {
    return unseal();
  } catch {
    return null;
  }
}
