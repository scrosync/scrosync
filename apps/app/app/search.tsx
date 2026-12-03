import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { z } from 'zod';
import { ApiError } from '@stream-sync/core';
import { Card, Empty, Field, Poster, Row, Screen, T } from '@/components/ui';
import { useServices } from '@/storage/ServicesProvider';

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
  const [q, setQ] = useState('');
  const [results, setResults] = useState<z.infer<typeof Results>['results']>([]);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setError(null);
    try {
      const r = await s.api.request('GET', `/api/v1/metadata/search?q=${encodeURIComponent(q.trim())}&type=multi`, undefined, Results);
      setResults(r.results.filter((x) => x.media_type === 'movie' || x.media_type === 'tv'));
    } catch (e) {
      setError(e instanceof ApiError ? e.code : 'Search needs a connection to your server.');
    }
  };

  return (
    <Screen>
      <Field label="Movies and shows" value={q} onChangeText={setQ} onSubmitEditing={() => void run()} returnKeyType="search" autoFocus />
      {error ? <T muted>{error}</T> : null}
      {results.length === 0 && q && !error ? <Empty>Press enter to search.</Empty> : null}
      {results.map((r) => {
        const key = `${r.media_type === 'movie' ? 'movie' : 'show'}:tmdb:${r.id}`;
        return (
          <Pressable key={key} onPress={() => router.push({ pathname: '/item/[key]', params: { key } })} accessibilityRole="button">
            <Card>
              <Row style={{ flexWrap: 'nowrap' }}>
                <Poster path={r.poster_path} size={44} />
                <View style={{ flex: 1 }}>
                  <T numberOfLines={1}>{r.title ?? r.name}</T>
                  <T muted>
                    {r.media_type === 'movie' ? 'Movie' : 'Show'} · {(r.release_date ?? r.first_air_date ?? '').slice(0, 4)}
                  </T>
                </View>
              </Row>
            </Card>
          </Pressable>
        );
      })}
    </Screen>
  );
}
