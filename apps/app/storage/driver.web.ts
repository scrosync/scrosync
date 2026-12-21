import * as SQLite from 'expo-sqlite';
import { serialized, type SqlDriver, type SqlValue } from '@stream-sync/core';
import { isTauri } from './runtime';
import { tauri } from './tauri';

/**
 * Browser: wa-sqlite on web (OPFS, needs SharedArrayBuffer). Desktop (Tauri): native SQLite in the
 * Rust core, so the webview never needs OPFS or cross-origin isolation.
 */
export async function openDriver(name = 'streamsync.db'): Promise<SqlDriver> {
  if (isTauri) return tauriDriver();
  const db = await open(name);
  return serialized({
    exec: (sql) => db.execAsync(sql),
    run: async (sql, params = []) => void (await db.runAsync(sql, params)),
    all: (sql, params = []) => db.getAllAsync(sql, params),
    begin: () => db.execAsync('BEGIN'),
    commit: () => db.execAsync('COMMIT'),
    rollback: () => db.execAsync('ROLLBACK'),
  });
}

function tauriDriver(): SqlDriver {
  return serialized({
    exec: (sql) => tauri.dbExec(sql),
    run: (sql, params = []) => tauri.dbRun(sql, params),
    all: <T,>(sql: string, params: SqlValue[] = []) => tauri.dbAll(sql, params) as Promise<T[]>,
    begin: () => tauri.dbExec('BEGIN'),
    commit: () => tauri.dbExec('COMMIT'),
    rollback: () => tauri.dbExec('ROLLBACK'),
  });
}

// Web: right after a reload the previous page's worker can still hold the OPFS file; wait ~3 s for it to let go.
async function open(name: string, tries = 10): Promise<SQLite.SQLiteDatabase> {
  try {
    return await SQLite.openDatabaseAsync(name);
  } catch (e) {
    if (tries <= 1 || !/Access Handle/i.test(String(e))) throw e;
    await new Promise((r) => setTimeout(r, 300));
    return open(name, tries - 1);
  }
}
