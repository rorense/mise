import SettingsScreen from '@/app/settings';
import * as backup from '@/data/backup';
import { ThemeProvider } from '@/theme/ThemeContext';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

jest.mock('expo-router', () => ({
  useRouter: () => ({ back: jest.fn(), canGoBack: () => true }),
  useFocusEffect: (effect: () => void | (() => void)) =>
    jest.requireActual('react').useEffect(() => effect(), [effect]),
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-document-picker', () => ({
  getDocumentAsync: jest.fn(async () => ({
    canceled: false,
    assets: [{ uri: 'file:///cache/backup.json' }],
  })),
}));
jest.mock('expo-file-system/legacy', () => ({ cacheDirectory: 'file:///cache/' }));
jest.mock('expo-sharing', () => ({ shareAsync: jest.fn(async () => undefined) }));
jest.mock('@/data/recipes', () => ({ cleanupUnusedMediaFiles: jest.fn() }));
jest.mock('@/lib/media', () => ({
  estimateAppStorageBytes: jest.fn(async () => 0),
  formatBytes: () => '0 B',
}));
jest.mock('@/lib/secrets', () => ({
  getAppearance: jest.fn(async () => null),
  getAiProvider: jest.fn(async () => 'openai'),
  getAiEnabled: jest.fn(async () => true),
  getAiApiKey: jest.fn(async () => null),
}));
jest.mock('@/data/backup', () => ({
  readBackupFile: jest.fn(() => '{}'),
  inspectBackupJson: jest.fn(),
  getStoredRecipeCount: jest.fn(async () => 7),
  restoreBackupPayload: jest.fn(),
}));
const mocked = jest.mocked(backup);

const payload = { version: 1 } as backup.BackupPayload;

let tree: ReactTestRenderer;
const press = (label: string) =>
  act(async () => {
    const [target] = tree.root.findAll(
      (node) =>
        (node.props.accessibilityLabel ?? node.props.label) === label &&
        typeof node.props.onPress === 'function'
    );
    if (!target) throw new Error(`Nothing to press labelled ${label}`);
    await target.props.onPress();
  });
const shows = (text: string) =>
  tree.root.findAll((node) => [node.props.children].flat().join('').includes(text)).length > 0;

beforeEach(async () => {
  jest.clearAllMocks();
  mocked.inspectBackupJson.mockReturnValue({
    payload,
    summary: { exportedAt: '2026-01-01T00:00:00.000Z', recipes: 3, cookLogs: 1, photos: 2 },
  });
  mocked.restoreBackupPayload.mockResolvedValue({ restoredPhotos: 2 });
  await act(async () => {
    tree = create(
      <ThemeProvider>
        <SettingsScreen />
      </ThemeProvider>
    );
  });
});
afterEach(() => act(() => tree.unmount()));

describe('restoring a backup', () => {
  it('says what will be replaced and changes nothing when cancelled', async () => {
    await press('Choose a backup file to restore');
    expect(shows('This deletes 7 recipes on this device')).toBe(true);
    expect(shows('replaces them with 3 recipes and 2 photos')).toBe(true);

    await press('Keep my recipes');
    expect(shows('Replace all recipes?')).toBe(false);
    expect(mocked.restoreBackupPayload).not.toHaveBeenCalled();
  });

  it('restores once after confirming', async () => {
    await press('Choose a backup file to restore');
    await press('Replace everything');
    expect(mocked.restoreBackupPayload).toHaveBeenCalledTimes(1);
    expect(mocked.restoreBackupPayload).toHaveBeenCalledWith(payload);
    expect(shows('Restored 3 recipes, 1 cook log and 2 photos.')).toBe(true);
  });

  it('says the recipes are unchanged when the restore fails', async () => {
    mocked.restoreBackupPayload.mockRejectedValueOnce(new Error('bad row'));
    await press('Choose a backup file to restore');
    await press('Replace everything');
    expect(shows('Restore failed')).toBe(true);
  });

  it('refuses a file that is not a backup', async () => {
    mocked.inspectBackupJson.mockImplementationOnce(() => {
      throw new Error('Invalid backup file');
    });
    await press('Choose a backup file to restore');
    expect(shows('Could not read backup')).toBe(true);
    expect(shows('Replace all recipes?')).toBe(false);
  });
});
