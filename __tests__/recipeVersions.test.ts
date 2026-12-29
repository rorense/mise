import { getRecipeById, listRecipeVersions, restoreRecipeVersion, saveRecipe } from '@/data/recipes';
import { ingredient } from '@/test-utils/ingredient';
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

it('loads a saved recipe as it was, and an edit replaces what was there', async () => {
  const saved: Omit<Recipe, 'cookLogs'> = {
    ...recipe('Curry', 'file:///documents/recipe-photos/c.jpg'),
    id: 'r2',
    sourceUrl: 'https://example.com/curry',
    sourceType: 'url',
    baseServings: 2.5,
    isFavorite: true,
    wantToCook: true,
    isArchived: true,
    cuisine: 'Thai',
    ingredients: [
      ingredient({ id: 'h', name: 'For the paste', isSectionHeading: true }),
      ingredient({
        id: 'chilli',
        name: 'chilli',
        notes: 'sliced',
        quantity: 0.5,
        unit: 'tsp',
        scalable: true,
        isSectionHeading: false,
        sortOrder: 1,
      }),
      ingredient({
        id: 'salt',
        name: 'salt',
        amountMode: 'to_taste',
        isSectionHeading: false,
        sortOrder: 2,
      }),
    ],
    steps: [
      {
        id: 'mix',
        order: 0,
        instruction: 'Mix {{qty_1}} chilli.',
        scalableQuantities: [{ placeholder: '{{qty_1}}', baseQuantity: 0.5, unit: 'tsp' }],
      },
      { id: 'fry', order: 1, instruction: 'Fry.', scalableQuantities: [] },
    ],
    tags: ['spicy', 'weeknight'],
  };
  await saveRecipe(saved);
  expect(await getRecipeById('r2')).toEqual({
    ...saved,
    cookLogs: [],
    updatedAt: expect.any(String),
  });

  const edited = {
    ...saved,
    title: 'Red curry',
    cuisine: undefined,
    ingredients: [saved.ingredients[2]],
    steps: [saved.steps[1]],
    tags: ['weeknight'],
  };
  await saveRecipe(edited);
  expect(await getRecipeById('r2')).toEqual({
    ...edited,
    cookLogs: [],
    updatedAt: expect.any(String),
  });
});
