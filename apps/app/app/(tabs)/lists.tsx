import { useState } from 'react';
import { Pressable } from 'react-native';
import { router } from 'expo-router';
import { Button, Card, Chip, Empty, Field, H1, Loading, Row, Screen, T } from '@/components/ui';
import { useLibrary, useServices } from '@/storage/ServicesProvider';

export default function Lists() {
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
    <Screen onRefresh={() => void s.sync()} refreshing={s.syncing}>
      <H1>Lists</H1>
      <Card>
        <Field label="New list" value={name} onChangeText={setName} placeholder="Weekend movies" />
        <Row>
          <Chip label="Manual" active={!smart} onPress={() => setSmart(false)} />
          <Chip label="Smart (rules)" active={smart} onPress={() => setSmart(true)} />
          <Button small label="Create" onPress={() => void create()} disabled={!name.trim()} />
        </Row>
      </Card>
      {data.lists.length === 0 ? <Empty>No lists yet.</Empty> : null}
      {data.lists.map((l) => (
        <Pressable key={l.id} onPress={() => router.push({ pathname: '/list/[id]', params: { id: l.id } })} accessibilityRole="button">
          <Card>
            <T>{l.name}</T>
            <T muted>
              {[l.isSmart ? 'Smart list' : `${data.items.filter((i) => i.listId === l.id).length} items`, l.exposeInStremio ? 'In Stremio' : null].filter(Boolean).join(' · ')}
            </T>
          </Card>
        </Pressable>
      ))}
    </Screen>
  );
}
