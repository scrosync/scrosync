import { DatabaseSync } from 'node:sqlite';
import { serialized, type SqlDriver, type SqlValue } from '../src/store';

/** node:sqlite stand-in for expo-sqlite in tests, behind the same serializing wrapper the app uses. */
export function nodeDriver(path = ':memory:'): SqlDriver {
  const db = new DatabaseSync(path);
  return serialized({
    exec: async (sql) => void db.exec(sql),
    run: async (sql, params: SqlValue[] = []) => void db.prepare(sql).run(...params),
    all: async <T>(sql: string, params: SqlValue[] = []) => db.prepare(sql).all(...params) as T[],
    begin: async () => void db.exec('BEGIN'),
    commit: async () => void db.exec('COMMIT'),
    rollback: async () => void db.exec('ROLLBACK'),
  });
}
