import { Linking, Platform } from 'react-native';
import {
  ApiError,
  BillingRedirectSchema,
  BillingStatusSchema,
  type BillingPlan,
  type BillingStatus,
} from '@scrosync/core';
import type { Services } from '@/storage/services';

type BillingClient = { api: Services['api'] };

export const IAP_MONTHLY_ID = process.env.EXPO_PUBLIC_IAP_MONTHLY_ID ?? 'dev.scrosync.hosted.monthly';
export const IAP_LIFETIME_ID = process.env.EXPO_PUBLIC_IAP_LIFETIME_ID ?? 'dev.scrosync.hosted.lifetime';

const isWeb = Platform.OS === 'web';

/** Dodo Payments web checkout. */
export async function startCheckout(s: BillingClient, plan: BillingPlan): Promise<string> {
  const result = await s.api.request('POST', '/api/v1/billing/checkout', { plan }, BillingRedirectSchema);
  return result.url;
}

export async function openCustomerPortal(s: BillingClient): Promise<string> {
  const result = await s.api.request('POST', '/api/v1/billing/portal', undefined, BillingRedirectSchema);
  return result.url;
}

export async function fetchBillingStatus(s: BillingClient): Promise<BillingStatus | null> {
  try {
    return await s.api.request('GET', '/api/v1/billing/status', undefined, BillingStatusSchema);
  } catch (e) {
    // Self-hosted servers do not expose billing at all.
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

export async function openUrl(url: string): Promise<void> {
  if (isWeb && typeof globalThis.location !== 'undefined') {
    globalThis.location.assign(url);
    return;
  }
  await Linking.openURL(url);
}

export function manageStoreUrl(): string {
  return Platform.OS === 'ios'
    ? 'https://apps.apple.com/account/subscriptions'
    : 'https://play.google.com/store/account/subscriptions';
}

/** A plan that can charge again. The server refuses a second one, so only lifetime stays on offer. */
export function renews(status: BillingStatus): boolean {
  return ['ACTIVE', 'PAST_DUE', 'ON_HOLD', 'PAUSED'].includes(status.state) && !status.cancelAtPeriodEnd;
}

export interface CheckoutReturn { checkout?: string; status?: string; payment_id?: string; subscription_id?: string }

/** What happened to the checkout the customer comes back from. The payment is confirmed only by our own server. */
export function checkoutResult(back: CheckoutReturn, status: BillingStatus | null | undefined): 'none' | 'declined' | 'waiting' | 'confirmed' {
  if (back.checkout !== 'success' || status === null) return 'none';
  if (back.status === 'failed' || back.status === 'cancelled') return 'declined';
  // An older plan can still be ACTIVE while the new payment is on its way.
  const lifetime = !!back.payment_id && !back.subscription_id;
  const active = status?.state === 'ACTIVE' && !status.cancelAtPeriodEnd;
  return status?.state === 'LIFETIME' || (active && !lifetime) ? 'confirmed' : 'waiting';
}

export function planLabel(plan: string | null | undefined): string {
  if (plan === 'monthly') return 'Monthly';
  if (plan === 'annual') return 'Annual';
  if (plan === 'lifetime') return 'Lifetime';
  return 'Hosted';
}

export function statusSummary(status: BillingStatus | null | undefined): string {
  if (!status) return 'Unavailable';
  if (!status.hosted) return 'Self-hosted';
  switch (status.state) {
    case 'TRIALING': {
      const days = status.trialEndsAt ? Math.max(0, Math.ceil((Date.parse(status.trialEndsAt) - Date.now()) / 86_400_000)) : 0;
      return `Trial · ${days} day${days === 1 ? '' : 's'} left`;
    }
    case 'ACTIVE':
      return status.cancelAtPeriodEnd ? `Active · ends ${formatDate(status.currentPeriodEnd)}` : `Active · ${planLabel(status.plan)}`;
    case 'LIFETIME':
      return 'Lifetime access';
    case 'PAST_DUE':
    case 'ON_HOLD':
      return 'Payment issue';
    case 'PAUSED':
      return 'Paused';
    default:
      return 'No access · subscribe';
  }
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}
