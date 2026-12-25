import { randomUUID } from 'node:crypto';
import { readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { basename, join } from 'pathe';

import { inferMimeType } from './projectFolders';
import type { IProjectStoreService } from './projectStore';

export const PIN_FILE_ID_PREFIX = 'pin:';
const PINS_FILE = 'pinned-files.json';

/** What a thread of an earlier version pinned, before the outcome folder existed: where the file is now, or `missing`. */
export interface ProjectPinEntry {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly worktree?: string;
  readonly kind: 'file' | 'folder';
  readonly note?: string;
  readonly threadId: string;
  readonly pinnedAt: number;
  readonly size?: number;
  readonly mimeType?: string;
  readonly childCount?: number;
  readonly missing?: boolean;
}

/**
 * Stored outside the project's folder, where agents cannot write.
 * A pin in a worktree keeps its path relative to that worktree, so that it is found in the main folder after a merge.
 */
interface StoredPin {
  readonly id: string;
  readonly threadId: string;
  readonly path: string;
  readonly worktree?: string;
  readonly note?: string;
  readonly pinnedAt: number;
}

function pinsFileOf(store: IProjectStoreService, projectId: string): string {
  return join(store.pathsOf(projectId).approvalsDir, PINS_FILE);
}

async function readPins(file: string): Promise<readonly StoredPin[]> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return [];
  }
  const record = (raw ?? {}) as { pins?: unknown };
  return (Array.isArray(record.pins) ? record.pins : []).flatMap((item: unknown): StoredPin[] => {
    const pin = (item ?? {}) as Partial<StoredPin>;
    if (typeof pin.id !== 'string' || typeof pin.threadId !== 'string' || typeof pin.path !== 'string') return [];
    if (typeof pin.pinnedAt !== 'number') return [];
    return [{
      id: pin.id,
      threadId: pin.threadId,
      path: pin.path,
      ...(typeof pin.worktree === 'string' ? { worktree: pin.worktree } : {}),
      ...(typeof pin.note === 'string' && pin.note !== '' ? { note: pin.note } : {}),
      pinnedAt: pin.pinnedAt,
    }];
  });
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false);
}

/** Looked up in the worktree first; when that or the file is gone, at the same place in the main folder. */
async function whereIs(pin: StoredPin, mainFolder: string | undefined): Promise<string> {
  if (pin.worktree === undefined) return pin.path;
  const inWorktree = join(pin.worktree, pin.path);
  if (mainFolder === undefined || (await exists(inWorktree))) return inWorktree;
  return join(mainFolder, pin.path);
}

async function entryOf(pin: StoredPin, mainFolder: string | undefined): Promise<ProjectPinEntry> {
  const path = await whereIs(pin, mainFolder);
  const base = {
    id: pin.id,
    name: basename(path),
    path,
    ...(pin.worktree === undefined ? {} : { worktree: pin.worktree }),
    ...(pin.note === undefined ? {} : { note: pin.note }),
    threadId: pin.threadId,
    pinnedAt: pin.pinnedAt,
  };
  try {
    const info = await stat(path);
    if (info.isDirectory()) {
      const names = await readdir(path).catch(() => []);
      return { ...base, kind: 'folder', childCount: names.filter((name) => !name.startsWith('.')).length };
    }
    return { ...base, kind: 'file', size: info.size, mimeType: inferMimeType(base.name) };
  } catch {
    return { ...base, kind: 'file', missing: true };
  }
}

async function mainFolderOf(store: IProjectStoreService, projectId: string): Promise<string | undefined> {
  return (await store.get(projectId))?.workspacePath;
}

/** Newest first. */
export async function listPins(store: IProjectStoreService, projectId: string): Promise<readonly ProjectPinEntry[]> {
  const [pins, mainFolder] = await Promise.all([readPins(pinsFileOf(store, projectId)), mainFolderOf(store, projectId)]);
  const entries = await Promise.all(pins.map((pin) => entryOf(pin, mainFolder)));
  return entries.toSorted((a, b) => b.pinnedAt - a.pinnedAt);
}

/** Takes a pin away; the file stays. False when there is no such pin. */
export async function unpinByUser(store: IProjectStoreService, projectId: string, pinId: string): Promise<boolean> {
  const file = pinsFileOf(store, projectId);
  const pins = await readPins(file);
  if (!pins.some((pin) => pin.id === pinId)) return false;
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify({ pins: pins.filter((pin) => pin.id !== pinId) }, null, 2)}\n`, 'utf8');
  await rename(temporary, file);
  store.notifyChange(projectId, ['outputs']);
  return true;
}
