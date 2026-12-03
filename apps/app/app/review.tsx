import { Pressable, View } from 'react-native';
import { PROVIDERS } from '@stream-sync/adapters';
import { resolveReview, type ReviewEntry } from '@stream-sync/resolver';
import { useState } from 'react';
import { Button, Card, Empty, H2, Poster, Row, Screen, T } from '@/components/ui';
import { timeZone, useLive, useServices } from '@/storage/ServicesProvider';
import { makeResolver } from '@/svod/sources';

/** Titles scored 0.60–0.84: the user picks one of the top 3 TMDB candidates or keeps the raw title. */
export default function Review() {
  const s = useServices();
  const entries = useLive((x) => x.store.allDocs<ReviewEntry>('match_review'));
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const decide = async (key: string, tmdbId: number | null) => {
    setBusy(key);
    try {
      await resolveReview(await makeResolver(s), s.library, s.store, key, tmdbId, timeZone);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  if (entries && entries.length === 0) return <Screen><Empty>Nothing to review.</Empty></Screen>;
  return (
    <Screen>
      <T muted>These titles from your streaming services matched more than one TMDB entry or matched only loosely. Pick the right one; every play of it is updated.</T>
      {error ? <T muted>{error}</T> : null}
      {(entries ?? []).map(({ key, data }) => (
        <Card key={key}>
          <H2>{data.title}</H2>
          <T muted>
            {PROVIDERS[data.provider]?.name ?? data.provider} · {data.kind === 'episode' ? 'Show' : 'Movie'} · {data.items.length} play{data.items.length === 1 ? '' : 's'}
          </T>
          {data.candidates.map((c) => (
            <Pressable key={c.tmdbId} disabled={busy != null} onPress={() => void decide(key, c.tmdbId)} accessibilityRole="button" accessibilityLabel={`Match to ${c.title} ${c.year ?? ''}`}>
              <Row style={{ flexWrap: 'nowrap', paddingVertical: 4 }}>
                <Poster path={c.posterPath} size={44} />
                <View style={{ flex: 1 }}>
                  <T numberOfLines={1}>{c.title}</T>
                  <T muted>
                    {c.year ?? 'Year unknown'} · {Math.round(c.score * 100)}% match
                  </T>
                </View>
              </Row>
            </Pressable>
          ))}
          <Button small kind="plain" label="None of these — keep the original title" disabled={busy != null} onPress={() => void decide(key, null)} />
        </Card>
      ))}
    </Screen>
  );
}
