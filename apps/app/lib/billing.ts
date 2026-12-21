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

const HOSTED_TIMEOUT_MS = 5000;

/** Returns null when the deployment type is unknown (offline, slow, or unauthenticated). */
export async function detectHosted(s: BillingClient): Promise<boolean | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = Symbol('timeout');
    const result = await Promise.race([
      fetchBillingStatus(s),
      new Promise<typeof timeout>((resolve) => {
        timer = setTimeout(() => resolve(timeout), HOSTED_TIMEOUT_MS);
      }),
    ]);
    if (result === timeout) return null;
    return result !== null;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const HOSTED_CHECK_TTL = 24 * 60 * 60 * 1000;

/**
 * Persists whether this server is hosted; hosted accounts require a user-supplied TMDB token.
 * Checks are cached for a day unless forced, so normal syncs do not probe billing constantly.
 */
export async function refreshHostedMeta(s: BillingClient & { store: Services['store'] }, force = false): Promise<boolean | null> {
  const cached = await s.store.getMeta('hosted');
  const checkedAt = await s.store.getMeta('hostedCheckedAt');
  const checkedMs = checkedAt ? Date.parse(checkedAt) : NaN;
  if (!force && cached != null && Number.isFinite(checkedMs) && Date.now() - checkedMs < HOSTED_CHECK_TTL) return cached === '1';
  const hosted = await detectHosted(s);
  if (hosted != null) {
    await s.store.setMeta('hosted', hosted ? '1' : '0');
    await s.store.setMeta('hostedCheckedAt', new Date().toISOString());
    return hosted;
  }
  return cached == null ? null : cached === '1';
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
