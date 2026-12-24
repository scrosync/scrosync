import { useState } from 'react';
import { Linking, Pressable, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { calendar, showKeyOf, upNext } from '@scrosync/core';
import { PROVIDERS } from '@scrosync/adapters';
import { signedOutProviders } from '@/svod/sync';
import { Artwork, Avatar, Banner, Button, Card, Divider, Empty, ListRow, Loading, Poster, Progress, Screen, Section, Txt, useToast } from '@/components/ui';
import { EpisodeSheet } from '@/components/title/EpisodeSheet';
import { openInLabel, useOpenIn } from '@/components/title/OpenInButton';
import { idsOf, titleOf } from '@/lib/media';
import { today, useLibrary, useLive, useServices } from '@/storage/ServicesProvider';

export default function Home() {
  const s = useServices();
  const data = useLibrary();
  const account = useLive((s) => s.store.getMeta('account'));
  const toast = useToast();
  const [sheet, setSheet] = useState<{ showKey: string; season: number; episode: number } | null>(null);
  const pending = useLive((x) => x.store.outboxSize());
  const signedOut = useLive((x) => signedOutProviders(x));
  const review = useLive((x) => x.store.allDocs('match_review').then((d) => d.length));
  const now = today();
  const watching = (data?.states ?? [])
    .filter((x) => x.status === 'in_progress' && x.maxProgressPct != null && x.maxProgressPct < 100)
    .sort((a, b) => (b.lastWatchedAt ?? '').localeCompare(a.lastWatchedAt ?? ''))
    .slice(0, 10);
  const next = data ? upNext(data.states, data.meta, { today: now }).slice(0, 20) : [];
  // Services that report history without progress never have a half-watched title, so the next episode leads instead.
  const hero = watching[0];
  const lead = hero ? undefined : next[0];
  const heroKey = hero?.canonicalKey ?? lead?.showKey;
  const service = useOpenIn(heroKey, data?.events);
  if (!data) return <Loading />;
  const week = calendar(data.states, data.meta, now, 7);
  const open = (key: string) => router.push({ pathname: '/item/[key]', params: { key } });
  const posterOf = (key: string) => data.meta.get(showKeyOf(key) ?? key)?.posterPath;

  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const headline = hour >= 17 ? 'Tonight' : 'Today';
  const header = (
    <View className="flex-row items-center justify-between gap-3">
      <View className="flex-1 gap-0.5">
        <Txt variant="sub" tone="muted">{greeting}</Txt>
        <Txt variant="largeTitle" numberOfLines={1} accessibilityRole="header">{headline}</Txt>
      </View>
      <Pressable onPress={() => router.push('/you')} accessibilityRole="button" accessibilityLabel="Your profile" hitSlop={8} className="active:opacity-80">
        <Avatar name={account ?? '?'} />
      </Pressable>
    </View>
  );

  const heroShow = showKeyOf(heroKey ?? '') ?? heroKey;
  // Not when an older episode was skipped: the card then stays on the half-watched one.
  const heroNext = next.find((e) => e.showKey === heroKey || `${e.showKey}:s${e.next.season}:e${e.next.episode}` === heroKey);
  const rows = next.filter((e) => e.showKey !== heroShow);
  const dayLabel = (d: string) =>
    d === now
      ? 'Today'
      : new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', timeZone: 'UTC' }).replace(/,/g, '');

  const markNext = (e: (typeof next)[number]) => {
    const ids = idsOf(e.showKey, data.meta.get(e.showKey));
    if (!ids) return;
    const k = `${e.showKey}:s${e.next.season}:e${e.next.episode}`;
    void s.library.markWatched({ ...ids, mediaType: 'episode', season: e.next.season, episode: e.next.episode });
    toast({
      message: `Marked S${e.next.season} · E${e.next.episode} watched`,
      action: { label: 'Undo', onPress: () => void s.library.markUnwatched(k) },
    });
  };

  const markHeroWatched = () => {
    if (heroNext) return markNext(heroNext);
    if (!hero) return;
    const ids = idsOf(hero.canonicalKey, data.meta.get(showKeyOf(hero.canonicalKey) ?? hero.canonicalKey));
    if (!ids) return;
    void s.library.markWatched(ids);
    toast({
      message: `${titleOf(hero.canonicalKey, hero, data.meta)} marked watched`,
      action: { label: 'Undo', onPress: () => void s.library.markUnwatched(hero.canonicalKey) },
    });
  };

  return (
    <Screen header={header} onRefresh={() => void s.sync()} refreshing={s.syncing}>
      {s.lastError?.code === 'E2EE_LOCKED' ? (
        <Banner
          icon="lock-keyhole"
          title="Passphrase needed"
          sub="This account uses Strict E2EE. Enter your passphrase to sync."
          action="Unlock"
          onPress={() => router.push('/settings')}
        />
      ) : s.lastError?.code === 'BILLING_REQUIRED' ? (
        <Banner
          icon="credit-card"
          title="Your hosted access has ended"
          sub="Choose a plan to sync again. Your library stays on this device."
          action="See plans"
          onPress={() => router.push('/billing')}
        />
      ) : signedOut && signedOut.length > 0 ? (
        <Banner
          icon="plug"
          tone="danger"
          title={signedOut.length === 1 ? `${PROVIDERS[signedOut[0]!]!.name} signed out` : `${signedOut.length} services signed out`}
          sub="Sign in again to keep your history syncing."
          action="Sign in"
          onPress={() => router.push('/providers')}
        />
      ) : s.lastError && pending && pending > 0 ? (
        <Banner icon="cloud-off" tone="accent" title="Not synced yet" sub={`${s.lastError.text} Your changes are saved here and sync later.`} />
      ) : null}

      {review && review > 0 ? (
        <Card padded={false}>
          <ListRow
            icon="sparkles"
            tile="accent"
            title={`${review} title${review === 1 ? '' : 's'} need${review === 1 ? 's' : ''} a match`}
            sub="Pick the right one in a few taps"
            right="chevron"
            onPress={() => router.push('/review')}
          />
        </Card>
      ) : null}

      {!heroKey ? (
        <Empty
          art="empty-home"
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
      ) : (
        <>
          <Artwork
            path={posterOf(heroKey)}
            onPress={() => open(heroKey)}
            accessibilityLabel={`${hero ? 'Continue' : 'Next'}: ${titleOf(heroKey, hero, data.meta)}`}
            overlay={
              <>
                {service ? (
                  <Button size="sm" icon="play" label={service.name} accessibilityLabel={openInLabel(service)} onPress={() => void Linking.openURL(service.url)} />
                ) : (
                  <Button size="sm" label="Details" onPress={() => open(heroKey)} />
                )}
                <Button size="sm" kind="secondary" icon="check" accessibilityLabel="Mark watched" onPress={markHeroWatched} />
              </>
            }
          >
            <Txt variant="label" tone="link" weight={600}>{hero ? 'CONTINUE' : 'WATCH NEXT'}</Txt>
            <Txt variant="hero" tone="white" numberOfLines={1} className="text-[26px] leading-[32px]">{titleOf(heroNext?.showKey ?? heroKey, hero, data.meta)}</Txt>
            <View className="max-w-[44%] gap-1.5">
              <Txt variant="sub" tone="white" numberOfLines={1}>
                {heroNext
                  ? `S${heroNext.next.season} · E${heroNext.next.episode}${heroNext.next.name ? ` · ${heroNext.next.name}` : ''}`
                  : `${Math.round(hero?.maxProgressPct ?? 0)}% watched`}
              </Txt>
              <Progress pct={hero ? (hero.maxProgressPct ?? 0) : (lead!.progress.watched * 100) / Math.max(1, lead!.progress.aired)} />
            </View>
          </Artwork>

          {next.length === 0 || rows.length > 0 ? <Section title="Up next" action="All" onAction={() => router.push('/library')} /> : null}
          {rows.length === 0 ? (
            next.length > 0 ? null : <Empty>Mark an episode watched to start tracking a show.</Empty>
          ) : (
            <Card padded={false}>
              {rows.map((e, i) => (
                <View key={e.showKey}>
                  {i > 0 ? <Divider inset={72} /> : null}
                  <View className="flex-row items-center gap-3 px-4 py-3">
                    <Pressable
                      onPress={() => setSheet({ showKey: e.showKey, season: e.next.season, episode: e.next.episode })}
                      accessibilityRole="button"
                      accessibilityLabel={e.title}
                      className="flex-1 flex-row items-center gap-4 active:opacity-80"
                    >
                      <Poster path={e.posterPath} size={40} />
                      <View className="flex-1 gap-0.5">
                        <Txt variant="headline" numberOfLines={1}>{e.title}</Txt>
                        <Txt variant="sub" tone="muted" numberOfLines={1}>
                          S{e.next.season} · E{e.next.episode}
                          {e.next.name ? ` · ${e.next.name}` : ''}
                        </Txt>
                        <Txt variant="sub" tone="muted">{e.progress.watched}/{e.progress.aired} episodes</Txt>
                      </View>
                    </Pressable>
                    <Button icon="check" kind="secondary" size="sm" accessibilityLabel="Mark watched" onPress={() => markNext(e)} />
                  </View>
                </View>
              ))}
            </Card>
          )}
          {sheet ? <EpisodeSheet showKey={sheet.showKey} season={sheet.season} episode={sheet.episode} onClose={() => setSheet(null)} /> : null}
        </>
      )}

      <Section title="This week" action="Calendar" onAction={() => router.push('/calendar')} />
      {week.length === 0 ? (
        <Txt tone="muted">Shows you follow will appear here.</Txt>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} className="-mx-5" contentContainerClassName="gap-3 px-5">
          {week.slice(0, 10).map((e, i) => (
            <Card
              key={`${e.key}:${e.season}:${e.episode}:${i}`}
              onPress={() => open(e.key)}
              className="w-[220px] flex-row items-center gap-3"
            >
              <Poster path={e.posterPath} size={40} />
              <View className="flex-1 gap-0.5">
                <Txt variant="sub" tone="link" weight={700}>{dayLabel(e.date)}</Txt>
                <Txt variant="headline" numberOfLines={1}>{e.title}</Txt>
                <Txt variant="sub" tone="muted" numberOfLines={1}>
                  {e.kind === 'episode' ? `S${e.season} · E${e.episode}${e.episodeName ? ` · ${e.episodeName}` : ''}` : 'Movie release'}
                </Txt>
              </View>
            </Card>
          ))}
        </ScrollView>
      )}
    </Screen>
  );
}
