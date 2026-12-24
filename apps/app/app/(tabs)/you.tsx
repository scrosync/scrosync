import { useCallback, useState } from 'react';
import { Linking, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import type { BillingStatus } from '@scrosync/core';
import { Avatar, Card, Divider, ListRow, Screen, Section, Txt } from '@/components/ui';
import { fetchBillingStatus, statusSummary } from '@/lib/billing';
import { SPONSORS_URL } from '@/lib/links';
import { statsOf } from '@/lib/media';
import { today, timeZone, useLibrary, useLive, useServices } from '@/storage/ServicesProvider';

function syncedAgo(iso: string | null | undefined, now: number): string {
  if (!iso) return 'Not synced yet';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return 'Not synced yet';
  const mins = Math.max(0, Math.floor((now - ms) / 60000));
  if (mins < 1) return 'Synced just now';
  if (mins < 60) return `Synced ${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `Synced ${hours} h ago`;
  return `Synced ${new Date(ms).toLocaleDateString()}`;
}

export default function You() {
  const s = useServices();
  const [billing, setBilling] = useState<BillingStatus | null | undefined>(undefined);
  useFocusEffect(
    useCallback(() => {
      let alive = true;
      void fetchBillingStatus({ api: s.api })
        .then((next) => alive && setBilling(next))
        .catch(() => alive && setBilling(null));
      return () => {
        alive = false;
      };
    }, [s.api]),
  );
  const [now, setNow] = useState(Date.now);
  useFocusEffect(
    useCallback(() => {
      const tick = () => setNow(Date.now());
      tick();
      const timer = setInterval(tick, 60_000);
      return () => clearInterval(timer);
    }, []),
  );
  const account = useLive((s) => s.store.getMeta('account'));
  const lastSyncAt = useLive((s) => s.store.getMeta('lastSyncAt'));
  const review = useLive((s) => s.store.allDocs('match_review').then((d) => d.length));
  const data = useLibrary();
  const stats = data ? statsOf(data, today(), timeZone) : null;
  const summary: [string, string][] = [
    ['watched', stats ? `${Math.round(stats.minutes / 60)} h` : '–'],
    ['episodes', stats ? String(stats.episodes) : '–'],
    ['streak', stats ? `${stats.currentDailyStreak} days` : '–'],
  ];
  return (
    <Screen title="You" actions={[{ icon: 'settings', label: 'Settings', onPress: () => router.push('/settings') }]}>
      <View className="flex-row items-center gap-3 px-1">
        <Avatar name={account ?? '?'} size={48} />
        <View className="flex-1 gap-0.5">
          <Txt variant="headline" numberOfLines={1} className="text-[18px]">{account ?? '?'}</Txt>
          <View className="flex-row items-center gap-1.5">
            <View className={lastSyncAt ? 'h-2 w-2 rounded-full bg-good' : 'h-2 w-2 rounded-full bg-muted'} />
            <Txt variant="sub" tone="muted">{syncedAgo(lastSyncAt, now)}</Txt>
          </View>
        </View>
      </View>
      <Section title="Your stats" action="See all" onAction={() => router.push('/stats')} />
      <View className="flex-row gap-3">
        {summary.map(([label, value]) => (
          <Card key={label} className="flex-1 gap-0.5">
            <Txt variant="section" weight={800} className="text-[24px]">{value}</Txt>
            <Txt variant="sub" tone="muted">{label}</Txt>
          </Card>
        ))}
      </View>
      <Card padded={false}>
        <ListRow title="Streaming services" icon="tv" tile="red" right="chevron" onPress={() => router.push('/providers')} />
        <Divider inset={58} />
        <ListRow title="Integrations" sub="Stremio, media servers, trackers" icon="plug" tile="blue" right="chevron" onPress={() => router.push('/integrations')} />
        <Divider inset={58} />
        <ListRow title="Import / export" sub="Trakt, Letterboxd, IMDb, MyDramaList" icon="download" tile="green" right="chevron" onPress={() => router.push('/import')} />
        <Divider inset={58} />
        <ListRow
          title="Match review"
          icon="inbox"
          tile="orange"
          right={review && review > 0 ? String(review) : 'chevron'}
          onPress={() => router.push('/review')}
        />
        <Divider inset={58} />
        <ListRow title="Settings" sub="Privacy, passphrase, account" icon="settings" tile="gray" right="chevron" onPress={() => router.push('/settings')} />
        <Divider inset={58} />
        <ListRow title="Diagnostics" icon="info" tile="violet" right="chevron" onPress={() => router.push('/diagnostics')} />
        {billing?.hosted ? (
          <>
            <Divider inset={58} />
            <ListRow
              title="Hosted plan"
              sub={statusSummary(billing)}
              icon="credit-card"
              tile={billing.hasAccess ? 'green' : 'orange'}
              right="chevron"
              onPress={() => router.push('/billing')}
            />
          </>
        ) : null}
        {SPONSORS_URL ? (
          <>
            <Divider inset={58} />
            <ListRow title="Support ScroSync" sub="Sponsor on GitHub" icon="star" tile="accent" right="chevron" onPress={() => void Linking.openURL(SPONSORS_URL!)} />
          </>
        ) : null}
      </Card>
    </Screen>
  );
}
