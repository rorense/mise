import { File } from 'expo-file-system';
import * as FileSystem from 'expo-file-system/legacy';
import { getDatabase } from '@/db/client';
import { isRecord } from '@/lib/guards';
import { MEDIA_DIRS } from '@/lib/media';
import {
  getAppearance,
  setAppearance,
} from '@/lib/secrets';

/**
 * A photo travelling inside a backup. `path` is relative to the app's document
 * directory (`cook-photos/abc.jpg`) because the absolute prefix differs per
 * install — that prefix is exactly why a JSON-only backup could not move photos
 * between devices.
 */
export type BackupPhoto = {
  path: string;
  data: string;
};

export type BackupPayload = {
  version: 1;
  exportedAt: string;
  settings: {
    appearance: 'system' | 'light' | 'dark' | null;
    unitsDisplay: 'compact';
  };
  photos?: BackupPhoto[];
  tables: {
    recipes: BackupRow[];
    ingredients: BackupRow[];
    steps: BackupRow[];
    tags: BackupRow[];
    recipe_tags: BackupRow[];
    cook_logs: BackupRow[];
    recipe_adjustments: BackupRow[];
    recipe_versions: BackupRow[];
    queued_ai_actions: BackupRow[];
  };
};

type BackupRow = Record<string, string | number | null>;

/**
 * Every table restore clears. `recipe_adjustments` must stay in this list: if it
 * is omitted, restore deletes the recipes but leaves the adjustment rows that
 * point at them, and SQLite does not re-validate foreign keys on existing rows.
 */
const TABLES = [
  'recipes',
  'ingredients',
  'steps',
  'tags',
  'recipe_tags',
  'cook_logs',
  'recipe_adjustments',
  'recipe_versions',
  'queued_ai_actions',
] as const;

export type BackupSummary = {
  exportedAt: string;
  recipes: number;
  cookLogs: number;
  photos: number;
};

/** `file:///…/Documents/cook-photos/x.jpg` → `cook-photos/x.jpg`. */
function toRelativeMediaPath(uri: string): string | null {
  for (const dir of MEDIA_DIRS) {
    const marker = `/${dir}/`;
    const at = uri.lastIndexOf(marker);
    if (at >= 0) {
      const name = uri.slice(at + marker.length);
      if (name && !name.includes('/')) return `${dir}/${name}`;
    }
  }
  return null;
}

/**
 * Restore writes to this path inside the document folder, which also holds the
 * live database, so anything outside the photo folders is refused.
 */
function isMediaPath(path: string): boolean {
  return toRelativeMediaPath(`/${path}`) === path && !path.includes('%');
}

async function readPhoto(uri: string): Promise<BackupPhoto | null> {
  const path = toRelativeMediaPath(uri);
  if (!path) return null;
  try {
    const data = await FileSystem.readAsStringAsync(uri, {
      encoding: FileSystem.EncodingType.Base64,
    });
    return { path, data };
  } catch {
    return null;
  }
}

/**
 * Writes backed-up photos into this device's document directory and returns a
 * filename → local URI map, so restored rows can be repointed at the copies
 * that now exist here rather than the paths from the old device.
 */
async function restorePhotos(photos: BackupPhoto[]): Promise<Map<string, string>> {
  const byName = new Map<string, string>();
  const root = FileSystem.documentDirectory;
  if (!root || photos.length === 0) return byName;

  for (const dir of MEDIA_DIRS) {
    try {
      await FileSystem.makeDirectoryAsync(`${root}${dir}`, { intermediates: true });
    } catch {
      // Already exists.
    }
  }

  for (const photo of photos) {
    const name = photo.path.split('/').pop();
    if (!name) continue;
    const dest = `${root}${photo.path}`;
    try {
      await FileSystem.writeAsStringAsync(dest, photo.data, {
        encoding: FileSystem.EncodingType.Base64,
      });
      byName.set(name, dest);
    } catch {
      // Leave the row pointing at its original path if the write fails.
    }
  }
  return byName;
}

/** Repoints a stored photo URI at this device's copy, when we restored one. */
function localPhotoUri(
  original: string | number | null,
  byName: Map<string, string>
): string | null {
  if (typeof original !== 'string' || !original) return null;
  const name = original.split('/').pop();
  return (name && byName.get(name)) ?? original;
}

/**
 * Writes a backup to `uri` piece by piece, so only one photo is in memory at a
 * time. Building the whole file as one string ran out of memory on large
 * libraries, leaving no way to back up at all.
 *
 * A photo that cannot be read is left out and counted, not fatal: the rest of
 * the backup is still worth having.
 */
export async function exportBackupToFile(uri: string): Promise<{ skippedPhotos: number }> {
  const db = await getDatabase();
  const appearance = await getAppearance();
  const [
    recipes,
    ingredients,
    steps,
    tags,
    recipeTags,
    cookLogs,
    recipeAdjustments,
    recipeVersions,
    queuedAiActions,
  ] = await Promise.all([
    db.getAllAsync<BackupRow>('SELECT * FROM recipes'),
    db.getAllAsync<BackupRow>('SELECT * FROM ingredients'),
    db.getAllAsync<BackupRow>('SELECT * FROM steps'),
    db.getAllAsync<BackupRow>('SELECT * FROM tags'),
    db.getAllAsync<BackupRow>('SELECT * FROM recipe_tags'),
    db.getAllAsync<BackupRow>('SELECT * FROM cook_logs'),
    db.getAllAsync<BackupRow>('SELECT * FROM recipe_adjustments'),
    db.getAllAsync<BackupRow>('SELECT * FROM recipe_versions'),
    db.getAllAsync<BackupRow>('SELECT * FROM queued_ai_actions'),
  ]);
  const settings: BackupPayload['settings'] = { appearance, unitsDisplay: 'compact' };
  const tables: BackupPayload['tables'] = {
    recipes,
    ingredients,
    steps,
    tags,
    recipe_tags: recipeTags,
    cook_logs: cookLogs,
    recipe_adjustments: recipeAdjustments,
    recipe_versions: recipeVersions,
    queued_ai_actions: queuedAiActions,
  };
  // Only local files: a recipe's main image can also be a web address, which
  // travels in its row and needs no copy.
  const photoUris = new Set(
    [...recipes.map((row) => row.main_image_uri), ...cookLogs.map((row) => row.photo_uri)].filter(
      (value): value is string => typeof value === 'string' && value.startsWith('file://')
    )
  );

  const file = new File(uri);
  file.create({ overwrite: true });
  try {
    const handle = file.open();
    try {
      const encoder = new TextEncoder();
      const write = (text: string) => handle.writeBytes(encoder.encode(text));
      let written = 0;

      write(
        `{"version":1,"exportedAt":${JSON.stringify(new Date().toISOString())},"settings":${JSON.stringify(settings)},"photos":[`
      );
      for (const photoUri of photoUris) {
        const photo = await readPhoto(photoUri);
        if (!photo) continue;
        write(`${written > 0 ? ',' : ''}${JSON.stringify(photo)}`);
        written += 1;
      }
      write(`],"tables":${JSON.stringify(tables)}}`);
      return { skippedPhotos: photoUris.size - written };
    } finally {
      handle.close();
    }
  } catch (error) {
    // A half-written file must not be mistaken for a backup.
    file.delete();
    throw error;
  }
}

/** Count of recipes currently stored, for the "this will replace N" warning. */
export async function getStoredRecipeCount(): Promise<number> {
  const db = await getDatabase();
  const row = await db.getFirstAsync<{ c: number }>(
    'SELECT COUNT(*) as c FROM recipes'
  );
  return row?.c ?? 0;
}

const READ_SLICE_BYTES = 256 * 1024;
const CHARS_PER_CALL = 8192;

/**
 * Backups are nearly all base64, so most slices are plain ASCII and take the
 * fast path. Expo's `TextDecoder` works byte by byte in JavaScript and would
 * take far too long over a whole backup.
 */
function decodeSlice(bytes: Uint8Array): string {
  let text = '';
  for (let at = 0; at < bytes.length; at += CHARS_PER_CALL) {
    text += String.fromCharCode.apply(
      null,
      bytes.subarray(at, at + CHARS_PER_CALL) as unknown as number[]
    );
  }
  return /[\x80-\xff]/.test(text) ? new TextDecoder().decode(bytes) : text;
}

/**
 * Reads a backup in slices. Asking Android for the whole file at once needs
 * several times its size in memory, so a backup that exported fine could fail
 * to open on the same phone.
 */
export function readBackupFile(uri: string): string {
  const handle = new File(uri).open();
  try {
    const size = handle.size ?? 0;
    const parts: string[] = [];
    let offset = 0;
    while (offset < size) {
      handle.offset = offset;
      const bytes = handle.readBytes(READ_SLICE_BYTES);
      if (bytes.length === 0) throw new Error('Backup file ended early');
      let end = bytes.length;
      if (offset + end < size) {
        // Never cut a multi-byte character in half: leave the last one, whole
        // or not, for the next slice.
        while (end > bytes.length - 3 && (bytes[end - 1] & 0xc0) === 0x80) end -= 1;
        if (bytes[end - 1] >= 0xc0) end -= 1;
      }
      parts.push(decodeSlice(bytes.subarray(0, end)));
      offset += end;
    }
    return parts.join('');
  } finally {
    handle.close();
  }
}

function isBackupRows(value: unknown): value is BackupRow[] {
  return Array.isArray(value);
}

function validatePayload(value: unknown): BackupPayload {
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    !isRecord(value.tables) ||
    !isRecord(value.settings)
  ) {
    throw new Error('Invalid backup file');
  }
  const tables = value.tables;
  // Tables added after the first release are optional, so backups taken by
  // earlier builds still restore.
  const recipeVersions = isBackupRows(tables.recipe_versions) ? tables.recipe_versions : [];
  const recipeAdjustments = isBackupRows(tables.recipe_adjustments)
    ? tables.recipe_adjustments
    : [];
  const queuedAiActions = isBackupRows(tables.queued_ai_actions)
    ? tables.queued_ai_actions
    : [];
  if (
    !isBackupRows(tables.recipes) ||
    !isBackupRows(tables.ingredients) ||
    !isBackupRows(tables.steps) ||
    !isBackupRows(tables.tags) ||
    !isBackupRows(tables.recipe_tags) ||
    !isBackupRows(tables.cook_logs)
  ) {
    throw new Error('Invalid backup table format');
  }
  const photos = Array.isArray(value.photos)
    ? (value.photos as unknown[]).filter(
        (photo): photo is BackupPhoto =>
          isRecord(photo) &&
          typeof photo.path === 'string' &&
          typeof photo.data === 'string' &&
          isMediaPath(photo.path)
      )
    : [];
  return {
    ...(value as BackupPayload),
    photos,
    tables: {
      recipes: tables.recipes as BackupRow[],
      ingredients: tables.ingredients as BackupRow[],
      steps: tables.steps as BackupRow[],
      tags: tables.tags as BackupRow[],
      recipe_tags: tables.recipe_tags as BackupRow[],
      cook_logs: tables.cook_logs as BackupRow[],
      recipe_adjustments: recipeAdjustments,
      recipe_versions: recipeVersions,
      queued_ai_actions: queuedAiActions,
    },
  };
}

/**
 * Validates a backup file and reports what it holds, without touching the
 * database. Restore is destructive and irreversible, so the user is shown these
 * numbers and asked to confirm before anything is deleted.
 */
export function inspectBackupJson(rawJson: string): {
  payload: BackupPayload;
  summary: BackupSummary;
} {
  const payload = validatePayload(JSON.parse(rawJson));
  return {
    payload,
    summary: {
      exportedAt:
        typeof payload.exportedAt === 'string' ? payload.exportedAt : 'unknown date',
      recipes: payload.tables.recipes.length,
      cookLogs: payload.tables.cook_logs.length,
      photos: payload.photos?.length ?? 0,
    },
  };
}

export async function restoreBackupPayload(
  parsed: BackupPayload
): Promise<{ restoredPhotos: number }> {
  const db = await getDatabase();

  // `PRAGMA foreign_keys` is a documented no-op inside a transaction, so it has
  // to be set before BEGIN or it silently does nothing and constraints stay on
  // for the whole restore.
  const photosByName = await restorePhotos(parsed.photos ?? []);

  await db.execAsync('PRAGMA foreign_keys = OFF;');
  try {
    await restoreWithinTransaction(db, parsed, photosByName);
  } finally {
    await db.execAsync('PRAGMA foreign_keys = ON;');
  }

  if (
    parsed.settings.appearance === 'light' ||
    parsed.settings.appearance === 'dark' ||
    parsed.settings.appearance === 'system'
  ) {
    await setAppearance(parsed.settings.appearance);
  }
  return { restoredPhotos: photosByName.size };
}

async function restoreWithinTransaction(
  db: Awaited<ReturnType<typeof getDatabase>>,
  parsed: BackupPayload,
  photosByName: Map<string, string>
): Promise<void> {
  // Exclusive: restore rewrites every table, so it must not interleave with
  // another writer. SQLite has no nested transactions, and a hand-rolled
  // BEGIN IMMEDIATE would throw rather than wait.
  await db.withExclusiveTransactionAsync(async (txn) => {
    for (const table of TABLES) {
      await txn.execAsync(`DELETE FROM ${table};`);
    }

    for (const row of parsed.tables.recipes) {
      await txn.runAsync(
        `INSERT INTO recipes (id, title, source_url, source_type, main_image_uri, base_servings, last_servings, is_favorite, want_to_cook, is_archived, cuisine, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          row.id,
          row.title,
          row.source_url ?? '',
          row.source_type,
          localPhotoUri(row.main_image_uri ?? null, photosByName),
          row.base_servings,
          row.last_servings ?? null,
          row.is_favorite ?? 0,
          row.want_to_cook ?? 0,
          row.is_archived ?? 0,
          row.cuisine ?? null,
          row.created_at,
          row.updated_at,
        ]
      );
    }
    for (const row of parsed.tables.ingredients) {
      await txn.runAsync(
        `INSERT INTO ingredients (id, recipe_id, quantity, unit, name, notes, scalable, amount_mode, is_section_heading, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          row.id,
          row.recipe_id,
          row.quantity,
          row.unit ?? null,
          row.name,
          row.notes ?? null,
          row.scalable ?? 1,
          row.amount_mode === 'to_taste' ? 'to_taste' : 'exact',
          row.is_section_heading === 1 ? 1 : 0,
          row.sort_order ?? 0,
        ]
      );
    }
    for (const row of parsed.tables.steps) {
      await txn.runAsync(
        `INSERT INTO steps (id, recipe_id, order_idx, instruction, scalable_quantities_json)
         VALUES (?, ?, ?, ?, ?)`,
        [
          row.id,
          row.recipe_id,
          row.order_idx,
          row.instruction,
          row.scalable_quantities_json ?? '[]',
        ]
      );
    }
    for (const row of parsed.tables.tags) {
      await txn.runAsync('INSERT INTO tags (id, name) VALUES (?, ?)', [row.id, row.name]);
    }
    for (const row of parsed.tables.recipe_tags) {
      await txn.runAsync(
        'INSERT INTO recipe_tags (recipe_id, tag_id) VALUES (?, ?)',
        [row.recipe_id, row.tag_id]
      );
    }
    for (const row of parsed.tables.cook_logs) {
      await txn.runAsync(
        `INSERT INTO cook_logs (id, recipe_id, cooked_at, photo_uri, notes, rating, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          row.id,
          row.recipe_id,
          row.cooked_at,
          localPhotoUri(row.photo_uri ?? null, photosByName),
          row.notes ?? null,
          row.rating ?? null,
          row.created_at,
        ]
      );
    }
    for (const row of parsed.tables.recipe_adjustments) {
      await txn.runAsync(
        `INSERT INTO recipe_adjustments (id, recipe_id, cook_log_id, status, suggestions_json, created_at, applied_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          row.id,
          row.recipe_id,
          row.cook_log_id,
          row.status === 'applied' || row.status === 'ignored' ? row.status : 'pending',
          row.suggestions_json ?? '[]',
          row.created_at,
          row.applied_at ?? null,
        ]
      );
    }
    for (const row of parsed.tables.recipe_versions) {
      await txn.runAsync(
        `INSERT INTO recipe_versions (id, recipe_id, label, snapshot_json, created_at)
         VALUES (?, ?, ?, ?, ?)`,
        [row.id, row.recipe_id, row.label, row.snapshot_json, row.created_at]
      );
    }
    for (const row of parsed.tables.queued_ai_actions) {
      await txn.runAsync(
        `INSERT INTO queued_ai_actions (id, action_type, payload_json, created_at, attempts, last_error)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          row.id,
          row.action_type,
          row.payload_json,
          row.created_at,
          row.attempts ?? 0,
          row.last_error ?? null,
        ]
      );
    }
  });
}
