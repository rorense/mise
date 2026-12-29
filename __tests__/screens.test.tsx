import CookLogScreen from '@/app/cook-log/[id]';
import VersionsScreen from '@/app/recipe/versions/[id]';
import { deleteCookLog, listRecipeCards, restoreRecipeVersion, type RecipeListItem } from '@/data/recipes';
import { ThemeProvider } from '@/theme/ThemeContext';
import React from 'react';
import type { ReactTestInstance } from 'react-test-renderer';
import { act, create } from 'react-test-renderer';
// Not `@/app`: the alias drops `/index`, and Jest would then load app.json.
import LibraryScreen from '../app/index';

const mockRouter = {
  push: jest.fn(),
  back: jest.fn(),
  replace: jest.fn(),
  canGoBack: jest.fn(() => true),
};

jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => ({ id: 'recipe-1' }),
  // Run the effect body once, like a real focus would.
  useFocusEffect: (cb: () => void | (() => void)) => {
    const React_ = jest.requireActual('react');
    React_.useEffect(() => cb(), []);
  },
}));

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 24, bottom: 16, left: 0, right: 0 }),
}));

jest.mock('@/lib/secrets', () => ({
  getAppearance: jest.fn(async () => null),
  setAppearance: jest.fn(async () => undefined),
}));

jest.mock('@/lib/ai/offlineQueue', () => ({
  drainOfflineAiQueue: jest.fn(async () => undefined),
}));

const RECIPE_CARD: RecipeListItem = {
  id: 'recipe-1',
  title: 'Roast Chicken',
  cuisine: 'French',
  cookCount: 3,
  isFavorite: true,
  wantToCook: false,
};

jest.mock('@/data/recipes', () => ({
  getAllTags: jest.fn(async () => ['weeknight', 'roast']),
  getAllCuisines: jest.fn(async () => ['French', 'Thai']),
  listRecipeCards: jest.fn(async () => [RECIPE_CARD]),
  listRecipeVersions: jest.fn(async () => [
    {
      id: 'v1',
      recipeId: 'recipe-1',
      label: 'Before AI tweak',
      createdAt: '2026-01-02T10:00:00.000Z',
    },
  ]),
  restoreRecipeVersion: jest.fn(async () => true),
  getCookLogById: jest.fn(async () => ({
    log: {
      id: 'log-1',
      recipeId: 'recipe-1',
      cookedAt: '2026-01-02T10:00:00.000Z',
      notes: 'Needs more salt',
      createdAt: '2026-01-02T10:00:00.000Z',
    },
    recipeTitle: 'Roast Chicken',
  })),
  deleteCookLog: jest.fn(async () => undefined),
}));

async function renderScreen(ui: React.ReactElement) {
  let renderer!: ReturnType<typeof create>;
  await act(async () => {
    renderer = create(<ThemeProvider>{ui}</ThemeProvider>);
  });
  return renderer;
}

/**
 * Collects the rendered text. Walks the tree rather than stringifying it —
 * a rendered `Modal` carries a circular context reference that JSON chokes on.
 */
function textIn(tree: ReturnType<typeof create>): string {
  const parts: string[] = [];
  const walk = (node: unknown): void => {
    if (node == null) return;
    if (typeof node === 'string') {
      parts.push(node);
      return;
    }
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    const children = (node as { children?: unknown[] }).children;
    if (Array.isArray(children)) children.forEach(walk);
  };
  walk(tree.toJSON());
  return parts.join(' ');
}

function pressableLabelled(root: ReactTestInstance, label: string): ReactTestInstance {
  const matches = root.findAll(
    (n) => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function'
  );
  expect(matches.length).toBeGreaterThan(0);
  return matches[matches.length - 1];
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('library screen', () => {
  it('renders the header, filters and a recipe card', async () => {
    const tree = await renderScreen(<LibraryScreen />);
    const body = textIn(tree);

    expect(body).toContain('Mise en');
    expect(body).toContain('Roast Chicken');
    expect(body).toContain('Favourites');
    expect(body).toContain('Cooked 3×');
  });

  it('reads each card as one phrase and opens it', async () => {
    const tree = await renderScreen(<LibraryScreen />);
    const card = pressableLabelled(
      tree.root,
      'Roast Chicken, French, cooked 3 times, favourite'
    );

    expect(card.props.accessibilityHint).toBe('Opens the recipe');
    act(() => card.props.onPress());
    expect(mockRouter.push).toHaveBeenCalledWith('/recipe/recipe-1');
  });

  it('reaches settings and the add-recipe flow from the header', async () => {
    const tree = await renderScreen(<LibraryScreen />);

    act(() => pressableLabelled(tree.root, 'Settings').props.onPress());
    expect(mockRouter.push).toHaveBeenCalledWith('/settings');

    act(() => pressableLabelled(tree.root, 'Add recipe').props.onPress());
    expect(mockRouter.push).toHaveBeenCalledWith('/import');
  });

  it('switches to list view and offers the way back', async () => {
    const tree = await renderScreen(<LibraryScreen />);

    act(() => pressableLabelled(tree.root, 'Switch to list view').props.onPress());
    pressableLabelled(tree.root, 'Switch to grid view');
  });
});

describe('empty library', () => {
  it('says there are no recipes only once the first query has returned', async () => {
    let finishQuery!: (rows: never[]) => void;
    jest.mocked(listRecipeCards).mockReturnValueOnce(
      new Promise((resolve) => {
        finishQuery = resolve;
      })
    );
    const tree = await renderScreen(<LibraryScreen />);
    expect(textIn(tree)).toContain('Mise en');
    expect(textIn(tree)).not.toContain('No recipes yet');

    await act(async () => finishQuery([]));
    expect(textIn(tree)).toContain('No recipes yet');

    act(() => pressableLabelled(tree.root, 'Add your first recipe').props.onPress());
    expect(mockRouter.push).toHaveBeenCalledWith('/import');
  });
});

describe('cook entry screen', () => {
  it('deletes only after confirming, then goes back one screen', async () => {
    const tree = await renderScreen(<CookLogScreen />);

    act(() => pressableLabelled(tree.root, 'Delete this cook log entry').props.onPress());
    expect(deleteCookLog).not.toHaveBeenCalled();
    expect(mockRouter.back).not.toHaveBeenCalled();

    await act(async () => {
      await pressableLabelled(tree.root, 'Delete').props.onPress();
    });
    expect(deleteCookLog).toHaveBeenCalledWith('log-1');
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
  });
});

describe('recipe versions screen', () => {
  it('lists saved versions', async () => {
    const tree = await renderScreen(<VersionsScreen />);
    const body = textIn(tree);

    expect(body).toContain('Recipe versions');
    expect(body).toContain('Before AI tweak');
  });

  it('restores a version and goes back to the recipe', async () => {
    const tree = await renderScreen(<VersionsScreen />);

    await act(async () => {
      await pressableLabelled(
        tree.root,
        'Restore version: Before AI tweak'
      ).props.onPress();
    });

    expect(restoreRecipeVersion).toHaveBeenCalledWith('v1');
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });
});
