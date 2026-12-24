import { describe, expect, it } from 'vitest';
import type { Mapping, WatchEvent } from '@scrosync/core';
import { STREAMING, openIn } from '../lib/streaming';

const play = (e: Partial<WatchEvent>): WatchEvent =>
  ({ clientEventId: 'x', watchedAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', status: 'completed', timestampPrecision: 'exact', deleted: false, ...e }) as WatchEvent;
const series: Mapping = { provider: 'netflix', providerItemId: '900', tmdbId: 7, mediaType: 'series' } as Mapping;

describe('openIn', () => {
  it('resumes the exact video when it was left unfinished', () => {
    const events = [play({ canonicalKey: 'show:tmdb:7:s1:e2', provider: 'crunchyroll', providerItemId: 'EP2', status: 'in_progress' })];
    expect(openIn('show:tmdb:7:s1:e2', events, [])).toEqual({ name: 'Crunchyroll', url: 'https://www.crunchyroll.com/watch/EP2', resumes: true });
  });

  it('opens the show page after a finished episode', () => {
    const events = [play({ canonicalKey: 'show:tmdb:7:s1:e2', provider: 'netflix', providerItemId: '902' })];
    expect(openIn('show:tmdb:7', events, [series])).toEqual({ name: 'Netflix', url: 'https://www.netflix.com/title/900', resumes: false });
    // Another device pulled the plays but never resolved the title: no show page, and the finished episode must not replay.
    expect(openIn('show:tmdb:7', events, [])).toBeNull();
  });

  it('opens the asked episode itself, and the show page for one not played yet', () => {
    const events = [
      play({ canonicalKey: 'show:tmdb:7:s1:e1', provider: 'netflix', providerItemId: '901' }),
      play({ canonicalKey: 'show:tmdb:7:s1:e2', provider: 'netflix', providerItemId: '902', status: 'in_progress', watchedAt: '2026-01-02T00:00:00Z' }),
    ];
    expect(openIn('show:tmdb:7:s1:e1', events, [series])).toMatchObject({ url: 'https://www.netflix.com/watch/901', resumes: false });
    expect(openIn('show:tmdb:7:s1:e3', events, [series])).toMatchObject({ url: 'https://www.netflix.com/title/900', resumes: false });
    // Without the show's page, never start the episode played last in place of the one asked for.
    expect(openIn('show:tmdb:7:s1:e3', events, [])).toBeNull();
    expect(openIn('show:tmdb:7', events, [series])).toMatchObject({ url: 'https://www.netflix.com/watch/902', resumes: true });
  });

  it('uses the service of the latest play and skips sources without a public page', () => {
    const events = [
      play({ canonicalKey: 'movie:tmdb:1', provider: 'primevideo', providerItemId: 'amzn1.dv.gti.a' }),
      play({ canonicalKey: 'movie:tmdb:1', provider: 'appletv', providerItemId: 'umc.cmc.b', watchedAt: '2026-02-01T00:00:00Z' }),
      play({ canonicalKey: 'movie:tmdb:1', provider: 'jellyfin', providerItemId: 'j', watchedAt: '2026-03-01T00:00:00Z' }),
    ];
    expect(openIn('movie:tmdb:1', events, [])?.url).toBe('https://tv.apple.com/movie/umc.cmc.b');
    expect(openIn('movie:tmdb:2', events, [])).toBeNull();
  });

  it('escapes ids that came from synced data', () => {
    const events = [play({ canonicalKey: 'movie:tmdb:1', provider: 'netflix', providerItemId: '1/../../logout?x=' })];
    expect(openIn('movie:tmdb:1', events, [])?.url).toBe('https://www.netflix.com/watch/1%2F..%2F..%2Flogout%3Fx%3D');
  });
});

it('offers only services checked against the real site', () => {
  expect(STREAMING).toEqual(['netflix', 'primevideo', 'crunchyroll', 'youtube', 'jiohotstar', 'appletv']);
});
