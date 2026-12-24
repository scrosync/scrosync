import { describe, expect, it } from 'vitest';
import { ApiClient } from '../src/api';

const json = (body: unknown, status = 200, headers?: Record<string, string>) => new Response(JSON.stringify(body), { status, headers });

/** A server that answers 401 to any /auth call carrying a bearer token, as Spring does with an expired one. */
function client(saved: string | null) {
  const state = { saved, signedOut: 0, live: '', issued: 0, calls: [] as string[] };
  const fetch = async (url: string, init: RequestInit) => {
    const path = url.replace('http://s', '');
    const auth = new Headers(init.headers).get('Authorization');
    state.calls.push(`${path} ${auth ?? '-'}`);
    if (path.startsWith('/api/v1/auth/')) {
      if (auth) return json({ error: 'UNAUTHORIZED' }, 401);
      if (path.endsWith('/logout')) return new Response(null, { status: 204 });
      state.live = `t${++state.issued}`;
      return json({ userId: 'u', accessToken: state.live, expiresIn: 900, refreshToken: `r${state.issued}` });
    }
    return auth === `Bearer ${state.live}` ? json({ ok: true }) : json({ error: 'UNAUTHORIZED' }, 401);
  };
  const api = new ApiClient({
    baseUrl: 'http://s', web: false, fetch: fetch as typeof globalThis.fetch,
    loadRefreshToken: async () => state.saved, saveRefreshToken: async (t) => void (state.saved = t), onSignedOut: () => state.signedOut++,
  });
  return { api, state };
}

describe('session', () => {
  it('an expired access token is renewed without being sent, and sign-out never sends it either', async () => {
    const { api, state } = client('r0');
    await api.request('GET', '/a');
    state.live = 'expired on the server';
    expect(await api.request('GET', '/b')).toEqual({ ok: true });
    expect(state).toMatchObject({ saved: 'r2', signedOut: 0 });
    await api.signOut();
    expect(state.calls.filter((c) => c.startsWith('/api/v1/auth/'))).toEqual(['/api/v1/auth/refresh -', '/api/v1/auth/refresh -', '/api/v1/auth/logout -']);
    expect(state.saved).toBeNull();
  });

  it('a native client without a refresh token reports that it is signed out', async () => {
    const { api, state } = client(null);
    await expect(api.request('GET', '/a')).rejects.toMatchObject({ status: 401 });
    expect(state.signedOut).toBeGreaterThan(0);
  });
});
