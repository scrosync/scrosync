import { Pressable } from 'react-native';
import { router } from 'expo-router';
import { calendar } from '@stream-sync/core';
import { Card, Empty, H1, H2, Loading, Row, Screen, T } from '@/components/ui';
import { today, useLibrary, useServices } from '@/storage/ServicesProvider';

export default function Calendar() {
  const s = useServices();
  const data = useLibrary();
  if (!data) return <Loading />;
  const entries = calendar(data.states, data.meta, today(), 30);
  const days = [...new Set(entries.map((e) => e.date))];
  return (
    <Screen onRefresh={() => void s.sync()} refreshing={s.syncing}>
      <H1>Calendar</H1>
      <T muted>Next 30 days: new episodes of shows you watch and watchlisted movie releases.</T>
      {days.length === 0 ? <Empty>Nothing scheduled.</Empty> : null}
      {days.map((d) => (
        <Card key={d}>
          <H2>{new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })}</H2>
          {entries
            .filter((e) => e.date === d)
            .map((e) => (
              <Pressable key={`${e.key}:${e.season}:${e.episode}`} onPress={() => router.push({ pathname: '/item/[key]', params: { key: e.key } })} accessibilityRole="button">
                <Row>
                  <T>{e.title}</T>
                  <T muted>{e.kind === 'episode' ? `S${e.season}E${e.episode}${e.episodeName ? ` · ${e.episodeName}` : ''}` : 'Movie release'}</T>
                </Row>
              </Pressable>
            ))}
        </Card>
      ))}
    </Screen>
  );
}
