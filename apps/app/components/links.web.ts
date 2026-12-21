import { Linking } from 'react-native';
import { isTauri } from '@/storage/runtime';
import { tauri } from '@/storage/tauri';

/** Web: browser tab. Desktop: validated http/https/stremio URL through the OS opener. */
export function openExternal(url: string): Promise<unknown> {
  return isTauri ? tauri.openExternal(url) : Linking.openURL(url);
}
