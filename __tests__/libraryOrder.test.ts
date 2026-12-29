import { addCookLog, listRecipeCards, saveRecipe, setRecipeTags, type LibrarySort } from '@/data/recipes';
import { ingredient } from '@/test-utils/ingredient';

let mockNextId = 0;
jest.mock('@/lib/id', () => ({ newId: () => `id-${(mockNextId += 1)}` }));
jest.mock('@/db/client', () => {
  const { createMemoryDatabase } = jest.requireActual('@/test-utils/memorySqlite');
  const { runMigrations } = jest.requireActual('@/db/migrate');
  const db = createMemoryDatabase();
  const ready = runMigrations(db).then(() => db);
  return { getDatabase: () => ready };
});

const day = (n: number) => `2026-01-0${n}T00:00:00.000Z`;

async function addRecipe(id: string, addedOnDay: number, cookedOnDays: number[], isFavorite = false) {
  jest.useFakeTimers({ now: new Date(day(addedOnDay)) });
  await saveRecipe({
    id,
    title: id,
    sourceUrl: '',
    sourceType: 'manual',
    baseServings: 4,
    isFavorite,
    wantToCook: false,
    isArchived: false,
    ingredients: [ingredient({ id: `${id}-1`, name: `${id} flour` })],
    steps: [{ id: `${id}-s`, order: 0, instruction: 'Bake 20 min.', scalableQuantities: [] }],
    tags: [],
    createdAt: day(addedOnDay),
    updatedAt: day(addedOnDay),
  });
  for (const cooked of cookedOnDays) {
    const at = day(cooked);
    await addCookLog({ id: `${id}-${cooked}`, recipeId: id, cookedAt: at, createdAt: at });
  }
  jest.useRealTimers();
}

beforeAll(async () => {
  await addRecipe('banana', 1, [5]);
  await addRecipe('Apple', 2, [3, 4]);
  await addRecipe('cherry', 3, []);
  await addRecipe('zucchini', 1, [], true);
});

const ids = async (query: string, sort: LibrarySort = 'title') =>
  (await listRecipeCards(query, { type: 'none' }, sort)).map((card) => card.id);

it.each<[LibrarySort, string[]]>([
  ['recent_added', ['zucchini', 'cherry', 'Apple', 'banana']],
  ['recent_cooked', ['zucchini', 'banana', 'Apple', 'cherry']],
  ['most_cooked', ['zucchini', 'Apple', 'banana', 'cherry']],
  ['title', ['zucchini', 'Apple', 'banana', 'cherry']],
])('sorts by %s with favourites first', async (sort, expected) => {
  expect(await ids('', sort)).toEqual(expected);
});

it('searches by ingredient, tag, cooks and time together', async () => {
  await setRecipeTags('Apple', ['Weeknight', 'weeknight ', 'Dessert']);
  await setRecipeTags('banana', ['Dessert']);
  expect(await ids('has:flour tag:dessert is:cooked mins<30')).toEqual(['Apple', 'banana']);
  expect(await ids('tag:dessert -tag:weeknight')).toEqual(['banana']);
  expect(await ids('no:apple is:uncooked')).toEqual(['zucchini', 'cherry']);
  expect(await ids('mins>30')).toEqual([]);
});
