import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { mapWithConcurrency, TOWER_FILE_IO_CONCURRENCY } from './concurrency';

interface CacheSlot {
  readonly mtimeMs: number;
  readonly size: number;
  readonly value: unknown;
}

const MAX_CACHED_FILES = 50_000;
const slots = new Map<string, CacheSlot>();

export async function readMarkdownDirCached<T>(
  dir: string,
  parse: (fileName: string, text: string) => T | undefined,
): Promise<{ readonly items: T[]; readonly files: readonly string[] }> {
  let files: string[];
  try {
    files = await readdir(dir);
  } catch {
    return { items: [], files: [] };
  }
  const candidates = files.filter((file) => file.endsWith('.md'));
  const loaded = await mapWithConcurrency(
    candidates,
    TOWER_FILE_IO_CONCURRENCY,
    async (file): Promise<T | undefined> => {
      const abs = join(dir, file);
      let mtimeMs: number;
      let size: number;
      try {
        const info = await stat(abs);
        mtimeMs = info.mtimeMs;
        size = info.size;
      } catch {
        slots.delete(abs);
        return undefined;
      }
      const hit = slots.get(abs);
      if (hit !== undefined && hit.mtimeMs === mtimeMs && hit.size === size) {
        return hit.value as T | undefined;
      }
      let value: T | undefined;
      try {
        value = parse(file, await readFile(abs, 'utf8'));
      } catch {
        value = undefined;
      }
      if (slots.size >= MAX_CACHED_FILES) {
        const oldest = slots.keys().next().value;
        if (oldest !== undefined) slots.delete(oldest);
      }
      slots.set(abs, { mtimeMs, size, value });
      return value;
    },
  );
  const items = loaded.filter((item): item is T => item !== undefined);
  return { items, files: candidates.toSorted() };
}
