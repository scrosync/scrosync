import { Linking } from 'react-native';
import type { Mapping, WatchEvent } from '@scrosync/core';
import { Button } from '@/components/ui';
import { openIn, type OpenIn } from '@/lib/streaming';
import { useLive } from '@/storage/ServicesProvider';

/** The streaming service to continue a title on, or null when it was never played on one ScroSync can link to. */
export function useOpenIn(key: string | undefined, events: WatchEvent[] | undefined): OpenIn | null {
  const mappings = useLive((x) => x.store.allDocs<Mapping>('catalog_mappings').then((d) => d.map((m) => m.data)));
  return key && events ? openIn(key, events, mappings ?? []) : null;
}

export const openInLabel = (o: OpenIn) => `${o.resumes ? 'Resume' : 'Open'} in ${o.name}`;

/** Full-width link to the service. Renders nothing when there is none. */
export function OpenInButton({ itemKey, events }: { itemKey: string; events: WatchEvent[] }) {
  const o = useOpenIn(itemKey, events);
  return o ? <Button kind="secondary" icon="play" label={openInLabel(o)} className="self-stretch" onPress={() => void Linking.openURL(o.url)} /> : null;
}
