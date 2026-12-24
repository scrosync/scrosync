import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Metadata } from '@scrosync/core';
import { openSession, signInTo } from '../storage/account';
import { fetchTitleDetails, refreshMetadata } from '../storage/metadata';
import { createServices, ensureMetadata, type Services } from '../storage/services';
import { device, fakeServer, movie } from './device';

const HOUR = 3600_000;
let clock = Date.now(); // goes on from test to test, because the Wikidata rate limit remembers its last call
let server: ReturnType<typeof fakeServer>;
let s: Services;
/** What TMDB answers for a path like "/movie/7"; undefined means it does not know the title. */
let tmdb: (path: string) => object | number | undefined;
let wikidata: number | object;

beforeEach(async () => {
  vi.useFakeTimers({ now: clock });
  server = fakeServer();
  await (await createServices()).store.clear();
  device.keychain.clear();
  s = await openSession(() => undefined);
  await signInTo(s, { email: 'a@x.test', password: 'pw' });
  device.keychain.set('secret.tmdbToken', 'token');
  tmdb = (path) => ({ title: `Title ${path.split('/').at(-1)}`, poster_path: '/p.jpg', runtime: 100 });
  wikidata = {};
  server.intercept = (url) => {
    const reply = (body: object | number | undefined) =>
      typeof body === 'number' ? new Response('{}', { status: body }) : body ? new Response(JSON.stringify(body)) : new Response('{}', { status: 404 });
    if (url.startsWith('https://api.themoviedb.org/3/')) return reply(tmdb(new URL(url).pathname.slice(2)));
    if (url.startsWith('https://www.wikidata.org/')) return reply(wikidata);
    return undefined;
  };
});
afterEach(() => {
  clock = Date.now() + HOUR;
  vi.useRealTimers();
});

/** Runs work that waits on rate limits, without waiting for real. */
async function run<T>(work: Promise<T>): Promise<T> {
  let done = false;
  void work.then(() => (done = true), () => (done = true));
  while (!done) await vi.advanceTimersByTimeAsync(1000);
  return work;
}
const keys = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i);
const library = (ids: number[]) => s.store.write('canonical_media_state', ids.map(movie));
const cached = async () => new Map((await s.store.allDocs<Metadata>('media_metadata_cache')).map((d) => [d.key, d.data]));

it('lists director and writer of a film, and the creator of a show', async () => {
  tmdb = () => ({
    credits: { cast: [{ id: 1, name: 'Actor', character: 'X' }], crew: [{ id: 2, name: 'Dir', job: 'Director' }, { id: 3, name: 'Wri', job: 'Writer' }, { id: 5, name: 'Grip', job: 'Grip' }] },
    created_by: [{ id: 4, name: 'Cre' }],
  });
  const names = async (type: 'movie' | 'tv') => (await fetchTitleDetails(1, type)).crew.map((c: { name: string }) => c.name);
  expect(await names('movie')).toEqual(['Dir', 'Wri']);
  expect(await names('tv')).toEqual(['Cre']);
});

it('reaches every title of a large library before it refreshes old ones', async () => {
  await library(keys(1, 60));
  for (let sync = 0; sync < 3; sync++) {
    await run(ensureMetadata(s));
    await vi.advanceTimersByTimeAsync(25 * HOUR); // the first titles are stale again by the next sync
  }
  expect((await cached()).size).toBe(60);

  // Then the oldest copies come first: the third sync had room for titles 1 to 15 again.
  await run(ensureMetadata(s));
  const oldest = [...(await cached())].sort((a, b) => a[1].refreshedAt!.localeCompare(b[1].refreshedAt!)).map(([k]) => k);
  expect(oldest.slice(-25).sort()).toEqual(keys(16, 25).map((n) => `movie:tmdb:${n}`).sort());
});

it('titles no database knows do not hold back the others, and are asked again a day later or with a new token', async () => {
  tmdb = (path) => (Number(path.split('/').at(-1)) <= 30 ? undefined : { title: 'Known' });
  await library(keys(1, 40));
  await run(ensureMetadata(s));
  await run(ensureMetadata(s));
  expect([...(await cached()).keys()].sort()).toEqual(keys(31, 10).map((n) => `movie:tmdb:${n}`));

  const asked = () => server.log.filter((x) => x === 'GET /3/movie/1').length;
  const before = asked();
  await run(ensureMetadata(s));
  expect(asked()).toBe(before);
  await s.store.setMeta('metadataKeysVersion', 'new token');
  await run(ensureMetadata(s));
  expect(asked()).toBe(before + 1);
  await vi.advanceTimersByTimeAsync(25 * HOUR);
  await run(ensureMetadata(s));
  expect(asked()).toBe(before + 2);
});

it('makes way for a change the user makes meanwhile', async () => {
  await library(keys(1, 10));
  tmdb = (path) => {
    if (path === '/movie/3') void s.library.markWatched({ mediaType: 'movie', tmdbId: 99 });
    return { title: 'Known' };
  };
  await run(ensureMetadata(s));
  expect((await cached()).size).toBeLessThan(6);
  await run(ensureMetadata(s));
  expect((await cached()).size).toBe(11);
});

it('titles a database keeps refusing do not hold back the others', async () => {
  tmdb = (path) => (Number(path.split('/').at(-1)) <= 4 ? 500 : { title: 'Known' });
  wikidata = 503;
  await library(keys(1, 10));
  await run(ensureMetadata(s));
  await run(ensureMetadata(s));
  expect((await cached()).size).toBe(6);
});

it('keeps the good copy when TMDB fails, here and on the server', async () => {
  await library([7, 8]);
  await run(refreshMetadata(s, 'movie:tmdb:7', 'movie', 7));
  const good = (await cached()).get('movie:tmdb:7')!;
  expect(good).toMatchObject({ title: 'Title 7', posterPath: '/p.jpg', runtimeMins: 100 });
  const sent = () => server.log.filter((x) => x === 'POST /api/v1/metadata/cache').length;
  const before = sent();

  await vi.advanceTimersByTimeAsync(25 * HOUR);
  wikidata = {
    query: { search: [{ title: 'Q1' }] },
    entities: { Q1: { labels: { en: { value: 'Poor copy' } }, claims: {} } },
  };
  for (const failure of [503, 401, 404]) {
    tmdb = (path) => (path === '/movie/7' ? failure : { title: 'Known' });
    expect(await run(refreshMetadata(s, 'movie:tmdb:7', 'movie', 7))).toEqual(good);
  }
  expect((await cached()).get('movie:tmdb:7')).toEqual(good);
  expect(sent()).toBe(before);

  // Without any copy the free databases still help.
  tmdb = () => 503;
  expect(await run(refreshMetadata(s, 'movie:tmdb:9', 'movie', 9))).toMatchObject({ title: 'Poor copy' });
});

it('shows a TVmaze summary as plain text', async () => {
  device.keychain.delete('secret.tmdbToken');
  wikidata = {
    query: { search: [{ title: 'Q1' }] },
    entities: { Q1: { claims: { P8600: [{ mainsnak: { datavalue: { value: '5' } } }] } } },
  };
  const others = server.intercept!;
  let summary = '';
  server.intercept = (url, init) => (url.startsWith('https://api.tvmaze.com/shows/5?') ? new Response(JSON.stringify({ id: 5, summary })) : others(url, init));
  const overview = async (html: string) => {
    summary = html;
    return (await run(fetchTitleDetails(1, 'tv'))).overview;
  };
  expect(await overview('<p><b>Show</b> &amp; &quot;tell&quot;, it&#39;s on.</p>')).toBe('Show & "tell", it\'s on.');
  expect(await overview('Write &amp;quot; for a quote <img src=x')).toBe('Write &quot; for a quote');
});
