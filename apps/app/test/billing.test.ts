import { describe, expect, it, vi } from 'vitest';
import type { BillingStatus } from '@scrosync/core';

vi.mock('react-native', () => ({ Platform: { OS: 'web' }, Linking: {} }));
const { checkoutResult, renews } = await import('../lib/billing');

const status = (state: BillingStatus['state'], cancelAtPeriodEnd = false) => ({ state, cancelAtPeriodEnd }) as BillingStatus;

describe('renews', () => {
  it('hides a second plan while the first can still charge', () => {
    for (const state of ['ACTIVE', 'PAST_DUE', 'ON_HOLD', 'PAUSED'] as const) expect(renews(status(state))).toBe(true);
    for (const state of ['TRIALING', 'EXPIRED', 'CANCELLED', 'LIFETIME'] as const) expect(renews(status(state))).toBe(false);
    expect(renews(status('ACTIVE', true))).toBe(false);
  });
});

describe('checkoutResult', () => {
  const subscription = { checkout: 'success', subscription_id: 'sub_1', status: 'active' };
  const lifetime = { checkout: 'success', payment_id: 'pay_1', status: 'succeeded' };
  it('waits until the server confirms the plan that was bought', () => {
    expect(checkoutResult(subscription, undefined)).toBe('waiting');
    expect(checkoutResult(subscription, status('TRIALING'))).toBe('waiting');
    expect(checkoutResult(subscription, status('ACTIVE'))).toBe('confirmed');
    expect(checkoutResult(subscription, status('ACTIVE', true))).toBe('waiting');
    expect(checkoutResult(lifetime, status('ACTIVE'))).toBe('waiting');
    expect(checkoutResult(lifetime, status('LIFETIME'))).toBe('confirmed');
  });
  it('tells a declined card from no checkout at all', () => {
    expect(checkoutResult({ ...lifetime, status: 'failed' }, status('TRIALING'))).toBe('declined');
    expect(checkoutResult({ checkout: 'cancelled' }, status('TRIALING'))).toBe('none');
    expect(checkoutResult({}, status('ACTIVE'))).toBe('none');
    expect(checkoutResult(subscription, null)).toBe('none');
  });
});
