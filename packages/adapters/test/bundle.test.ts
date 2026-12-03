import { createContext, runInContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
// @ts-expect-error untyped .mjs build script
import { bundle } from '../build.mjs';
import { json } from './helpers';

describe('in-page IIFE bundle', () => {
  it('is self-contained, exposes run/providers on one global and refuses unknown providers', async () => {
    const result = await bundle({ write: false });
    const code: string = result.outputFiles[0].text;
    expect(code).not.toMatch(/\brequire\(|\bimport\s*\(|^import /m);
    expect(code.length).toBeLessThan(200_000);
    const calls: string[] = [];
    const sandbox = { fetch: async (u: string) => (calls.push(u), json({})), location: { origin: 'https://www.netflix.com' }, TextEncoder, URL, Response, Intl, setTimeout, console };
    const ctx = createContext({ ...sandbox, globalThis: undefined });
    runInContext('globalThis = this;', ctx);
    runInContext(code, ctx);
    const api = runInContext('StreamSyncAdapters', ctx);
    expect(Object.keys(api).sort()).toEqual(['providers', 'run']);
    expect(api.providers()).toEqual([]);
    await expect(api.run('netflix', { mode: 'incremental', profileHash: 'p1', emit: () => {} })).rejects.toThrow(/no adapter/);
    expect(calls).toEqual([]);
  });
});
