import { useState } from 'react';
import { View } from 'react-native';
import { computeStats, parseCanonicalKey, showKeyOf } from '@stream-sync/core';
import { Bar, Card, Chip, H1, H2, Loading, Row, Screen, T, useTheme } from '@/components/ui';
import { timeZone, today, useLibrary } from '@/storage/ServicesProvider';

const DAY = 86_400_000;

export default function Stats() {
  const data = useLibrary();
  const t = useTheme();
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState<number | undefined>(undefined);
  if (!data) return <Loading />;
  const now = today();
  const stats = computeStats(data.events, {
    timeZone,
    today: now,
    ...(year != null ? { year } : {}),
    details: (key) => {
      if (!key) return undefined;
      const meta = data.meta.get(showKeyOf(key) ?? key);
      if (!meta) return undefined;
      const p = parseCanonicalKey(key);
      const ep = p?.season != null ? meta.episodes.find((e) => e.season === p.season && e.episode === p.episode) : undefined;
      return { runtime: ep?.runtime ?? meta.runtimeMins, genres: meta.genres };
    },
  });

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

  return (
    <Screen>
      <H1>{year != null ? `${year} in review` : 'Stats'}</H1>
      <Row>
        <Chip label="All time" active={year == null} onPress={() => setYear(undefined)} />
        <Chip label={String(thisYear)} active={year === thisYear} onPress={() => setYear(thisYear)} />
        <Chip label={String(thisYear - 1)} active={year === thisYear - 1} onPress={() => setYear(thisYear - 1)} />
      </Row>
      <Row>
        {[
          ['Plays', stats.plays],
          ['Movies', stats.movies],
          ['Episodes', stats.episodes],
          ['Hours', Math.round(stats.minutes / 60)],
        ].map(([label, n]) => (
          <Card key={label} style={{ minWidth: 130, flexGrow: 1 }}>
            <T muted>{label}</T>
            <T style={{ fontSize: 26, fontWeight: '700' }}>{n}</T>
          </Card>
        ))}
      </Row>
      <Card>
        <H2>Activity</H2>
        <View style={{ flexDirection: 'row', gap: 2 }} accessibilityLabel={`${stats.plays} plays over the last year`}>
          {weeks.map((week, w) => (
            <View key={w} style={{ gap: 2 }}>
              {week.map((c, d) => (
                <View
                  key={d}
                  style={{ width: 9, height: 9, borderRadius: 2, backgroundColor: c == null ? 'transparent' : c.n === 0 ? t.border : t.accent, opacity: c && c.n > 0 ? 0.35 + 0.65 * (c.n / max) : 1 }}
                />
              ))}
            </View>
          ))}
        </View>
        <T muted>
          Daily streak {stats.currentDailyStreak} (best {stats.longestDailyStreak}) · Weekly streak {stats.currentWeeklyStreak} (best {stats.longestWeeklyStreak})
        </T>
      </Card>
      <Card>
        <H2>By source</H2>
        {providers.map(([p, v]) => (
          <View key={p} style={{ gap: 4 }}>
            <T>
              {p} · {v.plays} plays · {Math.round(v.minutes / 60)} h
            </T>
            <Bar pct={(v.plays / Math.max(1, stats.plays)) * 100} />
          </View>
        ))}
      </Card>
      <Card>
        <H2>Top genres</H2>
        {genres.length === 0 ? <T muted>Genres appear once metadata is fetched.</T> : null}
        {genres.map(([g, n]) => (
          <View key={g} style={{ gap: 4 }}>
            <T>
              {g} · {n}
            </T>
            <Bar pct={(n / topGenre) * 100} />
          </View>
        ))}
      </Card>
    </Screen>
  );
}
