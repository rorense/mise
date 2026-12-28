import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

/**
 * A real SQLite database behind the part of the expo-sqlite API the app uses,
 * so tests run the actual migrations and queries. Everything shares one
 * connection; on a phone an exclusive transaction opens its own.
 */
export function createMemoryDatabase() {
  const sqlite = new DatabaseSync(':memory:');

  const db = {
    async execAsync(sql: string) {
      sqlite.exec(sql);
    },
    async runAsync(sql: string, params: SQLInputValue[] = []) {
      sqlite.prepare(sql).run(...params);
    },
    async getAllAsync(sql: string, params: SQLInputValue[] = []) {
      return sqlite.prepare(sql).all(...params).map((row) => ({ ...row }));
    },
    async getFirstAsync(sql: string, params: SQLInputValue[] = []) {
      const row = sqlite.prepare(sql).get(...params);
      return row ? { ...row } : null;
    },
    async withTransactionAsync(task: () => Promise<void>) {
      sqlite.exec('BEGIN');
      try {
        await task();
        sqlite.exec('COMMIT');
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
    async withExclusiveTransactionAsync(task: (txn: unknown) => Promise<void>) {
      await db.withTransactionAsync(() => task(db));
    },
  };
  return db;
}
