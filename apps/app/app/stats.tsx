import { useState } from 'react';
import { View } from 'react-native';
import { Card, Chip, Chips, Loading, Progress, Screen, Txt, alpha, useTheme } from '@/components/ui';
import { statsOf } from '@/components/media';
import { timeZone, today, useLibrary } from '@/storage/ServicesProvider';

const DAY = 86_400_000;

export default function Stats() {
  const data = useLibrary();
  const t = useTheme();
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState<number | undefined>(undefined);
  if (!data) return <Loading />;
  const now = today();
  const stats = statsOf(data, now, timeZone, year);

  // GitHub-style grid: 53 Monday-based week columns ending this week (or Dec 31 of the chosen year).
  const end = year != null ? `${year}-12-31` : now;
  const endMs = Date.parse(`${end}T00:00:00Z`);
  const endDow = (new Date(endMs).getUTCDay() + 6) % 7;
  const start = endMs - (52 * 7 + endDow) * DAY;
  const max = Math.max(1, ...Object.values(stats.heatmap));
  const weeks = Array.from({ length: 53 }, (_, w) =>
    Array.from({ length: 7 }, (_, d) => {
      const ms = start + (w * 7 + d) * DAY;
      const day = new Date(ms).toISOString().slice(0, 10);
      return ms > endMs ? null : { day, n: stats.heatmap[day] ?? 0 };
    }),
  );
  const providers = Object.entries(stats.byProvider).sort((a, b) => b[1].plays - a[1].plays);
  const genres = Object.entries(stats.byGenre).sort((a, b) => b[1] - a[1]).slice(0, 10);
  const topGenre = Math.max(1, ...genres.map((g) => g[1]));
  const numbers: [string, number][] = [
    ['Hours', Math.round(stats.minutes / 60)],
    ['Episodes', stats.episodes],
    ['Movies', stats.movies],
    ['Plays', stats.plays],
  ];

  return (
    <Screen back="You" title={year != null ? `${year} in review` : 'Stats'}>
      <Chips>
        <Chip label="All time" active={year == null} onPress={() => setYear(undefined)} />
        <Chip label={String(thisYear)} active={year === thisYear} onPress={() => setYear(thisYear)} />
        <Chip label={String(thisYear - 1)} active={year === thisYear - 1} onPress={() => setYear(thisYear - 1)} />
      </Chips>
      <View style={{ gap: 12 }}>
        {[numbers.slice(0, 2), numbers.slice(2)].map((pair, i) => (
          <View key={i} style={{ flexDirection: 'row', gap: 12 }}>
            {pair.map(([label, n]) => (
              <Card key={label} style={{ flex: 1, gap: 2 }}>
                <Txt variant="section">{n}</Txt>
                <Txt variant="sub" tone="muted">{label}</Txt>
              </Card>
            ))}
          </View>
        ))}
      </View>
      <Card>
        <Txt variant="headline">Activity</Txt>
        <View style={{ flexDirection: 'row', gap: 2 }} accessibilityLabel={`${stats.plays} plays over the last year`}>
          {weeks.map((week, w) => (
            <View key={w} style={{ gap: 2 }}>
              {week.map((c, d) => (
                <View
                  key={d}
                  style={{
                    width: 9,
                    height: 9,
                    borderRadius: 2,
                    backgroundColor: c == null ? 'transparent' : c.n === 0 ? t.border : alpha(t.accent, 0.35 + 0.65 * (c.n / max)),
                  }}
                />
              ))}
            </View>
          ))}
        </View>
        <Txt variant="sub" tone="muted">
          Daily streak {stats.currentDailyStreak} (best {stats.longestDailyStreak}) · Weekly streak {stats.currentWeeklyStreak} (best {stats.longestWeeklyStreak})
        </Txt>
      </Card>
      <Card>
        <Txt variant="headline">By source</Txt>
        {providers.map(([p, v]) => (
          <View key={p} style={{ gap: 4 }}>
            <Txt>
              {p} · {v.plays} plays · {Math.round(v.minutes / 60)} h
            </Txt>
            <Progress pct={(v.plays / Math.max(1, stats.plays)) * 100} />
          </View>
        ))}
      </Card>
      <Card>
        <Txt variant="headline">Top genres</Txt>
        {genres.length === 0 ? <Txt tone="muted">Genres appear once metadata is fetched.</Txt> : null}
        {genres.map(([g, n]) => (
          <View key={g} style={{ gap: 4 }}>
            <Txt>
              {g} · {n}
            </Txt>
            <Progress pct={(n / topGenre) * 100} />
          </View>
        ))}
      </Card>
    </Screen>
  );
}
