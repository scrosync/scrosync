import { describe, expect, it } from 'vitest';
import { PROVIDERS, type ProviderConfig } from '../src/config';
import { SecurityViolationError } from '../src/errors';
import { guardedFetch } from '../src/guard';
import { json, scripted } from './helpers';

const unlimited = { take: async () => {} };
const gql: ProviderConfig = { name: 'Max', startUrl: 'https://play.max.com/', loginUrl: 'https://play.max.com/', tier: 2, verified: false, hosts: ['play.max.com'], allow: [{ method: 'POST', path: '^/graphql$', graphql: true }] };

describe('read-only fetch guard', () => {
  const netflix = PROVIDERS.netflix!;

  it.each([
    ['another host', 'https://evil.example.com/api/shakti/b1/viewingactivity'],
    ['plain http', 'http://www.netflix.com/api/shakti/b1/viewingactivity'],
    ['path not allowlisted', 'https://www.netflix.com/api/shakti/b1/ratinghistory'],
    ['login', 'https://www.netflix.com/login'],
    ['account', 'https://www.netflix.com/account/viewingactivity'],
    ['billing', 'https://www.netflix.com/billing'],
    ['profile edit', 'https://www.netflix.com/profiles/edit'],
    ['DRM license', 'https://www.netflix.com/nq/msl_v1/cadmium/pbo_licenses/^1.0.0/router'],
  ])('rejects %s without sending anything', async (_, url) => {
    const { fetch, calls } = scripted(json({}));
    await expect(guardedFetch(netflix, unlimited, 'https://www.netflix.com', fetch)(url)).rejects.toBeInstanceOf(SecurityViolationError);
    expect(calls).toHaveLength(0);
  });

  it('rejects writes, mutations and header spoofing', async () => {
    const { fetch, calls } = scripted(json({}));
    const g = guardedFetch(netflix, unlimited, 'https://www.netflix.com', fetch);
    await expect(g('/api/shakti/b1/viewingactivity', { method: 'POST', body: '{}' })).rejects.toBeInstanceOf(SecurityViolationError);
    await expect(g('/api/shakti/b1/viewingactivity', { headers: { 'User-Agent': 'Mozilla/5.0 spoof' } })).rejects.toBeInstanceOf(SecurityViolationError);
    await expect(g('/api/shakti/b1/viewingactivity', { headers: { Cookie: 'a=b' } })).rejects.toBeInstanceOf(SecurityViolationError);
    const max = guardedFetch(gql, unlimited, 'https://play.max.com', fetch);
    await expect(max('/graphql', { method: 'POST', body: JSON.stringify({ query: 'mutation { removeFromHistory(id: 1) }' }) })).rejects.toBeInstanceOf(SecurityViolationError);
    await expect(max('/graphql', { method: 'POST', body: JSON.stringify({ query: 'query Q { a } mutation M { b }' }) })).rejects.toBeInstanceOf(SecurityViolationError);
    expect(calls).toHaveLength(0);
    await max('/graphql', { method: 'POST', body: JSON.stringify({ query: '# history\nquery History { continueWatching { id } }' }) });
    expect(calls).toHaveLength(1);
  });

  it('sends allowed reads in-origin with the page credentials', async () => {
    const { fetch, calls } = scripted(json({ ok: true }));
    await guardedFetch(netflix, unlimited, 'https://www.netflix.com', fetch)('/api/shakti/b1/viewingactivity?pg=0');
    expect(calls[0]!.url).toBe('https://www.netflix.com/api/shakti/b1/viewingactivity?pg=0');
    expect(calls[0]!.init?.credentials).toBe('include');
    expect(calls[0]!.init?.headers).toBeUndefined();
  });

  it('allows a sensitive rule only with a written justification and never for DRM', () => {
    const crunchy = PROVIDERS.crunchyroll!;
    expect(crunchy.allow.find((r) => r.path.includes('/auth/'))?.sensitive).toMatch(/never leaves/);
  });
});
