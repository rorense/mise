import RecipeFormScreen from '@/app/recipe/form';
import ImportScreen from '@/app/import/index';
import { saveRecipe } from '@/data/recipes';
import { setImportDraft } from '@/lib/importDraftStore';
import { files } from '@/test-utils/memoryFiles';
import { ThemeProvider } from '@/theme/ThemeContext';
import type { Ingredient, Recipe } from '@/types/recipe';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

const mockRouter = { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true };

jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => ({}),
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('react-native-draggable-flatlist', () => ({ __esModule: true, default: () => null }));
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn() }));
jest.mock('expo-clipboard', () => ({ getStringAsync: jest.fn(async () => '') }));
jest.mock('expo-file-system/legacy', () => jest.requireActual('@/test-utils/memoryFiles').legacyFileSystem);
jest.mock('@/lib/aiConfig', () => ({}));
jest.mock('@/lib/import/pipeline', () => ({}));
jest.mock('@/lib/secrets', () => ({
  getAppearance: jest.fn(async () => null),
  getSeenStepDragHint: jest.fn(async () => true),
}));
jest.mock('@/data/recipes', () => ({
  createManualRecipeDraft: jest.fn(),
  getRecipeById: jest.fn(),
  saveRecipe: jest.fn(async () => undefined),
}));

const SAVED_DRAFT = 'file:///cache/import-draft.json';

function draftWith(ingredient: Partial<Ingredient>): Omit<Recipe, 'cookLogs'> {
  return {
    id: 'r1',
    title: 'Bread',
    sourceUrl: '',
    sourceType: 'url',
    baseServings: 4,
    isFavorite: false,
    wantToCook: false,
    isArchived: false,
    ingredients: [
      {
        id: 'i1',
        quantity: 500,
        unit: 'g',
        name: 'flour',
        notes: 'sifted',
        scalable: true,
        amountMode: 'exact',
        isSectionHeading: false,
        sortOrder: 0,
        ...ingredient,
      },
    ],
    steps: [{ id: 's1', order: 0, instruction: 'Bake.', scalableQuantities: [] }],
    tags: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

let tree: ReactTestRenderer;

async function render(screen: React.ReactElement) {
  await act(async () => {
    tree = create(<ThemeProvider>{screen}</ThemeProvider>);
  });
}

/** Calls a handler on the first element with this label that has it. */
async function fire(label: string | RegExp, handler: string, ...args: unknown[]) {
  const [match] = tree.root.findAll((node) => {
    const text = node.props.accessibilityLabel ?? node.props.label;
    if (typeof node.props[handler] !== 'function' || typeof text !== 'string') return false;
    return typeof label === 'string' ? text === label : label.test(text);
  });
  if (!match) throw new Error(`Nothing labelled ${label} handles ${handler}`);
  await act(async () => {
    await match.props[handler](...args);
  });
}

const shows = (text: string) => tree.root.findAll((node) => node.props.children === text).length > 0;
const savedIngredient = () => (saveRecipe as jest.Mock).mock.calls[0][0].ingredients[0];

async function openImport(ingredient: Partial<Ingredient> = {}) {
  setImportDraft(draftWith(ingredient));
  await render(<RecipeFormScreen />);
}

beforeEach(() => {
  jest.clearAllMocks();
  files.clear();
});
afterEach(() => act(() => tree.unmount()));

describe('recipe form', () => {
  it('blocks Save instead of storing the old number when the amount is cleared', async () => {
    await openImport();
    await fire(/flour/, 'onPress');
    for (const text of ['50', '5', '']) {
      await fire('Ingredient quantity', 'onChangeText', text);
    }
    await fire(/^Save/, 'onPress');
    expect(saveRecipe).not.toHaveBeenCalled();

    await fire('Ingredient quantity', 'onChangeText', '450');
    await fire('Ingredient quantity', 'onBlur');
    await fire(/^Save/, 'onPress');
    expect(savedIngredient()).toMatchObject({ quantity: 450, unit: 'g' });
  });

  it('gives the amount back when Section heading is switched on and off', async () => {
    await openImport();
    await fire(/flour/, 'onPress');
    await fire('Section heading', 'onValueChange', true);
    await fire('Section heading', 'onValueChange', false);
    await fire(/^Save/, 'onPress');
    expect(savedIngredient()).toEqual(draftWith({}).ingredients[0]);
  });

  it('asks for an amount when an imported heading becomes an ingredient', async () => {
    await openImport({
      name: 'For the sauce',
      quantity: 0,
      unit: null,
      scalable: false,
      isSectionHeading: true,
    });
    await fire(/For the sauce/, 'onPress');
    await fire('Section heading', 'onValueChange', false);
    await fire(/^Save/, 'onPress');
    expect(saveRecipe).not.toHaveBeenCalled();
  });

  it('asks before leaving an import nobody has edited, and keeps it recoverable', async () => {
    await openImport();
    await fire('Go back', 'onPress');
    expect(mockRouter.back).not.toHaveBeenCalled();
    expect(shows('Discard this import?')).toBe(true);
    expect(files.has(SAVED_DRAFT)).toBe(true);

    await fire('Discard', 'onPress');
    expect(mockRouter.back).toHaveBeenCalled();
    expect(files.has(SAVED_DRAFT)).toBe(false);
  });

  it('forgets the recovery copy once the import is saved', async () => {
    await openImport();
    await fire(/^Save/, 'onPress');
    expect(files.has(SAVED_DRAFT)).toBe(false);
  });
});

describe('import screen', () => {
  it('offers an import left unsaved when the app was killed', async () => {
    files.set(SAVED_DRAFT, new Uint8Array(Buffer.from(JSON.stringify(draftWith({})))));
    await render(<ImportScreen />);
    expect(shows('Unsaved import found')).toBe(true);

    await fire('Open', 'onPress');
    expect(mockRouter.push).toHaveBeenCalledWith('/recipe/form');
    await act(async () => tree.unmount());
    await render(<RecipeFormScreen />);
    await fire(/^Save/, 'onPress');
    expect(savedIngredient()).toMatchObject({ quantity: 500, unit: 'g', name: 'flour' });
  });

  it('says nothing when there is no unsaved import', async () => {
    await render(<ImportScreen />);
    expect(shows('Unsaved import found')).toBe(false);
  });
});
