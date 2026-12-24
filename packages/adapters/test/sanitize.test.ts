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
});

it('redacts every value of an array under a private key', () => {
  const body = { profileNames: ['Alice Doe'], userIds: ['u-123'], accessTokens: ['short'], titleIds: [81234567] };
  const har = { log: { entries: [{ request: { method: 'GET', url: 'https://www.netflix.com/api/x' }, response: { status: 200, content: { mimeType: 'application/json', text: JSON.stringify(body) } } }] } };
  const { fixture } = sanitizeHar(har, { provider: 'netflix', hosts: ['www.netflix.com'] });
  expect(fixture.entries[0]!.body).toEqual({ profileNames: ['[PII]'], userIds: ['[ID-1]'], accessTokens: ['[REDACTED]'], titleIds: [81234567] });
});
