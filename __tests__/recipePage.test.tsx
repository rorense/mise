import RecipeScreen from '@/app/recipe/[id]';
import ReviewScreen from '@/app/recipe/adjustments/[id]';
import * as data from '@/data/recipes';
import { drainOfflineAiQueue } from '@/lib/ai/offlineQueue';
import { ingredient } from '@/test-utils/ingredient';
import { ThemeProvider } from '@/theme/ThemeContext';
import type { RecipeAdjustment } from '@/types/recipe';
import React from 'react';
import { ScrollView } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

const mockRouter = {
  push: jest.fn(),
  back: jest.fn(),
  replace: jest.fn(),
  canGoBack: jest.fn(() => true),
};
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => ({ id: 'r1' }),
  useFocusEffect: (effect: () => void | (() => void)) =>
    jest.requireActual('react').useEffect(() => effect(), [effect]),
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn() }));
jest.mock('expo-image-picker', () => ({}));
jest.mock('@/components/RecipeChatSheet', () => ({ RecipeChatSheet: () => null }));
jest.mock('@/lib/id', () => ({ newId: () => 'log-new' }));
jest.mock('@/lib/media', () => ({}));
jest.mock('@/lib/ui/stepTimer', () => ({ useStepTimer: () => ({ timer: null }) }));
jest.mock('@/lib/ai/offlineQueue', () => ({ drainOfflineAiQueue: jest.fn(async () => undefined) }));
jest.mock('@/lib/aiConfig', () => ({}));
jest.mock('@/lib/secrets', () => ({
  getAppearance: jest.fn(async () => null),
  getAiEnabled: jest.fn(async () => true),
}));
jest.mock('@/data/recipes', () => ({
  addCookLog: jest.fn(async () => undefined),
  enqueueCookLogAdjustmentTask: jest.fn(async () => undefined),
  getRecipeAdjustmentById: jest.fn(),
  getRecipeById: jest.fn(),
  ignoreRecipeAdjustment: jest.fn(async () => undefined),
  listPendingRecipeAdjustments: jest.fn(async () => []),
  setRecipeServingsOverride: jest.fn(async () => undefined),
}));
const mocked = jest.mocked(data);

const RECIPE = {
  id: 'r1',
  title: 'Bread',
  sourceUrl: '',
  sourceType: 'manual' as const,
  baseServings: 4,
  isFavorite: false,
  wantToCook: false,
  isArchived: false,
  ingredients: [
    {
      id: 'salt',
      name: 'salt',
      quantity: 0,
      unit: null,
      scalable: false,
      amountMode: 'to_taste' as const,
      sortOrder: 0,
    },
  ],
  steps: [],
  tags: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  cookLogs: [
    {
      id: 'log-new',
      recipeId: 'r1',
      cookedAt: '2026-01-01T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ],
};
const adjustment = (extra: object): RecipeAdjustment => ({
  id: 'a1',
  recipeId: 'r1',
  cookLogId: 'log-new',
  status: 'pending',
  createdAt: RECIPE.createdAt,
  suggestions: [
    {
      id: 'x',
      type: 'ingredient_amount_mode',
      ingredientId: 'salt',
      nextAmountMode: 'exact',
      nextScalable: true,
      confidence: 0.9,
      reason: 'Too bland',
      noteEvidence: 'half a tsp',
      ...extra,
    },
  ],
});

let tree: ReactTestRenderer;
const render = (ui: React.ReactElement) =>
  act(async () => {
    tree = create(<ThemeProvider>{ui}</ThemeProvider>);
  });
const shows = (text: string) =>
  tree.root.findAll((node) => [node.props.children].flat().join('') === text).length > 0;
const press = (label: string, handler = 'onPress', ...args: unknown[]) =>
  act(async () => {
    const target = tree.root.findAll(
      (node) =>
        (node.props.accessibilityLabel ?? node.props.label) === label &&
        typeof node.props[handler] === 'function'
    )[0];
    await target.props[handler](...args);
  });
const logCook = async (note: string) => {
  await press('Journal');
  await press('Notes for this cook', 'onChangeText', note);
  await press('Log this cook');
  await press('No photo');
};
const noteField = () =>
  tree.root.findAll((node) => node.props.accessibilityLabel === 'Notes for this cook')[0].props.value;

beforeEach(() => {
  jest.clearAllMocks();
  mocked.getRecipeById.mockResolvedValue(RECIPE);
  mocked.listPendingRecipeAdjustments.mockResolvedValue([]);
});
afterEach(async () => {
  await act(async () => tree.unmount());
});

describe('logging a cook', () => {
  it('saves at once and offers suggestions on the entry when they arrive', async () => {
    let finish!: () => void;
    (drainOfflineAiQueue as jest.Mock).mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      })
    );
    await render(<RecipeScreen />);
    const page = tree.root.findAllByType(ScrollView)[0].instance;
    await logCook('needs half a tsp of salt');

    expect(mocked.enqueueCookLogAdjustmentTask).toHaveBeenCalledWith({
      recipeId: 'r1',
      cookLogId: 'log-new',
      note: 'needs half a tsp of salt',
    });
    expect(noteField()).toBe('');
    expect(shows('Review 1 suggested change')).toBe(false);

    mocked.listPendingRecipeAdjustments.mockResolvedValue([adjustment({ nextQuantity: 0.5 })]);
    await act(async () => finish());
    await press('Review 1 suggested change');
    expect(mockRouter.push).toHaveBeenCalledWith('/recipe/adjustments/a1');
    // The page was never swapped for a spinner, so it kept its place.
    expect(tree.root.findAllByType(ScrollView)[0].instance === page).toBe(true);
  });

  it('never asks to log again once the cook is saved', async () => {
    mocked.enqueueCookLogAdjustmentTask.mockRejectedValueOnce(new Error('disk full'));
    await render(<RecipeScreen />);
    await logCook('too salty');
    expect(shows('Could not log cook')).toBe(false);
    expect(noteField()).toBe('');
  });

  it('keeps the note when saving fails', async () => {
    mocked.addCookLog.mockRejectedValueOnce(new Error('disk full'));
    await render(<RecipeScreen />);
    await logCook('too salty');
    expect(shows('Could not log cook')).toBe(true);
    expect(noteField()).toBe('too salty');
    expect(mocked.enqueueCookLogAdjustmentTask).not.toHaveBeenCalled();
  });
});

describe('servings', () => {
  it('goes past twelve', async () => {
    mocked.getRecipeById.mockResolvedValue({ ...RECIPE, lastServings: 12 });
    await render(<RecipeScreen />);
    await press('More servings');
    expect(mocked.setRecipeServingsOverride).toHaveBeenCalledWith('r1', 13);
  });

  it('scales the amounts on the page', async () => {
    mocked.getRecipeById.mockResolvedValue({
      ...RECIPE,
      ingredients: [
        ingredient({ id: 'flour', name: 'flour', quantity: 500, unit: 'g', scalable: true }),
        ingredient({ id: 'yeast', name: 'yeast', quantity: 7, unit: 'g' }),
      ],
    });
    await render(<RecipeScreen />);
    expect(shows('500 g')).toBe(true);
    await press('More servings');
    expect(shows('625 g')).toBe(true);
    expect(shows('7 g')).toBe(true);
  });

  it('opens a recipe for 2.5 at 2.5', async () => {
    mocked.getRecipeById.mockResolvedValue({ ...RECIPE, baseServings: 2.5 });
    await render(<RecipeScreen />);
    expect(
      tree.root.findAll((node) => node.props.accessibilityLabel === 'Servings 2.5').length
    ).toBeGreaterThan(0);
  });
});

describe('reviewing suggestions', () => {
  it('shows the amount a to-taste ingredient would get', async () => {
    mocked.getRecipeAdjustmentById.mockResolvedValue(
      adjustment({ nextQuantity: 0.5, nextUnit: 'tsp' })
    );
    await render(<ReviewScreen />);
    expect(shows('to taste')).toBe(true);
    expect(shows('1/2 tsp')).toBe(true);
    expect(mocked.ignoreRecipeAdjustment).not.toHaveBeenCalled();
  });

  it('clears suggestions that no longer change anything', async () => {
    mocked.getRecipeAdjustmentById.mockResolvedValue(adjustment({}));
    await render(<ReviewScreen />);
    expect(shows('No suggestions')).toBe(true);
    expect(mocked.ignoreRecipeAdjustment).toHaveBeenCalledWith('a1');
  });
});
