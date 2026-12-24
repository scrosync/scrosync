import type { LocalStore } from './store';
import { MAX_LIST_NAME, type CustomList, type MediaState, type StateStatus, type WatchEvent } from './schemas';
import { canonicalKey, scrobbleEventId, uuid, type Ids } from './ids';
import { deriveState, isDuplicatePlay } from './aggregate';

/** A manual choice counts from after the last play, which can be dated tomorrow in UTC when only its day is known. */
const overrideTime = (store: LocalStore, cur: MediaState | undefined) => store.now(cur?.updatedAt, cur?.manualOverrideAt, cur?.lastWatchedAt);

/** User-facing actions. Each one is a local, offline write that the outbox pushes later. */
export class Library {
  constructor(private store: LocalStore) {}

  /**
   * Ingests plays (adapters, imports, manual marks). Live-scrobble duplicates within 5 minutes are dropped;
   * each touched item's canonical state is recomputed from its plays.
   */
  async recordEvents(events: WatchEvent[]): Promise<number> {
    const touched = new Set<string>();
    const accepted: WatchEvent[] = [];
    for (const e of events) {
      if (e.canonicalKey) {
        const existing = await this.store.eventsFor(e.canonicalKey);
        if (isDuplicatePlay([...existing, ...accepted], e)) continue;
        touched.add(e.canonicalKey);
      }
      accepted.push(e);
    }
    await this.store.write('watch_events', accepted);
    for (const key of touched) await this.recompute(key);
    return accepted.length;
  }

  /**
   * Rebuilds the automated fields (status, plays, progress, dates), which merge by lattice/max, not by time.
   * updatedAt is left alone: it dates the user fields (rating, notes, hidden), so a background play must not
   * make this device's stale rating beat a newer one from another device.
   */
  async recompute(key: string): Promise<void> {
    const now = this.store.now();
    const existing = await this.store.get('canonical_media_state', key);
    const derived = deriveState(key, await this.store.eventsFor(key), now);
    const { userRating, hiddenFromProgress, notes, title, encryptedNotes, updatedAt } = existing ?? derived;
    await this.store.write('canonical_media_state', [{ ...existing, ...derived, userRating, hiddenFromProgress, notes, title, encryptedNotes, updatedAt }]);
  }

  async markWatched(ids: Ids & { title?: string | null }, at = this.store.now(), source = 'manual'): Promise<string | null> {
    const key = canonicalKey(ids);
    if (!key) return null;
    await this.recordEvents([{
      clientEventId: scrobbleEventId(source, key, at),
      canonicalKey: key,
      provider: source,
      mediaType: ids.mediaType === 'show' ? 'series' : ids.mediaType ?? null,
      title: ids.title ?? null,
      season: ids.season ?? null,
      episode: ids.episode ?? null,
      tmdbId: ids.tmdbId ?? null,
      imdbId: ids.imdbId ?? null,
      tvdbId: ids.tvdbId ?? null,
      watchedAt: at,
      timestampPrecision: 'exact',
      progressPct: 100,
      status: 'completed',
      deleted: false,
      updatedAt: this.store.now(),
    }]);
    const cur = await this.store.get('canonical_media_state', key);
    // A clock that ran ahead pinned this title in the future: the user's own mark still counts.
    if (cur?.manualOverrideAt && cur.manualOverrideAt > this.store.now()) {
      const { status, playCount, maxProgressPct } = deriveState(key, await this.store.eventsFor(key), at);
      await this.store.write('canonical_media_state', [{ ...cur, status, playCount, maxProgressPct, manualOverrideAt: this.store.now(cur.manualOverrideAt) }]);
    }
    return key;
  }

  /** Marks watched for a button that offers Undo: the returned call takes back only that play and restores the state before it. */
  async markWatchedWithUndo(ids: Ids & { title?: string | null }): Promise<() => Promise<void>> {
    const at = this.store.now();
    const key = canonicalKey(ids);
    if (!key) return async () => undefined;
    const before = await this.store.get('canonical_media_state', key);
    await this.markWatched(ids, at);
    return async () => {
      const play = await this.store.get('watch_events', scrobbleEventId('manual', key, at));
      if (!play || play.deleted) return; // dropped as a repeat of another play, or already undone
      const now = this.store.now();
      await this.store.write('watch_events', [{ ...play, deleted: true, updatedAt: this.store.now(play.updatedAt) }]);
      const left = deriveState(key, await this.store.eventsFor(key), now);
      // When the play count differs from before, another tap or a sync changed the plays: go by the ones that are left.
      const { status, playCount, maxProgressPct } = before?.playCount === left.playCount ? before : left;
      const cur = (await this.store.get('canonical_media_state', key))!;
      await this.store.write('canonical_media_state', [{ ...cur, status, playCount, maxProgressPct, manualOverrideAt: this.store.now(cur.manualOverrideAt, cur.lastWatchedAt, play.watchedAt) }]);
    };
  }

  /** Removes the item's plays and pins it unwatched; the manual override beats older automated reports. */
  async markUnwatched(key: string): Promise<void> {
    const plays = (await this.store.eventsFor(key)).filter((e) => !e.deleted);
    await this.store.write('watch_events', plays.map((e) => ({ ...e, deleted: true, updatedAt: this.store.now(e.updatedAt) })));
    const cur = await this.store.get('canonical_media_state', key);
    const now = overrideTime(this.store, cur);
    await this.store.write('canonical_media_state', [{ ...(cur ?? { canonicalKey: key, playCount: 0, hiddenFromProgress: false, deleted: false }), status: null, playCount: 0, maxProgressPct: 0, manualOverrideAt: now, updatedAt: now } as MediaState]);
  }

  /** Watchlist (plan_to_watch) and dropped are deliberate user choices, so they carry a manual override. */
  async setStatus(ids: Ids & { title?: string | null }, status: StateStatus | null): Promise<string | null> {
    const key = canonicalKey(ids);
    if (!key) return null;
    const cur = await this.store.get('canonical_media_state', key);
    const now = overrideTime(this.store, cur);
    await this.store.write('canonical_media_state', [{
      ...(cur ?? { canonicalKey: key, playCount: 0, hiddenFromProgress: false, deleted: false }),
      mediaType: ids.mediaType === 'show' ? 'series' : (ids.mediaType ?? cur?.mediaType ?? null),
      tmdbId: ids.tmdbId ?? cur?.tmdbId ?? null,
      imdbId: ids.imdbId ?? cur?.imdbId ?? null,
      tvdbId: ids.tvdbId ?? cur?.tvdbId ?? null,
      title: ids.title ?? cur?.title ?? null,
      status,
      manualOverrideAt: now,
      deleted: false,
      updatedAt: now,
    } as MediaState]);
    return key;
  }

  async update(key: string, patch: Partial<Pick<MediaState, 'userRating' | 'notes' | 'hiddenFromProgress' | 'deleted'>>): Promise<void> {
    // Rating or noting an unwatched title creates its row without a manual override, so older imported plays still land.
    const cur = (await this.store.get('canonical_media_state', key)) ?? ({ canonicalKey: key, status: null, playCount: 0, hiddenFromProgress: false, deleted: false } as MediaState);
    // A cleared note is '', because a missing one means "not readable here" to the merge.
    const notes = patch.notes === null ? { notes: '' } : {};
    await this.store.write('canonical_media_state', [{ ...cur, ...patch, ...notes, updatedAt: this.store.now(cur.updatedAt) }]);
  }

  async saveList(list: Partial<CustomList> & { name: string }): Promise<string> {
    const id = list.id ?? uuid();
    const name = list.name.slice(0, MAX_LIST_NAME).replace(/[\uD800-\uDBFF]$/, ''); // never half an emoji
    const cur = list.id ? await this.store.get('custom_lists', list.id) : undefined;
    await this.store.write('custom_lists', [{
      isSmart: false,
      exposeInStremio: false,
      deleted: false,
      ...cur,
      ...list,
      id,
      name,
      slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 100),
      updatedAt: this.store.now(cur?.updatedAt),
    }]);
    return id;
  }

  async deleteList(id: string): Promise<void> {
    const cur = await this.store.get('custom_lists', id);
    if (cur) await this.store.write('custom_lists', [{ ...cur, deleted: true, updatedAt: this.store.now(cur.updatedAt) }]);
  }

  async addToList(listId: string, key: string): Promise<void> {
    const items = await this.store.itemsOf(listId);
    const rank = items.filter((i) => !i.deleted).reduce((m, i) => Math.max(m, i.rankOrder ?? 0), 0) + 1;
    const now = this.store.now(items.find((i) => i.canonicalKey === key)?.updatedAt);
    await this.store.write('list_items', [{ listId, canonicalKey: key, rankOrder: rank, addedAt: now, deleted: false, updatedAt: now }]);
  }

  async removeFromList(listId: string, key: string): Promise<void> {
    const cur = await this.store.get('list_items', `${listId}|${key}`);
    if (cur) await this.store.write('list_items', [{ ...cur, deleted: true, updatedAt: this.store.now(cur.updatedAt) }]);
  }

  /** Manual rank ordering: keys in their new order. */
  async reorder(listId: string, keys: string[]): Promise<void> {
    const items = new Map((await this.store.itemsOf(listId)).map((i) => [i.canonicalKey, i]));
    await this.store.write('list_items', keys.flatMap((k, i) => {
      const cur = items.get(k);
      return cur ? [{ ...cur, rankOrder: i + 1, updatedAt: this.store.now(cur.updatedAt) }] : [];
    }));
  }
}
