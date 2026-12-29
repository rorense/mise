import * as FileSystem from 'expo-file-system/legacy';
import * as ImageManipulator from 'expo-image-manipulator';
import { newId } from '@/lib/id';

/** The photo folders under the document directory. Backup and photo cleanup use this list too. */
export const MEDIA_DIRS = ['cook-photos', 'recipe-photos'] as const;

export type MediaDir = (typeof MEDIA_DIRS)[number];

async function ensureMediaDir(dir: MediaDir): Promise<string> {
  const base = FileSystem.documentDirectory ?? '';
  const path = `${base}${dir}`;
  const info = await FileSystem.getInfoAsync(path);
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(path, { intermediates: true });
  }
  return path;
}

/**
 * Camera and gallery images run several megabytes each and are only ever shown
 * at card or hero size, so everything is resized and re-encoded on the way in
 * rather than storing the original.
 */
export async function compressAndSave(dir: MediaDir, sourceUri: string): Promise<string> {
  const target = await ensureMediaDir(dir);
  const manipulated = await ImageManipulator.manipulateAsync(
    sourceUri,
    [{ resize: { width: 1200 } }],
    { compress: 0.8, format: ImageManipulator.SaveFormat.JPEG }
  );
  const dest = `${target}/${newId()}.jpg`;
  await FileSystem.copyAsync({ from: manipulated.uri, to: dest });
  return dest;
}

export async function estimateAppStorageBytes(): Promise<number> {
  let total = 0;
  const root = FileSystem.documentDirectory;
  if (!root) return 0;

  async function walk(path: string): Promise<void> {
    let info: FileSystem.FileInfo;
    try {
      info = await FileSystem.getInfoAsync(path);
    } catch {
      return;
    }
    if (!info.exists) return;
    if (info.isDirectory) {
      let list: string[];
      try {
        list = await FileSystem.readDirectoryAsync(path);
      } catch {
        return;
      }
      const prefix = path.endsWith('/') ? path : `${path}/`;
      for (const name of list) {
        await walk(`${prefix}${name}`);
      }
    } else {
      total += info.size;
    }
  }

  await walk(root);
  return total;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
