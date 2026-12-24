import { useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { MAX_LIST_NAME } from '@scrosync/core';
import { Button, Card, Chip, Divider, Empty, Field, ListRow, Loading, Row } from '@/components/ui';
import { useLibrary, useServices } from '@/storage/ServicesProvider';

export function LibraryLists() {
  const s = useServices();
  const data = useLibrary();
  const [name, setName] = useState('');
  const [smart, setSmart] = useState(false);
  if (!data) return <Loading />;
  const create = async () => {
    const id = await s.library.saveList({ name: name.trim(), isSmart: smart, ...(smart ? { smartFilterJson: '{"all":[]}' } : {}) });
    setName('');
    router.push({ pathname: '/list/[id]', params: { id } });
  };
  return (
    <View className="gap-4">
      <Card>
        <Field label="New list" value={name} onChangeText={setName} placeholder="Weekend movies" maxLength={MAX_LIST_NAME} />
        <Row>
          <Chip label="Manual" active={!smart} onPress={() => setSmart(false)} />
          <Chip label="Smart (rules)" active={smart} onPress={() => setSmart(true)} />
          <Button size="sm" icon="plus" label="Create" onPress={() => void create()} disabled={!name.trim()} />
        </Row>
      </Card>
      {data.lists.length === 0 ? (
        <Empty art="empty-lists" title="No lists yet">Group titles into lists, or make a smart list from rules.</Empty>
      ) : (
        <Card padded={false}>
          {data.lists.map((l, i) => (
            <View key={l.id}>
              {i > 0 ? <Divider inset={58} /> : null}
              <ListRow
                icon={l.isSmart ? 'sparkles' : 'list'}
                title={l.name ?? ''}
                sub={[l.isSmart ? 'Smart list' : `${data.items.filter((it) => it.listId === l.id).length} items`, l.exposeInStremio ? 'In Stremio' : null].filter(Boolean).join(' · ')}
                right="chevron"
                onPress={() => router.push({ pathname: '/list/[id]', params: { id: l.id } })}
              />
            </View>
          ))}
        </Card>
      )}
    </View>
  );
}
