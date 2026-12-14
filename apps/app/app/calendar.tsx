import { View } from 'react-native';
import { router } from 'expo-router';
import { calendar } from '@stream-sync/core';
import { Badge, Card, Empty, Loading, Poster, Screen, Txt } from '@/components/ui';
import { today, useLibrary, useServices } from '@/storage/ServicesProvider';

export default function Calendar() {
  const s = useServices();
  const data = useLibrary();
  if (!data) return <Loading />;
  const now = today();
  const entries = calendar(data.states, data.meta, now, 30);
  const days = [...new Set(entries.map((e) => e.date))];
  const label = (d: string) =>
    new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
  return (
    <Screen back="Home" title="Calendar" onRefresh={() => void s.sync()} refreshing={s.syncing}>
      <Txt tone="muted">Next 30 days of episodes and releases</Txt>
      {days.length === 0 ? <Empty art="empty-calendar" title="Nothing scheduled">New episodes of shows you watch and watchlisted movie releases appear here.</Empty> : null}
      {days.map((d) => (
        <View key={d} style={{ gap: 8 }}>
          {d === now ? <Badge label={`Today · ${label(d)}`} /> : <Txt variant="sub" tone="muted" weight={700}>{label(d)}</Txt>}
          {entries
            .filter((e) => e.date === d)
            .map((e) => (
              <Card
                key={`${e.key}:${e.season}:${e.episode}`}
                onPress={() => router.push({ pathname: '/item/[key]', params: { key: e.key } })}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}
              >
                <Poster path={e.posterPath} size={44} />
                <View style={{ flex: 1, gap: 2 }}>
                  <Txt variant="headline" numberOfLines={1}>{e.title}</Txt>
                  <Txt variant="sub" tone="muted">
                    {e.kind === 'episode'
                      ? `S${e.season} · E${e.episode}${e.episodeName ? ` · ${e.episodeName}` : ''}`
                      : 'Movie release'}
                  </Txt>
                </View>
              </Card>
            ))}
        </View>
      ))}
    </Screen>
  );
}
