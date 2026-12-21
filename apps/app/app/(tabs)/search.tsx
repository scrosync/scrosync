import { useEffect, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { z } from 'zod';
import { showKeyOf } from '@stream-sync/core';
import { Avatar, Badge, Card, Divider, Empty, Field, Icon, Poster, Row, Screen, Section, Segmented, Txt, useTheme } from '@/components/ui';
import { libraryEntries } from '@/components/media';
import { searchPeople, searchTitles, trending as fetchTrending } from '@/storage/metadata';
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
  const data = useLibrary();
  const [q, setQ] = useState('');
  const [kind, setKind] = useState(0);
  const [results, setResults] = useState<z.infer<typeof Results>['results']>([]);
  const [people, setPeople] = useState<PersonResult[]>([]);
  const [trending, setTrending] = useState<TrendingResult[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [searched, setSearched] = useState<string | null>(null);

  const recent = parseRecent(useLive((x) => x.store.getMeta('recentSearches')));
  const keysVersion = useLive((x) => x.store.getMeta('metadataKeysVersion'));

  // Trending needs the user's own TMDB token; an empty list hides the whole section.
  useEffect(() => {
    let alive = true;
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
    setError(null);
    const [titles, found] = await Promise.allSettled([searchTitles(text, 'multi'), searchPeople(text)]);
    if (titles.status === 'fulfilled') {
      const parsed = Results.safeParse(titles.value);
      setResults(parsed.success ? parsed.data.results.filter((x) => x.media_type === 'movie' || x.media_type === 'tv') : []);
      setSearched(text);
      void saveRecent(text);
    } else {
      setError('Search failed. Check your connection and metadata API keys.');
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
        style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 10 }, pressed && { opacity: 0.7 }]}
      >
        {p.profile_path ? <Poster size={48} path={p.profile_path} /> : <Avatar name={p.name} />}
        <View style={{ flex: 1, gap: 2 }}>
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
              <Card padded={false}>
                {recent.map((item, i) => (
                  <View key={item}>
                    {i > 0 ? <Divider inset={48} /> : null}
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 10 }}>
                      <Icon name="history" size={20} color={t.muted} />
                      <Pressable
                        onPress={() => {
                          setQ(item);
                          void run(item);
                        }}
                        accessibilityRole="button"
                        style={{ flex: 1 }}
                      >
                        <Txt numberOfLines={1}>{item}</Txt>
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
                  </View>
                ))}
              </Card>
            </>
          ) : null}
          {entries.length > 0 ? (
            <>
              <Section title="Your watchlist" />
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -20 }} contentContainerStyle={{ paddingHorizontal: 20, gap: 12 }}>
                {entries.map((e) => (
                  <Pressable key={e.key} onPress={() => router.push({ pathname: '/item/[key]', params: { key: e.key } })} accessibilityRole="button" accessibilityLabel={e.title} style={{ gap: 6 }}>
                    <Poster size={96} path={e.posterPath} />
                    <Txt variant="sub" numberOfLines={1} style={{ width: 96 }}>
                      {e.title}
                    </Txt>
                  </Pressable>
                ))}
              </ScrollView>
            </>
          ) : (
            <Empty icon="search">Search by title. Shows and movies you add to your watchlist appear here.</Empty>
          )}
          {trending.length > 0 ? (
            <>
              <Row style={{ justifyContent: 'space-between', marginTop: 8 }}>
                <Txt variant="section" accessibilityRole="header">Trending this week</Txt>
                <Txt variant="sub" tone="muted">via TMDB</Txt>
              </Row>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -20 }} contentContainerStyle={{ paddingHorizontal: 20, gap: 12 }}>
                {trending.map((r) => {
                  const key = keyOf(r);
                  return (
                    <Pressable key={key} onPress={() => router.push({ pathname: '/item/[key]', params: { key } })} accessibilityRole="button" accessibilityLabel={r.title ?? r.name ?? key} style={{ gap: 6 }}>
                      <Poster size={96} path={r.poster_path} />
                      <Txt variant="sub" numberOfLines={1} style={{ width: 96 }}>
                        {r.title ?? r.name}
                      </Txt>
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
            return (
              <View key={key}>
                {i > 0 ? <Divider inset={76} /> : null}
                <Pressable
                  onPress={() => router.push({ pathname: '/item/[key]', params: { key } })}
                  accessibilityRole="button"
                  style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 10 }, pressed && { opacity: 0.7 }]}
                >
                  <Poster size={48} path={r.poster_path} />
                  <View style={{ flex: 1, gap: 2 }}>
                    <Txt variant="headline" numberOfLines={1}>{r.title ?? r.name}</Txt>
                    <Txt variant="sub" tone="muted">
                      {r.media_type === 'movie' ? 'Movie' : 'Show'} · {(r.release_date ?? r.first_air_date ?? '').slice(0, 4)}
                    </Txt>
                  </View>
                  {inLibrary ? <Badge label="In library" /> : null}
                </Pressable>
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
    </Screen>
  );
}
