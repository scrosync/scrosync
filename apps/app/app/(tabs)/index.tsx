import { Linking, Pressable, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { calendar, showKeyOf, upNext } from '@stream-sync/core';
import { Artwork, Avatar, Banner, Button, Card, Divider, Empty, Loading, Poster, Progress, Screen, Section, Txt, useTheme } from '@/components/ui';
import { STATUS_LABEL, idsOf, stremioUrl, titleOf } from '@/components/media';
import { today, useLibrary, useLive, useServices } from '@/storage/ServicesProvider';

export default function Home() {
  const s = useServices();
  const data = useLibrary();
  const account = useLive((s) => s.store.getMeta('account'));
  const t = useTheme();
  if (!data) return <Loading />;
  const now = today();
  const watching = data.states
    .filter((x) => x.status === 'in_progress' && x.maxProgressPct != null && x.maxProgressPct < 100)
    .sort((a, b) => (b.lastWatchedAt ?? '').localeCompare(a.lastWatchedAt ?? ''))
    .slice(0, 10);
  const next = upNext(data.states, data.meta, { today: now }).slice(0, 20);
  const week = calendar(data.states, data.meta, now, 7);
  const open = (key: string) => router.push({ pathname: '/item/[key]', params: { key } });
  const posterOf = (key: string) => data.meta.get(showKeyOf(key) ?? key)?.posterPath;

  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const headline = hour >= 17 ? 'Tonight' : 'Today';
  const header = (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
      <View style={{ flex: 1, gap: 2 }}>
        <Txt variant="sub" tone="muted">{greeting}</Txt>
        <Txt variant="largeTitle" numberOfLines={1} accessibilityRole="header">{headline}</Txt>
      </View>
      <Pressable onPress={() => router.push('/you')} accessibilityRole="button" accessibilityLabel="Your profile" hitSlop={8}>
        <Avatar name={account ?? '?'} />
      </Pressable>
    </View>
  );

  const hero = watching[0];
  const nothing = watching.length === 0 && next.length === 0;
  const dayLabel = (d: string) =>
    d === now
      ? 'Today'
      : new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', timeZone: 'UTC' }).replace(/,/g, '');

  return (
    <Screen header={header} onRefresh={() => void s.sync()} refreshing={s.syncing}>
      {s.lastError === 'E2EE_LOCKED' ? (
        <Banner
          icon="lock-keyhole"
          title="Passphrase needed"
          sub="This account uses Strict E2EE. Enter your passphrase to sync."
          action="Unlock"
          onPress={() => router.push('/settings')}
        />
      ) : s.lastError ? (
        <Banner icon="cloud-off" tone="accent" title="Offline" sub={`${s.lastError}. Changes are saved and will sync later.`} />
      ) : null}

      {nothing ? (
        <Card>
          <Empty
            icon="popcorn"
            title="Nothing to watch yet"
            actions={
              <>
                <Button icon="plug" label="Connect a service" onPress={() => router.push('/providers')} />
                <Button kind="ghost" label="Search for a show" onPress={() => router.push('/search')} />
              </>
            }
          >
            Connect a streaming service or search for a show to start tracking.
          </Empty>
        </Card>
      ) : (
        <>
          {hero ? (
            <Artwork
              path={posterOf(hero.canonicalKey)}
              onPress={() => open(hero.canonicalKey)}
              accessibilityLabel={`Continue ${titleOf(hero.canonicalKey, hero, data.meta)}`}
            >
              <Txt variant="label" style={{ color: t.accent }}>CONTINUE</Txt>
              <Txt variant="hero" tone="white" numberOfLines={1}>{titleOf(hero.canonicalKey, hero, data.meta)}</Txt>
              <Txt variant="sub" tone="white">
                {STATUS_LABEL[hero.status ?? ''] ?? ''} · {Math.round(hero.maxProgressPct ?? 0)}%
              </Txt>
              <Progress pct={hero.maxProgressPct ?? 0} />
            </Artwork>
          ) : null}

          {watching.length > 1 ? (
            <>
              <Section title="Keep watching" />
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={{ marginHorizontal: -20 }}
                contentContainerStyle={{ paddingHorizontal: 20, gap: 12 }}
              >
                {watching.slice(1).map((x) => (
                  <Pressable
                    key={x.canonicalKey}
                    onPress={() => open(x.canonicalKey)}
                    accessibilityRole="button"
                    accessibilityLabel={titleOf(x.canonicalKey, x, data.meta)}
                    style={{ gap: 6 }}
                  >
                    <Poster path={posterOf(x.canonicalKey)} size={110} />
                    <Progress pct={x.maxProgressPct ?? 0} />
                    <Txt variant="sub" numberOfLines={1} style={{ width: 110 }}>{titleOf(x.canonicalKey, x, data.meta)}</Txt>
                  </Pressable>
                ))}
              </ScrollView>
            </>
          ) : null}

          <Section title="Up next" />
          {next.length === 0 ? (
            <Empty>Mark an episode watched to start tracking a show.</Empty>
          ) : (
            <Card padded={false}>
              {next.map((e, i) => (
                <View key={e.showKey}>
                  {i > 0 ? <Divider inset={72} /> : null}
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12 }}>
                    <Pressable
                      onPress={() => open(e.showKey)}
                      accessibilityRole="button"
                      accessibilityLabel={e.title}
                      style={{ flexDirection: 'row', alignItems: 'center', gap: 16, flex: 1 }}
                    >
                      <Poster path={e.posterPath} size={40} />
                      <View style={{ flex: 1, gap: 2 }}>
                        <Txt variant="headline" numberOfLines={1}>{e.title}</Txt>
                        <Txt variant="sub" tone="muted" numberOfLines={1}>
                          S{e.next.season} · E{e.next.episode}
                          {e.next.name ? ` · ${e.next.name}` : ''}
                        </Txt>
                        <Txt variant="sub" tone="muted">{e.progress.watched}/{e.progress.aired} episodes</Txt>
                      </View>
                    </Pressable>
                    <Button
                      icon="check"
                      kind="secondary"
                      size="sm"
                      accessibilityLabel="Mark watched"
                      onPress={() => {
                        const ids = idsOf(e.showKey, data.meta.get(e.showKey));
                        if (ids) void s.library.markWatched({ ...ids, mediaType: 'episode', season: e.next.season, episode: e.next.episode });
                      }}
                    />
                    {e.imdbId ? (
                      <Button
                        icon="external-link"
                        kind="ghost"
                        size="sm"
                        accessibilityLabel="Open in Stremio"
                        onPress={() => void Linking.openURL(stremioUrl(e.imdbId!, e.next.season, e.next.episode))}
                      />
                    ) : null}
                  </View>
                </View>
              ))}
            </Card>
          )}
        </>
      )}

      <Section title="This week" action="Calendar" onAction={() => router.push('/calendar')} />
      {week.length === 0 ? (
        <Txt tone="muted">Nothing airs in the next 7 days.</Txt>
      ) : (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={{ marginHorizontal: -20 }}
          contentContainerStyle={{ paddingHorizontal: 20, gap: 12 }}
        >
          {week.slice(0, 10).map((e, i) => (
            <Card
              key={`${e.key}:${e.season}:${e.episode}:${i}`}
              onPress={() => open(e.key)}
              style={{ width: 220, flexDirection: 'row', alignItems: 'center', gap: 12 }}
            >
              <Poster path={e.posterPath} size={40} />
              <View style={{ flex: 1, gap: 2 }}>
                <Txt variant="sub" tone="link" weight={700}>{dayLabel(e.date)}</Txt>
                <Txt variant="headline" numberOfLines={1}>{e.title}</Txt>
                <Txt variant="sub" tone="muted" numberOfLines={1}>
                  {e.kind === 'episode' ? `S${e.season} · E${e.episode}` : 'Movie release'}
                </Txt>
              </View>
            </Card>
          ))}
        </ScrollView>
      )}
    </Screen>
  );
}
