import { Linking, Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { upNext } from '@stream-sync/core';
import { Bar, Button, Card, Empty, H1, H2, Loading, Poster, Row, Screen, T } from '@/components/ui';
import { STATUS_LABEL, idsOf, stremioUrl, titleOf } from '@/components/media';
import { today, useLibrary, useServices } from '@/storage/ServicesProvider';

export default function Home() {
  const s = useServices();
  const data = useLibrary();
  if (!data) return <Loading />;
  const now = today();
  const watching = data.states
    .filter((x) => x.status === 'in_progress' && x.maxProgressPct != null && x.maxProgressPct < 100)
    .sort((a, b) => (b.lastWatchedAt ?? '').localeCompare(a.lastWatchedAt ?? ''))
    .slice(0, 10);
  const next = upNext(data.states, data.meta, { today: now }).slice(0, 20);
  const open = (key: string) => router.push({ pathname: '/item/[key]', params: { key } });

  return (
    <Screen onRefresh={() => void s.sync()} refreshing={s.syncing}>
      <Row style={{ justifyContent: 'space-between' }}>
        <H1>Home</H1>
        <Button small kind="plain" label="Search" onPress={() => router.push('/search')} />
      </Row>
      {s.lastError === 'E2EE_LOCKED' ? (
        <Card>
          <T>This account uses Strict E2EE. Enter your passphrase to sync.</T>
          <Button small label="Unlock" onPress={() => router.push('/settings')} />
        </Card>
      ) : s.lastError ? (
        <T muted>Offline: {s.lastError}. Changes are saved and will sync later.</T>
      ) : null}

      <H2>Continue watching</H2>
      {watching.length === 0 ? <Empty>Nothing in progress.</Empty> : null}
      {watching.map((x) => (
        <Pressable key={x.canonicalKey} onPress={() => open(x.canonicalKey)} accessibilityRole="button">
          <Card>
            <T numberOfLines={1}>{titleOf(x.canonicalKey, x, data.meta)}</T>
            <Bar pct={x.maxProgressPct ?? 0} />
            <T muted>{STATUS_LABEL[x.status ?? ''] ?? ''} · {Math.round(x.maxProgressPct ?? 0)}%</T>
          </Card>
        </Pressable>
      ))}

      <H2>Up next</H2>
      {next.length === 0 ? <Empty>Mark an episode watched to start tracking a show.</Empty> : null}
      {next.map((e) => (
        <Card key={e.showKey}>
          <Pressable onPress={() => open(e.showKey)} accessibilityRole="button">
            <Row style={{ flexWrap: 'nowrap' }}>
              <Poster path={e.posterPath} size={48} />
              <View style={{ flex: 1, gap: 4 }}>
                <T numberOfLines={1}>{e.title}</T>
                <T muted numberOfLines={1}>
                  S{e.next.season}E{e.next.episode}
                  {e.next.name ? ` · ${e.next.name}` : ''}
                </T>
                <Bar pct={e.progress.pct} />
                <T muted>{e.progress.watched}/{e.progress.aired} episodes</T>
              </View>
            </Row>
          </Pressable>
          <Row>
            <Button
              small
              label="Mark watched"
              onPress={() => {
                const ids = idsOf(e.showKey, data.meta.get(e.showKey));
                if (ids) void s.library.markWatched({ ...ids, mediaType: 'episode', season: e.next.season, episode: e.next.episode });
              }}
            />
            {e.imdbId ? <Button small kind="plain" label="Open in Stremio" onPress={() => void Linking.openURL(stremioUrl(e.imdbId!, e.next.season, e.next.episode))} /> : null}
          </Row>
        </Card>
      ))}
    </Screen>
  );
}
