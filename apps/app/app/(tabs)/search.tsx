import { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { z } from 'zod';
import { ApiError, showKeyOf } from '@stream-sync/core';
import { Badge, Card, Divider, Empty, Field, Icon, Poster, Screen, Section, Segmented, Txt, useTheme } from '@/components/ui';
import { libraryEntries } from '@/components/media';
import { today, useLibrary, useServices } from '@/storage/ServicesProvider';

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

export default function Search() {
  const s = useServices();
  const t = useTheme();
  const data = useLibrary();
  const [q, setQ] = useState('');
  const [kind, setKind] = useState(0);
  const [results, setResults] = useState<z.infer<typeof Results>['results']>([]);
  const [error, setError] = useState<string | null>(null);
  const [searched, setSearched] = useState<string | null>(null);

  const run = async () => {
    setError(null);
    try {
      const r = await s.api.request('GET', `/api/v1/metadata/search?q=${encodeURIComponent(q.trim())}&type=multi`, undefined, Results);
      setResults(r.results.filter((x) => x.media_type === 'movie' || x.media_type === 'tv'));
      setSearched(q.trim());
    } catch (e) {
      setError(e instanceof ApiError ? e.code : 'Search needs a connection to your server.');
    }
  };

  const shown = results.filter((r) => (kind === 1 ? r.media_type === 'tv' : kind === 2 ? r.media_type === 'movie' : true));
  const entries = data ? libraryEntries(data, today()).filter((e) => e.status === 'plan_to_watch') : [];

  return (
    <Screen title="Search">
      <Field
        label="Search shows and movies"
        hideLabel
        icon="search"
        placeholder="Shows and movies"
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
              }}
            >
              <Icon name="x" size={18} color={t.muted} />
            </Pressable>
          ) : null
        }
      />
      {error ? <Txt tone="danger">{error}</Txt> : null}
      {!q ? (
        entries.length > 0 ? (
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
        )
      ) : null}
      {q && results.length === 0 && !error ? (
        searched === q.trim() ? (
          <Empty art="empty-search" title="No matches">Check the spelling or try the original title.</Empty>
        ) : (
          <Empty>Press enter to search.</Empty>
        )
      ) : null}
      {results.length > 0 ? <Segmented items={['All', 'Shows', 'Movies']} value={kind} onChange={setKind} /> : null}
      {shown.length > 0 ? (
        <Card padded={false}>
          {shown.map((r, i) => {
            const key = `${r.media_type === 'movie' ? 'movie' : 'show'}:tmdb:${r.id}`;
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
      {q && results.length > 0 && shown.length === 0 ? <Empty>No titles match this filter.</Empty> : null}
    </Screen>
  );
}
