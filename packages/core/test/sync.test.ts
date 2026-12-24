import { describe, expect, it } from 'vitest';
import { keysFromMaster } from '../src/e2ee';
import { FakeServer } from './fakeServer';

const KEYS = keysFromMaster(new Uint8Array(32).fill(1));
const MOVIE = 'movie:tmdb:603';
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
