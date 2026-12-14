import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { Button, Card, Chip, Chips, Divider, Empty, Loading, Poster, Progress, Screen, Segmented, Txt } from '@/components/ui';
import { LibraryLists } from '@/components/LibraryLists';
import { STATUS_LABEL, libraryEntries, type Entry } from '@/components/media';
import { today, useLibrary, useServices } from '@/storage/ServicesProvider';

const FILTERS: { label: string; test: (e: Entry) => boolean }[] = [
  { label: 'All', test: () => true },
  { label: 'Watching', test: (e) => e.status === 'in_progress' },
  { label: 'Watchlist', test: (e) => e.status === 'plan_to_watch' },
  { label: 'Completed', test: (e) => e.status === 'completed' },
  { label: 'Dropped', test: (e) => e.status === 'dropped' },
  { label: 'Rated', test: (e) => e.rating != null },
];

const KIND_FILTERS: Record<number, (e: Entry) => boolean> = {
  0: () => true,
  1: (e) => e.kind === 'show',
  2: (e) => e.kind === 'movie',
};

export default function Library() {
  const s = useServices();
  const data = useLibrary();
  const [seg, setSeg] = useState(0);
  const [grid, setGrid] = useState(true);
  const [filter, setFilter] = useState(0);
  if (!data) return <Loading />;
  const entries = seg === 3 ? [] : libraryEntries(data, today()).filter((e) => KIND_FILTERS[seg]!(e) && FILTERS[filter]!.test(e));
  const meta = (e: Entry) =>
    [e.kind === 'movie' ? 'Movie' : 'Show', STATUS_LABEL[e.status ?? ''], e.kind === 'movie' && e.playCount > 1 ? `${e.playCount} plays` : null, e.kind === 'show' && e.playCount ? `${e.playCount} episodes` : null, e.rating ? `★ ${e.rating}` : null]
      .filter(Boolean)
      .join(' · ');
  const open = (e: Entry) => router.push({ pathname: '/item/[key]', params: { key: e.key } });
  return (
    <Screen
      title="Library"
      actions={seg === 3 ? [] : [{ icon: grid ? 'rows-3' : 'layout-grid', label: grid ? 'Show as list' : 'Show as grid', onPress: () => setGrid(!grid) }]}
      onRefresh={() => void s.sync()}
      refreshing={s.syncing}
    >
      <Segmented items={['All', 'Shows', 'Movies', 'Lists']} value={seg} onChange={setSeg} />
      {seg === 3 ? (
        <LibraryLists />
      ) : (
        <>
          <Chips>
            {FILTERS.map((f, i) => (
              <Chip key={f.label} label={f.label} active={i === filter} onPress={() => setFilter(i)} />
            ))}
          </Chips>
          {entries.length === 0 ? (
            seg === 0 && filter === 0 ? (
              <Empty art="empty-library" title="Your library is empty" actions={<Button icon="search" label="Search for a show" onPress={() => router.push('/search')} />}>
                Titles you watch or add to your watchlist appear here.
              </Empty>
            ) : (
              <Empty icon="library">No titles here yet.</Empty>
            )
          ) : null}
          {grid ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
              {entries.map((e) => (
                <Pressable key={e.key} onPress={() => open(e)} accessibilityRole="button" style={{ width: 106, gap: 6 }}>
                  <Poster size={106} path={e.posterPath} />
                  <Txt variant="sub" weight={700} numberOfLines={1}>{e.title}</Txt>
                  {e.progressPct != null ? <Progress pct={e.progressPct} /> : null}
                </Pressable>
              ))}
            </View>
          ) : (
            <Card padded={false}>
              {entries.map((e, i) => (
                <View key={e.key}>
                  {i > 0 ? <Divider inset={76} /> : null}
                  <Pressable onPress={() => open(e)} accessibilityRole="button" style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 10 }}>
                    <Poster size={44} path={e.posterPath} />
                    <View style={{ flex: 1, gap: 4 }}>
                      <Txt variant="headline" numberOfLines={1}>{e.title}</Txt>
                      <Txt variant="sub" tone="muted">{meta(e)}</Txt>
                      {e.progressPct != null ? <Progress pct={e.progressPct} /> : null}
                    </View>
                  </Pressable>
                </View>
              ))}
            </Card>
          )}
        </>
      )}
    </Screen>
  );
}
