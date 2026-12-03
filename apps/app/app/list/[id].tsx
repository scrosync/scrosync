import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { matchesFilter, parseSmartFilter } from '@stream-sync/core';
import { Button, Card, Chip, Empty, Field, H1, Loading, Row, Screen, T } from '@/components/ui';
import { confirm, libraryEntries, titleOf } from '@/components/media';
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

  return (
    <Screen>
      <H1>{list.name}</H1>
      <Card>
        <Field label="Name" value={name ?? list.name ?? ''} onChangeText={setName} onBlur={() => name?.trim() && void save({ name: name.trim() }).then(() => setName(null))} />
        <Row>
          <Chip label={list.exposeInStremio ? 'Shown in Stremio' : 'Hidden from Stremio'} active={list.exposeInStremio} onPress={() => void save({ name: list.name ?? '', exposeInStremio: !list.exposeInStremio })} />
          <Button
            small
            kind="danger"
            label="Delete list"
            onPress={async () => {
              if (await confirm('Delete list?', `"${list.name}" will be removed on all devices.`)) {
                await s.library.deleteList(list.id);
                router.back();
              }
            }}
          />
        </Row>
      </Card>
      {list.isSmart ? (
        <Card>
          <T muted>Rules (JSON). Fields: status, mediaType, runtime, genres, rating, year, title. Ops: eq, neq, lt, lte, gt, gte, in, contains.</T>
          <Field label="Filter" value={filterText} onChangeText={setFilter} multiline autoCapitalize="none" autoCorrect={false} style={{ minHeight: 100, fontFamily: 'monospace' }} placeholder={EXAMPLE} />
          {!parsed ? <T style={{ color: '#c62828' }}>Not a valid filter; the list shows nothing until fixed.</T> : null}
          {filter != null && parsed ? <Button small label="Save rules" onPress={() => void save({ name: list.name ?? '', smartFilterJson: filterText }).then(() => setFilter(null))} /> : null}
        </Card>
      ) : null}
      {keys.length === 0 ? <Empty>{list.isSmart ? 'No titles match.' : 'Add titles from their detail page.'}</Empty> : null}
      {keys.map((key, i) => (
        <Card key={key}>
          <Row style={{ flexWrap: 'nowrap' }}>
            <Pressable style={{ flex: 1 }} onPress={() => router.push({ pathname: '/item/[key]', params: { key } })} accessibilityRole="button">
              <T numberOfLines={1}>{titleOf(key, data.states.find((x) => x.canonicalKey === key), data.meta)}</T>
            </Pressable>
            {!list.isSmart ? (
              <View style={{ flexDirection: 'row', gap: 4 }}>
                <Button small kind="plain" label="↑" onPress={() => move(i, i - 1)} disabled={i === 0} />
                <Button small kind="plain" label="↓" onPress={() => move(i, i + 1)} disabled={i === keys.length - 1} />
                <Button small kind="plain" label="Remove" onPress={() => void s.library.removeFromList(list.id, key)} />
              </View>
            ) : null}
          </Row>
        </Card>
      ))}
    </Screen>
  );
}
