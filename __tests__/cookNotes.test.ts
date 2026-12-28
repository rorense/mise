import {
  addCookLog,
  applyRecipeAdjustment,
  createRecipeAdjustment,
  deleteCookLog,
  enqueueCookLogAdjustmentTask,
  getRecipeById,
  listPendingRecipeAdjustments,
  listQueuedAiActions,
  saveRecipe,
} from '@/data/recipes';
import { suggestRecipeAdjustmentsFromCookNote } from '@/lib/ai/cookLogAdjustments';
import { drainOfflineAiQueue } from '@/lib/ai/offlineQueue';
import { getAiCredentials } from '@/lib/aiConfig';
import { llmCompletion } from '@/lib/llm';
import type { Ingredient, Recipe } from '@/types/recipe';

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
jest.mock('@react-native-community/netinfo', () => ({
  fetch: jest.fn(async () => ({ isConnected: true })),
}));
jest.mock('@/lib/aiConfig', () => ({ getAiCredentials: jest.fn() }));
jest.mock('@/lib/llm', () => ({
  ...jest.requireActual('@/lib/llm'),
  llmCompletion: jest.fn(),
}));

const complete = llmCompletion as jest.MockedFunction<typeof llmCompletion>;
const credentials = getAiCredentials as jest.MockedFunction<typeof getAiCredentials>;

function ingredient(overrides: Partial<Ingredient>): Ingredient {
  return {
    id: 'flour',
    name: 'flour',
    quantity: 200,
    unit: 'g',
    scalable: true,
    amountMode: 'exact',
    sortOrder: 0,
    ...overrides,
  };
}

const RECIPE: Omit<Recipe, 'cookLogs'> = {
  id: 'r1',
  title: 'Bread',
  sourceUrl: '',
  sourceType: 'manual',
  baseServings: 4,
  isFavorite: false,
  wantToCook: true,
  isArchived: false,
  ingredients: [
    ingredient({}),
    ingredient({
      id: 'salt',
      name: 'salt',
      quantity: 0,
      unit: null,
      scalable: false,
      amountMode: 'to_taste',
      sortOrder: 1,
    }),
  ],
  steps: [{ id: 's1', order: 0, instruction: 'Bake for 20 min.', scalableQuantities: [] }],
  tags: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};
const NOTE = 'Needs 250 g flour and half a tsp of salt';

const suggestion = (overrides: Record<string, unknown>) => ({
  type: 'ingredient_quantity',
  ingredientId: 'flour',
  nextQuantity: 250,
  confidence: 0.9,
  reason: 'The note asks for more flour',
  noteEvidence: '250 g flour',
  ...overrides,
});
const SALT = {
  type: 'ingredient_amount_mode',
  ingredientId: 'salt',
  nextAmountMode: 'exact',
  nextScalable: true,
  nextQuantity: 0.5,
  nextUnit: 'tsp',
  noteEvidence: 'half a tsp of salt',
};
const reply = (...rows: Record<string, unknown>[]) =>
  JSON.stringify({ suggestions: rows.map(suggestion) });

const logCook = async (id: string) => {
  const at = new Date().toISOString();
  await addCookLog({ id, recipeId: 'r1', cookedAt: at, createdAt: at, notes: NOTE });
  await enqueueCookLogAdjustmentTask({ recipeId: 'r1', cookLogId: id, note: NOTE });
};

let now = Date.parse('2027-01-01T00:00:00.000Z');
const minutes = (count: number) => count * 60_000;
const pass = (ms: number) => {
  now += ms;
  jest.setSystemTime(now);
};

beforeEach(async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  // Past any retry delay a previous test left behind.
  pass(minutes(60));
  complete.mockReset();
  credentials.mockResolvedValue({ ok: true, provider: 'openai', apiKey: 'test' });
  const { getDatabase } = jest.requireMock('@/db/client');
  const db = await getDatabase();
  for (const table of ['recipe_adjustments', 'queued_ai_actions', 'cook_logs']) {
    await db.execAsync(`DELETE FROM ${table}`);
  }
  await saveRecipe(RECIPE);
});
afterEach(() => jest.useRealTimers());

describe('the cook-note queue', () => {
  it('turns a queued note into suggestions', async () => {
    await logCook('log-1');
    complete.mockResolvedValue(reply({}));
    await drainOfflineAiQueue();

    expect(await listQueuedAiActions()).toEqual([]);
    expect(await listPendingRecipeAdjustments('r1')).toMatchObject([
      { cookLogId: 'log-1', suggestions: [{ ingredientId: 'flour', nextQuantity: 250 }] },
    ]);
  });

  it('waits for a key without using up attempts', async () => {
    await logCook('log-1');
    credentials.mockResolvedValue({ ok: false, reason: 'missing-key', provider: 'openai' });
    for (let visit = 0; visit < 25; visit += 1) await drainOfflineAiQueue();

    expect(await listQueuedAiActions()).toMatchObject([{ attempts: 0 }]);
    expect(complete).not.toHaveBeenCalled();
  });

  it('sends one request when two drains start together', async () => {
    await logCook('log-1');
    complete.mockResolvedValue(reply());
    await Promise.all([drainOfflineAiQueue(), drainOfflineAiQueue()]);
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('picks up a cook logged while it is already running', async () => {
    await logCook('log-1');
    complete.mockImplementationOnce(async () => {
      await logCook('log-2');
      return reply();
    });
    complete.mockResolvedValue(reply());
    await drainOfflineAiQueue();

    expect(complete).toHaveBeenCalledTimes(2);
    expect(await listQueuedAiActions()).toEqual([]);
  });

  it.each(['Sorry, I cannot do that.', '{"changes":[]}'])(
    'keeps the note when the reply is unreadable: %s',
    async (text) => {
      await logCook('log-1');
      complete.mockResolvedValue(text);
      await drainOfflineAiQueue();
      expect(await listQueuedAiActions()).toMatchObject([{ attempts: 1 }]);
    }
  );

  it('waits before a retry, but still sends a new note straight away', async () => {
    await logCook('log-1');
    complete.mockRejectedValueOnce(new Error('Timed out'));
    await drainOfflineAiQueue();
    await drainOfflineAiQueue();
    expect(complete).toHaveBeenCalledTimes(1);

    await logCook('log-2');
    complete.mockResolvedValue(reply());
    await drainOfflineAiQueue();
    expect(complete).toHaveBeenCalledTimes(2);
    expect(await listQueuedAiActions()).toMatchObject([{ attempts: 1, last_error: 'Timed out' }]);

    pass(minutes(16));
    await drainOfflineAiQueue();
    expect(await listQueuedAiActions()).toEqual([]);
  });

  it('outlasts a bad day and gives up after a week', async () => {
    await logCook('log-1');
    complete.mockRejectedValue(new Error('OpenAI error 503'));
    for (let visit = 0; visit < 10; visit += 1) {
      await drainOfflineAiQueue();
      pass(minutes(60));
    }
    expect(await listQueuedAiActions()).toMatchObject([{ attempts: 10 }]);

    pass(minutes(60 * 24 * 7));
    await drainOfflineAiQueue();
    expect(await listQueuedAiActions()).toEqual([]);
  });

  it('stops after twenty attempts however recent the note is', async () => {
    await logCook('log-1');
    complete.mockRejectedValue(new Error('Claude declined this request.'));
    for (let visit = 0; visit < 30; visit += 1) {
      await drainOfflineAiQueue();
      pass(minutes(16));
    }
    expect(complete).toHaveBeenCalledTimes(20);
    expect(await listQueuedAiActions()).toEqual([]);
  });

  it('drops the note of a deleted cook without sending it', async () => {
    await logCook('log-1');
    await deleteCookLog('log-1');
    await drainOfflineAiQueue();
    expect(complete).not.toHaveBeenCalled();
    expect(await listQueuedAiActions()).toEqual([]);
  });
});

describe('reading suggestions', () => {
  const suggest = async (...rows: Record<string, unknown>[]) => {
    complete.mockResolvedValue(`\`\`\`\n${reply(...rows)}\n\`\`\``);
    return suggestRecipeAdjustmentsFromCookNote({
      recipe: { ...RECIPE, cookLogs: [] },
      note: NOTE,
      provider: 'openai',
      apiKey: 'test',
    });
  };

  it('accepts a changed amount, also when it is sent as text', async () => {
    expect(await suggest({ nextQuantity: '250' })).toMatchObject([{ nextQuantity: 250 }]);
  });

  it.each([null, 0, '', 0.001, -5, 200, undefined])('refuses the amount %j', async (nextQuantity) => {
    expect(await suggest({ nextQuantity })).toEqual([]);
  });

  it.each([{ ingredientId: 'sugar' }, { confidence: 0.5 }, { noteEvidence: 'no yeast' }])(
    'refuses %j',
    async (row) => {
      expect(await suggest(row)).toEqual([]);
    }
  );

  it('gives a to-taste ingredient an amount and a unit', async () => {
    expect(await suggest(SALT)).toMatchObject([
      { nextAmountMode: 'exact', nextQuantity: 0.5, nextUnit: 'tsp', nextScalable: true },
    ]);
    expect(await suggest({ ...SALT, nextUnit: null })).toMatchObject([{ nextUnit: null }]);
  });

  it.each([
    { nextQuantity: undefined },
    { nextQuantity: 0 },
    { nextUnit: undefined },
    { nextUnit: 'handful' },
    { nextScalable: undefined },
    { nextAmountMode: undefined },
  ])('refuses an exact amount with %j', async (row) => {
    expect(await suggest({ ...SALT, ...row })).toEqual([]);
  });

  it('accepts a change that is only about scaling', async () => {
    const row = { ...SALT, ingredientId: 'flour', nextQuantity: undefined, nextUnit: undefined };
    expect(await suggest({ ...row, nextScalable: false })).toMatchObject([{ nextScalable: false }]);
    expect(await suggest({ ...row, nextScalable: true })).toEqual([]);
  });
});

describe('applying suggestions', () => {
  const apply = async (row: Record<string, unknown>) => {
    await addCookLog({
      id: 'log-1',
      recipeId: 'r1',
      cookedAt: RECIPE.createdAt,
      createdAt: RECIPE.createdAt,
    });
    const adjustment = await createRecipeAdjustment({
      recipeId: 'r1',
      cookLogId: 'log-1',
      suggestions: [{ id: 'x', ...suggestion(row) } as never],
    });
    await applyRecipeAdjustment({
      adjustmentId: adjustment?.id ?? '',
      selectedSuggestionIds: ['x'],
    });
    return (await getRecipeById('r1'))?.ingredients.find((i) => i.id === 'salt');
  };

  it('stores the amount and unit of a former to-taste ingredient', async () => {
    expect(await apply(SALT)).toMatchObject({
      quantity: 0.5,
      unit: 'tsp',
      amountMode: 'exact',
      scalable: true,
    });
  });

  it('ignores an older suggestion that would store "0 salt"', async () => {
    expect(await apply({ ...SALT, nextQuantity: undefined })).toMatchObject({
      amountMode: 'to_taste',
    });
  });
});

it('clears "want to cook" when a cook is logged', async () => {
  await logCook('log-1');
  expect(await getRecipeById('r1')).toMatchObject({ wantToCook: false, cookLogs: [{ id: 'log-1' }] });
});
