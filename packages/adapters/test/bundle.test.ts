import { createContext, runInContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
// @ts-expect-error untyped .mjs build script
import { bundle } from '../build.mjs';
import { json } from './helpers';

describe('in-page IIFE bundle', () => {
  it('is self-contained, exposes run/providers on one global and refuses unknown providers', async () => {
    const result = await bundle({ write: false });
    const code: string = result.outputFiles.find((f: { path: string }) => f.path.endsWith('.iife.js')).text;
    expect(code).not.toMatch(/\brequire\(|\bimport\s*\(|^import /m);
    expect(code.length).toBeLessThan(250_000);
    const calls: string[] = [];
    const sandbox = { fetch: async (u: string) => (calls.push(u), json({})), location: { origin: 'https://www.netflix.com', hostname: 'www.netflix.com' }, TextEncoder, URL, Response, Intl, setTimeout: (f: () => void) => (f(), 0), console };
    const ctx = createContext({ ...sandbox, globalThis: undefined });
    runInContext('globalThis = this;', ctx);
    runInContext(code, ctx);
    const api = runInContext('StreamSyncAdapters', ctx);
    expect(Object.keys(api).sort()).toEqual(['providers', 'run']);
    expect(api.providers()).toEqual(['netflix', 'primevideo', 'crunchyroll', 'youtube', 'jiohotstar', 'disneyplus', 'sonyliv', 'zee5', 'max', 'appletv']);
    await expect(api.run('nope', { mode: 'incremental', emit: () => {} })).rejects.toThrow(/no adapter/);
    // Running an adapter on another provider's page is refused before any request.
    await expect(api.run('primevideo', { mode: 'incremental', emit: () => {} })).rejects.toThrow(/primevideo adapter on www.netflix.com/);
    // Netflix page without a signed-in profile: NEEDS_REAUTH and not a single request.
    const signedOut = await api.run('netflix', { mode: 'incremental', emit: () => {} });
    expect(signedOut.release.status).toBe('NEEDS_REAUTH');
    expect(calls).toEqual([]);
  });
});
