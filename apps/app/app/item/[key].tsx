import { useEffect, useState } from 'react';
import { Linking, Pressable, View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { parseCanonicalKey, showProgress, type EpisodeMeta } from '@stream-sync/core';
import { Bar, Button, Card, Chip, Field, H1, H2, Loading, Poster, Row, Screen, T } from '@/components/ui';
import { STATUS_LABEL, idsOf, stremioUrl, titleOf } from '@/components/media';
import { today, useLibrary, useServices } from '@/storage/ServicesProvider';

export default function Item() {
  const { key } = useLocalSearchParams<{ key: string }>();
  const s = useServices();
  const data = useLibrary();
  const [notes, setNotes] = useState<string | null>(null);
  const parsed = parseCanonicalKey(key);

  // Titles opened from search have no cached metadata yet.
  useEffect(() => {
    if (parsed?.scheme === 'tmdb' && parsed.season == null && data && !data.meta.has(key)) {
      void s.engine.refreshMetadata(key, parsed.kind === 'movie' ? 'movie' : 'tv', Number(parsed.id));
    }
  }, [key, data == null]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!data) return <Loading />;
  if (!parsed) return <T>Unknown item {key}</T>;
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
  const toggleEpisode = (e: EpisodeMeta) =>
    episodeStates.has(`${e.season}:${e.episode}`) ? s.library.markUnwatched(epKey(e)) : s.library.markWatched({ ...ids, mediaType: 'episode', season: e.season, episode: e.episode });
  const markSeason = async (season: number) => {
    for (const e of meta!.episodes) if (e.season === season && aired(e) && !episodeStates.has(`${e.season}:${e.episode}`)) await s.library.markWatched({ ...ids, mediaType: 'episode', season: e.season, episode: e.episode });
  };
  const inList = new Set(data.items.filter((i) => i.canonicalKey === key).map((i) => i.listId));

  return (
    <Screen>
      <Stack.Screen options={{ title: '' }} />
      <Row style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}>
        <Poster path={meta?.posterPath} size={96} />
        <View style={{ flex: 1, gap: 6 }}>
          <H1>{title}</H1>
          <T muted>
            {[parsed.kind === 'movie' ? 'Movie' : parsed.season != null ? 'Episode' : 'Show', meta?.releaseDate?.slice(0, 4), meta?.runtimeMins ? `${meta.runtimeMins} min` : null, meta?.genres.slice(0, 3).join(', ')].filter(Boolean).join(' · ')}
          </T>
          <T muted>
            {[STATUS_LABEL[state?.status ?? ''] ?? 'Not in library', state?.playCount ? `${state.playCount} play${state.playCount > 1 ? 's' : ''}` : null, state?.lastWatchedAt ? `last ${new Date(state.lastWatchedAt).toLocaleDateString()}` : null].filter(Boolean).join(' · ')}
          </T>
        </View>
      </Row>

      <Row>
        {!isShow ? <Button small label={state?.playCount ? 'Watched again' : 'Mark watched'} onPress={() => void s.library.markWatched(ids)} /> : null}
        {state?.playCount ? <Button small kind="plain" label="Unwatch" onPress={() => void s.library.markUnwatched(key)} /> : null}
        <Button small kind="plain" label={state?.status === 'plan_to_watch' ? 'On watchlist' : 'Watchlist'} onPress={() => void s.library.setStatus(ids, state?.status === 'plan_to_watch' ? null : 'plan_to_watch')} />
        {isShow ? <Button small kind="plain" label={state?.status === 'dropped' ? 'Resume' : 'Drop'} onPress={() => void s.library.setStatus(ids, state?.status === 'dropped' ? null : 'dropped')} /> : null}
        {isShow ? <Button small kind="plain" label={state?.hiddenFromProgress ? 'Show in Up Next' : 'Hide from Up Next'} onPress={() => void s.library.update(key, { hiddenFromProgress: !state?.hiddenFromProgress })} /> : null}
        {ids.imdbId ? <Button small kind="plain" label="Stremio" onPress={() => void Linking.openURL(stremioUrl(ids.imdbId!, parsed.season, parsed.episode))} /> : null}
      </Row>

      <Card>
        <H2>Your rating</H2>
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

      <Card>
        <H2>Notes</H2>
        {!keys() ? <T muted>Set an encryption passphrase in Settings to sync notes. Until then they stay on this device.</T> : <T muted>Encrypted on this device before upload.</T>}
        <Field label="Private notes" value={notes ?? state?.notes ?? ''} onChangeText={setNotes} multiline style={{ minHeight: 80 }} />
        {notes != null && notes !== (state?.notes ?? '') ? (
          <Button
            small
            label="Save notes"
            onPress={async () => {
              await s.library.update(key, { notes });
              setNotes(null);
            }}
          />
        ) : null}
      </Card>

      {data.lists.length > 0 ? (
        <Card>
          <H2>Lists</H2>
          <Row>
            {data.lists
              .filter((l) => !l.isSmart)
              .map((l) => (
                <Chip key={l.id} label={l.name ?? 'Untitled'} active={inList.has(l.id)} onPress={() => void (inList.has(l.id) ? s.library.removeFromList(l.id, key) : s.library.addToList(l.id, key))} />
              ))}
          </Row>
        </Card>
      ) : null}

      {progress ? (
        <Card>
          <H2>Progress</H2>
          <Bar pct={progress.pct} />
          <T muted>
            {progress.watched}/{progress.aired} aired episodes · {progress.pct}%
          </T>
        </Card>
      ) : null}
      {seasons.map((season) => {
        const eps = meta!.episodes.filter((e) => e.season === season);
        return (
          <Card key={season}>
            <Row style={{ justifyContent: 'space-between' }}>
              <H2>
                {season === 0 ? 'Specials' : `Season ${season}`}
                {(() => {
                  const sp = progress?.seasons.find((x) => x.season === season);
                  return sp ? ` · ${sp.watched}/${sp.aired} (${sp.pct}%)` : '';
                })()}
              </H2>
              <Button small kind="plain" label="Mark season watched" onPress={() => void markSeason(season)} />
            </Row>
            {eps.map((e) => {
              const done = episodeStates.has(`${e.season}:${e.episode}`);
              return (
                <Pressable
                  key={e.episode}
                  onPress={() => void toggleEpisode(e)}
                  disabled={!aired(e) && !done}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: done, disabled: !aired(e) && !done }}
                  style={{ paddingVertical: 6, opacity: aired(e) || done ? 1 : 0.5 }}
                >
                  <T>
                    {done ? '✓ ' : '○ '}
                    {e.episode}. {e.name ?? 'Episode'} {e.airDate && !aired(e) ? `· airs ${e.airDate}` : ''}
                  </T>
                </Pressable>
              );
            })}
          </Card>
        );
      })}
    </Screen>
  );
}
