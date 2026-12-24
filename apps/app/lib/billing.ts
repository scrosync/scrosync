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
      return 'Payment issue';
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
