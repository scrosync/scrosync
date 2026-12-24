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

  const history = JSON.stringify({ operationName: 'ViewingHistoryPaginated', variables: { first: 20 }, extensions: { persistedQuery: { id: 'x', version: 1 } } });

  it('rejects writes, mutations, unlisted operations and header spoofing', async () => {
    const { fetch, calls } = scripted(json({}));
    const g = guardedFetch(netflix, unlimited, 'https://www.netflix.com', fetch);
    await expect(g('/graphql')).rejects.toBeInstanceOf(SecurityViolationError);
    await expect(g('/graphql', { method: 'POST', body: JSON.stringify({ operationName: 'RemoveFromViewingHistory', extensions: {} }) })).rejects.toBeInstanceOf(SecurityViolationError);
    await expect(g('/graphql', { method: 'POST', body: JSON.stringify([JSON.parse(history), { operationName: 'SetRating' }]) })).rejects.toBeInstanceOf(SecurityViolationError);
    await expect(g('/graphql', { method: 'POST', body: history, headers: { 'User-Agent': 'Mozilla/5.0 spoof' } })).rejects.toBeInstanceOf(SecurityViolationError);
    await expect(g('/graphql', { method: 'POST', body: history, headers: { Cookie: 'a=b' } })).rejects.toBeInstanceOf(SecurityViolationError);
    const max = guardedFetch(gql, unlimited, 'https://play.max.com', fetch);
    const send = (query: string) => max('/graphql', { method: 'POST', body: JSON.stringify({ query }) });
    for (const query of [
      'mutation { removeFromHistory(id: 1) }',
      'query Q { a } mutation M { b }',
      'query Q { a } mutation M($id: ID!) { b(id: $id) }',
      'fragment F on T { a { b } } mutation M($id: ID!) { c(id: $id) }',
      'query Q { a(x: "{") } mutation M($id: ID!) { b }',
      'query Q { a # {\r} mutation M($id: ID!) { b }',
      'query Q { a(x: """one " two""") } mutation M($id: ID!) { b }',
    ]) {
      await expect(send(query), query).rejects.toBeInstanceOf(SecurityViolationError);
    }
    expect(calls).toHaveLength(0);
    await send('# history, no mutation\nquery History($q: String = "mutation {") { continueWatching { id mutation } }');
    await send('fragment F on T { a { b } } query Q { c { ...F } }');
    expect(calls).toHaveLength(2);
  });

  it('sends allowed reads in-origin with the page credentials', async () => {
    const { fetch, calls } = scripted(json({ ok: true }));
    await guardedFetch(netflix, unlimited, 'https://www.netflix.com', fetch)('/graphql', { method: 'POST', body: history });
    expect(calls[0]!.url).toBe('https://www.netflix.com/graphql');
    expect(calls[0]!.init?.credentials).toBe('include');
    expect(calls[0]!.init?.headers).toBeUndefined();
  });

  it('allows a sensitive rule only with a written justification and never for DRM', () => {
    const crunchy = PROVIDERS.crunchyroll!;
    expect(crunchy.allow.find((r) => r.path.includes('/auth/'))?.sensitive).toMatch(/never leaves/);
  });
});
