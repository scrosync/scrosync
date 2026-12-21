import { invoke } from '@tauri-apps/api/core';
import type { SqlValue } from '@stream-sync/core';

export interface TextFile {
  name: string;
  text: string;
}

/** Typed wrappers around the desktop bridge commands in src-tauri/src/commands.rs. */
export const tauri = {
  dbExec: (sql: string) => invoke<void>('db_exec', { sql }),
  dbRun: (sql: string, params: SqlValue[]) => invoke<void>('db_run', { sql, params }),
  dbAll: (sql: string, params: SqlValue[]) => invoke<Record<string, unknown>[]>('db_all', { sql, params }),
  secretGet: (key: string) => invoke<string | null>('secret_get', { key }),
  secretSet: (key: string, value: string) => invoke<void>('secret_set', { key, value }),
  secretDelete: (key: string) => invoke<void>('secret_delete', { key }),
  pickTextFile: () => invoke<TextFile | null>('pick_text_file'),
  saveTextFile: (name: string, text: string) => invoke<void>('save_text_file', { text, name }),
  openExternal: (url: string) => invoke<void>('open_external', { url }),
};
