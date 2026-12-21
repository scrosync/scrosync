import { useEffect, useState } from 'react';
import { Pressable, useWindowDimensions, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { z } from 'zod';
import { showKeyOf } from '@stream-sync/core';
import { Avatar, Badge, Chip, Chips, Empty, Loading, Poster, Row, Screen, Txt } from '@/components/ui';
import { personDetail } from '@/storage/metadata';
import { useLibrary, useLive } from '@/storage/ServicesProvider';

const CreditSchema = z
  .object({
    id: z.coerce.number(),
    media_type: z.string(),
    title: z.string(),
    date: z.string().nullish(),
    poster_path: z.string().nullish(),
    role: z.string().nullish(),
  })
  .passthrough();

const PersonSchema = z
  .object({
    name: z.string(),
    profile_path: z.string().nullish(),
    biography: z.string().nullish(),
    credits: z.array(CreditSchema).nullish(),
  })
  .passthrough();

type Credit = z.infer<typeof CreditSchema>;
type PersonDetail = z.infer<typeof PersonSchema>;

/** Crew job titles read as themselves; cast roles read as "as <character>". */
const JOB_ROLES = new Set(['director', 'writer', 'producer', 'creator', 'screenplay', 'cast']);

const creditKey = (c: Credit) => `${c.media_type === 'movie' ? 'movie' : 'show'}:tmdb:${c.id}`;

const roleText = (c: Credit) => (c.role ? (JOB_ROLES.has(c.role.toLowerCase()) ? c.role : `as ${c.role}`) : null);

export default function Person() {
  const { id, from = 'Search' } = useLocalSearchParams<{ id: string; from?: string }>();
  const data = useLibrary();
  const keysVersion = useLive((x) => x.store.getMeta('metadataKeysVersion'));
  const { width } = useWindowDimensions();
  const [person, setPerson] = useState<PersonDetail | null>(null);
  const [failed, setFailed] = useState(false);
  const [kind, setKind] = useState(0);

  useEffect(() => {
    let alive = true;
    setPerson(null);
    setFailed(false);
    void personDetail(String(id))
      .then((raw) => {
        if (!alive) return;
        const parsed = raw ? PersonSchema.safeParse(raw) : null;
        if (parsed?.success) setPerson(parsed.data);
        else setFailed(true);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [id, keysVersion]);

  if (failed) return <Screen back={from}><Empty icon="user" title="Person not found">We could not load this person.</Empty></Screen>;
  if (!person || !data) return <Loading />;

  const credits = person.credits ?? [];
  const inLibrary = (key: string) => data.states.some((x) => (showKeyOf(x.canonicalKey) ?? x.canonicalKey) === key);
  const libraryCount = credits.filter((c) => inLibrary(creditKey(c))).length;
  const shown = credits.filter((c) => (kind === 1 ? c.media_type === 'tv' : kind === 2 ? c.media_type === 'movie' : true));
  // No `known_for` on the detail payload: mostly crew credits read as the first job title, otherwise acting.
  const jobs = credits.filter((c) => c.role && c.role.toLowerCase() !== 'cast' && JOB_ROLES.has(c.role.toLowerCase()));
  const dept = credits.length === 0 ? null : jobs.length * 2 > credits.length ? jobs[0]!.role : 'Acting';
  const sub = [dept, `${credits.length} titles`, `${libraryCount} in your library`].filter(Boolean).join(' · ');
  const contentWidth = Math.min(width, 900) - 40;
  const columns = contentWidth >= 760 ? 5 : contentWidth >= 540 ? 4 : 3;
  const cell = Math.min(170, Math.floor((contentWidth - 12 * (columns - 1)) / columns));

  return (
    <Screen back={from}>
      <Row className="flex-nowrap gap-4">
        <Avatar name={person.name} path={person.profile_path} size={96} />
        <View className="flex-1 gap-1">
          <Txt variant="title" weight={800} numberOfLines={2} accessibilityRole="header">{person.name}</Txt>
          <Txt variant="sub" tone="muted" className="text-[14px]">{sub}</Txt>
        </View>
      </Row>

      {person.biography ? <Txt tone="muted" numberOfLines={4}>{person.biography}</Txt> : null}

      {credits.length > 0 ? (
        <>
          <Chips>
            {['All', 'Shows', 'Movies'].map((label, i) => (
              <Chip key={label} label={label} active={kind === i} onPress={() => setKind(i)} />
            ))}
          </Chips>
          {shown.length > 0 ? (
            <View className="flex-row flex-wrap gap-3">
              {shown.map((c) => {
                const key = creditKey(c);
                const inLib = inLibrary(key);
                const role = roleText(c);
                return (
                  <Pressable
                    key={`${c.media_type}:${c.id}`}
                    onPress={() => router.push({ pathname: '/item/[key]', params: { key } })}
                    accessibilityRole="button"
                    accessibilityLabel={c.title}
                    style={{ width: cell }}
                    className="gap-1 active:opacity-80"
                  >
                    <View>
                      <Poster size={cell} path={c.poster_path} />
                      {inLib ? (
                        <View className="absolute left-1.5 top-1.5">
                          <Badge label="In library" />
                        </View>
                      ) : null}
                    </View>
                    <Txt variant="sub" weight={700} numberOfLines={1}>{c.title}</Txt>
                    {role ? <Txt variant="sub" tone="muted" numberOfLines={1}>{role}</Txt> : null}
                  </Pressable>
                );
              })}
            </View>
          ) : (
            <Empty>No titles match this filter.</Empty>
          )}
        </>
      ) : (
        <Empty>No titles found.</Empty>
      )}
    </Screen>
  );
}
