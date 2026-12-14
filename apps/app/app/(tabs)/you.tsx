import { View } from 'react-native';
import { router } from 'expo-router';
import { Avatar, Card, Divider, ListRow, Screen, Section, Txt } from '@/components/ui';
import { statsOf } from '@/components/media';
import { today, timeZone, useLibrary, useLive } from '@/storage/ServicesProvider';

export default function You() {
  const account = useLive((s) => s.store.getMeta('account'));
  const data = useLibrary();
  const stats = data ? statsOf(data, today(), timeZone) : null;
  const summary: [string, string][] = [
    ['watched', stats ? `${Math.round(stats.minutes / 60)} h` : '–'],
    ['episodes', stats ? String(stats.episodes) : '–'],
    ['streak', stats ? `${stats.currentDailyStreak} days` : '–'],
  ];
  return (
    <Screen title="You" actions={[{ icon: 'settings', label: 'Settings', onPress: () => router.push('/settings') }]}>
      <Card style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <Avatar name={account ?? '?'} size={48} />
        <View style={{ flex: 1, gap: 2 }}>
          <Txt variant="headline">{account ?? '?'}</Txt>
          <Txt variant="sub" tone="muted">Signed in</Txt>
        </View>
      </Card>
      <Section title="Your stats" action="See all" onAction={() => router.push('/stats')} />
      <View style={{ flexDirection: 'row', gap: 12 }}>
        {summary.map(([label, value]) => (
          <Card key={label} style={{ flex: 1, gap: 2 }}>
            <Txt variant="section">{value}</Txt>
            <Txt variant="sub" tone="muted">{label}</Txt>
          </Card>
        ))}
      </View>
      <Card padded={false}>
        <ListRow title="Streaming services" icon="tv" right="chevron" onPress={() => router.push('/providers')} />
        <Divider inset={58} />
        <ListRow title="Integrations" sub="Stremio, Jellyfin, Plex, Emby, Kodi" icon="plug" right="chevron" onPress={() => router.push('/integrations')} />
        <Divider inset={58} />
        <ListRow title="Import and export" sub="Trakt, Letterboxd, IMDb" icon="file-down" right="chevron" onPress={() => router.push('/import')} />
        <Divider inset={58} />
        <ListRow title="Match review" icon="sparkles" right="chevron" onPress={() => router.push('/review')} />
        <Divider inset={58} />
        <ListRow title="Settings" sub="Privacy, passphrase, account" icon="settings" right="chevron" onPress={() => router.push('/settings')} />
        <Divider inset={58} />
        <ListRow title="Diagnostics" icon="stethoscope" tile="muted" right="chevron" onPress={() => router.push('/diagnostics')} />
      </Card>
    </Screen>
  );
}
