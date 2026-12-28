import { getRecipeById, listRecipeVersions, restoreRecipeVersion, saveRecipe } from '@/data/recipes';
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

function recipe(title: string, mainImageUri: string): Omit<Recipe, 'cookLogs'> {
  return {
    id: 'r1',
    title,
    sourceUrl: '',
    sourceType: 'manual',
    mainImageUri,
    baseServings: 4,
    isFavorite: false,
    wantToCook: false,
    isArchived: false,
    ingredients: [],
    steps: [],
    tags: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

it('restores the recipe text but keeps the current photo', async () => {
  await saveRecipe(recipe('Old title', 'file:///documents/recipe-photos/a.jpg'));
  await saveRecipe(recipe('New title', 'file:///documents/recipe-photos/b.jpg'));
  const [version] = await listRecipeVersions('r1');

  await expect(restoreRecipeVersion(version.id)).resolves.toBe(true);

  expect(await getRecipeById('r1')).toMatchObject({
    title: 'Old title',
    mainImageUri: 'file:///documents/recipe-photos/b.jpg',
  });
});
