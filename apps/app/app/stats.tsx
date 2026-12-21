import { useState } from 'react';
import { View } from 'react-native';
import { Card, Loading, Progress, Screen, Section, Segmented, Txt } from '@/components/ui';
import { cn } from '@/lib/cn';
import { statsOf } from '@/lib/media';
import { timeZone, today, useLibrary } from '@/storage/ServicesProvider';

export default function Stats() {
  const data = useLibrary();
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState<number | undefined>(undefined);
  if (!data) return <Loading />;
  const now = today();
  const stats = statsOf(data, now, timeZone, year);
  const yearIndex = year === thisYear ? 1 : year === thisYear - 1 ? 2 : 0;

  // Monthly activity bars (board S2): sum the daily heatmap into Jan–Dec for the chosen range.
  const byMonth = Array.from({ length: 12 }, (_, m) =>
    Object.entries(stats.heatmap).reduce((sum, [day, n]) => (Number(day.slice(5, 7)) === m + 1 ? sum + n : sum), 0),
  );
  const maxMonth = Math.max(1, ...byMonth);
  const currentMonth = year != null ? 11 : new Date().getMonth();

  const providers = Object.entries(stats.byProvider).sort((a, b) => b[1].plays - a[1].plays);
  const genres = Object.entries(stats.byGenre).sort((a, b) => b[1] - a[1]).slice(0, 10);
  const genreTotal = Math.max(1, genres.reduce((sum, [, n]) => sum + n, 0));
  const numbers: [string, string][] = [
    ['watched', `${Math.round(stats.minutes / 60)} h`],
    ['episodes', String(stats.episodes)],
    ['movies', String(stats.movies)],
    ['longest streak', `${stats.longestDailyStreak} days`],
  ];

  return (
    <Screen back="You" title={year != null ? `${year} in review` : 'Stats'}>
      <Segmented
        items={['All time', String(thisYear), String(thisYear - 1)]}
        value={yearIndex}
        onChange={(i) => setYear(i === 0 ? undefined : i === 1 ? thisYear : thisYear - 1)}
      />
      <View className="gap-3">
        {[numbers.slice(0, 2), numbers.slice(2)].map((pair, i) => (
          <View key={i} className="flex-row gap-3">
            {pair.map(([label, value]) => (
              <Card key={label} className="flex-1 gap-0.5 p-4">
                <Txt variant="section" weight={800} className="text-[28px]">{value}</Txt>
                <Txt variant="sub" tone="muted">{label}</Txt>
              </Card>
            ))}
          </View>
        ))}
      </View>

      <Section title="Activity" />
      <Card>
        <View className="h-[128px] flex-row items-end gap-1.5" accessibilityLabel={`${stats.plays} plays`}>
          {byMonth.map((n, i) => {
            const height = n === 0 ? 2 : Math.max(4, Math.round((n / maxMonth) * 88));
            return (
              <View key={i} className="flex-1 items-center gap-1.5">
                <View className="h-[92px] w-full justify-end">
                  <View style={{ height }} className={cn('w-full rounded-md', i === currentMonth && n > 0 ? 'bg-accent' : 'bg-accent-muted')} />
                </View>
                <Txt variant="sub" tone="muted" className="text-[11px] leading-4">{'JFMAMJJASOND'[i]}</Txt>
              </View>
            );
          })}
        </View>
        <Txt variant="sub" tone="muted">
          Daily streak {stats.currentDailyStreak} (best {stats.longestDailyStreak}) · Weekly streak {stats.currentWeeklyStreak} (best {stats.longestWeeklyStreak})
        </Txt>
      </Card>

      <Section title="Top genres" />
      {genres.length === 0 ? (
        <Txt tone="muted">Genres appear once metadata is fetched.</Txt>
      ) : (
        <View className="gap-3">
          {genres.map(([genre, n]) => {
            const pct = Math.round((n / genreTotal) * 100);
            return (
              <View key={genre} className="gap-1.5">
                <View className="flex-row justify-between gap-3">
                  <Txt weight={600} numberOfLines={1} className="flex-1">{genre}</Txt>
                  <Txt variant="sub" tone="muted">{pct}%</Txt>
                </View>
                <Progress pct={pct} height={6} />
              </View>
            );
          })}
        </View>
      )}

      <Section title="By source" />
      <Card>
        {providers.length === 0 ? <Txt tone="muted">No plays yet.</Txt> : null}
        {providers.map(([p, v]) => (
          <View key={p} className="gap-1.5">
            <View className="flex-row justify-between gap-3">
              <Txt className="flex-1">{p}</Txt>
              <Txt variant="sub" tone="muted">{v.plays} plays · {Math.round(v.minutes / 60)} h</Txt>
            </View>
            <Progress pct={(v.plays / Math.max(1, stats.plays)) * 100} />
          </View>
        ))}
      </Card>
    </Screen>
  );
}
