import { useEffect, useState } from 'react';
import { Linking, Pressable, View } from 'react-native';
import { Redirect, Stack, useLocalSearchParams } from 'expo-router';
import { parseCanonicalKey, showProgress, type EpisodeMeta } from '@scrosync/core';
import { Button, Card, Chip, Chips, Divider, Field, Icon, type IconName, ListRow, Loading, PosterHero, Progress, Row, Screen, Section, Sheet, Still, Txt, useTheme, useToast } from '@/components/ui';
import { EpisodeSheet } from '@/components/title/EpisodeSheet';
import { OpenInButton } from '@/components/title/OpenInButton';
import { Facts, PeopleRow, money, useTitleDetails } from '@/components/title/details';
import { cn } from '@/lib/cn';
import { errorText } from '@/lib/errors';
import { STATUS_LABEL, idsOf, shareTitle, stremioUrl, titleOf } from '@/lib/media';
import { refreshMetadata } from '@/storage/metadata';
import { today, useLibrary, useServices } from '@/storage/ServicesProvider';

/** The local day of a play. One known only by its date is stored as midnight UTC, which is the day before in the Americas. */
const dayOf = (iso: string) => new Date(iso).toLocaleDateString(undefined, Date.parse(iso) % 86_400_000 === 0 ? { timeZone: 'UTC' } : undefined);

export default function Item() {
  const { key } = useLocalSearchParams<{ key: string }>();
  const s = useServices();
  // Only on opening: a session that ends later must not throw away a note being written.
  const [signedOut] = useState(!s.signedIn);
  const data = useLibrary();
  const t = useTheme();
  const [notes, setNotes] = useState<string | null>(null);
  const [seasonSel, setSeasonSel] = useState<number | null>(null);
  const [sheet, setSheet] = useState<{ season: number; episode: number } | null>(null);
  const [listSheet, setListSheet] = useState(false);
  const [more, setMore] = useState(false);
  const toast = useToast();
  const parsed = parseCanonicalKey(key);

  // Refresh on open: titles from search have no metadata yet, others pick up new episodes and names. Fetched on device.
  useEffect(() => {
    if (parsed?.scheme === 'tmdb' && parsed.season == null && data) {
      void refreshMetadata(s, key, parsed.kind === 'movie' ? 'movie' : 'tv', Number(parsed.id)).catch(() => undefined);
    }
  }, [key, data == null]); // eslint-disable-line react-hooks/exhaustive-deps

  const m = data?.meta.get(key);
  const details = useTitleDetails(m?.tmdbId, m?.mediaType);

  if (signedOut) return <Redirect href="/login" />;
  if (!data) return <Loading />;
  if (!parsed) return <Txt>Unknown item {key}</Txt>;
  const meta = data.meta.get(key);
  const state = data.states.find((x) => x.canonicalKey === key);
  const ids = idsOf(key, meta)!;
  const title = titleOf(key, state, data.meta);
  const isShow = parsed.kind === 'show' && parsed.season == null;
  const keys = () => s.keys();

  const episodeStates = new Map(data.states.filter((x) => x.canonicalKey.startsWith(`${key}:s`) && x.status === 'completed').map((x) => [`${x.season}:${x.episode}`, x]));
  const progress = isShow && meta ? showProgress(meta.episodes, new Set(episodeStates.keys()), { today: today() }) : null;
  const seasons = isShow && meta ? [...new Set(meta.episodes.map((e) => e.season))].sort((a, b) => (a === 0 ? 1 : b === 0 ? -1 : a - b)) : [];
  const aired = (e: EpisodeMeta) => e.airDate != null && e.airDate <= today();
  const epKey = (e: EpisodeMeta) => `${key}:s${e.season}:e${e.episode}`;
  const toggleEpisode = (e: EpisodeMeta) => {
    const k = epKey(e);
    if (episodeStates.has(`${e.season}:${e.episode}`)) {
      void s.library.markUnwatched(k);
      toast({ message: 'Marked unwatched' });
    } else {
      const undo = s.library.markWatchedWithUndo({ ...ids, mediaType: 'episode', season: e.season, episode: e.episode });
      toast({
        message: `Marked S${e.season} · E${e.episode} watched`,
        action: { label: 'Undo', onPress: () => void undo.then((run) => run()) },
      });
    }
  };
  const markSeason = async (season: number) => {
    for (const e of meta!.episodes) if (e.season === season && aired(e) && !episodeStates.has(`${e.season}:${e.episode}`)) await s.library.markWatched({ ...ids, mediaType: 'episode', season: e.season, episode: e.episode });
  };
  const inList = new Set(data.items.filter((i) => i.canonicalKey === key).map((i) => i.listId));
  const manualLists = data.lists.filter((l) => !l.isSmart);

  // Hero copy: kind · year · up to 2 genres, then runtime/seasons and the user's rating.
  const kindLabel = parsed.kind === 'movie' ? 'Movie' : parsed.season != null ? 'Episode' : 'Show';
  const year = meta?.releaseDate?.slice(0, 4);
  const genres = meta?.genres.slice(0, 2).join(', ');
  const eyebrow = [kindLabel, year, genres].filter(Boolean).join(' · ');
  const seasonCount = seasons.length;
  const heroMeta = [meta?.runtimeMins ? `${meta.runtimeMins} min` : null, isShow && seasonCount ? `${seasonCount} season${seasonCount > 1 ? 's' : ''}` : null].filter(Boolean).join(' · ');
  const statusLine = [STATUS_LABEL[state?.status ?? ''] ?? 'Not in library', state?.playCount ? `${state.playCount} play${state.playCount > 1 ? 's' : ''}` : null, state?.lastWatchedAt ? `last ${dayOf(state.lastWatchedAt)}` : null].filter(Boolean).join(' · ');

  // Primary watch action: a movie marks itself watched; a show marks its next aired, unwatched episode (specials skipped).
  const nextEp = isShow && meta ? meta.episodes.find((e) => e.season > 0 && aired(e) && !episodeStates.has(`${e.season}:${e.episode}`)) ?? null : null;

  const epSub = (e: EpisodeMeta) => (!aired(e) && e.airDate ? `airs ${e.airDate}` : meta?.runtimeMins ? `${meta.runtimeMins} min` : e.airDate ?? null);

  const tiles: { icon: IconName; label: string; onPress: () => void }[] = [
    { icon: 'bookmark', label: state?.status === 'plan_to_watch' ? 'On watchlist' : 'Watchlist', onPress: () => void s.library.setStatus(ids, state?.status === 'plan_to_watch' ? null : 'plan_to_watch') },
    { icon: 'list-video', label: 'Add to list', onPress: () => setListSheet(true) },
    ...(isShow
      ? [{ icon: 'ban' as IconName, label: state?.status === 'dropped' ? 'Resume' : 'Drop', onPress: () => void s.library.setStatus(ids, state?.status === 'dropped' ? null : 'dropped') }]
      : state?.playCount
        ? [{ icon: 'rotate-ccw' as IconName, label: 'Unwatch', onPress: () => void s.library.markUnwatched(key) }]
        : []),
    ...(isShow
      ? [{ icon: 'eye-off' as IconName, label: state?.hiddenFromProgress ? 'Show in Up Next' : 'Hide', onPress: () => void s.library.update(key, { hiddenFromProgress: !state?.hiddenFromProgress }) }]
      : ids.imdbId
        ? [{ icon: 'external-link' as IconName, label: 'Stremio', onPress: () => void Linking.openURL(stremioUrl(ids.imdbId!, parsed.season, parsed.episode)) }]
        : []),
  ];

  const activeSeason =
    seasons.length === 0
      ? null
      : seasonSel != null && seasons.includes(seasonSel)
        ? seasonSel
        : (seasons.find((sn) => meta!.episodes.some((e) => e.season === sn && aired(e) && !episodeStates.has(`${e.season}:${e.episode}`))) ?? seasons[0] ?? null);

  const share = async () => {
    const result = await shareTitle(title, eyebrow);
    if (result === 'copied') toast({ message: 'Copied title' });
    else if (result === 'failed') toast({ message: 'Sharing is not available' });
  };

  return (
    <Screen
      hero={
        <PosterHero path={meta?.posterPath} onShare={() => void share()}>
          <Txt variant="label" tone="link">{eyebrow}</Txt>
          <Txt variant="hero" numberOfLines={2}>{title}</Txt>
          <Row className="gap-2">
            {heroMeta ? <Txt variant="sub" tone="muted">{heroMeta}</Txt> : null}
            {state?.userRating ? (
              <Row className="gap-1">
                <Icon name="star" size={14} color={t.link} />
                <Txt variant="sub" tone="muted">{state.userRating}/10 your rating</Txt>
              </Row>
            ) : null}
          </Row>
          <Txt variant="sub" tone="muted">{statusLine}</Txt>
        </PosterHero>
      }
    >
      <Stack.Screen options={{ title: '' }} />

      {!isShow ? (
        <Button icon="check" label={state?.playCount ? 'Watched again' : 'Mark watched'} className="self-stretch" onPress={() => void s.library.markWatched(ids)} />
      ) : nextEp ? (
        <Button
          icon="check"
          label={`Mark S${nextEp.season} · E${nextEp.episode} watched`}
          className="self-stretch"
          onPress={() => {
            const undo = s.library.markWatchedWithUndo({ ...ids, mediaType: 'episode', season: nextEp.season, episode: nextEp.episode });
            toast({
              message: `Marked S${nextEp.season} · E${nextEp.episode} watched`,
              action: { label: 'Undo', onPress: () => void undo.then((run) => run()) },
            });
          }}
        />
      ) : null}

      <OpenInButton itemKey={key} events={data.events} />

      <Row className="flex-nowrap items-stretch gap-2">
        {tiles.map((a) => (
          <Card key={a.label} onPress={a.onPress} className="min-w-0 flex-1 items-center gap-1.5 p-2.5">
            <Icon name={a.icon} size={22} color={t.text} />
            <Txt variant="sub" tone="muted" numberOfLines={2} center className="text-[12px] leading-4">{a.label}</Txt>
          </Card>
        ))}
      </Row>

      {details?.tagline ? <Txt tone="muted" className="italic">{details.tagline}</Txt> : null}
      {details?.overview ? (
        <Pressable onPress={() => setMore(!more)} accessibilityRole="button" accessibilityHint={more ? 'Shows less' : 'Shows the full overview'} className="active:opacity-80">
          <Txt numberOfLines={more ? undefined : 4}>{details.overview}</Txt>
        </Pressable>
      ) : null}
      {details?.trailer ? (
        <Button kind="secondary" icon="play" label="Watch trailer" className="self-stretch" onPress={() => void Linking.openURL(`https://www.youtube.com/watch?v=${details.trailer}`)} />
      ) : null}

      {progress ? (
        <View className="gap-1.5">
          <Txt variant="sub" tone="muted">
            {progress.watched} of {progress.aired} aired · {progress.pct}%
          </Txt>
          <Progress pct={progress.pct} height={6} />
        </View>
      ) : null}

      {activeSeason != null ? (
        <>
          <Chips>
            {seasons.map((sn) => (
              <Chip key={sn} label={sn === 0 ? 'Specials' : `Season ${sn}`} active={sn === activeSeason} onPress={() => setSeasonSel(sn)} />
            ))}
          </Chips>
          <Section
            title={[
              activeSeason === 0 ? 'Specials' : `Season ${activeSeason}`,
              (() => {
                const sp = progress?.seasons.find((x) => x.season === activeSeason);
                return sp ? `${sp.watched}/${sp.aired} (${sp.pct}%)` : null;
              })(),
            ]
              .filter(Boolean)
              .join(' · ')}
            action="Mark watched"
            onAction={() => void markSeason(activeSeason)}
          />
          <Card padded={false}>
            {meta!.episodes
              .filter((e) => e.season === activeSeason)
              .map((e, i) => {
                const done = episodeStates.has(`${e.season}:${e.episode}`);
                const canWatch = aired(e) || done;
                const sub = epSub(e);
                return (
                  <View key={e.episode}>
                    {i > 0 ? <Divider inset={16} /> : null}
                    <View className={cn('flex-row items-center gap-3 px-4 py-2.5', !canWatch && 'opacity-50')}>
                      <Pressable
                        onPress={() => setSheet({ season: e.season, episode: e.episode })}
                        accessibilityRole="button"
                        accessibilityLabel={`${title} S${e.season} E${e.episode}`}
                        className="flex-1 flex-row items-center gap-3 active:opacity-80"
                      >
                        <View className="flex-1 gap-2">
                          <Row className="flex-nowrap gap-3">
                            <Still path={e.stillPath} />
                            <View className="flex-1 gap-0.5">
                              <Txt variant="headline" numberOfLines={2}>
                                {e.episode} · {e.name ?? 'Episode'}
                              </Txt>
                              {sub ? <Txt variant="sub" tone="muted">{sub}</Txt> : null}
                            </View>
                          </Row>
                          {e.overview ? <Txt variant="sub" tone="muted" numberOfLines={3}>{e.overview}</Txt> : null}
                        </View>
                      </Pressable>
                      <Pressable
                        onPress={() => toggleEpisode(e)}
                        disabled={!canWatch}
                        hitSlop={8}
                        accessibilityRole="checkbox"
                        accessibilityLabel={`Episode ${e.episode} watched`}
                        accessibilityState={{ checked: done, disabled: !canWatch }}
                        className="active:opacity-70"
                      >
                        <Icon name={done ? 'circle-check' : 'circle'} size={22} color={done ? t.link : t.muted} />
                      </Pressable>
                    </View>
                  </View>
                );
              })}
          </Card>
        </>
      ) : null}

      {details && details.crew.length + details.cast.length > 0 ? (
        <>
          <Section title="Cast & crew" />
          <PeopleRow people={[...details.crew, ...details.cast]} from={title} />
        </>
      ) : null}

      {details ? (
        <>
          <Section title="Details" />
          <Facts
            rows={[
              ['Rating', details.rating ? `${details.rating}/10${details.vote_count ? ` · ${details.vote_count.toLocaleString()} votes` : ''}` : null],
              ['Rated', details.certification],
              ['Status', details.status],
              ['Episodes', isShow && details.episodes ? `${details.episodes} in ${details.seasons ?? 1} season${(details.seasons ?? 1) > 1 ? 's' : ''}` : null],
              [isShow ? 'Network' : 'Studio', details.companies.filter(Boolean).join(', ')],
              [isShow ? 'First aired' : 'Released', meta?.releaseDate],
              ['Last aired', isShow ? details.last_air_date : null],
              ['Runtime', meta?.runtimeMins ? `${meta.runtimeMins} min` : null],
              ['Original title', details.original_title && details.original_title !== title ? details.original_title : null],
              ['Budget', money(details.budget)],
              ['Box office', money(details.revenue)],
            ]}
          />
        </>
      ) : null}

      <Section title="Your rating" />
      <Card>
        <Row>
          {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
            <Chip
              key={n}
              label={String(n)}
              accessibilityLabel={`Rate ${n} out of 10`}
              active={state?.userRating === n}
              onPress={() => void s.library.update(key, { userRating: state?.userRating === n ? null : n })}
            />
          ))}
        </Row>
      </Card>

      <Section title="Notes" />
      <Card>
        {!keys() ? <Txt tone="muted">Set an encryption passphrase in Settings to sync notes. Until then they stay on this device.</Txt> : <Txt tone="muted">Encrypted on this device before upload.</Txt>}
        <Field label="Private notes" value={notes ?? state?.notes ?? ''} onChangeText={setNotes} multiline className="min-h-20" />
        {notes != null && notes !== (state?.notes ?? '') ? (
          <Button
            size="sm"
            kind="secondary"
            label="Save notes"
            onPress={async () => {
              try {
                await s.library.update(key, { notes });
                setNotes(null);
              } catch (e) {
                toast({ message: `Note not saved. ${errorText(e)}` });
              }
            }}
          />
        ) : null}
      </Card>

      {data.lists.length > 0 ? (
        <>
          <Section title="Lists" />
          <Card>
            <Row>
              {manualLists.map((l) => (
                <Chip key={l.id} label={l.name ?? 'Untitled'} active={inList.has(l.id)} onPress={() => void (inList.has(l.id) ? s.library.removeFromList(l.id, key) : s.library.addToList(l.id, key))} />
              ))}
            </Row>
          </Card>
        </>
      ) : null}

      {sheet ? <EpisodeSheet showKey={key} season={sheet.season} episode={sheet.episode} fromDetail onClose={() => setSheet(null)} /> : null}

      <Sheet visible={listSheet} onClose={() => setListSheet(false)}>
        <Txt variant="headline">Add to list</Txt>
        <Txt variant="sub" tone="muted">Tap a list to add or remove this title.</Txt>
        {manualLists.length === 0 ? (
          <Txt tone="muted">No manual lists yet. Create one in Library › Lists.</Txt>
        ) : (
          <Card padded={false}>
            {manualLists.map((l, i) => (
              <View key={l.id}>
                {i > 0 ? <Divider inset={58} /> : null}
                <ListRow
                  icon={inList.has(l.id) ? 'circle-check' : 'list'}
                  title={l.name ?? 'Untitled'}
                  sub={inList.has(l.id) ? 'In this list' : 'Not in this list'}
                  right={inList.has(l.id) ? 'Added' : 'Add'}
                  onPress={() => void (inList.has(l.id) ? s.library.removeFromList(l.id, key) : s.library.addToList(l.id, key))}
                />
              </View>
            ))}
          </Card>
        )}
        <Button kind="secondary" label="Done" className="self-stretch" onPress={() => setListSheet(false)} />
      </Sheet>
    </Screen>
  );
}
