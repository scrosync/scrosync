import { useState } from 'react';
import { Pressable, Switch, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { matchesFilter, parseCanonicalKey, parseSmartFilter, showKeyOf } from '@stream-sync/core';
import { Button, Card, Divider, Empty, Field, ListRow, Loading, Poster, Screen, Txt } from '@/components/ui';
import { confirm, libraryEntries, STATUS_LABEL, titleOf } from '@/components/media';
import { today, useLibrary, useServices } from '@/storage/ServicesProvider';

const EXAMPLE = '{"all":[{"field":"status","op":"neq","value":"completed"},{"field":"runtime","op":"lte","value":105},{"field":"genres","op":"contains","value":"Science Fiction"}]}';

export default function ListScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const s = useServices();
  const data = useLibrary();
  const [name, setName] = useState<string | null>(null);
  const [filter, setFilter] = useState<string | null>(null);
  if (!data) return <Loading />;
  const list = data.lists.find((l) => l.id === id);
  if (!list) return <Empty>This list was deleted.</Empty>;

  const save = (patch: Parameters<typeof s.library.saveList>[0]) => s.library.saveList({ ...list, ...patch, id: list.id });
  const filterText = filter ?? list.smartFilterJson ?? '';
  const parsed = parseSmartFilter(filterText);
  const items = data.items.filter((i) => i.listId === id).sort((a, b) => (a.rankOrder ?? 0) - (b.rankOrder ?? 0));
  const keys = list.isSmart ? (parsed ? libraryEntries(data, today()).filter((e) => matchesFilter(e, parsed)).map((e) => e.key) : []) : items.map((i) => i.canonicalKey);
  const move = (from: number, to: number) => {
    const next = [...keys];
    next.splice(to, 0, ...next.splice(from, 1));
    void s.library.reorder(list.id, next);
  };
  const entryByKey = new Map(libraryEntries(data, today()).map((e) => [e.key, e]));

  return (
    <Screen back="Library" title={list.name ?? 'List'}>
      <Txt variant="sub" tone="muted">
        {`${keys.length} ${keys.length === 1 ? 'title' : 'titles'} · ${list.isSmart ? 'Smart list' : 'Manual list'}`}
      </Txt>
      <Card padded={false}>
        <View style={{ padding: 16, gap: 10 }}>
          <Field
            label="Name"
            value={name ?? list.name ?? ''}
            onChangeText={setName}
            onBlur={() => name?.trim() && void save({ name: name.trim() }).then(() => setName(null))}
          />
        </View>
        <Divider inset={16} />
        <ListRow
          title="Show in Stremio"
          sub={list.exposeInStremio ? 'Shown in Stremio' : 'Hidden from Stremio'}
          right={
            <Switch value={!!list.exposeInStremio} onValueChange={(v) => void save({ name: list.name ?? '', exposeInStremio: v })} />
          }
        />
        {list.isSmart ? (
          <>
            <Divider inset={16} />
            <View style={{ padding: 16, gap: 10 }}>
              <Txt variant="sub" tone="muted">
                Rules (JSON). Fields: status, mediaType, runtime, genres, rating, year, title. Ops: eq, neq, lt, lte, gt, gte, in, contains.
              </Txt>
              <Field label="Filter" value={filterText} onChangeText={setFilter} multiline autoCapitalize="none" autoCorrect={false} style={{ minHeight: 100 }} placeholder={EXAMPLE} />
              {!parsed ? <Txt tone="danger">Not a valid filter; the list shows nothing until fixed.</Txt> : null}
              {filter != null && parsed ? <Button size="sm" label="Save rules" onPress={() => void save({ name: list.name ?? '', smartFilterJson: filterText }).then(() => setFilter(null))} /> : null}
            </View>
          </>
        ) : null}
        <Divider inset={16} />
        <View style={{ padding: 16 }}>
          <Button
            size="sm"
            kind="danger"
            label="Delete list"
            onPress={async () => {
              if (await confirm('Delete list?', `"${list.name}" will be removed on all devices.`)) {
                await s.library.deleteList(list.id);
                router.back();
              }
            }}
          />
        </View>
      </Card>
      {keys.length === 0 ? <Empty>{list.isSmart ? 'No titles match.' : 'Add titles from their detail page.'}</Empty> : null}
      {keys.length > 0 ? (
        <Card padded={false}>
          {keys.map((key, i) => {
            const state = data.states.find((x) => x.canonicalKey === key);
            const entry = entryByKey.get(key);
            const status = entry?.status ?? state?.status;
            const kindLabel = parseCanonicalKey(key)?.kind === 'movie' ? 'Movie' : 'Show';
            const meta = status ? `${kindLabel} · ${STATUS_LABEL[status] ?? status}` : kindLabel;
            const poster = entry?.posterPath ?? data.meta.get(showKeyOf(key) ?? key)?.posterPath ?? null;
            return (
              <View key={key}>
                {i > 0 ? <Divider inset={76} /> : null}
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 10 }}>
                  <Poster size={44} path={poster} />
                  <Pressable style={{ flex: 1, gap: 2 }} onPress={() => router.push({ pathname: '/item/[key]', params: { key } })} accessibilityRole="button">
                    <Txt variant="headline" numberOfLines={1}>{titleOf(key, state, data.meta)}</Txt>
                    <Txt variant="sub" tone="muted">{meta}</Txt>
                  </Pressable>
                  {!list.isSmart ? (
                    <View style={{ flexDirection: 'row', gap: 4 }}>
                      <Button size="sm" kind="outline" label="↑" onPress={() => move(i, i - 1)} disabled={i === 0} accessibilityLabel="Move up" />
                      <Button size="sm" kind="outline" label="↓" onPress={() => move(i, i + 1)} disabled={i === keys.length - 1} accessibilityLabel="Move down" />
                      <Button size="sm" kind="danger" label="Remove" onPress={() => void s.library.removeFromList(list.id, key)} />
                    </View>
                  ) : null}
                </View>
              </View>
            );
          })}
        </Card>
      ) : null}
    </Screen>
  );
}
