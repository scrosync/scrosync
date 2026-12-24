import { beforeEach, expect, it, vi } from 'vitest';
import type { RunResult, SvodItem } from '@scrosync/adapters';
import { host } from '../bridge/transport.native';
import { openSession, signInTo, signOutOf, unsentChanges } from '../storage/account';
import { localApiKeys, saveTmdbToken } from '../storage/metadataKeys';
import { createServices, type Services } from '../storage/services';
import { syncProvider } from '../svod/sync';
import { device, fakeServer, movie } from './device';

const A = { email: 'a@x.test', password: 'pw' };
const B = { email: 'b@x.test', password: 'pw' };
const KEY = new Uint8Array(32).fill(7);
const signedOut = vi.fn();
const titles = async (s: Services) => (await s.store.states()).map((x) => x.canonicalKey);
const until = (ok: () => boolean) => vi.waitFor(() => expect(ok()).toBe(true));

let server: ReturnType<typeof fakeServer>;
beforeEach(async () => {
  server = fakeServer();
  // Every test starts on an empty device: the database outlives a test, so empty it first.
  await (await createServices()).store.clear();
  device.keychain.clear();
  device.asked = [];
  device.answer = true;
  device.cookiesCleared = 0;
  signedOut.mockClear();
});

/** A signed in, with one synced title and the passphrase unlocked. */
async function signedInAsA() {
  server.addMovie(A.email, 1);
  const s = await openSession(signedOut);
  await signInTo(s, A);
  await s.engine.sync();
  await s.setMasterKey(KEY);
  return s;
}
const expireA = () => {
  server.expired.add(A.email);
  device.keychain.delete('refreshToken');
};

it('gives the next account an empty device after a session expired', async () => {
  const a = await signedInAsA();
  device.keychain.set('secret.tmdbToken', 'token of A');
  server.addMovie(B.email, 2);
  server.addMovie(B.email, 3);
  expireA();

  const b = await openSession(signedOut);
  await signInTo(b, B);
  await b.engine.sync();

  expect(await titles(b)).toEqual(['movie:tmdb:2', 'movie:tmdb:3']);
  expect(server.movies(B.email)).toEqual(['movie:tmdb:2', 'movie:tmdb:3']);
  expect(b.keys()).toBeNull();
  expect(device.keychain.has('secret.e2eeMaster')).toBe(false);
  expect((await localApiKeys()).tmdbToken).toBeNull();
  expect(device.cookiesCleared).toBe(1);
  expect(device.asked).toEqual([]); // nothing of A was lost, so nothing to ask
  await expect(a.store.write('canonical_media_state', [movie(9)])).rejects.toThrow('UNAUTHORIZED');
});

it('asks before it drops changes another account has not sent', async () => {
  const a = await signedInAsA();
  await a.library.markWatched({ mediaType: 'movie', tmdbId: 5 });
  const unsent = await unsentChanges(a);
  expireA();

  device.answer = false;
  const b = await openSession(signedOut);
  await expect(signInTo(b, B)).rejects.toThrow(`Sign in as ${A.email} on http://localhost:8080 to sync`);
  expect(device.asked).toHaveLength(1);
  expect(device.asked[0]).toContain(`${unsent} change`);
  expect(device.keychain.has('refreshToken')).toBe(false); // B's session is gone again
  expect(await titles(b)).toEqual(['movie:tmdb:1', 'movie:tmdb:5']);

  // A comes back: the change is still queued and reaches A's account only.
  server.expired.clear();
  const back = await openSession(signedOut);
  await signInTo(back, A);
  await back.engine.sync();
  expect(server.movies(A.email)).toContain('movie:tmdb:5');
  expect(server.movies(B.email)).toEqual([]);

  await back.library.markWatched({ mediaType: 'movie', tmdbId: 6 });
  device.answer = true;
  const next = await openSession(signedOut);
  await signInTo(next, B);
  await next.engine.sync();
  expect(await titles(next)).toEqual([]);
  expect(server.movies(B.email)).toEqual([]);
});

it('also asks when notes were never sent because no passphrase is set', async () => {
  const a = await signedInAsA();
  await a.setMasterKey(null);
  await a.library.update('movie:tmdb:1', { notes: 'only here' });
  await a.store.ackOutbox(1e9);
  expect(await unsentChanges(a)).toBe(1);
});

it('also asks when the server refused a change', async () => {
  const a = await signedInAsA();
  await a.store.write('canonical_media_state', [{ ...movie(9), userRating: 99 }]);
  await a.engine.sync();
  expect(await a.store.outboxSize()).toBe(0);
  expect(await unsentChanges(a)).toBe(1);
});

it('another server is kept only once a sign-in there succeeds', async () => {
  await signedInAsA();
  server.intercept = (url) => (url.startsWith('https://typo.test/') ? new Response('<html>', { status: 404 }) : undefined);
  const typo = await openSession(signedOut, 'https://typo.test');
  expect(typo.serverUrl).toBe('https://typo.test');
  expect((await createServices()).serverUrl).toBe('http://localhost:8080'); // a start while the sign-in still hangs
  await expect(signInTo(typo, A)).rejects.toThrow();
  expect((await createServices()).serverUrl).toBe('http://localhost:8080');

  const other = await openSession(signedOut, 'https://other.test/');
  await signInTo(other, B);
  expect((await createServices()).serverUrl).toBe('https://other.test');
});

it.each([
  ['other capitals and a trailing slash', 'HTTP://LocalHost:8080/', { ...A, email: ' A@X.Test' }],
  ['the same account under a new address', 'https://scrosync.home.test', A],
])('keeps library, keys and unsent changes for the same user: %s', async (_, address, who) => {
  const a = await signedInAsA();
  await a.library.markWatched({ mediaType: 'movie', tmdbId: 5 });
  expireA();
  server.expired.clear();

  const back = await openSession(signedOut, address);
  await signInTo(back, { ...who, email: who.email.trim() });
  expect(device.asked).toEqual([]);
  expect(back.keys()).not.toBeNull();
  expect(await titles(back)).toEqual(['movie:tmdb:1', 'movie:tmdb:5']);
  await back.engine.sync();
  expect(server.movies(A.email)).toContain('movie:tmdb:5');
});

it('sends the kept library again when the server was set up anew', async () => {
  await signedInAsA();
  server.account(A.email).id = 'new-id';
  server.account(A.email).rows.length = 0;
  const back = await openSession(signedOut);
  await signInTo(back, A);
  await back.engine.sync();
  expect(server.movies(A.email)).toEqual(['movie:tmdb:1']);
});

it('keeps rows that belong to nobody and drops keys an uninstalled app left in the Keychain', async () => {
  const s = await openSession(signedOut);
  await s.store.write('canonical_media_state', [movie(4)]);
  await s.setMasterKey(KEY);
  device.keychain.set('secret.tmdbToken', 'token of the earlier user');

  const b = await openSession(signedOut);
  expect(b.keys()).toBeNull();
  await signInTo(b, B);
  expect(await titles(b)).toEqual(['movie:tmdb:4']);
  expect((await localApiKeys()).tmdbToken).toBeNull();
  expect(device.asked).toEqual([]);
});

it('a pull that lands after sign-out changes nothing', async () => {
  const a = await signedInAsA();
  server.addMovie(A.email, 2);
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  server.intercept = (url) => (url.includes('/sync/pull') ? held.then(() => undefined as never) : undefined);
  const pull = a.engine.sync();
  await until(() => server.log.filter((x) => x.includes('/sync/pull')).length === 2);

  const s = await openSession(signedOut);
  await signOutOf(s);
  release();
  await expect(pull).rejects.toThrow('UNAUTHORIZED');
  expect(await titles(s)).toEqual([]);
  expect(await s.store.getMeta('account')).toBeNull();
  expect(device.keychain.has('refreshToken')).toBe(false);
  expect(device.cookiesCleared).toBe(1);
});

it('plays still being matched at sign-out never reach the next account', async () => {
  const a = await signedInAsA();
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  server.intercept = (url) => (url.includes('resolve-batch') ? held.then(() => new Response('{"mappings":[]}')) : url.includes('wikidata') ? new Response('{}') : undefined);
  const run = syncProvider(a, 'netflix', 'UTC').then(() => 'done', () => 'stopped');
  await until(() => host.snapshot().job != null);
  const job = host.snapshot().job!;
  const play: SvodItem = { provider: 'netflix', providerItemId: '900', profileHash: 'p', kind: 'movie', title: 'Seen by A', watchedAt: '2026-01-01T00:00:00Z', precision: 'exact', status: 'completed' };
  job.onChunk([play]);
  await until(() => server.log.some((x) => x.includes('resolve-batch')));
  const result: RunResult = { release: { provider: 'netflix', status: 'COOLDOWN', cooldownUntil: null, checkpointJson: '{}' }, emitted: 1, requests: 1, snapshot: null, drift: null, error: null };
  host.settle(job.id, { result });

  await signOutOf(await openSession(signedOut));
  const b = await openSession(signedOut);
  await signInTo(b, B);
  release();
  expect(await run).toBe('stopped');
  await b.engine.sync();
  expect(await b.store.all('watch_events')).toEqual([]);
  expect(server.account(B.email).rows).toEqual([]);
});

it('sign-out closes a streaming page that is still open, so it cannot sign itself in again', async () => {
  const a = await signedInAsA();
  const run = syncProvider(a, 'netflix', 'UTC').then(() => 'done', () => 'stopped');
  await until(() => host.snapshot().job != null);
  await signOutOf(await openSession(signedOut));
  expect(host.snapshot().job).toBeNull();
  expect(await run).toBe('stopped');
  expect(device.cookiesCleared).toBe(1);
});

it('late answers and saves of an ended session leave the new one alone', async () => {
  const a = await signedInAsA();
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  server.intercept = (url) => (url.includes('/auth/refresh') ? held.then(() => new Response('{}', { status: 401 })) : undefined);
  const refresh = a.api.refresh().catch(() => false);
  await until(() => server.log.includes('POST /api/v1/auth/refresh'));

  const b = await openSession(signedOut);
  await signInTo(b, B);
  release();
  await refresh;
  expect(device.keychain.get('refreshToken')).toBe(`R:${B.email}`);
  expect(signedOut).not.toHaveBeenCalled();
  await expect(a.setMasterKey(KEY)).rejects.toThrow('UNAUTHORIZED');
  await expect(saveTmdbToken(a, null)).rejects.toThrow('UNAUTHORIZED');
  await expect(a.api.request('GET', '/api/v1/account')).rejects.toThrow('UNAUTHORIZED');
  expect(device.keychain.has('secret.e2eeMaster')).toBe(false);
});

it('refuses to sync when the stored session belongs to another account than the library', async () => {
  const a = await signedInAsA();
  await a.library.markWatched({ mediaType: 'movie', tmdbId: 5 });
  device.keychain.set('refreshToken', `R:${B.email}`); // the app was closed between B's sign-in and the switch

  const background = await createServices(signedOut);
  await expect(background.engine.sync()).rejects.toThrow('UNAUTHORIZED');
  expect(signedOut).toHaveBeenCalled();
  expect(server.account(B.email).rows).toEqual([]);
  expect(await titles(background)).toEqual(['movie:tmdb:1', 'movie:tmdb:5']);
});
