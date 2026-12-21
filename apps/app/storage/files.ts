import { isTauri } from './runtime';
import { tauri } from './tauri';

/** Web: a hidden <input type=file> and a Blob download. Desktop: native dialogs via the Rust bridge. */
export async function pickTextFile(): Promise<{ name: string; text: string } | null> {
  if (isTauri) return tauri.pickTextFile();
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,.csv,application/json,text/csv';
    input.onchange = async () => {
      const f = input.files?.[0];
      resolve(f ? { name: f.name, text: await f.text() } : null);
    };
    input.oncancel = () => resolve(null);
    input.click();
  });
}

export async function saveTextFile(name: string, text: string, mimeType: string): Promise<void> {
  if (isTauri) {
    await tauri.saveTextFile(name, text);
    return;
  }
  const url = URL.createObjectURL(new Blob([text], { type: mimeType }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
