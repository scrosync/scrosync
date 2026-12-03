import { router } from 'expo-router';
import { Button, Card, H1, Screen, T } from '@/components/ui';
import { useLive } from '@/storage/ServicesProvider';

export default function More() {
  const account = useLive((s) => s.store.getMeta('account'));
  return (
    <Screen>
      <H1>More</H1>
      <T muted>Signed in as {account ?? '…'}</T>
      <Card>
        <Button kind="plain" label="Search titles" onPress={() => router.push('/search')} />
        <Button kind="plain" label="Settings and privacy" onPress={() => router.push('/settings')} />
        <Button kind="plain" label="Streaming services" onPress={() => router.push('/providers')} />
        <Button kind="plain" label="Match review" onPress={() => router.push('/review')} />
        <Button kind="plain" label="Import and export (Trakt, Letterboxd, IMDb)" onPress={() => router.push('/import')} />
        <Button kind="plain" label="Integrations (Stremio, Jellyfin, Plex, Emby, Kodi)" onPress={() => router.push('/integrations')} />
        <Button kind="plain" label="Diagnostics" onPress={() => router.push('/diagnostics')} />
      </Card>
    </Screen>
  );
}
