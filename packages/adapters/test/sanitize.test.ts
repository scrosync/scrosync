import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findSecrets, sanitizeHar } from '../src/sanitize';

// Synthetic: hand-made HAR shaped like a browser export. No real capture involved.
const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlc2lnbmF0dXJl';
const har = {
  log: {
    entries: [
      {
        request: { method: 'GET', url: 'https://www.netflix.com/api/shakti/v1/viewingactivity?pg=0&authURL=abcdef1234567890&profileGuid=GUID-ALPHA', headers: [{ name: 'Cookie', value: 'NetflixId=secret' }], cookies: [{ name: 'SecureNetflixId', value: 'x' }] },
        response: {
          status: 200,
          headers: [{ name: 'Set-Cookie', value: 'NetflixId=secret' }],
          content: {
            mimeType: 'application/json',
            text: JSON.stringify({
              profileGuid: 'GUID-ALPHA',
              email: 'someone@example.org',
              profileName: 'Family',
              viewedItems: [{ title: 'Some Movie', movieID: 80100172, date: 1764892800000, note: `contact someone@example.org from 10.0.0.12`, ownerId: 'GUID-ALPHA', blob: 'A'.repeat(48), hash: 'a'.repeat(64), sha256Hash: 'b'.repeat(64) }],
              token: jwt,
            }),
          },
        },
      },
      { request: { method: 'GET', url: 'https://cdn.tracker.example/pixel' }, response: { status: 200, content: { mimeType: 'application/json', text: '{}' } } },
      { request: { method: 'GET', url: 'https://www.netflix.com/browse' }, response: { status: 200, content: { mimeType: 'text/html', text: '<html></html>' } } },
      { request: { method: 'POST', url: 'https://www.netflix.com/api/shakti/v1/pathEvaluator', postData: { text: JSON.stringify({ operationName: 'History', sessionId: 'abc', userId: 'GUID-ALPHA' }) } }, response: { status: 200, content: { mimeType: 'application/json', encoding: 'base64', text: Buffer.from('{"ok":true}').toString('base64') } } },
    ],
  },
};

describe('HAR sanitizer', () => {
  const { fixture, stats } = sanitizeHar(har, { provider: 'netflix', hosts: ['www.netflix.com'], capturedAt: '2026-12-04' });
  const text = JSON.stringify(fixture);

  it('keeps only JSON responses from the provider host and drops every header and cookie', () => {
    expect(stats).toMatchObject({ total: 4, kept: 2 });
    expect(fixture.entries.map((e) => e.method)).toEqual(['GET', 'POST']);
    expect(text).not.toMatch(/NetflixId|set-cookie|"headers"|"cookies"|tracker/i);
  });

  it('redacts secrets, PII, JWTs, emails, IPs and opaque blobs, and pseudonymises account ids consistently', () => {
    expect(text).not.toContain(jwt);
    expect(text).not.toContain('someone@example.org');
    expect(text).not.toContain('10.0.0.12');
    expect(text).not.toContain('GUID-ALPHA');
    expect(text).not.toContain('abcdef1234567890');
    expect(text).not.toContain('Family');
    expect(text).not.toContain('A'.repeat(48));
    const body = fixture.entries[0]!.body as { profileGuid: string; viewedItems: { ownerId: string; title: string; movieID: number; hash: string; sha256Hash: string }[] };
    expect(body.profileGuid).toMatch(/^\[ID-\d+\]$/);
    expect(body.viewedItems[0]!.ownerId).toBe(body.profileGuid);
    expect(fixture.entries[1]!.requestBody).toMatchObject({ operationName: 'History', sessionId: '[REDACTED]', userId: body.profileGuid });
    expect(body.viewedItems[0]).toMatchObject({ title: 'Some Movie', movieID: 80100172, hash: 'a'.repeat(64), sha256Hash: 'b'.repeat(64) });
    expect(findSecrets(text)).toEqual([]);
  });

  it('refuses to produce a fixture when something secret survives', () => {
    const sneaky = { log: { entries: [{ request: { method: 'GET', url: 'https://www.netflix.com/api/x' }, response: { status: 200, content: { mimeType: 'application/json', text: JSON.stringify({ hint: 'Bearer abcdefghijklmnop' }) } } }] } };
    expect(() => sanitizeHar(sneaky, { provider: 'netflix', hosts: ['www.netflix.com'] })).toThrow(/bearer/);
  });

  it('CLI writes the fixture, prints counts only and deletes the raw HAR', () => {
    const dir = mkdtempSync(join(tmpdir(), 'har-'));
    const raw = join(dir, 'raw.har');
    const out = join(dir, 'netflix.json');
    writeFileSync(raw, JSON.stringify(har));
    const stdout = execFileSync(process.execPath, [resolve(__dirname, '../../../scripts/sanitize-har.ts'), raw, out], { encoding: 'utf8' });
    expect(existsSync(raw)).toBe(false);
    expect(JSON.parse(readFileSync(out, 'utf8')).entries).toHaveLength(2);
    expect(stdout).toMatch(/kept 2 of 4 entries/);
    expect(stdout).not.toMatch(/Some Movie|GUID|example\.org/);
  });

  it('CLI still deletes the raw HAR when sanitising fails', () => {
    const dir = mkdtempSync(join(tmpdir(), 'har-'));
    const raw = join(dir, 'raw.har');
    writeFileSync(raw, 'not json');
    expect(() => execFileSync(process.execPath, [resolve(__dirname, '../../../scripts/sanitize-har.ts'), raw, join(dir, 'netflix.json')], { stdio: 'pipe' })).toThrow();
    expect(existsSync(raw)).toBe(false);
    expect(existsSync(join(dir, 'netflix.json'))).toBe(false);
  });

  it('CLI refuses a mistyped provider name before it touches the raw HAR', () => {
    const dir = mkdtempSync(join(tmpdir(), 'har-'));
    const raw = join(dir, 'raw.har');
    writeFileSync(raw, JSON.stringify(har));
    expect(() => execFileSync(process.execPath, [resolve(__dirname, '../../../scripts/sanitize-har.ts'), raw, join(dir, 'netflx.json')], { stdio: 'pipe' })).toThrow(/unknown provider "netflx"/);
    expect(existsSync(raw)).toBe(true);
  });
});

/** One synthetic response body through the sanitizer. */
const clean = (body: unknown) =>
  sanitizeHar({ log: { entries: [{ request: { method: 'GET', url: 'https://www.netflix.com/api/x' }, response: { status: 200, content: { mimeType: 'application/json', text: JSON.stringify(body) } } }] } }, { provider: 'netflix', hosts: ['www.netflix.com'] }).fixture.entries[0]!.body;

it('redacts every value of an array under a private key', () => {
  const body = { profileNames: ['Alice Doe'], userIds: ['u-123'], accessTokens: ['short'], titleIds: [81234567] };
  expect(clean(body)).toEqual({ profileNames: ['[PII]'], userIds: ['[ID-1]'], accessTokens: ['[REDACTED]'], titleIds: [81234567] });
});

it('redacts everything inside a private list or object, and the names of people and devices', () => {
  expect(
    clean({
      phoneNumbers: [{ country: 91, number: '98450', main: true }],
      address: { line1: '1 Main Road', city: 'Mysuru', geo: { lat: 12.3 }, note: null },
      shipping: { line1: '1 Main Road', city: 'Mysuru' },
      authTokens: [{ kind: 'video', value: 'short' }],
      actions: { REMOVE: { query: { token: 'short', titleIds: ['t1'] } } },
      profiles: [{ id: 'p-9', name: 'Alice', displayName: 'Al', info: { names: ['Alice'] }, isKid: false }],
      userInfo: { data: { name: 'Alice', surname: 'Doe' } },
      devices: [{ name: "Alice's phone", model: 'TV-1' }],
      members: ['Alice', 'Bob'],
    }),
  ).toEqual({
    phoneNumbers: [{ country: '[PII]', number: '[PII]', main: '[PII]' }],
    address: { line1: '[PII]', city: '[PII]', geo: { lat: '[PII]' }, note: null },
    shipping: { line1: '[PII]', city: '[PII]' },
    authTokens: [{ kind: '[REDACTED]', value: '[REDACTED]' }],
    actions: { REMOVE: { query: { token: '[REDACTED]', titleIds: ['t1'] } } },
    profiles: [{ id: '[ID-1]', name: '[PII]', displayName: '[PII]', info: { names: ['[PII]'] }, isKid: false }],
    userInfo: { data: { name: '[PII]', surname: '[PII]' } },
    devices: [{ name: '[PII]', model: 'TV-1' }],
    members: ['[PII]', '[PII]'],
  });
});

it('redacts people under short keys, ids used as keys, places, cards, IPv6 and JSON inside strings', () => {
  expect(
    clean({
      me: { name: 'Alice', screenName: 'al' },
      profiles: { 'QX7PROFILE42': { name: 'Alice', profileId: 'QX7PROFILE42' } },
      profile: { settings: '{"name":"Alice"}' },
      place: { latitude: 12.3, longitude: 76.6 },
      payment: { cardholder: 'Alice Doe', last4: '4242' },
      seenFrom: '2001:db8:0:1:2:3:4:5 and 2001:db8::7 at 12:30:45',
      variables: '{"userId":"u-1","titleId":7}',
      theme: { name: 'Dark' },
    }),
  ).toEqual({
    me: { name: '[PII]', screenName: '[PII]' },
    profiles: { '[ID-1]': { name: '[PII]', profileId: '[ID-1]' } },
    profile: { settings: '{"name":"[PII]"}' },
    place: { latitude: '[PII]', longitude: '[PII]' },
    payment: { cardholder: '[PII]', last4: '[PII]' },
    seenFrom: '[IP] and [IP] at 12:30:45',
    variables: '{"userId":"[ID-2]","titleId":7}',
    theme: { name: 'Dark' },
  });
});

it('keeps what an adapter is written from: titles, genres and content ids, also below a profile', () => {
  const body = {
    genres: [{ id: 'g1', name: 'Drama' }],
    template: { name: 'TrayWidget' },
    query: 'query History { items }',
    profile: { __typename: 'Profile', favoriteGenres: [{ name: 'Drama' }], history: { edges: [{ node: { id: 7, video: { id: 8, name: 'Some Movie', title: 'Some Movie' } } }] } },
  };
  expect(clean(body)).toEqual(body);
});
