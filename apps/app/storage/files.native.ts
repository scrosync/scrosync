import * as DocumentPicker from 'expo-document-picker';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

export async function pickTextFile(): Promise<{ name: string; text: string } | null> {
  const r = await DocumentPicker.getDocumentAsync({ type: ['application/json', 'text/csv', 'text/comma-separated-values', 'text/plain'], copyToCacheDirectory: true });
  const asset = r.canceled ? null : r.assets[0];
  return asset ? { name: asset.name, text: await new File(asset.uri).text() } : null;
}

export async function saveTextFile(name: string, text: string, mimeType: string): Promise<void> {
  const f = new File(Paths.cache, name);
  f.create({ overwrite: true });
  await f.write(text);
  await Sharing.shareAsync(f.uri, { mimeType, dialogTitle: name });
}
