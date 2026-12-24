import { describe, expect, it } from 'vitest';
import { ApiError } from '@scrosync/core';
import { TransportError } from '../bridge/protocol';
import { errorText } from '../lib/errors';

describe('errorText', () => {
  it('explains known codes', () => {
    expect(errorText(new ApiError(401, 'INVALID_CREDENTIALS'))).toBe('Wrong email or password.');
    expect(errorText(new Error('E2EE_LOCKED'))).toContain('passphrase');
  });
  it('falls back by status and keeps the code for support', () => {
    expect(errorText(new ApiError(503, 'KMS_UNAVAILABLE'))).toBe('The server had a problem. Try again in a few minutes.');
    expect(errorText(new ApiError(400, 'INVALID_TIMEZONE'))).toBe('The server refused this request (INVALID_TIMEZONE).');
  });
  it('names a lost connection in every browser', () => {
    for (const m of ['Failed to fetch', 'NetworkError when attempting to fetch resource.', 'Load failed', 'Network request failed']) {
      expect(errorText(new TypeError(m))).toBe('Cannot reach the server. Check your connection.');
    }
  });
  it('explains extension problems and keeps messages the app wrote', () => {
    expect(errorText(new TransportError('extension watchdog', 'timeout'))).toContain('too long');
    expect(errorText(new Error('Use at least 8 characters.'))).toBe('Use at least 8 characters.');
  });
});
