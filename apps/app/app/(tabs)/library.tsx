import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { Bar, Card, Chip, Empty, H1, Loading, Poster, Row, Screen, T } from '@/components/ui';
import { STATUS_LABEL, libraryEntries, type Entry } from '@/components/media';
import { today, useLibrary, useServices } from '@/storage/ServicesProvider';

const FILTERS: { label: string; test: (e: Entry) => boolean }[] = [
  { label: 'All', test: () => true },
  { label: 'Movies', test: (e) => e.kind === 'movie' },
  { label: 'Shows', test: (e) => e.kind === 'show' },
  { label: 'Watching', test: (e) => e.status === 'in_progress' },
  { label: 'Watchlist', test: (e) => e.status === 'plan_to_watch' },
  { label: 'Completed', test: (e) => e.status === 'completed' },
  { label: 'Dropped', test: (e) => e.status === 'dropped' },
  { label: 'Rated', test: (e) => e.rating != null },
];

export default function Library() {
  const s = useServices();
  const data = useLibrary();
  const [filter, setFilter] = useState(0);
  if (!data) return <Loading />;
  const entries = libraryEntries(data, today()).filter(FILTERS[filter]!.test);
  return (
    <Screen onRefresh={() => void s.sync()} refreshing={s.syncing}>
      <H1>Library</H1>
      <Row>
        {FILTERS.map((f, i) => (
          <Chip key={f.label} label={f.label} active={i === filter} onPress={() => setFilter(i)} />
        ))}
      </Row>
      {entries.length === 0 ? <Empty>No titles here yet.</Empty> : null}
      {entries.map((e) => (
        <Pressable key={e.key} onPress={() => router.push({ pathname: '/item/[key]', params: { key: e.key } })} accessibilityRole="button">
          <Card>
            <Row style={{ flexWrap: 'nowrap' }}>
              <Poster path={e.posterPath} size={44} />
              <View style={{ flex: 1, gap: 4 }}>
                <T numberOfLines={1}>{e.title}</T>
                <T muted>
                  {[e.kind === 'movie' ? 'Movie' : 'Show', STATUS_LABEL[e.status ?? ''], e.kind === 'movie' && e.playCount > 1 ? `${e.playCount} plays` : null, e.kind === 'show' && e.playCount ? `${e.playCount} episodes` : null, e.rating ? `★ ${e.rating}` : null]
                    .filter(Boolean)
                    .join(' · ')}
                </T>
                {e.progressPct != null ? <Bar pct={e.progressPct} /> : null}
              </View>
            </Row>
          </Card>
        </Pressable>
      ))}
    </Screen>
  );
}
