import type * as SQLite from 'expo-sqlite';

export function getDatabase(): Promise<SQLite.SQLiteDatabase> {
  return Promise.reject(new Error('SQLite is not set up for web. Use the Android build.'));
}
