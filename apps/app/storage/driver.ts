import * as SQLite from 'expo-sqlite';
import { serialized, type SqlDriver } from '@stream-sync/core';

/** expo-sqlite on iOS/Android, wa-sqlite on web; one serialized connection either way. */
export async function openDriver(name = 'streamsync.db'): Promise<SqlDriver> {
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
