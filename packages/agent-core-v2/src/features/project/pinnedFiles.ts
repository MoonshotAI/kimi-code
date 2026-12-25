import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, normalize, relative, resolve } from 'pathe';

import { inferMimeType, listFolder, resolveInEntry } from './projectFolders';
import { canonicalPath, isSameOrInsidePath } from './projectPaths';
import type { IProjectStoreService } from './projectStore';
import type { ProjectFolderEntry } from './projectTypes';
import { fileLink } from './threadReport';

/** How many files and folders one thread may have pinned at a time. */
export const PIN_LIMIT = 5;
export const PIN_NOTE_MAX = 80;
export const PIN_FILE_ID_PREFIX = 'pin:';
const OUTPUT_ID_PREFIX = 'output:';
const PINS_FILE = 'pinned-files.json';

/** The line of a thread's instructions about pins. */
export const PIN_FILES_INSTRUCTION =
  '- Pin your finished result with PinFiles when the user would want to open it: usually one file, often none; never logs, drafts or one file per step. Unpin what a newer file replaces.';

/** A pin as the Details pane shows it: where the file is now, or `missing`. */
export interface ProjectPinEntry {
  readonly id: string;
  readonly name: string;
  readonly path: string;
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

/** The user took this pin away; the thread may not pin the place again by itself. */
interface UserUnpin {
  readonly threadId: string;
  readonly place: string;
  readonly at: number;
}

interface PinsFile {
  readonly pins: readonly StoredPin[];
  readonly unpinned: readonly UserUnpin[];
}

export interface PinFilesRequest {
  readonly threadId: string;
  /** Where relative paths start: the thread's worktree or the main folder. */
  readonly folder: string | undefined;
  /** Set while the thread works in a worktree. */
  readonly worktree: string | undefined;
  readonly pin: readonly { readonly path: string; readonly note?: string }[];
  readonly unpin: readonly string[];
  /** Whether the user asked in this thread for the file, after having unpinned it. */
  readonly userAskedFor: (name: string, path: string) => boolean;
}

export type PinFilesResult =
  | {
      readonly ok: true;
      readonly pinned: readonly ProjectPinEntry[];
      readonly unpinned: readonly ProjectPinEntry[];
      readonly notPinned: readonly string[];
      readonly pins: readonly ProjectPinEntry[];
    }
  | { readonly ok: false; readonly message: string };

const locks = new Map<string, Promise<unknown>>();

function locked<T>(projectId: string, work: () => Promise<T>): Promise<T> {
  const previous = locks.get(projectId) ?? Promise.resolve();
  const next = previous.then(work, work);
  const settled = next.catch(() => undefined);
  locks.set(projectId, settled);
  void settled.then(() => {
    if (locks.get(projectId) === settled) locks.delete(projectId);
  });
  return next;
}

function pinsFileOf(store: IProjectStoreService, projectId: string): string {
  return join(store.pathsOf(projectId).approvalsDir, PINS_FILE);
}

async function readPins(file: string): Promise<PinsFile> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return { pins: [], unpinned: [] };
  }
  const record = (raw ?? {}) as { pins?: unknown; unpinned?: unknown };
  const pins = (Array.isArray(record.pins) ? record.pins : []).flatMap((item: unknown): StoredPin[] => {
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
  const unpinned = (Array.isArray(record.unpinned) ? record.unpinned : []).flatMap((item: unknown): UserUnpin[] => {
    const entry = (item ?? {}) as Partial<UserUnpin>;
    if (typeof entry.threadId !== 'string' || typeof entry.place !== 'string' || typeof entry.at !== 'number') return [];
    return [{ threadId: entry.threadId, place: entry.place, at: entry.at }];
  });
  return { pins, unpinned };
}

async function writePins(file: string, pins: PinsFile): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(pins, null, 2)}\n`, 'utf8');
  await rename(temporary, file);
}

/** The same place for a pin in a worktree and for that file in the main folder. */
function placeOf(pin: Pick<StoredPin, 'path' | 'worktree'>, mainFolder: string | undefined): string {
  return pin.worktree === undefined ? pin.path : join(mainFolder ?? pin.worktree, pin.path);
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
  const [{ pins }, mainFolder] = await Promise.all([readPins(pinsFileOf(store, projectId)), mainFolderOf(store, projectId)]);
  const entries = await Promise.all(pins.map((pin) => entryOf(pin, mainFolder)));
  return entries.toSorted((a, b) => b.pinnedAt - a.pinnedAt);
}

/** For the thread's report to the coordinator: links to the pinned files; empty when the pins cannot be read. */
export async function pinnedLinksOf(
  store: IProjectStoreService,
  projectId: string | undefined,
  threadId: string,
): Promise<readonly string[]> {
  if (projectId === undefined) return [];
  try {
    return (await listPins(store, projectId))
      .filter((pin) => pin.threadId === threadId)
      .map((pin) => `${fileLink(pin.name, pin.path)}${pin.note === undefined ? '' : ` (${pin.note})`}`);
  } catch {
    return [];
  }
}

/** Why a path cannot be pinned; undefined when it can. */
async function refusalOf(
  store: IProjectStoreService,
  projectId: string,
  path: string,
  extraRoots: readonly (string | undefined)[],
): Promise<string | undefined> {
  const meta = await store.get(projectId);
  const paths = store.pathsOf(projectId);
  const info = await stat(path).catch(() => undefined);
  if (info === undefined || !(info.isFile() || info.isDirectory())) return `${path} does not exist.`;
  const real = await canonicalPath(path);
  const roots = await Promise.all(
    [...extraRoots, meta?.workspacePath, paths.outputsDir, ...(meta?.authorizedPaths ?? [])]
      .filter((root): root is string => root !== undefined && root !== '')
      .map((root) => canonicalPath(root)),
  );
  const root = roots.find((candidate) => isSameOrInsidePath(real, candidate));
  const [projectRoot, outputs] = await Promise.all([canonicalPath(paths.rootDir), canonicalPath(paths.outputsDir)]);
  const inProjectData = isSameOrInsidePath(real, projectRoot) && !isSameOrInsidePath(real, outputs);
  if (root === undefined || inProjectData || isSameOrInsidePath(real, await canonicalPath(paths.approvalsDir))) {
    return `${path} is not in the project's folders or its outputs folder. Only files there can be pinned; settings, roles, memory and scripts cannot.`;
  }
  const revoked = await Promise.all((meta?.revokedPaths ?? []).map((closed) => canonicalPath(closed)));
  if (revoked.some((closed) => isSameOrInsidePath(real, closed))) return `${path} is in a folder that the user closed to the project.`;
  if (relative(root, real).split('/').some((part) => part.startsWith('.'))) return `${path} is hidden and cannot be pinned.`;
  return undefined;
}

function absolute(path: string, folder: string | undefined, fallback: string): string {
  const trimmed = path.trim();
  return isAbsolute(trimmed) ? normalize(trimmed) : resolve(folder ?? fallback, trimmed);
}

function listText(pins: readonly ProjectPinEntry[]): string {
  if (pins.length === 0) return 'You have no pins.';
  return ['Your pins now:', ...pins.map((pin) => `- ${pin.path}${pin.note === undefined ? '' : ` — ${pin.note}`}`)].join('\n');
}

/** Pins and unpins for a thread, all or nothing. */
export async function changeThreadPins(
  store: IProjectStoreService,
  projectId: string,
  request: PinFilesRequest,
): Promise<PinFilesResult> {
  const result = await locked(projectId, async (): Promise<PinFilesResult> => {
    const file = pinsFileOf(store, projectId);
    const outputsDir = store.pathsOf(projectId).outputsDir;
    const [stored, mainFolder] = await Promise.all([readPins(file), mainFolderOf(store, projectId)]);
    const own = stored.pins.filter((pin) => pin.threadId === request.threadId);
    const ownEntries = await Promise.all(own.map((pin) => entryOf(pin, mainFolder)));
    const stores = (abs: string): Pick<StoredPin, 'path' | 'worktree'> =>
      request.worktree !== undefined && isSameOrInsidePath(abs, request.worktree)
        ? { path: relative(request.worktree, abs) || '.', worktree: request.worktree }
        : { path: abs };

    const problems: string[] = [];
    const unpinPlaces = new Set(
      request.unpin.map((path) => placeOf(stores(absolute(path, request.folder, outputsDir)), mainFolder)),
    );
    const removed = own.filter((pin) => unpinPlaces.has(placeOf(pin, mainFolder)));
    const notPinned = request.unpin.filter(
      (path) => !removed.some((pin) => placeOf(pin, mainFolder) === placeOf(stores(absolute(path, request.folder, outputsDir)), mainFolder)),
    );
    const kept = own.filter((pin) => !removed.includes(pin));
    const asked: string[] = [];
    const wanted: { stored: Pick<StoredPin, 'path' | 'worktree'>; place: string; note?: string }[] = [];
    for (const item of request.pin) {
      const abs = absolute(item.path, request.folder, outputsDir);
      const refusal = await refusalOf(store, projectId, abs, [request.folder, request.worktree]);
      if (refusal !== undefined) {
        problems.push(refusal);
        continue;
      }
      const target = stores(abs);
      const place = placeOf(target, mainFolder);
      const byUser = stored.unpinned.some((entry) => entry.threadId === request.threadId && entry.place === place);
      const byOther = stored.pins.some((pin) => pin.threadId !== request.threadId && placeOf(pin, mainFolder) === place);
      if (byUser && !byOther && !request.userAskedFor(basename(abs), item.path)) {
        problems.push(`The user removed the pin of ${abs}. Do not pin it again unless the user asks for it in this thread.`);
        continue;
      }
      if (byUser) asked.push(place);
      const note = item.note?.trim();
      wanted.push({ stored: target, place, ...(note === undefined || note === '' ? {} : { note }) });
    }
    if (problems.length > 0) {
      return { ok: false, message: ['Nothing was pinned or unpinned.', ...problems, listText(ownEntries)].join('\n') };
    }
    const added = wanted.filter((item) => !kept.some((pin) => placeOf(pin, mainFolder) === item.place));
    const unique = added.filter((item, index) => added.findIndex((other) => other.place === item.place) === index);
    const count = kept.length + unique.length;
    if (count > PIN_LIMIT) {
      return {
        ok: false,
        message: [
          `Nothing was pinned or unpinned: a thread may have at most ${PIN_LIMIT} pins, and this call would leave you with ${count}.`,
          listText(ownEntries),
          'Unpin what is outdated or what a newer file replaces, or pin the one folder that holds files that belong together.',
        ].join('\n'),
      };
    }
    const now = Date.now();
    const updated = kept.map((pin) => {
      const change = wanted.findLast((item) => item.place === placeOf(pin, mainFolder));
      return change?.note === undefined || change.note === pin.note ? pin : { ...pin, note: change.note };
    });
    const fresh: StoredPin[] = unique.map((item, index) => {
      const note = wanted.findLast((other) => other.place === item.place)?.note;
      return {
        id: randomUUID(),
        threadId: request.threadId,
        ...item.stored,
        ...(note === undefined ? {} : { note }),
        pinnedAt: now + index,
      };
    });
    const pins = [...stored.pins.filter((pin) => pin.threadId !== request.threadId), ...updated, ...fresh];
    const unpinned = stored.unpinned.filter((entry) => entry.threadId !== request.threadId || !asked.includes(entry.place));
    const changed = removed.length > 0 || fresh.length > 0 || updated.some((pin, index) => pin !== kept[index]);
    if (changed) await writePins(file, { pins, unpinned });
    const entryOfPin = (pin: StoredPin) => entryOf(pin, mainFolder);
    return {
      ok: true,
      pinned: await Promise.all([...fresh, ...updated.filter((pin, index) => pin !== kept[index])].map(entryOfPin)),
      unpinned: await Promise.all(removed.map(entryOfPin)),
      notPinned,
      pins: (await Promise.all([...updated, ...fresh].map(entryOfPin))).toSorted((a, b) => b.pinnedAt - a.pinnedAt),
    };
  });
  if (result.ok && (result.pinned.length > 0 || result.unpinned.length > 0)) store.notifyChange(projectId, ['outputs']);
  return result;
}

/** The user takes a pin away; the file stays. False when there is no such pin. */
export async function unpinByUser(store: IProjectStoreService, projectId: string, pinId: string): Promise<boolean> {
  const done = await locked(projectId, async () => {
    const file = pinsFileOf(store, projectId);
    const [stored, mainFolder] = await Promise.all([readPins(file), mainFolderOf(store, projectId)]);
    const pin = stored.pins.find((entry) => entry.id === pinId);
    if (pin === undefined) return false;
    const place = placeOf(pin, mainFolder);
    await writePins(file, {
      pins: stored.pins.filter((entry) => entry !== pin),
      unpinned: [
        ...stored.unpinned.filter((entry) => entry.threadId !== pin.threadId || entry.place !== place),
        { threadId: pin.threadId, place, at: Date.now() },
      ],
    });
    return true;
  });
  if (done) store.notifyChange(projectId, ['outputs']);
  return done;
}

/** A deleted thread's pins go, except those of files in outputs/. */
export async function dropThreadPins(
  store: IProjectStoreService,
  projectId: string | undefined,
  threadId: string,
): Promise<void> {
  if (projectId === undefined) return;
  const outputsDir = store.pathsOf(projectId).outputsDir;
  const changed = await locked(projectId, async () => {
    const file = pinsFileOf(store, projectId);
    const stored = await readPins(file);
    const pins = stored.pins.filter(
      (pin) => pin.threadId !== threadId || (pin.worktree === undefined && isSameOrInsidePath(pin.path, outputsDir)),
    );
    const unpinned = stored.unpinned.filter((entry) => entry.threadId !== threadId);
    if (pins.length === stored.pins.length && unpinned.length === stored.unpinned.length) return false;
    await writePins(file, { pins, unpinned });
    return true;
  }).catch(() => false);
  if (changed) store.notifyChange(projectId, ['outputs']);
}

/** The folder behind a pin or behind a subfolder of outputs/; undefined for other ids. */
async function madeRoot(
  store: IProjectStoreService,
  projectId: string,
  fileId: string,
): Promise<{ readonly root: string; readonly folder: boolean } | undefined> {
  if (fileId.startsWith(PIN_FILE_ID_PREFIX)) {
    const pin = (await listPins(store, projectId)).find((entry) => entry.id === fileId.slice(PIN_FILE_ID_PREFIX.length));
    return pin === undefined || pin.missing === true ? undefined : { root: pin.path, folder: pin.kind === 'folder' };
  }
  if (!fileId.startsWith(OUTPUT_ID_PREFIX)) return undefined;
  const outputsDir = store.pathsOf(projectId).outputsDir;
  const root = await resolveInEntry(outputsDir, fileId.slice(OUTPUT_ID_PREFIX.length)).catch(() => undefined);
  const info = root === undefined ? undefined : await stat(root).catch(() => undefined);
  return root !== undefined && info?.isDirectory() === true ? { root, folder: true } : undefined;
}

/** Whether the id names a pin or a subfolder of outputs/, which the file routes open like a folder of the project. */
export async function isMadeEntry(store: IProjectStoreService, projectId: string, fileId: string): Promise<boolean> {
  if (fileId.startsWith(PIN_FILE_ID_PREFIX)) return true;
  return (await madeRoot(store, projectId, fileId))?.folder === true;
}

export async function listMadeFolder(
  store: IProjectStoreService,
  projectId: string,
  fileId: string,
  subPath: string | undefined,
): Promise<readonly ProjectFolderEntry[] | undefined> {
  const made = await madeRoot(store, projectId, fileId);
  if (made === undefined || !made.folder) return undefined;
  return listFolder(made.root, subPath);
}

/** The file of a pinned file, or the file at `subPath` inside a pinned folder or a subfolder of outputs/, and the folder it may not leave. */
export async function resolveMadeFile(
  store: IProjectStoreService,
  projectId: string,
  fileId: string,
  subPath: string | undefined,
): Promise<{ readonly root: string; readonly target: string } | undefined> {
  const made = await madeRoot(store, projectId, fileId);
  if (made === undefined) return undefined;
  if (!made.folder) return subPath === undefined ? { root: made.root, target: made.root } : undefined;
  return { root: made.root, target: await resolveInEntry(made.root, subPath) };
}
