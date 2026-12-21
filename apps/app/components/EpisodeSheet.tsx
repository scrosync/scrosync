import { View, useWindowDimensions } from 'react-native';
import { router } from 'expo-router';
import { Button, Chip, Poster, Row, Sheet, Still, Txt, useToast } from '@/components/ui';
import { EpisodeDetailsSchema, PeopleRow, useRemote } from '@/components/details';
import { openExternal } from '@/components/links';
import { idsOf, stremioUrl, titleOf } from '@/components/media';
import { today, useLibrary, useServices } from '@/storage/ServicesProvider';

/** Actions for one episode: watched toggle, watched-up-to-here, rating, Stremio, details. Parent mounts it only while open. */
export function EpisodeSheet({ showKey, season, episode, onClose, fromDetail }: {
  showKey: string; season: number; episode: number; onClose: () => void; fromDetail?: boolean;
}) {
  const s = useServices();
  const data = useLibrary();
  const toast = useToast();
  const meta = data?.meta.get(showKey);
  const ep = meta?.episodes.find((e) => e.season === season && e.episode === episode);
  const epKey = `${showKey}:s${season}:e${episode}`;
  const done = !!data?.states.some((x) => x.canonicalKey === epKey && x.status === 'completed');
  const state = data?.states.find((x) => x.canonicalKey === epKey);
  const ids = idsOf(showKey, meta);
  const aired = ep?.airDate != null && ep.airDate <= today();
  const d = useRemote(meta ? `/api/v1/metadata/tv/${meta.tmdbId}/season/${season}/episode/${episode}` : null, EpisodeDetailsSchema);
  const { width } = useWindowDimensions();
  const still = d?.still_path ?? ep?.stillPath;

  if (!data) return null;

  const sub = [
    ep?.name,
    ep?.airDate ? (aired ? ep.airDate : `Airs ${ep.airDate}`) : null,
    aired && (ep?.runtime ?? meta?.runtimeMins) ? `${ep?.runtime ?? meta?.runtimeMins} min` : null,
    d?.rating ? `TMDB ${d.rating}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const markWatchedHere = async () => {
    if (!ids) return;
    const marked: string[] = [];
    for (const e of meta?.episodes ?? []) {
      if (e.season <= 0) continue;
      if (e.airDate == null || e.airDate > today()) continue;
      if (e.season > season || (e.season === season && e.episode > episode)) continue;
      const key = `${showKey}:s${e.season}:e${e.episode}`;
      if (data.states.some((x) => x.canonicalKey === key && x.status === 'completed')) continue;
      marked.push(key);
      await s.library.markWatched({ ...ids, mediaType: 'episode', season: e.season, episode: e.episode });
    }
    onClose();
    if (marked.length === 0) toast({ message: 'Already up to date' });
    else {
      toast({
        message: `Marked ${marked.length} episodes watched`,
        action: { label: 'Undo', onPress: () => void Promise.all(marked.map((key) => s.library.markUnwatched(key))) },
      });
    }
  };

  return (
    <Sheet visible onClose={onClose}>
      {still ? <Still path={still} width={Math.min(width, 560) - 40} /> : null}
      <Row style={{ alignItems: 'flex-start', gap: 12 }}>
        <Poster path={meta?.posterPath} size={56} />
        <View style={{ flex: 1, gap: 2 }}>
          <Txt variant="label" tone="link">{`S${season} · E${episode}`}</Txt>
          <Txt variant="headline" numberOfLines={2}>{titleOf(showKey, undefined, data.meta)}</Txt>
          {sub ? <Txt variant="sub" tone="muted" numberOfLines={2}>{sub}</Txt> : null}
        </View>
      </Row>
      {d?.overview ?? ep?.overview ? <Txt tone="muted">{d?.overview ?? ep?.overview}</Txt> : null}

      <Button
        kind={done ? 'secondary' : 'primary'}
        icon={done ? 'rotate-ccw' : 'check'}
        label={done ? 'Mark unwatched' : 'Mark watched'}
        disabled={!aired && !done}
        style={{ alignSelf: 'stretch' }}
        onPress={async () => {
          if (done) {
            await s.library.markUnwatched(epKey);
            onClose();
            toast({ message: 'Marked unwatched' });
          } else {
            if (!ids) return;
            await s.library.markWatched({ ...ids, mediaType: 'episode', season, episode });
            onClose();
            toast({
              message: `Marked S${season} · E${episode} watched`,
              action: { label: 'Undo', onPress: () => void s.library.markUnwatched(epKey) },
            });
          }
        }}
      />

      {season > 0 ? (
        <Button
          kind="outline"
          icon="check"
          label="Watched up to here"
          disabled={!aired}
          style={{ alignSelf: 'stretch' }}
          onPress={() => void markWatchedHere()}
        />
      ) : null}

      <Txt variant="label" tone="muted">Your rating</Txt>
      <Row>
        {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
          <Chip
            key={n}
            label={String(n)}
            active={state?.userRating === n}
            onPress={() => void s.library.update(epKey, { userRating: state?.userRating === n ? null : n })}
          />
        ))}
      </Row>

      {d && d.crew.length + d.guest_stars.length > 0 ? (
        <>
          <Txt variant="label" tone="muted">Cast & crew</Txt>
          <PeopleRow people={[...d.crew, ...d.guest_stars]} from={fromDetail ? titleOf(showKey, undefined, data.meta) : 'Home'} onOpen={onClose} />
        </>
      ) : null}

      <Row style={{ gap: 8 }}>
        {ids?.imdbId ? (
          <Button kind="ghost" icon="external-link" label="Open in Stremio" style={{ flex: 1 }} onPress={() => void openExternal(stremioUrl(ids.imdbId!, season, episode))} />
        ) : null}
        {!fromDetail ? (
          <Button
            kind="ghost"
            icon="info"
            label="Show details"
            style={{ flex: 1 }}
            onPress={() => {
              onClose();
              router.push({ pathname: '/item/[key]', params: { key: showKey } });
            }}
          />
        ) : null}
      </Row>
    </Sheet>
  );
}
