import {
  exportBackupToFile,
  inspectBackupJson,
  readBackupFile,
  restoreBackupPayload,
} from '@/data/backup';
import { addCookLog, getRecipeById, saveRecipe } from '@/data/recipes';
import { getDatabase } from '@/db/client';
import { failWrites, files } from '@/test-utils/memoryFiles';
import type { Recipe } from '@/types/recipe';

let mockNextId = 0;
jest.mock('@/lib/id', () => ({ newId: () => `id-${(mockNextId += 1)}` }));
jest.mock('expo-file-system', () => jest.requireActual('@/test-utils/memoryFiles').modernFileSystem);
jest.mock('expo-file-system/legacy', () => jest.requireActual('@/test-utils/memoryFiles').legacyFileSystem);
jest.mock('@/db/client', () => {
  const { createMemoryDatabase } = jest.requireActual('@/test-utils/memorySqlite');
  const { runMigrations } = jest.requireActual('@/db/migrate');
  const db = createMemoryDatabase();
  const ready = runMigrations(db).then(() => db);
  return { getDatabase: () => ready };
});

jest.mock('@/lib/secrets', () => ({
  getAppearance: jest.fn(async () => 'dark'),
  setAppearance: jest.fn(async () => undefined),
}));

const BACKUP = 'file:///cache/backup.json';
const HERO = 'file:///documents/recipe-photos/hero.jpg';
const COOKED = 'file:///documents/cook-photos/cooked.jpg';

function recipe(overrides: Partial<Recipe> = {}): Omit<Recipe, 'cookLogs'> {
  return {
    id: 'r1',
    title: 'Crème brûlée',
    sourceUrl: '',
    sourceType: 'manual',
    mainImageUri: HERO,
    baseServings: 4,
    isFavorite: true,
    wantToCook: false,
    isArchived: false,
    ingredients: [
      {
        id: 'i1',
        quantity: 500,
        unit: 'ml',
        name: 'cream',
        scalable: true,
        amountMode: 'exact',
        isSectionHeading: false,
        sortOrder: 0,
      },
    ],
    steps: [{ id: 's1', order: 0, instruction: 'Bake at 150°C.', scalableQuantities: [] }],
    tags: ['dessert'],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

async function wipe() {
  const db = await getDatabase();
  await db.execAsync('DELETE FROM recipes; DELETE FROM tags;');
}

// Tables and columns come from the database itself, so one added by a later
// migration fails these tests until backup and restore carry it.
async function tableNames(): Promise<string[]> {
  const db = await getDatabase();
  const rows = await db.getAllAsync<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name <> 'schema_migrations' ORDER BY rowid"
  );
  return rows.map((row) => row.name);
}

async function readTables(tables: string[]) {
  const db = await getDatabase();
  const rows: Record<string, unknown[]> = {};
  for (const table of tables) rows[table] = await db.getAllAsync(`SELECT * FROM ${table}`);
  return rows;
}

async function clearTables(tables: string[]) {
  const db = await getDatabase();
  for (const table of [...tables].reverse()) await db.execAsync(`DELETE FROM ${table}`);
}

/** Columns that accept only certain values. None of these is the default. */
const ALLOWED_VALUES: Record<string, string> = {
  source_type: 'url',
  amount_mode: 'to_taste',
  status: 'ignored',
  action_type: 'cook_log_adjustment',
};

/** Puts one row in each table, with a value in every column that differs from its default. */
async function fillEveryTable(): Promise<string[]> {
  const db = await getDatabase();
  const tables = await tableNames();
  await clearTables(tables);
  for (const table of tables) {
    const columns = await db.getAllAsync<{ name: string; type: string; dflt_value: string | null }>(
      `PRAGMA table_info(${table})`
    );
    const links = await db.getAllAsync<{ from: string; table: string; to: string }>(
      `PRAGMA foreign_key_list(${table})`
    );
    const values = columns.map(({ name, type, dflt_value }) => {
      const link = links.find((entry) => entry.from === name);
      if (link) return `${link.table}.${link.to}`;
      if (type === 'REAL') return 2.5;
      if (type === 'INTEGER') return dflt_value === '1' ? 0 : 1;
      return ALLOWED_VALUES[name] ?? `${table}.${name}`;
    });
    await db.runAsync(
      `INSERT INTO ${table} (${columns.map((column) => column.name).join(', ')})
       VALUES (${columns.map(() => '?').join(', ')})`,
      values
    );
  }
  return tables;
}

describe('backup and restore', () => {
  beforeEach(async () => {
    files.clear();
    failWrites.clear();
    await wipe();
    files.set(HERO, new Uint8Array([1, 2, 3, 255]));
    files.set(COOKED, new Uint8Array([9, 8, 7]));
    await saveRecipe(recipe());
    await addCookLog({
      id: 'c1',
      recipeId: 'r1',
      cookedAt: '2026-02-01T00:00:00.000Z',
      photoUri: COOKED,
      notes: 'Très bon 🍮',
      createdAt: '2026-02-01T00:00:00.000Z',
    });
  });

  it('brings back recipes, cook logs and photos', async () => {
    const before = await getRecipeById('r1');
    await expect(exportBackupToFile(BACKUP)).resolves.toEqual({ skippedPhotos: 0 });

    await wipe();
    files.delete(HERO);
    files.delete(COOKED);
    const { payload, summary } = inspectBackupJson(readBackupFile(BACKUP));
    expect(summary).toMatchObject({ recipes: 1, cookLogs: 1, photos: 2 });
    await expect(restoreBackupPayload(payload)).resolves.toEqual({ restoredPhotos: 2 });

    expect(await getRecipeById('r1')).toEqual(before);
    expect([...files.get(HERO)!]).toEqual([1, 2, 3, 255]);
    expect([...files.get(COOKED)!]).toEqual([9, 8, 7]);
  });

  it('brings back every column of every table', async () => {
    const tables = await fillEveryTable();
    const before = await readTables(tables);
    await exportBackupToFile(BACKUP);
    await clearTables(tables);

    await restoreBackupPayload(inspectBackupJson(readBackupFile(BACKUP)).payload);
    expect(await readTables(tables)).toEqual(before);
  });

  it('leaves everything as it was when a row cannot be restored', async () => {
    const tables = await tableNames();
    const before = await readTables(tables);
    await exportBackupToFile(BACKUP);
    const raw = JSON.parse(readBackupFile(BACKUP));
    raw.tables.cook_logs[0].cooked_at = null;

    await expect(
      restoreBackupPayload(inspectBackupJson(JSON.stringify(raw)).payload)
    ).rejects.toThrow();
    expect(await readTables(tables)).toEqual(before);
  });

  it('restores a backup from before suggestions and versions were saved', async () => {
    await exportBackupToFile(BACKUP);
    const raw = JSON.parse(readBackupFile(BACKUP));
    delete raw.tables.recipe_adjustments;
    delete raw.tables.recipe_versions;
    delete raw.tables.queued_ai_actions;
    const before = await getRecipeById('r1');

    await wipe();
    await restoreBackupPayload(inspectBackupJson(JSON.stringify(raw)).payload);
    expect(await getRecipeById('r1')).toEqual(before);
  });

  it.each(['recipes', 'recipe_versions'])('refuses a backup whose %s are damaged', async (table) => {
    await exportBackupToFile(BACKUP);
    const raw = JSON.parse(readBackupFile(BACKUP));
    raw.tables[table] = { broken: true };
    expect(() => inspectBackupJson(JSON.stringify(raw))).toThrow();
  });

  it('counts a missing photo but not a web image', async () => {
    files.delete(COOKED);
    await saveRecipe(
      recipe({
        id: 'r2',
        mainImageUri: 'https://example.com/cook-photos/a.jpg',
        ingredients: [],
        steps: [],
      })
    );

    await expect(exportBackupToFile(BACKUP)).resolves.toEqual({ skippedPhotos: 1 });
    expect(inspectBackupJson(readBackupFile(BACKUP)).summary).toMatchObject({
      recipes: 2,
      photos: 1,
    });
  });

  it('reports photos it could not write back', async () => {
    await exportBackupToFile(BACKUP);
    failWrites.add(COOKED);
    const { payload } = inspectBackupJson(readBackupFile(BACKUP));
    await expect(restoreBackupPayload(payload)).resolves.toEqual({ restoredPhotos: 1 });
  });

  it('removes the partial file when an export fails', async () => {
    failWrites.add(BACKUP);
    await expect(exportBackupToFile(BACKUP)).rejects.toThrow();
    expect(files.has(BACKUP)).toBe(false);
  });

  it('refuses photo paths outside the photo folders', async () => {
    await exportBackupToFile(BACKUP);
    const raw = JSON.parse(readBackupFile(BACKUP));
    const data = 'AAAA';
    raw.photos = [
      { path: 'SQLite/mise.db', data },
      { path: '../shared_prefs/x.xml', data },
      { path: 'cook-photos/../SQLite/mise.db', data },
      { path: 'cook-photos/%2e%2e%2fmise.db', data },
      { path: 'cook-photos/ok.jpg', data },
    ];
    const { payload } = inspectBackupJson(JSON.stringify(raw));
    expect(payload.photos?.map((photo) => photo.path)).toEqual(['cook-photos/ok.jpg']);
  });
});

describe('readBackupFile', () => {
  // 1, 2, 3 and 4 byte characters. The prefixes shift where the 256 KB slices
  // fall, so every position inside a character gets cut at least once.
  it.each([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])('keeps characters whole with %i bytes in front', (shift) => {
    const text = 'a'.repeat(shift) + 'aé€🍮'.repeat(60_000);
    files.set(BACKUP, new Uint8Array(Buffer.from(text)));
    expect(readBackupFile(BACKUP) === text).toBe(true);
  });
});
