import { useCallback, useEffect, useState } from 'react';
import { Platform, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { ApiError, type BillingStatus } from '@scrosync/core';
import { Badge, Button, Card, Loading, Row, Screen, Txt } from '@/components/ui';
import { BillingIap } from '@/components/BillingIap';
import { PlanCard } from '@/components/BillingPlanCard';
import {
  fetchBillingStatus, formatDate, manageStoreUrl, openCustomerPortal, openUrl, planLabel, startCheckout,
} from '@/lib/billing';
import { useServices } from '@/storage/ServicesProvider';

const isWeb = Platform.OS === 'web';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const errText = (e: unknown) => (e instanceof ApiError ? e.code : e instanceof Error ? e.message : String(e));

function statusTitle(st: BillingStatus): string {
  switch (st.state) {
    case 'TRIALING': return '7-day free trial';
    case 'ACTIVE': return `${planLabel(st.plan)} hosted plan`;
    case 'LIFETIME': return 'Lifetime hosted access';
    case 'PAST_DUE': return 'Payment issue';
    case 'ON_HOLD': return 'Subscription on hold';
    case 'PAUSED': return 'Subscription paused';
    case 'CANCELLED': return 'Subscription cancelled';
    case 'EXPIRED': return 'Hosted access expired';
    default: return 'Hosted plan';
  }
}

function statusDetail(st: BillingStatus): string {
  if (st.state === 'TRIALING') {
    return `Full hosted access until ${formatDate(st.trialEndsAt)}. Choose a plan before the trial ends to keep syncing and connectors running.`;
  }
  if (st.state === 'LIFETIME') return 'Pay once. Hosted access stays active for this account under fair use.';
  if (st.state === 'ACTIVE') {
    if (st.cancelAtPeriodEnd) {
      return `Cancelled. Access stays active until ${formatDate(st.currentPeriodEnd)}; billing stops after that and no refund is issued.`;
    }
    return `Renews on ${formatDate(st.currentPeriodEnd)}. Cancel anytime; access runs to the end of the paid period.`;
  }
  if (st.state === 'PAST_DUE') {
    return `A renewal payment failed. Access continues until ${formatDate(st.currentPeriodEnd)}. Update your payment method to avoid losing hosted access.`;
  }
  if (st.state === 'ON_HOLD' || st.state === 'PAUSED' || st.state === 'CANCELLED' || st.state === 'EXPIRED') {
    return 'Hosted sync, connectors and integrations are paused. Your local library stays on this device. Subscribe again to resume.';
  }
  return '';
}

function statusTone(st: BillingStatus): 'good' | 'warn' | 'danger' | 'accent' | 'muted' {
  if (st.state === 'TRIALING' || st.state === 'ACTIVE' || st.state === 'LIFETIME') return 'good';
  if (st.state === 'PAST_DUE') return 'warn';
  return 'danger';
}

export default function Billing() {
  const s = useServices();
  const params = useLocalSearchParams<{ checkout?: string }>();
  const [status, setStatus] = useState<BillingStatus | null | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [busyPlan, setBusyPlan] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [accountId, setAccountId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const next = await fetchBillingStatus({ api: s.api });
      setStatus(next);
      setError(null);
    } catch (e) {
      setError(errText(e));
    } finally {
      setLoading(false);
    }
  }, [s.api]);

  const waitForActive = useCallback(async () => {
    for (let i = 0; i < 6; i++) {
      await sleep(1500);
      try {
        const next = await fetchBillingStatus({ api: s.api });
        setStatus(next);
        if (next && (next.state === 'ACTIVE' || next.state === 'LIFETIME')) return next;
      } catch {
        // keep polling; webhook may still be in flight
      }
    }
    return null;
  }, [s.api]);

  useEffect(() => {
    void load();
  }, [load]);

  // Dodo redirects back to /billing?checkout=success. The webhook can arrive a few seconds later.
  useEffect(() => {
    if (params.checkout !== 'success') return;
    let alive = true;
    void (async () => {
      for (let i = 0; i < 6; i++) {
        await sleep(1500);
        if (!alive) return;
        try {
          const next = await fetchBillingStatus({ api: s.api });
          if (!alive) return;
          setStatus(next);
          if (next && (next.state === 'ACTIVE' || next.state === 'LIFETIME')) return;
        } catch {
          // keep polling
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [params.checkout, s.api]);

  // Native store billing identifies the signed-in user for the server-side IAPKit binding.
  useEffect(() => {
    if (isWeb) return;
    let alive = true;
    void s.engine.account()
      .then((account) => alive && setAccountId(account.id))
      .catch(() => alive && setAccountId(null));
    return () => {
      alive = false;
    };
  }, [s]);

  const webCheckout = async (plan: 'monthly' | 'annual' | 'lifetime') => {
    setBusyPlan(plan);
    setError(null);
    setMessage(null);
    try {
      const url = await startCheckout({ api: s.api }, plan);
      await openUrl(url);
    } catch (e) {
      setError(errText(e));
      setBusyPlan(null);
    }
  };

  const portal = async () => {
    setBusyPlan('portal');
    setError(null);
    try {
      const url = await openCustomerPortal({ api: s.api });
      await openUrl(url);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusyPlan(null);
    }
  };

  const back = { back: 'You', title: 'Hosted plan', onRefresh: load, refreshing: loading };

  if (status === undefined) {
    return (
      <Screen {...back}>
        {error ? (
          <Card>
            <Txt tone="danger">{error}</Txt>
            <Button label="Try again" kind="outline" onPress={() => void load()} />
          </Card>
        ) : <Loading />}
      </Screen>
    );
  }

  if (status === null || !status.hosted) {
    return (
      <Screen {...back}>
        <Card>
          <Txt variant="headline">Self-hosted</Txt>
          <Txt tone="muted">
            Billing is only used on hosted ScroSync. This server is self-hosted and free forever, with no account billing.
          </Txt>
        </Card>
      </Screen>
    );
  }

  const nativeStore = !isWeb;
  const busy = busyPlan !== null;

  return (
    <Screen {...back}>
      <Card>
        <Row className="items-center justify-between">
          <Txt variant="headline">{statusTitle(status)}</Txt>
          <Badge label={status.state.replace(/_/g, ' ')} tone={statusTone(status)} />
        </Row>
        <Txt tone="muted">{statusDetail(status)}</Txt>
        {status.canManageBilling ? (
          <Button
            label="Manage billing & cancel"
            kind="outline"
            icon="external-link"
            busy={busyPlan === 'portal'}
            disabled={busy && busyPlan !== 'portal'}
            onPress={() => void portal()}
            className="mt-1 self-stretch"
          />
        ) : null}
        {nativeStore && status.plan === 'monthly' && status.provider !== 'DODO' && status.provider ? (
          <Button
            label="Manage store subscription"
            kind="outline"
            icon="external-link"
            onPress={() => void openUrl(manageStoreUrl())}
            className="mt-1 self-stretch"
          />
        ) : null}
      </Card>

      {error ? <Txt tone="danger">{error}</Txt> : null}
      {message ? <Txt tone="link" weight={600}>{message}</Txt> : null}

      {status.lifetime ? null : isWeb ? (
        <>
          <Txt variant="section">Choose a web plan</Txt>
          <View className="gap-3">
            <PlanCard
              label="Web · Annual"
              price="$10"
              per="/year"
              sub="₹899/year"
              note="~$0.83/month · billed yearly by Dodo Payments"
              featured
              cta="Subscribe annual"
              busy={busyPlan === 'annual'}
              disabled={busy}
              onPress={() => void webCheckout('annual')}
            />
            <PlanCard
              label="Web · Monthly"
              price="$1.50"
              per="/month"
              sub="₹149/month"
              note="Flexible monthly · billed by Dodo Payments"
              cta="Subscribe monthly"
              busy={busyPlan === 'monthly'}
              disabled={busy}
              onPress={() => void webCheckout('monthly')}
            />
            <PlanCard
              label="Lifetime · one-time"
              price="$59"
              sub="₹4,999 one-time"
              note="Pay once, keep hosted access · billed by Dodo Payments"
              cta="Get lifetime"
              busy={busyPlan === 'lifetime'}
              disabled={busy}
              onPress={() => void webCheckout('lifetime')}
            />
          </View>
        </>
      ) : (
        <BillingIap userId={accountId} api={s.api} onEntitled={() => void load()} />
      )}

      <Card>
        <Txt variant="sub" tone="muted">
          One plan, all hosted features. 7-day free trial, no free hosted tier. Cancel anytime; no refunds. Cancellation
          stops the next billing cycle and access continues until the end of the paid period. Mobile purchases are billed
          and refunded by Apple / Google under their policies. Self-hosted ScroSync is free forever.
        </Txt>
      </Card>
    </Screen>
  );
}
