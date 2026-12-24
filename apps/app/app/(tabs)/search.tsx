import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { z } from 'zod';
import { showKeyOf } from '@scrosync/core';
import { Avatar, Badge, Button, Card, Divider, Empty, Field, Icon, Poster, Screen, Section, Segmented, Txt, useTheme, useToast } from '@/components/ui';
import { errorText } from '@/lib/errors';
import { idsOf, libraryEntries } from '@/lib/media';
import { searchPeople, searchTitles, trending as fetchTrending } from '@/storage/metadata';
import { localApiKeys } from '@/storage/metadataKeys';
import { today, useLibrary, useLive, useServices } from '@/storage/ServicesProvider';

const Results = z.object({
  results: z.array(
    z.object({
      id: z.number(),
      media_type: z.string().optional(),
      title: z.string().optional(),
      name: z.string().optional(),
      poster_path: z.string().nullish(),
      release_date: z.string().optional(),
      first_air_date: z.string().optional(),
    }),
  ),
});

const People = z
  .object({
    results: z.array(
      z
        .object({
          id: z.string(),
          name: z.string(),
          profile_path: z.string().nullish(),
          known_for: z.string().nullish(),
          known_for_titles: z.array(z.string()).nullish(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

const Trending = z
  .object({
    results: z.array(
      z
        .object({
          id: z.number(),
          media_type: z.string(),
          title: z.string().optional(),
          name: z.string().optional(),
          poster_path: z.string().nullish(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

type PersonResult = z.infer<typeof People>['results'][number];
type TrendingResult = z.infer<typeof Trending>['results'][number];

/** Same canonical keys as the title rows: movie -> movie:tmdb:<id>, tv -> show:tmdb:<id>. */
const keyOf = (r: { id: number; media_type?: string }) => `${r.media_type === 'movie' ? 'movie' : 'show'}:tmdb:${r.id}`;

const MAX_RECENT = 8;

function parseRecent(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export default function Search() {
  const s = useServices();
  const t = useTheme();
  const toast = useToast();
  const data = useLibrary();
  const [q, setQ] = useState('');
  const [kind, setKind] = useState(0);
  const [results, setResults] = useState<z.infer<typeof Results>['results']>([]);
  const [people, setPeople] = useState<PersonResult[]>([]);
  const [trending, setTrending] = useState<TrendingResult[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [searched, setSearched] = useState<string | null>(null);
  const [hasToken, setHasToken] = useState(true);
  const latest = useRef(0); // answers can arrive out of order; only the last search may show

  const recent = parseRecent(useLive((x) => x.store.getMeta('recentSearches')));
  const keysVersion = useLive((x) => x.store.getMeta('metadataKeysVersion'));

  // Trending needs the user's own TMDB token; an empty list hides the whole section.
  useEffect(() => {
    let alive = true;
    void localApiKeys().then((k) => alive && setHasToken(!!k.tmdbToken));
    void fetchTrending()
      .then((raw) => {
        const parsed = Trending.safeParse(raw);
        if (alive && parsed.success) setTrending(parsed.data.results);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [keysVersion]);

  const saveRecent = async (term: string) => {
    const text = term.trim();
    if (!text) return;
    const current = parseRecent(await s.store.getMeta('recentSearches'));
    const next = [text, ...current.filter((x) => x.toLowerCase() !== text.toLowerCase())].slice(0, MAX_RECENT);
    await s.store.setMeta('recentSearches', JSON.stringify(next));
  };

  const run = async (term = q) => {
    const text = term.trim();
    if (!text) return;
    const search = ++latest.current;
    setError(null);
    const [titles, found] = await Promise.allSettled([searchTitles(text, 'multi'), searchPeople(text)]);
    if (search !== latest.current) return;
    if (titles.status === 'fulfilled') {
      const parsed = Results.safeParse(titles.value);
      setResults(parsed.success ? parsed.data.results.filter((x) => x.media_type === 'movie' || x.media_type === 'tv') : []);
      setSearched(text);
      void saveRecent(text);
    } else {
      setError(`Search failed. ${errorText(titles.reason)}`);
    }
    // People failures (offline or blocked) just mean no people.
    const peopleParsed = found.status === 'fulfilled' ? People.safeParse(found.value) : null;
    setPeople(peopleParsed?.success ? peopleParsed.data.results : []);
  };

  const shown = kind === 3 ? [] : results.filter((r) => (kind === 1 ? r.media_type === 'tv' : kind === 2 ? r.media_type === 'movie' : true));
  const peopleShown = kind === 3 ? people : kind === 0 ? people.slice(0, 3) : [];
  const entries = data ? libraryEntries(data, today()).filter((e) => e.status === 'plan_to_watch') : [];
  const noResults = kind === 3 ? people.length === 0 : kind === 0 ? results.length === 0 && people.length === 0 : results.length === 0;

  const personRow = (p: PersonResult) => {
    const sub = [p.known_for, ...(p.known_for_titles ?? [])].filter(Boolean).join(' · ');
    return (
      <Pressable
        onPress={() => {
          void saveRecent(p.name);
          router.push({ pathname: '/person/[id]', params: { id: p.id } });
        }}
        accessibilityRole="button"
        accessibilityLabel={p.name}
        className="flex-row items-center gap-3 px-4 py-2.5 active:opacity-70"
      >
        <Avatar name={p.name} path={p.profile_path} size={44} />
        <View className="flex-1 gap-0.5">
          <Txt variant="headline" numberOfLines={1}>{p.name}</Txt>
          {sub ? <Txt variant="sub" tone="muted" numberOfLines={1}>{sub}</Txt> : null}
        </View>
        <Icon name="chevron-right" size={18} color={t.muted} />
      </Pressable>
    );
  };

  const peopleCard = (list: PersonResult[]) => (
    <Card padded={false}>
      {list.map((p, i) => (
        <View key={p.id}>
          {i > 0 ? <Divider inset={76} /> : null}
          {personRow(p)}
        </View>
      ))}
    </Card>
  );

  return (
    <Screen title="Search">
      <Field
        testID="search-input"
        label="Search shows, movies and people"
        hideLabel
        icon="search"
        placeholder="Shows, movies, people"
        value={q}
        onChangeText={setQ}
        onSubmitEditing={() => void run()}
        returnKeyType="search"
        autoCapitalize="none"
        right={
          q ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Clear"
              hitSlop={8}
              onPress={() => {
                latest.current++;
                setQ('');
                setResults([]);
                setPeople([]);
              }}
            >
              <Icon name="x" size={18} color={t.muted} />
            </Pressable>
          ) : null
        }
      />
      {error ? <Txt tone="danger">{error}</Txt> : null}
      {!q ? (
        <>
          {recent.length > 0 ? (
            <>
              <Section
                title="Recent"
                action="Clear"
                onAction={() => {
                  void s.store.setMeta('recentSearches', '[]');
                }}
              />
              <View>
                {recent.map((item) => (
                  <View key={item} className="flex-row items-center gap-3 px-1 py-2.5">
                    <Icon name="history" size={20} color={t.muted} />
                    <Pressable
                      onPress={() => {
                        setQ(item);
                        void run(item);
                      }}
                      accessibilityRole="button"
                      className="flex-1 active:opacity-70"
                    >
                      <Txt numberOfLines={1} className="text-[16px]">{item}</Txt>
                    </Pressable>
                    <Pressable
                      onPress={() => {
                        void s.store.setMeta('recentSearches', JSON.stringify(recent.filter((x) => x !== item)));
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={`Remove ${item}`}
                      hitSlop={8}
                    >
                      <Icon name="x" size={18} color={t.muted} />
                    </Pressable>
                  </View>
                ))}
              </View>
            </>
          ) : null}
          <Section title="Your watchlist" action={entries.length > 0 ? 'All' : undefined} onAction={entries.length > 0 ? () => router.push('/library') : undefined} />
          {entries.length > 0 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} className="-mx-5" contentContainerClassName="gap-3 px-5">
              {entries.map((e) => (
                <Pressable key={e.key} onPress={() => router.push({ pathname: '/item/[key]', params: { key: e.key } })} accessibilityRole="button" accessibilityLabel={e.title} className="w-[84px] gap-1.5 active:opacity-80">
                  <Poster size={84} path={e.posterPath} />
                  <Txt variant="sub" weight={600} numberOfLines={1}>{e.title}</Txt>
                </Pressable>
              ))}
            </ScrollView>
          ) : (
            <Txt variant="sub" tone="muted">Shows and movies you add to your watchlist appear here.</Txt>
          )}
          {trending.length > 0 ? (
            <>
              <View className="mt-2 flex-row items-baseline justify-between">
                <Txt variant="section" accessibilityRole="header">Trending this week</Txt>
                <Txt variant="sub" tone="muted">via TMDB</Txt>
              </View>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} className="-mx-5" contentContainerClassName="gap-3 px-5">
                {trending.map((r) => {
                  const key = keyOf(r);
                  return (
                    <Pressable key={key} onPress={() => router.push({ pathname: '/item/[key]', params: { key } })} accessibilityRole="button" accessibilityLabel={r.title ?? r.name ?? key} className="w-[84px] gap-1.5 active:opacity-80">
                      <Poster size={84} path={r.poster_path} />
                      <Txt variant="sub" weight={600} numberOfLines={1}>{r.title ?? r.name}</Txt>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </>
          ) : null}
        </>
      ) : null}
      {q && noResults && !error ? (
        searched === q.trim() ? (
          <Empty art="empty-search" title="No matches">Check the spelling or try the original title.</Empty>
        ) : (
          <Empty>Press enter to search.</Empty>
        )
      ) : null}
      {results.length > 0 || people.length > 0 ? <Segmented items={['All', 'Shows', 'Movies', 'People']} value={kind} onChange={setKind} /> : null}
      {shown.length > 0 ? (
        <Card padded={false}>
          {shown.map((r, i) => {
            const key = keyOf(r);
            const inLibrary = data?.states.some((x) => (showKeyOf(x.canonicalKey) ?? x.canonicalKey) === key) ?? false;
            const title = r.title ?? r.name ?? key;
            return (
              <View key={key}>
                {i > 0 ? <Divider inset={76} /> : null}
                <View className="flex-row items-center gap-3 px-4 py-2.5">
                  <Pressable
                    onPress={() => router.push({ pathname: '/item/[key]', params: { key } })}
                    accessibilityRole="button"
                    className="flex-1 flex-row items-center gap-3 active:opacity-70"
                  >
                    <Poster size={48} path={r.poster_path} />
                    <View className="flex-1 gap-0.5">
                      <Txt variant="headline" numberOfLines={1}>{title}</Txt>
                      <Txt variant="sub" tone="muted">
                        {r.media_type === 'movie' ? 'Movie' : 'Show'} · {(r.release_date ?? r.first_air_date ?? '').slice(0, 4)}
                      </Txt>
                    </View>
                  </Pressable>
                  {inLibrary ? (
                    <Badge label="In library" />
                  ) : (
                    <Button
                      size="sm"
                      kind="secondary"
                      icon="plus"
                      accessibilityLabel={`Add ${title} to watchlist`}
                      onPress={() => {
                        const ids = idsOf(key, undefined);
                        if (!ids) return;
                        void s.library.setStatus(ids, 'plan_to_watch');
                        toast({ message: `${title} added to watchlist` });
                      }}
                    />
                  )}
                </View>
              </View>
            );
          })}
        </Card>
      ) : null}
      {kind === 3 && people.length > 0 ? peopleCard(people) : null}
      {kind === 0 && peopleShown.length > 0 ? (
        <>
          <Section title="People" />
          {peopleCard(peopleShown)}
        </>
      ) : null}
      {q && kind !== 3 && results.length > 0 && shown.length === 0 ? <Empty>No titles match this filter.</Empty> : null}
      {q && searched && !hasToken ? (
        <Txt variant="sub" tone="link" onPress={() => router.push('/settings')} accessibilityRole="link">
          Add a free TMDB token for movie posters and better results
        </Txt>
      ) : null}
    </Screen>
  );
}
