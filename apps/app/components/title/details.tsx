import { useEffect, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { z } from 'zod';
import { Avatar, Card, Divider, Txt } from '@/components/ui';
import { fetchEpisodeDetails, fetchTitleDetails } from '@/storage/metadata';
import { useLive } from '@/storage/ServicesProvider';

const PersonCredit = z.object({
  id: z.number(),
  name: z.string().nullish(),
  role: z.string().nullish(),
  profile_path: z.string().nullish(),
  episodes: z.number().nullish(),
});
export type PersonCredit = z.infer<typeof PersonCredit>;

/** Title extras fetched on device from TMDB/OMDb. */
export const TitleDetailsSchema = z.object({
  overview: z.string().nullish(),
  tagline: z.string().nullish(),
  homepage: z.string().nullish(),
  status: z.string().nullish(),
  original_title: z.string().nullish(),
  certification: z.string().nullish(),
  trailer: z.string().nullish(),
  rating: z.number().nullish(),
  vote_count: z.number().nullish(),
  seasons: z.number().nullish(),
  episodes: z.number().nullish(),
  last_air_date: z.string().nullish(),
  budget: z.number().nullish(),
  revenue: z.number().nullish(),
  awards: z.string().nullish(),
  box_office: z.string().nullish(),
  /** OMDb scores (IMDb, Rotten Tomatoes, Metacritic); empty without an OMDb key. */
  ratings: z.array(z.object({ source: z.string(), value: z.string(), votes: z.string().nullish() })).default([]),
  companies: z.array(z.string().nullable()).default([]),
  crew: z.array(PersonCredit).default([]),
  cast: z.array(PersonCredit).default([]),
});

/** Episode extras fetched on device from TMDB. */
export const EpisodeDetailsSchema = z.object({
  overview: z.string().nullish(),
  still_path: z.string().nullish(),
  rating: z.number().nullish(),
  vote_count: z.number().nullish(),
  crew: z.array(PersonCredit).default([]),
  guest_stars: z.array(PersonCredit).default([]),
});

/** Title extras fetched on-device; failures (no TMDB token, offline) leave it null so callers hide the section. */
export function useTitleDetails(tmdbId: number | null | undefined, mediaType: 'movie' | 'tv' | null | undefined) {
  const version = useLive((x) => x.store.getMeta('metadataKeysVersion'));
  const [value, setValue] = useState<z.infer<typeof TitleDetailsSchema> | null>(null);
  useEffect(() => {
    setValue(null);
    if (tmdbId == null || !mediaType) return;
    let alive = true;
    void fetchTitleDetails(tmdbId, mediaType).then((raw) => {
      if (!alive || !raw) return;
      const parsed = TitleDetailsSchema.safeParse(raw);
      if (parsed.success) setValue(parsed.data);
    });
    return () => {
      alive = false;
    };
  }, [tmdbId, mediaType, version]);
  return value;
}

export function useEpisodeDetails(tmdbId: number | null | undefined, season: number, episode: number) {
  const version = useLive((x) => x.store.getMeta('metadataKeysVersion'));
  const [value, setValue] = useState<z.infer<typeof EpisodeDetailsSchema> | null>(null);
  useEffect(() => {
    setValue(null);
    if (tmdbId == null) return;
    let alive = true;
    void fetchEpisodeDetails(tmdbId, season, episode).then((raw) => {
      if (!alive || !raw) return;
      const parsed = EpisodeDetailsSchema.safeParse(raw);
      if (parsed.success) setValue(parsed.data);
    });
    return () => {
      alive = false;
    };
  }, [tmdbId, season, episode, version]);
  return value;
}

/** Horizontal cast and crew row; each person opens their page. `from` labels that page's back button. */
export function PeopleRow({ people, from, onOpen }: { people: PersonCredit[]; from: string; onOpen?: () => void }) {
  if (people.length === 0) return null;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -20 }} contentContainerStyle={{ paddingHorizontal: 20, gap: 14 }}>
      {people.map((p, i) => {
        const role = [p.role, p.episodes ? `${p.episodes} ep` : null].filter(Boolean).join(' · ');
        return (
          <Pressable
            key={`${p.id}:${i}`}
            onPress={() => {
              onOpen?.();
              router.push({ pathname: '/person/[id]', params: { id: String(p.id), from } });
            }}
            accessibilityRole="button"
            accessibilityLabel={[p.name, role].filter(Boolean).join(', ')}
            style={{ width: 84, gap: 4, alignItems: 'center' }}
          >
            <Avatar name={p.name ?? '?'} path={p.profile_path} size={72} />
            <Txt variant="sub" weight={700} numberOfLines={2} center>{p.name}</Txt>
            {role ? <Txt variant="sub" tone="muted" numberOfLines={2} center>{role}</Txt> : null}
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

/** Label and value rows; empty values are dropped. */
export function Facts({ rows }: { rows: [string, string | null | undefined][] }) {
  const shown = rows.filter((r): r is [string, string] => !!r[1]);
  if (shown.length === 0) return null;
  return (
    <Card padded={false}>
      {shown.map(([label, value], i) => (
        <View key={label}>
          {i > 0 ? <Divider inset={16} /> : null}
          <View style={{ flexDirection: 'row', gap: 16, paddingHorizontal: 16, paddingVertical: 12 }}>
            <Txt tone="muted">{label}</Txt>
            <Txt style={{ flex: 1, textAlign: 'right' }}>{value}</Txt>
          </View>
        </View>
      ))}
    </Card>
  );
}

export const money = (n: number | null | undefined) => (n ? (n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : `$${Math.round(n / 1e6)}M`) : null);
