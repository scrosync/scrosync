import { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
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

  return (
    <Screen back={from}>
      <Row style={{ gap: 16, alignItems: 'center' }}>
        {person.profile_path ? <Poster size={96} path={person.profile_path} /> : <Avatar name={person.name} size={96} />}
        <View style={{ flex: 1, gap: 4 }}>
          <Txt variant="title" numberOfLines={2} accessibilityRole="header">{person.name}</Txt>
          <Txt variant="sub" tone="muted">{sub}</Txt>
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
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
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
                    style={{ width: 106, gap: 4 }}
                  >
                    <View>
                      <Poster size={106} path={c.poster_path} />
                      {inLib ? (
                        <View style={{ position: 'absolute', top: 6, left: 6 }}>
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
