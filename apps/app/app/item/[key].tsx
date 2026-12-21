import { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { parseCanonicalKey, showProgress, type EpisodeMeta } from '@stream-sync/core';
import { Button, Card, Chip, Chips, Divider, Field, Icon, type IconName, Loading, PosterHero, Progress, Row, Screen, Section, Still, Txt, useTheme, useToast } from '@/components/ui';
import { EpisodeSheet } from '@/components/EpisodeSheet';
import { Facts, PeopleRow, TitleDetailsSchema, money, useRemote } from '@/components/details';
import { openExternal } from '@/components/links';
import { STATUS_LABEL, idsOf, stremioUrl, titleOf } from '@/components/media';
import { today, useLibrary, useServices } from '@/storage/ServicesProvider';

export default function Item() {
  const { key } = useLocalSearchParams<{ key: string }>();
  const s = useServices();
  const data = useLibrary();
  const t = useTheme();
  const [notes, setNotes] = useState<string | null>(null);
  const [seasonSel, setSeasonSel] = useState<number | null>(null);
  const [sheet, setSheet] = useState<{ season: number; episode: number } | null>(null);
  const [more, setMore] = useState(false);
  const toast = useToast();
  const parsed = parseCanonicalKey(key);

  // Refresh on open: titles from search have no metadata yet, others pick up new episodes and names. The server answers from its cache.
  useEffect(() => {
    if (parsed?.scheme === 'tmdb' && parsed.season == null && data) {
      void s.engine.refreshMetadata(key, parsed.kind === 'movie' ? 'movie' : 'tv', Number(parsed.id));
    }
  }, [key, data == null]); // eslint-disable-line react-hooks/exhaustive-deps

  const m = data?.meta.get(key);
  const details = useRemote(m ? `/api/v1/metadata/${m.mediaType}/${m.tmdbId}/details` : null, TitleDetailsSchema);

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
      void s.library.markWatched({ ...ids, mediaType: 'episode', season: e.season, episode: e.episode });
      toast({
        message: `Marked S${e.season} · E${e.episode} watched`,
        action: { label: 'Undo', onPress: () => void s.library.markUnwatched(k) },
      });
    }
  };
  const markSeason = async (season: number) => {
    for (const e of meta!.episodes) if (e.season === season && aired(e) && !episodeStates.has(`${e.season}:${e.episode}`)) await s.library.markWatched({ ...ids, mediaType: 'episode', season: e.season, episode: e.episode });
  };
  const inList = new Set(data.items.filter((i) => i.canonicalKey === key).map((i) => i.listId));

  // Hero copy: kind · year · up to 2 genres, then runtime/seasons and the user's rating.
  const kindLabel = parsed.kind === 'movie' ? 'Movie' : parsed.season != null ? 'Episode' : 'Show';
  const year = meta?.releaseDate?.slice(0, 4);
  const genres = meta?.genres.slice(0, 2).join(', ');
  const eyebrow = [kindLabel, year, genres].filter(Boolean).join(' · ');
  const seasonCount = seasons.length;
  const heroMeta = [meta?.runtimeMins ? `${meta.runtimeMins} min` : null, isShow && seasonCount ? `${seasonCount} season${seasonCount > 1 ? 's' : ''}` : null].filter(Boolean).join(' · ');
  const statusLine = [STATUS_LABEL[state?.status ?? ''] ?? 'Not in library', state?.playCount ? `${state.playCount} play${state.playCount > 1 ? 's' : ''}` : null, state?.lastWatchedAt ? `last ${new Date(state.lastWatchedAt).toLocaleDateString()}` : null].filter(Boolean).join(' · ');

  // Primary watch action: a movie marks itself watched; a show marks its next aired, unwatched episode (specials skipped).
  const nextEp = isShow && meta ? meta.episodes.find((e) => e.season > 0 && aired(e) && !episodeStates.has(`${e.season}:${e.episode}`)) ?? null : null;

  const epSub = (e: EpisodeMeta) => (!aired(e) && e.airDate ? `airs ${e.airDate}` : meta?.runtimeMins ? `${meta.runtimeMins} min` : e.airDate ?? null);

  const tiles: { icon: IconName; label: string; onPress: () => void }[] = [
    { icon: 'bookmark', label: state?.status === 'plan_to_watch' ? 'On watchlist' : 'Watchlist', onPress: () => void s.library.setStatus(ids, state?.status === 'plan_to_watch' ? null : 'plan_to_watch') },
    ...(state?.playCount ? [{ icon: 'rotate-ccw' as IconName, label: 'Unwatch', onPress: () => void s.library.markUnwatched(key) }] : []),
    ...(isShow ? [{ icon: 'ban' as IconName, label: state?.status === 'dropped' ? 'Resume' : 'Drop', onPress: () => void s.library.setStatus(ids, state?.status === 'dropped' ? null : 'dropped') }] : []),
    ...(isShow ? [{ icon: 'eye-off' as IconName, label: state?.hiddenFromProgress ? 'Show in Up Next' : 'Hide from Up Next', onPress: () => void s.library.update(key, { hiddenFromProgress: !state?.hiddenFromProgress }) }] : []),
    ...(ids.imdbId ? [{ icon: 'external-link' as IconName, label: 'Stremio', onPress: () => void openExternal(stremioUrl(ids.imdbId!, parsed.season, parsed.episode)) }] : []),
  ];

  const activeSeason =
    seasons.length === 0
      ? null
      : seasonSel != null && seasons.includes(seasonSel)
        ? seasonSel
        : (seasons.find((sn) => meta!.episodes.some((e) => e.season === sn && aired(e) && !episodeStates.has(`${e.season}:${e.episode}`))) ?? seasons[0] ?? null);

  return (
    <Screen
      hero={
        <PosterHero path={meta?.posterPath}>
          <Txt variant="label" tone="link">{eyebrow}</Txt>
          <Txt variant="hero" numberOfLines={2}>{title}</Txt>
          <Row style={{ gap: 8 }}>
            {heroMeta ? <Txt variant="sub" tone="muted">{heroMeta}</Txt> : null}
            {state?.userRating ? (
              <Row style={{ gap: 4 }}>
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
        <Button icon="check" label={state?.playCount ? 'Watched again' : 'Mark watched'} style={{ alignSelf: 'stretch' }} onPress={() => void s.library.markWatched(ids)} />
      ) : nextEp ? (
        <Button
          icon="check"
          label={`Mark S${nextEp.season} · E${nextEp.episode} watched`}
          style={{ alignSelf: 'stretch' }}
          onPress={() => {
            const k = epKey(nextEp);
            void s.library.markWatched({ ...ids, mediaType: 'episode', season: nextEp.season, episode: nextEp.episode });
            toast({
              message: `Marked S${nextEp.season} · E${nextEp.episode} watched`,
              action: { label: 'Undo', onPress: () => void s.library.markUnwatched(k) },
            });
          }}
        />
      ) : null}

      <Row style={{ gap: 8, alignItems: 'stretch' }}>
        {tiles.map((a) => (
          <Card key={a.label} onPress={a.onPress} style={{ flex: 1, minWidth: 76, alignItems: 'center', padding: 10, gap: 6 }}>
            <Icon name={a.icon} size={22} color={t.link} />
            <Txt variant="sub" tone="muted" numberOfLines={2} center>{a.label}</Txt>
          </Card>
        ))}
      </Row>

      {details?.tagline ? <Txt tone="muted" style={{ fontStyle: 'italic' }}>{details.tagline}</Txt> : null}
      {details?.overview ? (
        <Pressable onPress={() => setMore(!more)} accessibilityRole="button" accessibilityHint={more ? 'Shows less' : 'Shows the full overview'}>
          <Txt numberOfLines={more ? undefined : 4}>{details.overview}</Txt>
        </Pressable>
      ) : null}
      {details?.trailer ? (
        <Button kind="secondary" icon="play" label="Watch trailer" style={{ alignSelf: 'stretch' }} onPress={() => void openExternal(`https://www.youtube.com/watch?v=${details.trailer}`)} />
      ) : null}

      {progress ? (
        <View style={{ gap: 6 }}>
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
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 10, opacity: canWatch ? 1 : 0.5 }}>
                      <Pressable
                        onPress={() => setSheet({ season: e.season, episode: e.episode })}
                        accessibilityRole="button"
                        accessibilityLabel={`${title} S${e.season} E${e.episode}`}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 }}
                      >
                        <View style={{ flex: 1, gap: 8 }}>
                          <Row style={{ gap: 12, flexWrap: 'nowrap' }}>
                            <Still path={e.stillPath} />
                            <View style={{ flex: 1, gap: 2 }}>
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
              ['TMDB rating', details.rating ? `${details.rating}/10 · ${(details.vote_count ?? 0).toLocaleString()} votes` : null],
              ...details.ratings.map((r): [string, string] => [r.source, r.votes ? `${r.value} · ${r.votes} votes` : r.value]),
              ['Awards', details.awards],
              ['Rated', details.certification],
              ['Status', details.status],
              ['Episodes', isShow && details.episodes ? `${details.episodes} in ${details.seasons ?? 1} season${(details.seasons ?? 1) > 1 ? 's' : ''}` : null],
              [isShow ? 'Network' : 'Studio', details.companies.filter(Boolean).join(', ')],
              [isShow ? 'First aired' : 'Released', meta?.releaseDate],
              ['Last aired', isShow ? details.last_air_date : null],
              ['Runtime', meta?.runtimeMins ? `${meta.runtimeMins} min` : null],
              ['Original title', details.original_title && details.original_title !== title ? details.original_title : null],
              ['Budget', money(details.budget)],
              ['Box office', money(details.revenue) ?? details.box_office],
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
              active={state?.userRating === n}
              onPress={() => void s.library.update(key, { userRating: state?.userRating === n ? null : n })}
            />
          ))}
        </Row>
      </Card>

      <Section title="Notes" />
      <Card>
        {!keys() ? <Txt tone="muted">Set an encryption passphrase in Settings to sync notes. Until then they stay on this device.</Txt> : <Txt tone="muted">Encrypted on this device before upload.</Txt>}
        <Field label="Private notes" value={notes ?? state?.notes ?? ''} onChangeText={setNotes} multiline style={{ minHeight: 80 }} />
        {notes != null && notes !== (state?.notes ?? '') ? (
          <Button
            size="sm"
            kind="secondary"
            label="Save notes"
            onPress={async () => {
              await s.library.update(key, { notes });
              setNotes(null);
            }}
          />
        ) : null}
      </Card>

      {data.lists.length > 0 ? (
        <>
          <Section title="Lists" />
          <Card>
            <Row>
              {data.lists
                .filter((l) => !l.isSmart)
                .map((l) => (
                  <Chip key={l.id} label={l.name ?? 'Untitled'} active={inList.has(l.id)} onPress={() => void (inList.has(l.id) ? s.library.removeFromList(l.id, key) : s.library.addToList(l.id, key))} />
                ))}
            </Row>
          </Card>
        </>
      ) : null}

      {sheet ? <EpisodeSheet showKey={key} season={sheet.season} episode={sheet.episode} fromDetail onClose={() => setSheet(null)} /> : null}
    </Screen>
  );
}
