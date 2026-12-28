import * as FileSystem from 'expo-file-system/legacy';
import type { Recipe } from '@/types/recipe';

type Draft = Omit<Recipe, 'cookLogs'>;

let draft: Draft | null = null;

/**
 * The in-memory draft hands an import to the recipe form. The disk copy outlives
 * the process: if Android kills the app before the recipe is saved, the import
 * screen offers it again. It holds the import as it arrived, not later edits.
 */
function draftFilePath(): string | null {
  const dir = FileSystem.cacheDirectory;
  return dir ? `${dir}import-draft.json` : null;
}

/** Keeps an import for later: the import screen offers it the next time it opens. */
export async function saveImportDraftForLater(value: Draft): Promise<void> {
  const path = draftFilePath();
  if (!path) return;
  try {
    await FileSystem.writeAsStringAsync(path, JSON.stringify(value));
  } catch {
    // Persistence is best-effort; the in-memory copy still works.
  }
}

export function setImportDraft(recipe: Draft): void {
  draft = recipe;
  void saveImportDraftForLater(recipe);
}

export function takeImportDraft(): Draft | null {
  const d = draft;
  draft = null;
  return d;
}

/** Call once the import is saved or deliberately discarded. */
export async function clearSavedImportDraft(): Promise<void> {
  const path = draftFilePath();
  if (!path) return;
  try {
    await FileSystem.deleteAsync(path, { idempotent: true });
  } catch {
    // Worst case the import screen offers this draft once more.
  }
}

/** Reads back an import that was neither saved nor discarded. */
export async function loadSavedImportDraft(): Promise<Draft | null> {
  const path = draftFilePath();
  if (!path) return null;
  try {
    const info = await FileSystem.getInfoAsync(path);
    if (!info.exists) return null;
    const parsed = JSON.parse(
      await FileSystem.readAsStringAsync(path)
    ) as Draft;
    if (!parsed || typeof parsed.id !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}
