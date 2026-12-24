import type { CustomList, Entity, EntityRow, ListItem, MediaState, WatchEvent } from './schemas';
import { settle } from './aggregate';
import { lww, mergeMediaState, mergeWatchEvent } from './merge';

export type SqlValue = string | number | null;

/** The minimal async SQLite surface. Implemented by expo-sqlite (native + web OPFS) and node:sqlite (tests). */
export interface SqlDriver {
  exec(sql: string): Promise<void>;
  run(sql: string, params?: SqlValue[]): Promise<void>;
  all<T = Record<string, unknown>>(sql: string, params?: SqlValue[]): Promise<T[]>;
  /** Runs fn atomically and exclusively; fn must use the driver it is given, not the outer one. */
  tx<T>(fn: (db: SqlDriver) => Promise<T>): Promise<T>;
}

/**
 * Wraps a raw connection so every statement and transaction runs one at a time. expo-sqlite's web
 * transactions are not exclusive, and an interleaved write could otherwise land inside someone else's BEGIN.
 */
export function serialized(raw: Omit<SqlDriver, 'tx'> & { begin(): Promise<void>; commit(): Promise<void>; rollback(): Promise<void> }): SqlDriver {
  let tail: Promise<unknown> = Promise.resolve();
  const lock = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = tail.then(fn, fn);
    tail = next.catch(() => undefined);
    return next;
  };
  const inner: SqlDriver = { exec: raw.exec, run: raw.run, all: raw.all, tx: (fn) => fn(inner) };
  return {
    exec: (sql) => lock(() => raw.exec(sql)),
    run: (sql, p) => lock(() => raw.run(sql, p)),
    all: <T>(sql: string, p?: SqlValue[]) => lock(() => raw.all<T>(sql, p)),
    tx: (fn) =>
      lock(async () => {
        await raw.begin();
        try {
          const result = await fn(inner);
          await raw.commit();
          return result;
        } catch (e) {
          await raw.rollback();
          throw e;
        }
      }),
  };
}

/**
 * Rows are stored as JSON documents keyed like the server's unique keys. Screens compute Up Next, stats and
 * smart lists in memory from these, which stays instant for personal-library sizes.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS watch_events (key TEXT PRIMARY KEY, data TEXT NOT NULL, canonical_key TEXT);
CREATE INDEX IF NOT EXISTS watch_events_ck ON watch_events (canonical_key);
CREATE TABLE IF NOT EXISTS canonical_media_state (key TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS custom_lists (key TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS list_items (key TEXT PRIMARY KEY, data TEXT NOT NULL, list_id TEXT);
CREATE TABLE IF NOT EXISTS media_metadata_cache (key TEXT PRIMARY KEY, data TEXT NOT NULL, refreshed_at TEXT);
CREATE TABLE IF NOT EXISTS catalog_mappings (key TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS rail_snapshots (key TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS match_review (key TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sync_set_aside (key TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sync_outbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, entity TEXT NOT NULL, key TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
`;

export type DocTable = 'media_metadata_cache' | 'catalog_mappings' | 'rail_snapshots' | 'match_review' | 'sync_set_aside';

export const ENTITIES: Entity[] = ['watch_events', 'canonical_media_state', 'custom_lists', 'list_items'];

export const keyOf: { [E in Entity]: (row: EntityRow[E]) => string } = {
  watch_events: (r) => r.clientEventId,
  canonical_media_state: (r) => r.canonicalKey,
  custom_lists: (r) => r.id,
  list_items: (r) => `${r.listId}|${r.canonicalKey}`,
};

const mergeOf: { [E in Entity]: (cur: EntityRow[E] | undefined, inc: EntityRow[E]) => EntityRow[E] } = {
  watch_events: mergeWatchEvent,
  canonical_media_state: mergeMediaState,
  custom_lists: (c, i) => lww<CustomList>(c, i),
  list_items: (c, i) => lww<ListItem>(c, i),
};

/** Listeners reload whole tables, so a burst of writes tells them at most this often. */
const NOTIFY_MS = 100;
const MINUTE = 60_000;
const DAY = 86_400_000;

const TIMESTAMPS = ['watchedAt', 'updatedAt', 'firstWatchedAt', 'lastWatchedAt', 'manualOverrideAt', 'addedAt'] as const;

/** One timestamp spelling everywhere, so local and server copies of a row compare equal. Postgres text cannot hold NUL. */
function normalize<T extends object>(row: T): T {
  const out = { ...row } as Record<string, unknown>;
  for (const [k, v] of Object.entries(out)) if (typeof v === 'string' && v.includes('\0')) out[k] = v.replaceAll('\0', '');
  for (const k of TIMESTAMPS) if (typeof out[k] === 'string') out[k] = new Date(out[k] as string).toISOString();
  return out as T;
}

/** Fields the server never stores in comparable form: revision, local-only plaintext, and randomly-nonced ciphertext. */
const NOT_COMPARED = new Set(['syncRev', 'notes', 'title', 'encryptedNotes', 'encryptedPayload']);
/** What everybody works out from the plays, see settle(). Sending it back could go on forever when the server lacks a play. */
const SETTLED = new Set(['status', 'playCount', 'maxProgressPct']);
const comparable = (row: object, settled = false) =>
  JSON.stringify(Object.entries(row).filter(([k, v]) => v != null && !NOT_COMPARED.has(k) && !(settled && SETTLED.has(k))).sort(([a], [b]) => a.localeCompare(b)));

/** A row the server would refuse, kept here and shown in Diagnostics until it is edited. */
export interface SetAside {
  entity: Entity;
  key: string;
  reason: string;
}

export interface OutboxEntry {
  seq: number;
  entity: Entity;
  key: string;
}

export class LocalStore {
  private listeners = new Set<() => void>();
  private quiet: ReturnType<typeof setTimeout> | undefined;
  private missed = false;
  private clock = { skew: 0, origin: 0 };

  constructor(readonly db: SqlDriver) {}

  async init(): Promise<this> {
    await this.db.exec(SCHEMA);
    return this;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** The first change is told at once, later ones together when the quiet time ends. */
  private emit() {
    if (this.quiet) {
      this.missed = true;
      return;
    }
    this.notify();
    this.quiet = setTimeout(() => {
      this.quiet = undefined;
      if (this.missed) this.emit();
    }, NOTIFY_MS);
  }

  private notify() {
    clearTimeout(this.quiet);
    this.quiet = undefined;
    this.missed = false;
    for (const fn of this.listeners) fn();
  }

  /** Takes the server's clock over from this device's when they differ by more than a minute. */
  setClockSkew(ms: number) {
    this.clock = { skew: Math.abs(ms) > MINUTE ? ms : 0, origin: Date.now() - performance.now() };
  }

  /** The time to stamp a change with. An edit must win over the row it was made on, so it is always later than the given stamps. */
  now(...laterThan: (string | null | undefined)[]): string {
    // Once this device's clock was changed, the measured difference no longer holds.
    const changed = Math.abs(Date.now() - performance.now() - this.clock.origin) > MINUTE;
    return new Date(Math.max(Date.now() + (changed ? 0 : this.clock.skew), ...laterThan.map((s) => (s ? Date.parse(s) + 1 : 0)))).toISOString();
  }

  /** Rows added while the clock ran ahead get the current time before they are sent. Rows the server knows may be ahead on purpose, see now(). */
  async clampUnsent(): Promise<void> {
    const now = this.now();
    for (const entity of ENTITIES) {
      for (const field of TIMESTAMPS) {
        // A day-only date can be tomorrow in UTC.
        const limit = new Date(Date.parse(now) + (field === 'updatedAt' || field === 'manualOverrideAt' ? MINUTE : DAY)).toISOString();
        await this.db.run(
          `UPDATE ${entity} SET data = json_set(data, '$.${field}', ?) WHERE key IN (SELECT key FROM sync_outbox WHERE entity = ?) AND json_extract(data, '$.syncRev') IS NULL AND json_extract(data, '$.${field}') > ?`,
          [now, entity, limit],
        );
      }
    }
  }

  async all<E extends Entity>(entity: E): Promise<EntityRow[E][]> {
    const rows = await this.db.all<{ data: string }>(`SELECT data FROM ${entity}`);
    return rows.map((r) => JSON.parse(r.data));
  }

  async get<E extends Entity>(entity: E, key: string, db: SqlDriver = this.db): Promise<EntityRow[E] | undefined> {
    const rows = await db.all<{ data: string }>(`SELECT data FROM ${entity} WHERE key = ?`, [key]);
    return rows[0] ? JSON.parse(rows[0].data) : undefined;
  }

  async eventsFor(canonicalKey: string, db: SqlDriver = this.db): Promise<WatchEvent[]> {
    const rows = await db.all<{ data: string }>('SELECT data FROM watch_events WHERE canonical_key = ?', [canonicalKey]);
    return rows.map((r) => JSON.parse(r.data));
  }

  async itemsOf(listId: string): Promise<ListItem[]> {
    const rows = await this.db.all<{ data: string }>('SELECT data FROM list_items WHERE list_id = ?', [listId]);
    return rows.map((r) => JSON.parse(r.data));
  }

  private async upsert<E extends Entity>(db: SqlDriver, entity: E, incoming: EntityRow[E]): Promise<EntityRow[E]> {
    const row = normalize(incoming);
    const key = keyOf[entity](row);
    const merged = mergeOf[entity](await this.get(entity, key, db), row);
    const data = JSON.stringify(merged);
    if (entity === 'watch_events') {
      await db.run('INSERT OR REPLACE INTO watch_events (key, data, canonical_key) VALUES (?, ?, ?)', [key, data, (merged as WatchEvent).canonicalKey ?? null]);
    } else if (entity === 'list_items') {
      await db.run('INSERT OR REPLACE INTO list_items (key, data, list_id) VALUES (?, ?, ?)', [key, data, (merged as ListItem).listId]);
    } else {
      await db.run(`INSERT OR REPLACE INTO ${entity} (key, data) VALUES (?, ?)`, [key, data]);
    }
    return merged;
  }

  /** Brings the stored states of these rows' titles in line with their plays. Returns the titles whose plays decide. */
  private async settle(db: SqlDriver, rows: { canonicalKey?: string | null }[]): Promise<Set<string>> {
    const decided = new Set<string>();
    for (const key of new Set(rows.map((r) => r.canonicalKey))) {
      const state = key ? await this.get('canonical_media_state', key, db) : undefined;
      const settled = state && settle(state, await this.eventsFor(state.canonicalKey, db));
      if (!settled) continue;
      decided.add(state.canonicalKey);
      if (comparable(settled) !== comparable(state)) await db.run('UPDATE canonical_media_state SET data = ? WHERE key = ?', [JSON.stringify(settled), state.canonicalKey]);
    }
    return decided;
  }

  /** Local change: merge, persist and queue for push in one transaction. */
  async write<E extends Entity>(entity: E, rows: EntityRow[E][]): Promise<void> {
    if (rows.length === 0) return;
    await this.db.tx(async (db) => {
      for (const row of rows) {
        await this.upsert(db, entity, row);
        await db.run('INSERT INTO sync_outbox (entity, key) VALUES (?, ?)', [entity, keyOf[entity](row)]);
      }
      if (entity === 'watch_events' || entity === 'canonical_media_state') await this.settle(db, rows as (WatchEvent | MediaState)[]);
    });
    this.emit();
  }

  /**
   * Rows pulled from the server, merged locally; sinceRev advances in the same transaction. A row whose merge
   * differs from the server's copy (this device knew something the server did not) is queued to push back, which
   * is how Strict E2EE rows, merged only by clients, converge.
   */
  async applyRemote(batch: { [E in Entity]?: EntityRow[E][] }, sinceRev: number): Promise<number> {
    let diverged = 0;
    await this.db.tx(async (db) => {
      const merged: { entity: Entity; row: EntityRow[Entity]; ours: EntityRow[Entity] }[] = [];
      for (const entity of ENTITIES) {
        for (const row of batch[entity] ?? []) merged.push({ entity, row, ours: await this.upsert(db, entity, row as never) });
      }
      const settled = await this.settle(db, [...(batch.watch_events ?? []), ...(batch.canonical_media_state ?? [])]);
      for (const { entity, row, ours } of merged) {
        const byPlays = entity === 'canonical_media_state' && settled.has((row as MediaState).canonicalKey);
        if (comparable(ours, byPlays) === comparable(normalize(row), byPlays)) continue;
        await db.run('INSERT INTO sync_outbox (entity, key) VALUES (?, ?)', [entity, keyOf[entity](row as never)]);
        diverged++;
      }
      await this.setMetaRaw('sinceRev', String(sinceRev), db);
    });
    this.emit();
    return diverged;
  }

  /** Sets one local-only side of a note in place: nothing is merged or queued. */
  async patchNote(key: string, field: 'notes' | 'encryptedNotes', value: string | null): Promise<void> {
    await this.db.run(`UPDATE canonical_media_state SET data = json_set(data, '$.${field}', ?) WHERE key = ?`, [value, key]);
    this.emit();
  }

  async outbox(limit = 1000): Promise<OutboxEntry[]> {
    return this.db.all<OutboxEntry>('SELECT seq, entity, key FROM sync_outbox ORDER BY seq LIMIT ?', [limit]);
  }

  async ackOutbox(maxSeq: number): Promise<void> {
    await this.db.run('DELETE FROM sync_outbox WHERE seq <= ?', [maxSeq]);
  }

  async outboxSize(): Promise<number> {
    const rows = await this.db.all<{ n: number }>('SELECT count(*) AS n FROM sync_outbox');
    return Number(rows[0]?.n ?? 0);
  }

  /** Queues every local row again and pulls from the start (the server dropped or lost its copy). */
  async requeueAll(): Promise<void> {
    await this.db.tx(async (db) => {
      await this.setMetaRaw('sinceRev', '0', db);
      for (const entity of ENTITIES) await db.run(`INSERT INTO sync_outbox (entity, key) SELECT '${entity}', key FROM ${entity}`);
    });
  }

  async getMeta(k: string): Promise<string | null> {
    const rows = await this.db.all<{ v: string | null }>('SELECT v FROM meta WHERE k = ?', [k]);
    return rows[0]?.v ?? null;
  }

  private async setMetaRaw(k: string, v: string | null, db: SqlDriver = this.db) {
    await db.run('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)', [k, v]);
  }

  async setMeta(k: string, v: string | null): Promise<void> {
    await this.setMetaRaw(k, v);
    this.emit();
  }

  async getDoc<T>(table: DocTable, key: string): Promise<T | undefined> {
    const rows = await this.db.all<{ data: string }>(`SELECT data FROM ${table} WHERE key = ?`, [key]);
    return rows[0] ? JSON.parse(rows[0].data) : undefined;
  }

  async allDocs<T>(table: DocTable): Promise<{ key: string; data: T }[]> {
    const rows = await this.db.all<{ key: string; data: string }>(`SELECT key, data FROM ${table}`);
    return rows.map((r) => ({ key: r.key, data: JSON.parse(r.data) }));
  }

  async putDoc(table: DocTable, key: string, data: unknown): Promise<void> {
    if (table === 'media_metadata_cache') {
      await this.db.run('INSERT OR REPLACE INTO media_metadata_cache (key, data, refreshed_at) VALUES (?, ?, ?)', [key, JSON.stringify(data), new Date().toISOString()]);
    } else {
      await this.db.run(`INSERT OR REPLACE INTO ${table} (key, data) VALUES (?, ?)`, [key, JSON.stringify(data)]);
    }
    this.emit();
  }

  async deleteDoc(table: DocTable, key: string): Promise<void> {
    await this.db.run(`DELETE FROM ${table} WHERE key = ?`, [key]);
    this.emit();
  }

  /** TMDB API terms forbid caching metadata longer than 6 months; drop stale rows. */
  async purgeMetadataCache(maxAgeMs = 180 * 24 * 60 * 60 * 1000, now = Date.now()): Promise<number> {
    const cutoff = new Date(now - maxAgeMs).toISOString();
    const rows = await this.db.all<{ n: number }>(
      'SELECT count(*) AS n FROM media_metadata_cache WHERE refreshed_at IS NULL OR refreshed_at <= ?',
      [cutoff],
    );
    await this.db.run('DELETE FROM media_metadata_cache WHERE refreshed_at IS NULL OR refreshed_at <= ?', [cutoff]);
    this.emit();
    return Number(rows[0]?.n ?? 0);
  }

  /** Sign-out: another account may sign in on this device next. */
  async clear(): Promise<void> {
    await this.db.tx(async (db) => {
      for (const t of [...ENTITIES, 'media_metadata_cache', 'catalog_mappings', 'rail_snapshots', 'match_review', 'sync_set_aside', 'sync_outbox', 'meta']) await db.run(`DELETE FROM ${t}`);
    });
    this.notify(); // at once, and nothing follows after sign-out
  }

  /** Every media state, including deleted tombstones; callers filter. */
  async states(): Promise<MediaState[]> {
    return this.all('canonical_media_state');
  }
}
