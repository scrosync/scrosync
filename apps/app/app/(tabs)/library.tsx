import { useState } from 'react';
import { Pressable, useWindowDimensions, View } from 'react-native';
import { router } from 'expo-router';
import { Button, Card, Chip, Chips, Divider, Empty, Icon, Loading, Poster, Progress, Screen, Segmented, Txt, useTheme } from '@/components/ui';
import { LibraryLists } from '@/components/library/LibraryLists';
import { STATUS_LABEL, libraryEntries, type Entry } from '@/lib/media';
import { today, useLibrary, useServices } from '@/storage/ServicesProvider';

const FILTERS: { label: string; test: (e: Entry) => boolean }[] = [
  { label: 'All', test: () => true },
  { label: 'Watching', test: (e) => e.status === 'in_progress' },
  { label: 'Watchlist', test: (e) => e.status === 'plan_to_watch' },
  { label: 'Completed', test: (e) => e.status === 'completed' },
  { label: 'Dropped', test: (e) => e.status === 'dropped' },
  { label: 'Rated', test: (e) => e.rating != null },
];

const SEGMENTS = ['Shows', 'Movies', 'Lists'];
const KIND_FILTERS: Record<number, (e: Entry) => boolean> = {
  0: (e) => e.kind === 'show',
  1: (e) => e.kind === 'movie',
};

export default function Library() {
  const s = useServices();
  const data = useLibrary();
  const t = useTheme();
  const { width } = useWindowDimensions();
  const [seg, setSeg] = useState(0);
  const [grid, setGrid] = useState(true);
  const [filter, setFilter] = useState(0);
  if (!data) return <Loading />;
  const all = libraryEntries(data, today());
  const entries = seg === 2 ? [] : all.filter((e) => KIND_FILTERS[seg]!(e) && FILTERS[filter]!.test(e));
  const meta = (e: Entry) =>
    [e.kind === 'movie' ? 'Movie' : 'Show', STATUS_LABEL[e.status ?? ''], e.kind === 'movie' && e.playCount > 1 ? `${e.playCount} plays` : null, e.kind === 'show' && e.playCount ? `${e.playCount} episodes` : null, e.rating ? `★ ${e.rating}` : null]
      .filter(Boolean)
      .join(' · ');
  const open = (e: Entry) => router.push({ pathname: '/item/[key]', params: { key: e.key } });

  // Responsive poster grid: 3 columns on phones, up to 5 on wide web content, capped at 170 px per poster.
  const contentWidth = Math.min(width, 900) - 40;
  const columns = contentWidth >= 760 ? 5 : contentWidth >= 540 ? 4 : 3;
  const cell = Math.min(170, Math.floor((contentWidth - 12 * (columns - 1)) / columns));

  return (
    <Screen
      title="Library"
      actions={seg === 2 ? [] : [{ icon: grid ? 'rows-3' : 'layout-grid', label: grid ? 'Show as list' : 'Show as grid', onPress: () => setGrid(!grid) }]}
      onRefresh={() => void s.sync()}
      refreshing={s.syncing}
    >
      <Segmented items={SEGMENTS} value={seg} onChange={setSeg} />
      {seg === 2 ? (
        <LibraryLists />
      ) : (
        <>
          <Chips>
            {FILTERS.map((f, i) => (
              <Chip key={f.label} label={f.label} active={i === filter} onPress={() => setFilter(i)} />
            ))}
          </Chips>
          {entries.length === 0 ? (
            all.length === 0 && filter === 0 ? (
              <Empty art="empty-library" title="Your library is empty" actions={<Button icon="search" label="Search for a show" onPress={() => router.push('/search')} />}>
                Titles you watch or add to your watchlist appear here.
              </Empty>
            ) : (
              <Empty icon="library">No titles here yet.</Empty>
            )
          ) : null}
          {grid ? (
            <View className="flex-row flex-wrap gap-3">
              {entries.map((e) => (
                <Pressable key={e.key} testID={`library-item-${e.key}`} onPress={() => open(e)} accessibilityRole="button" accessibilityLabel={e.title} style={{ width: cell }} className="gap-1.5 active:opacity-80">
                  <Poster size={cell} path={e.posterPath} />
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
                  <Pressable testID={`library-item-${e.key}`} onPress={() => open(e)} accessibilityRole="button" accessibilityLabel={e.title} className="flex-row items-center gap-3 px-4 py-2.5 active:opacity-80">
                    <Poster size={44} path={e.posterPath} />
                    <View className="flex-1 gap-1">
                      <Txt variant="headline" numberOfLines={1}>{e.title}</Txt>
                      <Txt variant="sub" tone="muted">{meta(e)}</Txt>
                      {e.progressPct != null ? <Progress pct={e.progressPct} /> : null}
                    </View>
                    <Icon name="chevron-right" size={20} color={t.muted} />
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
