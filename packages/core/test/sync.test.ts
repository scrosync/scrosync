import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keysFromMaster, seal, sealSecret } from '../src/e2ee';
import { FakeServer } from './fakeServer';

const KEYS = keysFromMaster(new Uint8Array(32).fill(1));
const MOVIE = 'movie:tmdb:603';
const LIST = '00000000-0000-4000-8000-000000000001';
type Device = Awaited<ReturnType<FakeServer['device']>>;
const state = (d: Device, key = MOVIE) => d.store.get('canonical_media_state', key);

describe('private notes', () => {
  it('stay on this device without a passphrase, and are sent once one is set', async () => {
    const server = new FakeServer();
    const [phone, web] = [await server.device('phone'), await server.device('web')];
    await phone.lib.markWatched({ mediaType: 'movie', tmdbId: 603 }, '2026-12-01T20:00:00Z');
    await phone.lib.update(MOVIE, { notes: 'only here' });
    await phone.engine.sync();
    await web.engine.sync();
    await web.lib.update(MOVIE, { userRating: 8 });
    await web.engine.sync();
    await phone.engine.sync();
    expect(await state(phone)).toMatchObject({ notes: 'only here', userRating: 8 });
    expect(JSON.stringify([...server.states.values()])).not.toContain('only here');

    phone.unlocked.keys = web.unlocked.keys = KEYS;
    await phone.engine.unlockNotes();
    await phone.engine.sync();
    await web.engine.sync();
    expect((await state(web))?.notes).toBe('only here');
    // Nothing is left to send, so unlocking again (a new browser tab) queues nothing.
    await phone.engine.unlockNotes();
    expect(await phone.store.outboxSize()).toBe(0);
  });

  it('cleared on one device are cleared on the others, even on one that is locked or missed the last pull', async () => {
    const server = new FakeServer();
    const [phone, web, tab] = [await server.device('phone', KEYS), await server.device('web', KEYS), await server.device('tab', KEYS)];
    await phone.lib.update(MOVIE, { notes: 'delete me' });
    await phone.engine.push('HYBRID', KEYS); // the connection drops before the pull
    await web.engine.sync();
    await tab.engine.sync();
    tab.unlocked.keys = null;
    expect((await state(web))?.notes).toBe('delete me');
    await web.lib.update(MOVIE, { notes: '' });
    await web.engine.sync();
    for (const d of [phone, tab]) {
      await d.engine.sync();
      expect((await state(d))?.notes ?? '').toBe('');
    }
  });

  it('that arrive or change while locked are opened and sent after unlocking', async () => {
    const server = new FakeServer();
    const [phone, tab] = [await server.device('phone', KEYS), await server.device('tab')];
    await phone.lib.update(MOVIE, { notes: 'from the phone' });
    await phone.engine.sync();
    await tab.engine.sync();
    tab.unlocked.keys = KEYS;
    await tab.engine.unlockNotes();
    expect((await state(tab))?.notes).toBe('from the phone');
    expect(await tab.store.outboxSize()).toBe(0);

    tab.unlocked.keys = null; // web forgets the key with the tab
    await tab.lib.update(MOVIE, { notes: 'edited while locked' });
    await tab.engine.sync();
    expect((await state(tab))?.notes).toBe('edited while locked');
    tab.unlocked.keys = KEYS;
    await tab.engine.unlockNotes();
    await tab.engine.sync();
    await phone.engine.sync();
    expect((await state(phone))?.notes).toBe('edited while locked');
  });

  it('written later on another device win over an older one from before the passphrase', async () => {
    const server = new FakeServer();
    const [phone, web] = [await server.device('phone'), await server.device('web', KEYS)];
    await phone.lib.update(MOVIE, { notes: 'older' });
    await web.lib.update(MOVIE, { notes: 'newer' });
    await phone.engine.sync();
    await web.engine.sync();
    await phone.engine.sync();
    phone.unlocked.keys = KEYS;
    await phone.engine.unlockNotes();
    for (const d of [phone, web, phone]) await d.engine.sync();
    for (const d of [phone, web]) expect((await state(d))?.notes).toBe('newer');
  });

  it('follow the latest edit in Strict E2EE, a cleared one included', async () => {
    const server = new FakeServer();
    server.mode = 'E2EE';
    const [phone, web] = [await server.device('phone', KEYS), await server.device('web', KEYS)];
    for (const notes of ['first', 'second', '']) {
      await phone.lib.update(MOVIE, { notes });
      await phone.engine.sync();
      await web.engine.sync();
      expect((await state(web))?.notes).toBe(notes);
    }
  });
});

describe('passphrase check', () => {
  const WRONG = keysFromMaster(new Uint8Array(32).fill(2));
  const verdicts = async (d: Device) => [await d.engine.checkKeys(KEYS), await d.engine.checkKeys(WRONG)];

  it('finds the first sealed value however far back it is, or in the saved tokens', async () => {
    const server = new FakeServer();
    const d = await server.device('phone', KEYS);
    for (let i = 1; i <= 1100; i++) server.states.set(`movie:tmdb:${i}`, { canonicalKey: `movie:tmdb:${i}`, playCount: 0, hiddenFromProgress: false, deleted: false, updatedAt: '2026-12-01T00:00:00Z', syncRev: ++server.rev });
    expect(await verdicts(d)).toEqual([null, null]);
    await d.lib.update('movie:tmdb:2000', { notes: 'sealed' });
    await d.engine.push('HYBRID', KEYS);
    expect(await verdicts(d)).toEqual([true, false]);

    const tokens = new FakeServer();
    const t = await tokens.device('phone', KEYS);
    tokens.secrets = [{ name: 'gone', sealed: null }, { name: 'scrobble-api-token.1', sealed: sealSecret(KEYS, 'scrobble-api-token.1', 'x') }];
    expect(await verdicts(t)).toEqual([true, false]);
    tokens.secrets = [];
    tokens.metadataKey = seal(KEYS, '{}');
    expect(await verdicts(t)).toEqual([true, false]);
  });
});

describe('rows the server cannot store', () => {
  const legacy = (d: Device, name: string) =>
    d.store.db.run('INSERT INTO custom_lists (key, data) VALUES (?, ?)', [LIST, JSON.stringify({ id: LIST, name, isSmart: false, exposeInStremio: false, deleted: false, updatedAt: '2026-12-01T00:00:00.000Z' })]);

  it('are set aside and shown while everything else syncs, and go out once fixed', async () => {
    const server = new FakeServer();
    const [phone, web] = [await server.device('phone'), await server.device('web')];
    await legacy(phone, 'x'.repeat(201));
    await phone.store.requeueAll();
    await phone.lib.addToList(LIST, MOVIE);
    await phone.lib.markWatched({ mediaType: 'movie', tmdbId: 603 });
    await phone.lib.update('movie:tmdb:1', { userRating: 5 });
    await phone.store.write('canonical_media_state', [{ canonicalKey: 'movie:imdb:tt1', tmdbId: 2 ** 31, playCount: 0, hiddenFromProgress: false, deleted: false, updatedAt: '2026-12-01T00:00:00Z' }]);
    await phone.engine.sync();
    expect(await phone.store.outboxSize()).toBe(0);
    expect((await phone.store.allDocs<{ reason: string }>('sync_set_aside')).map((d) => [d.key, d.data.reason.split(':')[0]])).toEqual([
      [`custom_lists|${LIST}`, 'name'],
      ['canonical_media_state|movie:imdb:tt1', 'tmdbId'],
    ]);
    await web.engine.sync();
    expect((await state(web))?.status).toBe('completed');
    expect(await web.store.all('custom_lists')).toEqual([]);

    await phone.lib.saveList({ id: LIST, name: 'Short enough' });
    await phone.engine.sync();
    await web.engine.sync();
    expect((await web.store.get('custom_lists', LIST))?.name).toBe('Short enough');
    expect((await web.store.itemsOf(LIST)).map((i) => i.canonicalKey)).toEqual([MOVIE]);
    expect(await phone.store.allDocs('sync_set_aside')).toHaveLength(1);
  });

  it('never reach other devices in Strict E2EE either', async () => {
    const server = new FakeServer();
    server.mode = 'E2EE';
    const [phone, web] = [await server.device('phone', KEYS), await server.device('web', KEYS)];
    const id = await phone.lib.saveList({ name: 'Weekend' });
    await phone.lib.addToList(id, MOVIE);
    await phone.lib.addToList(id, 'movie:tmdb:1'.padEnd(200, '0'));
    await legacy(phone, 'x'.repeat(201));
    await phone.store.requeueAll();
    for (let i = 0; i < 2; i++) for (const d of [phone, web]) await d.engine.sync();
    expect((await web.store.all('custom_lists')).map((l) => l.name)).toEqual(['Weekend']);
    expect((await web.store.itemsOf(id)).map((i) => i.canonicalKey)).toEqual([MOVIE]);
    expect(await phone.store.allDocs('sync_set_aside')).toHaveLength(2);
    expect(await phone.store.outboxSize()).toBe(0);
  });
});

describe('a server restored from a backup', () => {
  const movie = (d: Device, tmdbId: number) => d.lib.markWatched({ mediaType: 'movie', tmdbId }, '2026-12-01T20:00:00Z');

  it.each([0, 1, 3])('gets back what it lost, and devices miss nothing new (%i changes waiting)', async (waiting) => {
    const server = new FakeServer();
    const [phone, web] = [await server.device('phone'), await server.device('web')];
    await movie(phone, 1);
    await phone.engine.sync();
    const backup = server.rev;
    await movie(phone, 2);
    await phone.engine.sync();
    await web.engine.sync();
    server.restoreTo(backup);
    for (let i = 0; i < waiting; i++) await movie(phone, 10 + i);
    await phone.engine.sync();
    await web.engine.sync();
    await phone.engine.sync();
    const all = ['movie:tmdb:1', 'movie:tmdb:2', ...Array.from({ length: waiting }, (_, i) => `movie:tmdb:${10 + i}`)].sort();
    expect([...server.states.keys()].sort()).toEqual(all);
    for (const d of [phone, web]) expect((await d.store.states()).map((s) => s.canonicalKey).sort()).toEqual(all);
    expect(await phone.store.outboxSize()).toBe(0);
  });

  it('is not mistaken for another account, which gets its own rows and none of the old ones', async () => {
    const server = new FakeServer();
    const phone = await server.device('phone');
    for (const id of [1, 2]) {
      await movie(phone, id);
      await phone.engine.sync();
    }
    const other = new FakeServer();
    const tv = await other.device('tv');
    await movie(tv, 7);
    await tv.engine.sync();
    Object.assign(server, { email: 'other@example.com', rev: other.rev, events: other.events, states: other.states });
    await phone.engine.sync();
    expect([...server.states.keys()]).toEqual(['movie:tmdb:7']);
    expect(await state(phone, 'movie:tmdb:7')).toMatchObject({ status: 'completed' });
  });

  it('is looked for without a second download when nothing changed', async () => {
    const server = new FakeServer();
    const phone = await server.device('phone');
    await movie(phone, 1);
    await phone.engine.sync();
    server.pulls = 0;
    expect(await phone.engine.sync()).toMatchObject({ pushed: 0, pulled: 0, rev: server.rev });
    expect(server.pulls).toBe(1);
  });
});

describe('a wrong device clock', () => {
  const NOW = Date.parse('2026-12-01T12:00:00Z');
  const YEARS = 4 * 365 * 86_400_000;
  const HOUR = 3_600_000;
  const at = (ms: number) => void vi.setSystemTime(ms);
  let server: FakeServer;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    server = new FakeServer();
    server.now = () => NOW;
  });
  afterEach(() => void vi.useRealTimers());

  it('does not win over later edits, whether it runs ahead or behind', async () => {
    const [phone, web] = [await server.device('phone'), await server.device('web')];
    at(NOW + YEARS);
    await phone.engine.sync();
    await phone.lib.update(MOVIE, { userRating: 3 });
    await phone.lib.markUnwatched('movie:tmdb:604');
    await phone.engine.sync();
    server.now = () => NOW + HOUR;
    at(NOW - YEARS);
    await web.engine.sync();
    await web.lib.update(MOVIE, { userRating: 9 });
    await web.lib.markWatched({ mediaType: 'movie', tmdbId: 604 });
    await web.engine.sync();
    at(NOW + YEARS);
    await phone.engine.sync();
    for (const d of [phone, web]) {
      expect((await state(d))?.userRating).toBe(9);
      expect(await state(d, 'movie:tmdb:604')).toMatchObject({ status: 'completed', lastWatchedAt: expect.stringMatching(/^2026-12-01T13:/) });
    }
  });

  it('is corrected for what was added offline, before that is sent', async () => {
    const [phone, web] = [await server.device('phone'), await server.device('web')];
    at(NOW + YEARS);
    await phone.lib.markWatched({ mediaType: 'movie', tmdbId: 603 });
    await phone.lib.update(MOVIE, { userRating: 3 });
    await phone.engine.sync();
    for (const row of [...server.states.values(), ...server.events.values()]) expect(JSON.stringify(row)).not.toContain('2030');
    server.now = () => NOW + HOUR;
    at(NOW + HOUR);
    await web.lib.update(MOVIE, { userRating: 9 });
    await web.engine.sync();
    expect((await state(web))?.userRating).toBe(9);
  });

  it('that already left rows in the future does not make them final', async () => {
    const [phone, web] = [await server.device('phone'), await server.device('web')];
    const future = new Date(NOW + YEARS).toISOString();
    at(NOW);
    await phone.store.write('canonical_media_state', [{ canonicalKey: MOVIE, status: null, playCount: 0, hiddenFromProgress: false, deleted: false, userRating: 2, manualOverrideAt: future, updatedAt: future }]);
    await phone.store.write('custom_lists', [{ id: LIST, name: 'Old', isSmart: false, exposeInStremio: false, deleted: false, updatedAt: future }]);
    server.now = null; // no server time: nothing is corrected before it is sent
    await phone.engine.sync();
    await web.engine.sync();
    server.now = () => NOW;
    await web.engine.sync();
    await web.lib.update(MOVIE, { userRating: 9 });
    await web.lib.markWatched({ mediaType: 'movie', tmdbId: 603 });
    await web.lib.saveList({ id: LIST, name: 'New' });
    await web.engine.sync();
    await phone.engine.sync();
    for (const d of [phone, web]) {
      expect(await state(d)).toMatchObject({ userRating: 9, status: 'completed', playCount: 1, lastWatchedAt: new Date(NOW).toISOString() });
      expect(await d.store.get('custom_lists', LIST)).toMatchObject({ name: 'New' });
    }
    await web.lib.markUnwatched(MOVIE);
    expect(await state(web)).toMatchObject({ status: null, playCount: 0 });
  });

  it('of the server that went back does not change when something was watched', async () => {
    const phone = await server.device('phone');
    at(NOW);
    await phone.engine.sync();
    at(NOW + 48 * HOUR);
    await phone.lib.markWatched({ mediaType: 'movie', tmdbId: 603 }, new Date(NOW + 40 * HOUR).toISOString());
    server.now = () => NOW - 72 * HOUR;
    await phone.engine.sync();
    expect([...server.events.values()][0]!.watchedAt).toBe(new Date(NOW + 40 * HOUR).toISOString());
    expect(phone.store.now()).toBe(new Date(NOW + 48 * HOUR).toISOString());
  });

  it('of a server that ran ahead and was set right does not stay on this device', async () => {
    const phone = await server.device('phone');
    at(NOW);
    server.now = () => NOW + 720 * HOUR;
    await phone.engine.sync();
    server.now = () => NOW;
    await phone.engine.sync();
    expect(phone.store.now()).toBe(new Date(NOW).toISOString());
  });

  it('that is set right while the app is open is believed again', async () => {
    const phone = await server.device('phone');
    at(NOW + YEARS);
    await phone.engine.sync();
    expect(phone.store.now()).toBe(new Date(NOW).toISOString());
    at(NOW + HOUR);
    expect(phone.store.now()).toBe(new Date(NOW + HOUR).toISOString());
  });
});

describe.each(['HYBRID', 'E2EE'] as const)('watched state in %s', (mode) => {
  const ids = { mediaType: 'movie' as const, tmdbId: 603 };
  const NOW = Date.parse('2026-12-01T12:00:00Z');
  const HOUR = 3_600_000;
  const at = (hours: number) => void vi.setSystemTime(NOW + hours * HOUR);
  let server: FakeServer;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    server = new FakeServer();
    server.mode = mode;
  });
  afterEach(() => void vi.useRealTimers());
  const settled = async (devices: Device[]) => {
    for (let round = 0; round < 8; round++) for (const d of devices) await d.engine.sync();
    for (const d of devices) expect(await d.store.outboxSize()).toBe(0);
    const rev = server.rev;
    for (const d of devices) await d.engine.sync();
    expect(server.rev).toBe(rev); // nobody keeps sending
    const seen = await Promise.all(devices.map(async (d) => [(await state(d))?.status ?? null, (await state(d))?.playCount ?? 0]));
    for (const s of seen) expect(s).toEqual(seen[0]);
    if (mode === 'HYBRID') expect([server.states.get(MOVIE)?.status ?? null, server.states.get(MOVIE)?.playCount ?? 0]).toEqual(seen[0]);
    return seen[0];
  };

  it.each([[0, 1], [1, 0]])('a play after an unwatch on another device counts, whichever syncs first', async (...order) => {
    const [phone, web] = [await server.device('phone', KEYS), await server.device('web', KEYS)];
    await phone.lib.markWatched(ids);
    await phone.engine.sync();
    await web.engine.sync();
    at(10);
    await phone.lib.markUnwatched(MOVIE);
    at(11);
    await web.lib.markWatched(ids);
    for (const i of order) await [phone, web][i]!.engine.sync();
    expect(await settled([phone, web])).toEqual(['completed', 1]); // the unwatched play is gone
  });

  it('two plays made offline on two devices are two plays', async () => {
    const [phone, web] = [await server.device('phone', KEYS), await server.device('web', KEYS)];
    await phone.lib.markWatched(ids);
    at(5);
    await web.lib.markWatched(ids);
    expect(await settled([phone, web])).toEqual(['completed', 2]);
  });

  it('manual choices beat a play dated tomorrow in UTC, as day-only dates can be, but not a play made after them', async () => {
    const [phone, web] = [await server.device('phone', KEYS), await server.device('web', KEYS)];
    await phone.lib.markWatched(ids, new Date(NOW + 12 * HOUR).toISOString());
    await phone.engine.sync();
    await web.engine.sync();
    await web.lib.setStatus(ids, 'dropped');
    expect(await settled([phone, web])).toEqual(['dropped', 1]);
    at(1);
    await web.lib.markUnwatched(MOVIE);
    await web.lib.update(MOVIE, { userRating: 3 });
    expect(await settled([phone, web])).toEqual([null, 0]);
    at(13);
    await phone.lib.markWatched(ids);
    await phone.lib.update(MOVIE, { userRating: 9 });
    expect(await settled([phone, web])).toEqual(['completed', 1]);
    expect((await state(web))?.userRating).toBe(9);
  });

  it('a play right after unwatching one dated tomorrow counts', async () => {
    const phone = await server.device('phone', KEYS);
    await phone.lib.recordEvents([{ clientEventId: 'day', canonicalKey: MOVIE, provider: 'youtube', status: 'completed', watchedAt: new Date(NOW + 12 * HOUR).toISOString(), timestampPrecision: 'day_only', deleted: false, updatedAt: new Date(NOW).toISOString() }]);
    await phone.lib.markUnwatched(MOVIE);
    at(1);
    await phone.lib.recordEvents([{ clientEventId: 'real', canonicalKey: MOVIE, provider: 'netflix', status: 'completed', watchedAt: new Date(NOW + HOUR).toISOString(), timestampPrecision: 'exact', deleted: false, updatedAt: new Date(NOW + HOUR).toISOString() }]);
    expect(await settled([phone])).toEqual(['completed', 1]);
  });

  it('a play the server never got does not make devices send forever', async () => {
    const [phone, web] = [await server.device('phone', KEYS), await server.device('web', KEYS)];
    await web.lib.markWatched(ids);
    at(5);
    await phone.lib.markWatched(ids);
    const [play] = await phone.store.eventsFor(MOVIE);
    await phone.store.write('watch_events', [{ ...play!, tmdbId: 2147483648 }]); // refused: the number does not fit
    for (let round = 0; round < 4; round++) for (const d of [phone, web]) await d.engine.sync();
    await web.lib.update(MOVIE, { userRating: 8 }); // the phone gets the row again after it counted two
    for (let round = 0; round < 4; round++) for (const d of [phone, web]) await d.engine.sync();
    const rev = server.rev;
    for (const d of [phone, web, phone]) await d.engine.sync();
    expect(server.rev).toBe(rev);
  });

  it('ends the same everywhere, and the last action decides', async () => {
    let seed = 1;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let run = 0; run < 15; run++) {
      server = new FakeServer();
      server.mode = mode;
      const devices = [await server.device('a', KEYS), await server.device('b', KEYS), await server.device('c', KEYS)];
      let last = '';
      for (let hour = 1; hour <= 8; hour++) {
        at(hour);
        const d = devices[rnd(3)]!;
        last = ['play', 'play', 'unwatch', 'drop', 'undo', 'sync', 'sync'][rnd(7)]!;
        if (last === 'play') await d.lib.markWatched(ids);
        if (last === 'unwatch') await d.lib.markUnwatched(MOVIE);
        if (last === 'drop') await d.lib.setStatus(ids, 'dropped');
        if (last === 'undo') await (await d.lib.markWatchedWithUndo(ids))();
        if (last === 'sync') await d.engine.sync();
      }
      const [status, count] = (await settled(devices))!;
      const plays = (await devices[0]!.store.eventsFor(MOVIE)).filter((e) => !e.deleted).length;
      if (last === 'play') expect([run, status, count]).toEqual([run, 'completed', plays]);
      if (last === 'unwatch') expect([run, status, count]).toEqual([run, null, 0]);
      if (last === 'drop') expect([run, status]).toEqual([run, 'dropped']);
    }
  });
});

describe('Strict E2EE lists', () => {
  it('keep the items that two devices added at the same time', async () => {
    const server = new FakeServer();
    server.mode = 'E2EE';
    const [phone, web, tab] = [await server.device('phone', KEYS), await server.device('web', KEYS), await server.device('tab', KEYS)];
    const devices = [phone, web, tab];
    const id = await phone.lib.saveList({ name: 'Weekend' });
    for (const d of devices) await d.engine.sync();
    await phone.lib.addToList(id, 'movie:tmdb:1');
    await web.lib.addToList(id, 'movie:tmdb:2');
    await tab.lib.saveList({ id, name: 'Holidays' });
    for (let round = 0; round < 5; round++) for (const d of devices) await d.engine.sync();
    for (const d of devices) {
      expect((await d.store.itemsOf(id)).map((i) => i.canonicalKey).sort()).toEqual(['movie:tmdb:1', 'movie:tmdb:2']);
      expect((await d.store.get('custom_lists', id))?.name).toBe('Holidays');
      expect(await d.store.outboxSize()).toBe(0);
    }
  });
});
