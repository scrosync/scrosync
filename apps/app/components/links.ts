import { Linking } from 'react-native';

/** Native: hand the URL to the OS; the web/Tauri variant is links.web.ts. */
export function openExternal(url: string): Promise<unknown> {
  return Linking.openURL(url);
}
