import { useEffect, useMemo, useState } from 'react';
import { Platform, View } from 'react-native';
import type { ApiClient } from '@scrosync/core';
import {
  createPurchaseFlow, isUserCancelledError, toPurchaseConfirmationRequest, useIAP,
  type PurchaseConfirmation, type RequestPurchaseProps,
} from 'expo-iap';
import { Button, Txt } from '@/components/ui';
import { LIFETIME_WARNING, PlanCard } from '@/components/BillingPlanCard';
import { IAP_LIFETIME_ID, IAP_MONTHLY_ID } from '@/lib/billing';
import { errorText } from '@/lib/errors';

/**
 * Native Apple/Google store billing: expo-iap (OpenIAP) buys; our server confirms through IAPKit.
 * Kept in a native-only component so web never mounts the IAP hook.
 */
export function BillingIap({ userId, api, hasPlan, onEntitled }: {
  userId: string | null;
  api: ApiClient;
  /** A plan that still renews, from the web or a store: a second one would charge twice. */
  hasPlan: boolean;
  onEntitled: () => void;
}) {
  const [busy, setBusy] = useState<'monthly' | 'lifetime' | 'restore' | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const flow = useMemo(() => {
    if (!userId) return null;
    return createPurchaseFlow({
      confirmWithBackend: async (purchase) => {
        const request = toPurchaseConfirmationRequest(purchase);
        return api.request<PurchaseConfirmation>('POST', '/api/v1/billing/iap/confirm', request);
      },
      isConsumable: () => false,
    });
  }, [userId, api]);

  useEffect(() => () => flow?.dispose(), [flow]);

  const iap = useIAP({
    ...(flow ? { purchaseFlow: flow } : {}),
    onPurchaseFlowOutcome: ({ status }) => {
      setBusy(null);
      switch (status.status) {
        case 'entitled':
          setError(null);
          setMessage('Hosted access is active.');
          onEntitled();
          break;
        case 'verification_delayed':
          setError(null);
          setMessage('Payment received. Verification is still pending — tap Restore purchases to retry.');
          break;
        case 'store_pending':
          setMessage('Payment is pending with the store.');
          break;
        case 'ownership_conflict':
          setError('This purchase is already linked to another ScroSync account.');
          break;
        case 'test_account_restricted':
          setError('Test purchases are not accepted on this build.');
          break;
        case 'invalid':
          setMessage(null);
          setError(`Purchase could not be verified${status.reason ? ` (${status.reason})` : ''}.`);
          break;
        case 'failed':
          // The store has charged already; only our own confirmation did not go through.
          setMessage(null);
          setError('Payment received, not verified yet. Tap Restore purchases.');
          break;
        default:
          break;
      }
    },
    onPurchaseError: (purchaseError) => {
      setBusy(null);
      if (!isUserCancelledError(purchaseError)) setError(purchaseError.message);
    },
  });
  const { connected, fetchProducts } = iap;

  useEffect(() => {
    if (!connected || !flow) return;
    let alive = true;
    setLoaded(false);
    void (async () => {
      const results = await Promise.allSettled([
        fetchProducts({ skus: [IAP_MONTHLY_ID], type: 'subs' }),
        fetchProducts({ skus: [IAP_LIFETIME_ID], type: 'in-app' }),
      ]);
      if (!alive) return;
      setLoaded(true);
      const rejected = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
      if (rejected) setError(errorText(rejected.reason));
    })();
    return () => {
      alive = false;
    };
  }, [connected, fetchProducts, flow]);

  const monthlyProduct = iap.subscriptions.find((p) => p.id === IAP_MONTHLY_ID || p.id.startsWith(`${IAP_MONTHLY_ID}:`));
  const lifetimeProduct = iap.products.find((p) => p.id === IAP_LIFETIME_ID || p.id.startsWith(`${IAP_LIFETIME_ID}:`));
  const productsReady = !!monthlyProduct || !!lifetimeProduct;

  const buyMonthly = async () => {
    if (!monthlyProduct || !flow) {
      setError('Monthly product is not available from the store.');
      return;
    }
    setBusy('monthly');
    setMessage(null);
    setError(null);
    try {
      let request: RequestPurchaseProps;
      if (Platform.OS === 'ios') {
        request = { type: 'subs', request: { apple: { sku: monthlyProduct.id } } };
      } else {
        const offerToken = monthlyProduct.subscriptionOffers
          ?.map((offer) => offer.offerTokenAndroid)
          .find((token): token is string => !!token);
        request = {
          type: 'subs',
          request: {
            google: {
              skus: [monthlyProduct.id],
              ...(offerToken ? { subscriptionOffers: [{ sku: monthlyProduct.id, offerToken }] } : {}),
            },
          },
        };
      }
      await iap.requestPurchase(request);
    } catch (e) {
      setBusy(null);
      if (!isUserCancelledError(e)) setError(errorText(e));
    }
  };

  const buyLifetime = async () => {
    if (!lifetimeProduct || !flow) {
      setError('Lifetime product is not available from the store.');
      return;
    }
    setBusy('lifetime');
    setMessage(null);
    setError(null);
    try {
      const request: RequestPurchaseProps = Platform.OS === 'ios'
        ? { type: 'in-app', request: { apple: { sku: lifetimeProduct.id } } }
        : { type: 'in-app', request: { google: { skus: [lifetimeProduct.id] } } };
      await iap.requestPurchase(request);
    } catch (e) {
      setBusy(null);
      if (!isUserCancelledError(e)) setError(errorText(e));
    }
  };

  const restore = async () => {
    if (!flow) return;
    setBusy('restore');
    setMessage(null);
    setError(null);
    try {
      const outcomes = await flow.recoverPurchases({ includeFinished: true });
      const entitled = outcomes.some((o) => o.status.status === 'entitled');
      setBusy(null);
      if (entitled) {
        setMessage('Hosted access is active.');
        onEntitled();
      } else {
        setMessage(outcomes.length ? 'Restore finished; no active entitlement was found yet.' : 'No purchases found to restore.');
      }
    } catch (e) {
      setBusy(null);
      setError(errorText(e));
    }
  };

  const busyNow = busy !== null || !flow;
  const storeNote = !flow
    ? 'Preparing store billing…'
    : !connected
      ? 'Connecting to the store…'
      : loaded && !productsReady
        ? 'Store products were not found. Check App Store Connect / Play Console product IDs and that this is a signed development build.'
        : null;

  return (
    <>
      <Txt variant="section">{hasPlan ? 'Switch to lifetime' : 'Choose a mobile plan'}</Txt>
      <View className="gap-3">
        {hasPlan ? null : (
          <PlanCard
            label="Mobile · Monthly"
            price={monthlyProduct?.displayPrice ?? '$1.50'}
            per="/month"
            sub={monthlyProduct ? 'Billed by Apple / Google · local store price' : '₹149/month'}
            note="Same monthly price across web, iOS and Android."
            featured
            cta="Subscribe monthly"
            busy={busy === 'monthly'}
            disabled={busyNow || !monthlyProduct}
            onPress={() => void buyMonthly()}
          />
        )}
        <PlanCard
          label="Lifetime · one-time"
          price={lifetimeProduct?.displayPrice ?? '$59'}
          sub={lifetimeProduct ? 'Billed by Apple / Google · local store price' : '₹4,999 one-time'}
          note="Pay once, keep hosted access."
          {...(hasPlan ? { warning: LIFETIME_WARNING } : {})}
          cta="Get lifetime"
          busy={busy === 'lifetime'}
          disabled={busyNow || !lifetimeProduct}
          onPress={() => void buyLifetime()}
        />
      </View>
      {storeNote ? <Txt variant="sub" tone="muted">{storeNote}</Txt> : null}
      {error ? <Txt tone="danger">{error}</Txt> : null}
      {message ? <Txt tone="link" weight={600}>{message}</Txt> : null}
      <Button
        label={busy === 'restore' ? 'Restoring…' : 'Restore purchases'}
        kind="outline"
        icon="rotate-ccw"
        busy={busy === 'restore'}
        disabled={busy !== null || !flow}
        onPress={() => void restore()}
        className="self-stretch"
      />
    </>
  );
}
