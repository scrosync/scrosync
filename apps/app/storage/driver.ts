import * as SQLite from 'expo-sqlite';
import { serialized, type SqlDriver } from '@stream-sync/core';

/** Native (iOS/Android): expo-sqlite; one serialized connection. Web/Tauri uses driver.web.ts. */
export async function openDriver(name = 'streamsync.db'): Promise<SqlDriver> {
  const db = await SQLite.openDatabaseAsync(name);
  return serialized({
    exec: (sql) => db.execAsync(sql),
    run: async (sql, params = []) => void (await db.runAsync(sql, params)),
    all: (sql, params = []) => db.getAllAsync(sql, params),
    begin: () => db.execAsync('BEGIN'),
    commit: () => db.execAsync('COMMIT'),
    rollback: () => db.execAsync('ROLLBACK'),
  });
}
