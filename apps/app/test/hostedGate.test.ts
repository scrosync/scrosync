import { describe, expect, it } from 'vitest';
import { hostedGateAction } from '../lib/hostedGate';

describe('hostedGateAction', () => {
  const base = { signedIn: true, hosted: '1', hasToken: false, pathname: '/' };

  it('allows signed-out and self-hosted navigation', () => {
    expect(hostedGateAction({ ...base, signedIn: false })).toBe('allow');
    expect(hostedGateAction({ ...base, hosted: '0' })).toBe('allow');
    expect(hostedGateAction({ ...base, hosted: null })).toBe('allow');
  });

  it('waits for a hosted token check and allows a saved token', () => {
    expect(hostedGateAction({ ...base, hasToken: null })).toBe('wait');
    expect(hostedGateAction({ ...base, hasToken: true })).toBe('allow');
  });

  it('redirects hosted accounts without a token to token entry', () => {
    expect(hostedGateAction(base)).toBe('connect');
    expect(hostedGateAction({ ...base, pathname: '/item/movie:tmdb:1' })).toBe('connect');
  });

  it('allows account/settings/token routes while gated', () => {
    for (const pathname of ['/login', '/settings', '/billing', '/setup', '/connect-tmdb']) {
      expect(hostedGateAction({ ...base, pathname })).toBe('allow');
    }
  });

  it('leaves the token screen once a token exists', () => {
    expect(hostedGateAction({ ...base, hasToken: true, pathname: '/connect-tmdb' })).toBe('home');
  });
});
