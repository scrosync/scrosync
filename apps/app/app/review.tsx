import { useRef, useState } from 'react';
import { Pressable, View } from 'react-native';
import { PROVIDERS } from '@scrosync/adapters';
import { resolveReview, type ReviewEntry } from '@scrosync/resolver';
import { Button, Card, Divider, Empty, Icon, Poster, Progress, Row, Screen, Txt, goBack, useTheme } from '@/components/ui';
import { errorText } from '@/lib/errors';
import { timeZone, useLive, useServices } from '@/storage/ServicesProvider';
import { makeResolver } from '@/svod/sources';

/** Titles scored 0.60–0.84: the user picks one of the top 3 TMDB candidates or keeps the raw title. */
export default function Review() {
  const s = useServices();
  const t = useTheme();
  const entries = useLive((x) => x.store.allDocs<ReviewEntry>('match_review'));
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Record<string, number | null>>({});
  // Total is fixed at first load so the counter never shrinks; it only rises if new titles arrive mid-review.
  const total = useRef(0);
  if (entries && entries.length > total.current) total.current = entries.length;

  const decide = async (key: string, tmdbId: number | null) => {
    setBusy(key);
    try {
      await resolveReview(await makeResolver(s), s.library, s.store, key, tmdbId, timeZone);
      setError(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  if (entries && entries.length === 0)
    return (
      <Screen back="You" title="Match review">
        <Empty art="empty-review" title="All matched" actions={<Button label="Back to You" onPress={goBack} />}>
          Every title from your services has a match.
        </Empty>
      </Screen>
    );

  // One card at a time: only the first remaining entry is shown; the next one appears once this is decided.
  const all = entries ?? [];
  const list = all.slice(0, 1);
  const done = total.current - all.length;
  return (
    <Screen back="You" title="Match review">
      <Txt tone="muted">These titles from your streaming services matched more than one entry or matched only loosely. Pick the right one; every play of it is updated.</Txt>
      {error ? <Txt tone="danger">{error}</Txt> : null}
      {list.length > 0 ? (
        <Row className="flex-nowrap">
          <Txt variant="sub" tone="link" weight={700}>{`${done + 1} of ${total.current}`}</Txt>
          <View className="flex-1">
            <Progress pct={(done / total.current) * 100} />
          </View>
        </Row>
      ) : null}
      {list.map(({ key, data }) => {
        const source = PROVIDERS[data.provider]?.name ?? data.provider;
        const sel = picked[key] ?? data.candidates[0]?.tmdbId ?? null;
        return (
          <Card key={key}>
            <Txt variant="label" tone="muted">
              From {source}
            </Txt>
            <Txt variant="section">{data.title}</Txt>
            <Txt variant="sub" tone="muted">
              {data.kind === 'episode' ? 'Show' : 'Movie'} · {data.items.length} play{data.items.length === 1 ? '' : 's'}
            </Txt>
            <View>
              {data.candidates.map((c, ci) => {
                const on = sel === c.tmdbId;
                return (
                  <View key={c.tmdbId}>
                    {ci > 0 ? <Divider /> : null}
                    <Pressable
                      disabled={busy != null}
                      onPress={() => setPicked((p) => ({ ...p, [key]: c.tmdbId }))}
                      accessibilityRole="radio"
                      accessibilityState={{
                        selected: on,
                        disabled: busy != null,
                      }}
                      accessibilityLabel={`Match to ${c.title} ${c.year ?? ''}`}
                      className="py-1.5 active:opacity-80"
                    >
                      <Row className="flex-nowrap gap-3">
                        <Poster path={c.posterPath} size={48} />
                        <View className="flex-1 gap-0.5">
                          <Txt variant="headline" numberOfLines={1}>
                            {c.title}
                          </Txt>
                          <Txt variant="sub" tone="muted">
                            {c.year ?? 'Year unknown'} · {Math.round(c.score * 100)}% match
                          </Txt>
                        </View>
                        <Icon name={on ? 'circle-check' : 'circle'} size={22} color={on ? t.link : t.muted} />
                      </Row>
                    </Pressable>
                  </View>
                );
              })}
            </View>
            <Button label="Use this match" disabled={busy != null || sel == null} className="self-stretch" onPress={() => void decide(key, sel)} />
            <Button kind="ghost" label="None of these — keep the original title" disabled={busy != null} onPress={() => void decide(key, null)} />
          </Card>
        );
      })}
    </Screen>
  );
}
