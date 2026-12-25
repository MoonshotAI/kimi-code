import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, normalize, relative, resolve } from 'pathe';

import { listFolder } from './projectFolders';
import { canonicalPath, isSameOrInsidePath } from './projectPaths';
import type { IProjectStoreService } from './projectStore';
import type { ProjectOutcomeEntry } from './projectTypes';

/** How many files and folders one thread, or the coordinator, may have in the outcome folder at a time. */
export const OUTCOME_LIMIT = 5;
export const OUTCOME_NOTE_MAX = 80;
export const OUTCOME_FILE_ID_PREFIX = 'outcome:';
const OUTCOME_MAX_MB = 200;
const OUTCOME_MAX_FILES = 2000;
const RECORDS_FILE = 'outcome.json';
const TEMPORARY_PREFIX = '.tmp-';

/** The line of a thread's instructions about the outcome folder. */
export const OUTCOME_INSTRUCTION =
  '- Outcome: put a finished result that the user would open there with AddToOutcome: usually one file, often none; never logs, drafts or one file per step. Code and docs that belong in the repository stay there and are not added. Take away what a newer result replaces.';

export const OUTCOME_WRITE_REFUSAL =
  'Files get into the outcome folder only with AddToOutcome: pass the path of the finished file, or a file name and its text. A helper agent does not have that tool: it names the file in its answer instead. Reading the folder is fine.';

/** Who put an entry there. Stored outside the project's folder, where agents cannot write. */
interface OutcomeRecord {
  readonly name: string;
  /** The name it was added under; `name` has a number when another agent's file had that name. */
  readonly wanted: string;
  readonly by: string;
  readonly note?: string;
  readonly addedAt: number;
  readonly replacedAt?: number;
  readonly copiedFrom?: string;
  readonly writtenAsText?: boolean;
  readonly fileCount?: number;
  readonly size?: number;
}

/** The user took this away; the agent may not add it again by itself. */
type TakenAway = Pick<OutcomeRecord, 'by' | 'wanted'>;

interface OutcomeFile {
  readonly entries: readonly OutcomeRecord[];
  readonly takenAway: readonly TakenAway[];
}

export interface OutcomeItem {
  readonly path?: string;
  readonly name?: string;
  readonly content?: string;
  readonly note?: string;
}

export interface OutcomeRequest {
  /** The thread's id, or that of the main agent for the coordinator. */
  readonly by: string;
  /** Where relative paths start: the thread's worktree or the main folder. */
  readonly folder: string | undefined;
  readonly add: readonly OutcomeItem[];
  readonly remove: readonly string[];
  /** Whether the user asked for the file in this chat, after having taken it away. */
  readonly userAskedFor: (name: string, path: string | undefined) => boolean;
}

export interface AddedToOutcome extends ProjectOutcomeEntry {
  readonly replaced: boolean;
  /** Hidden files and links of a folder, which are not copied. */
  readonly leftOut: number;
}

export type OutcomeResult =
  | {
      readonly ok: true;
      readonly added: readonly AddedToOutcome[];
      readonly removed: readonly string[];
      readonly notFound: readonly string[];
      readonly own: readonly ProjectOutcomeEntry[];
    }
  | { readonly ok: false; readonly message: string };

interface CopySource {
  readonly from: string;
  readonly shownFrom: string;
  readonly folder: boolean;
  readonly folders: readonly string[];
  readonly files: readonly string[];
  readonly bytes: number;
  readonly leftOut: number;
}

type Source = { readonly content: string } | CopySource;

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

function recordsFileOf(store: IProjectStoreService, projectId: string): string {
  return join(store.pathsOf(projectId).approvalsDir, RECORDS_FILE);
}

async function readRecords(file: string): Promise<OutcomeFile> {
  let raw: { entries?: unknown; takenAway?: unknown };
  try {
    raw = (JSON.parse(await readFile(file, 'utf8')) ?? {}) as typeof raw;
  } catch {
    return { entries: [], takenAway: [] };
  }
  const isText = (value: unknown): value is string => typeof value === 'string';
  const entries = (Array.isArray(raw.entries) ? raw.entries : []).filter((item: Partial<OutcomeRecord> | null): item is OutcomeRecord =>
    isText(item?.name) && isText(item.wanted) && isText(item.by) && typeof item.addedAt === 'number' && (item.note === undefined || isText(item.note)));
  const takenAway = (Array.isArray(raw.takenAway) ? raw.takenAway : []).filter((item: Partial<TakenAway> | null): item is TakenAway =>
    isText(item?.by) && isText(item.wanted));
  return { entries, takenAway };
}

async function writeRecords(file: string, records: OutcomeFile): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(records, null, 2)}\n`, 'utf8');
  await rename(temporary, file);
}

/** The way names collide on a file system that ignores case. */
function sameName(a: string, b: string): boolean {
  return a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase();
}

function changedAt({ addedAt, replacedAt }: Pick<OutcomeRecord, 'addedAt' | 'replacedAt'>): number {
  return replacedAt ?? addedAt;
}

function pickDefined<K extends keyof OutcomeRecord>(record: OutcomeRecord | undefined, keys: readonly K[]): Partial<Pick<OutcomeRecord, K>> {
  return Object.fromEntries(keys.flatMap((key) => (record?.[key] === undefined ? [] : [[key, record[key]]]))) as Partial<Pick<OutcomeRecord, K>>;
}

/** What is in the outcome folder now, whoever put it there, newest first. */
export async function listOutcome(store: IProjectStoreService, projectId: string): Promise<readonly ProjectOutcomeEntry[]> {
  const { outcomeDir } = store.pathsOf(projectId);
  // Not recursive, so that a project that is being deleted does not come back.
  await mkdir(outcomeDir).catch(() => undefined);
  const [files, { entries }] = await Promise.all([
    listFolder(outcomeDir, undefined).catch(() => []),
    readRecords(recordsFileOf(store, projectId)),
  ]);
  return files
    .filter((file) => !file.name.startsWith('.'))
    .map((file): ProjectOutcomeEntry => {
      const record = entries.find((entry) => entry.name === file.name);
      return {
        id: `${OUTCOME_FILE_ID_PREFIX}${file.name}`,
        name: file.name,
        path: join(outcomeDir, file.name),
        kind: file.isDirectory ? 'folder' : 'file',
        ...(record?.note === undefined ? {} : { note: record.note }),
        ...pickDefined(record, ['by', 'replacedAt', 'copiedFrom', 'writtenAsText', ...(file.isDirectory ? (['fileCount', 'size'] as const) : [])]),
        addedAt: record?.addedAt ?? file.updatedAt,
        ...(file.size === undefined ? {} : { size: file.size }),
        ...(file.mimeType === undefined ? {} : { mimeType: file.mimeType }),
        ...(file.childCount === undefined ? {} : { childCount: file.childCount }),
      };
    })
    .toSorted((a, b) => changedAt(b) - changedAt(a));
}

/** What a thread added since `since`, its turn's start: a report names only the results of that turn. */
export async function addedToOutcomeSince(
  store: IProjectStoreService,
  projectId: string | undefined,
  threadId: string,
  since: number,
): Promise<readonly ProjectOutcomeEntry[]> {
  if (projectId === undefined) return [];
  const entries = await listOutcome(store, projectId).catch(() => []);
  return entries.filter((entry) => entry.by === threadId && changedAt(entry) >= since).toReversed();
}

interface Boundaries {
  /** Folders whose files are named by their path inside: the worktree, the main folder and the project's own folder. */
  readonly named: readonly string[];
  readonly roots: readonly string[];
  /** Data of the projects and folders that the user closed to this one. */
  readonly isClosed: (path: string) => boolean;
}

async function boundariesOf(store: IProjectStoreService, projectId: string, folder: string | undefined): Promise<Boundaries> {
  const meta = await store.get(projectId);
  const { rootDir, outputsDir, approvalsDir } = store.pathsOf(projectId);
  const canonical = (paths: readonly (string | undefined)[]): Promise<string[]> =>
    Promise.all(paths.filter((path): path is string => path !== undefined && path !== '').map((path) => canonicalPath(path)));
  const [named, roots, [earlier], closed] = await Promise.all([
    canonical([folder, meta?.workspacePath, rootDir]),
    canonical([folder, meta?.workspacePath, outputsDir, ...(meta?.authorizedPaths ?? [])]),
    canonical([outputsDir]),
    canonical([store.projectsDir, join(approvalsDir, '..', '..')]),
  ]);
  const revoked = await canonical(meta?.revokedPaths ?? []);
  return {
    named,
    roots,
    isClosed: (path) =>
      revoked.some((dir) => isSameOrInsidePath(path, dir)) ||
      (closed.some((dir) => isSameOrInsidePath(path, dir)) && !isSameOrInsidePath(path, earlier!)),
  };
}

/** What would be copied, or why it cannot be. */
async function sourceOf(path: string, { named, roots, isClosed }: Boundaries): Promise<Source | string> {
  const info = await stat(path).catch(() => undefined);
  if (info === undefined || !(info.isFile() || info.isDirectory())) return `${path} does not exist.`;
  const from = await canonicalPath(path);
  const root = roots.find((dir) => isSameOrInsidePath(from, dir));
  if (root === undefined || isClosed(from)) {
    return `${path} is not in the project's folders. Only files there can go into Outcome; settings, roles, memory and scripts of the project cannot.`;
  }
  if (relative(root, from).split('/').some((part) => part.startsWith('.'))) return `${path} is hidden and cannot go into Outcome.`;
  const folders: string[] = [];
  const files: string[] = [];
  let [leftOut, bytes] = [0, 0];
  const fits = (size: number): boolean => (bytes += size) <= OUTCOME_MAX_MB * 1024 * 1024 && files.length <= OUTCOME_MAX_FILES;
  const walk = async (dir: string): Promise<boolean> => {
    for (const entry of await readdir(join(from, dir), { withFileTypes: true })) {
      const place = join(dir, entry.name);
      if (entry.name.startsWith('.') || isClosed(join(from, place)) || !(entry.isFile() || entry.isDirectory())) {
        leftOut += 1;
      } else if (entry.isDirectory()) {
        folders.push(place);
        if (!(await walk(place))) return false;
      } else {
        files.push(place);
        if (!fits((await stat(join(from, place))).size)) return false;
      }
    }
    return true;
  };
  if (!(info.isDirectory() ? await walk('') : fits(info.size))) {
    return `${path} is too large for Outcome, which takes at most ${String(OUTCOME_MAX_MB)} MB and ${String(OUTCOME_MAX_FILES)} files at once. Add only the finished file, or a smaller folder.`;
  }
  const home = named.find((dir) => isSameOrInsidePath(from, dir));
  const shownFrom = home === undefined ? from : relative(home, from) || basename(from);
  return { from, shownFrom, folder: info.isDirectory(), folders, files, bytes, leftOut };
}

async function copyTo(target: string, source: Source): Promise<void> {
  if ('content' in source) {
    await writeFile(target, source.content, 'utf8');
    return;
  }
  if (!source.folder) {
    await copyFile(source.from, target, constants.COPYFILE_FICLONE);
    return;
  }
  await mkdir(target);
  for (const folder of source.folders) await mkdir(join(target, folder));
  for (const file of source.files) await copyFile(join(source.from, file), join(target, file), constants.COPYFILE_FICLONE);
}

function absolute(path: string, folder: string | undefined): string {
  const trimmed = path.trim();
  return isAbsolute(trimmed) || folder === undefined ? normalize(trimmed) : resolve(folder, trimmed);
}

function nameProblem(name: string): string | undefined {
  if (name !== '' && name.length <= 200 && !/^\.|[\\/\p{Cc}]/u.test(name)) return undefined;
  return `"${name}" is not a file name: give a name like plan.md, without folders, that does not start with a dot.`;
}

/** "report.md", or with a number when that is taken: "report 2.md". */
function freeName(wanted: string, isFolder: boolean, isTaken: (name: string) => boolean): string {
  const [, stem, ending] = /^(.+?)((?:\.tar)?\.[^.\s]+)?$/su.exec(wanted)!;
  for (let count = 1; ; count += 1) {
    const numbered = isFolder ? `${wanted} ${String(count)}` : `${stem!} ${String(count)}${ending ?? ''}`;
    const name = count === 1 ? wanted : numbered;
    if (!isTaken(name)) return name;
  }
}

function ownText(own: readonly OutcomeRecord[]): string {
  if (own.length === 0) return 'You have nothing in Outcome.';
  return ['Yours in Outcome now:', ...own.map(({ name, note }) => `- ${name}${note === undefined ? '' : ` — ${note}`}`)].join('\n');
}

/** Copies results of an agent into the outcome folder and takes its own away, all or nothing. */
export async function changeOutcome(
  store: IProjectStoreService,
  projectId: string,
  request: OutcomeRequest,
): Promise<OutcomeResult> {
  const { outcomeDir } = store.pathsOf(projectId);
  const file = recordsFileOf(store, projectId);
  const result = await locked(projectId, async (): Promise<OutcomeResult> => {
    await mkdir(outcomeDir).catch(() => undefined);
    const [stored, names, boundaries] = await Promise.all([
      readRecords(file),
      readdir(outcomeDir),
      boundariesOf(store, projectId, request.folder),
    ]);
    const entries = stored.entries.filter((entry) => names.includes(entry.name));
    const own = entries.filter((entry) => entry.by === request.by);
    const refuse = (...lines: string[]): OutcomeResult => ({ ok: false, message: ['Nothing was changed.', ...lines, ownText(own)].join('\n') });

    const asked = request.remove.map((path) => basename(path.trim()));
    const removed = own.filter((entry) => asked.includes(entry.name));
    const kept = own.filter((entry) => !removed.includes(entry));

    const problems: string[] = [];
    const wanted: { name: string; note: string | undefined; source: Source; earlier: OutcomeRecord | undefined }[] = [];
    for (const item of request.add) {
      const path = item.path?.trim() ? absolute(item.path, request.folder) : undefined;
      const name = item.name?.trim() || (path === undefined ? '' : basename(path));
      const problem = (path === undefined) === (item.content === undefined)
        ? 'Give either the `path` of a file or folder, or a `name` with its `content`.'
        : nameProblem(name) ?? (wanted.some((other) => sameName(other.name, name)) ? `Two results are called ${name}. Give one of them another \`name\`.` : undefined);
      const source = problem ?? (path === undefined ? { content: item.content! } : await sourceOf(path, boundaries));
      const takenAway = stored.takenAway.some((entry) => entry.by === request.by && sameName(entry.wanted, name));
      if (typeof source === 'string') problems.push(source);
      else if (takenAway && !request.userAskedFor(name, item.path)) {
        problems.push(`The user took ${name} out of Outcome. Do not add it again unless the user asks for it in this chat.`);
      } else {
        wanted.push({ name, note: item.note?.trim() || undefined, source, earlier: kept.find((entry) => sameName(entry.wanted, name)) });
      }
    }
    if (problems.length > 0) return refuse(...problems);
    const count = kept.length + wanted.filter((item) => item.earlier === undefined).length;
    if (count > OUTCOME_LIMIT) {
      return refuse(
        `You may have at most ${String(OUTCOME_LIMIT)} results in Outcome, and this call would leave you with ${String(count)}.`,
        'Take away what is outdated, or put files that belong together into one folder and add that.',
      );
    }

    const temporary = join(outcomeDir, `${TEMPORARY_PREFIX}${randomUUID()}`);
    const added: { record: OutcomeRecord; replaced: boolean; leftOut: number }[] = [];
    try {
      if (wanted.length > 0) await mkdir(temporary);
      for (const [index, { source }] of wanted.entries()) await copyTo(join(temporary, String(index)), source);
      for (const entry of removed) await rm(join(outcomeDir, entry.name), { recursive: true, force: true });
      const taken = names.filter((name) => !removed.some((entry) => entry.name === name));
      const now = Date.now();
      for (const [index, { name: wantedName, note, source, earlier }] of wanted.entries()) {
        const name = earlier?.name ?? freeName(wantedName, 'folder' in source && source.folder, (candidate) => taken.some((other) => sameName(other, candidate)));
        taken.push(name);
        if (earlier !== undefined) await rm(join(outcomeDir, name), { recursive: true, force: true });
        await rename(join(temporary, String(index)), join(outcomeDir, name));
        const shownNote = note ?? earlier?.note;
        added.push({
          record: {
            name,
            wanted: wantedName,
            by: request.by,
            ...(shownNote === undefined ? {} : { note: shownNote }),
            ...(earlier === undefined ? { addedAt: now + index } : { addedAt: earlier.addedAt, replacedAt: now + index }),
            ...('content' in source ? { writtenAsText: true } : { copiedFrom: source.shownFrom }),
            ...('content' in source || !source.folder ? {} : { fileCount: source.files.length, size: source.bytes }),
          },
          replaced: earlier !== undefined,
          leftOut: 'content' in source ? 0 : source.leftOut,
        });
      }
    } catch (error) {
      if (added.length > 0 || removed.length > 0) throw error;
      return refuse(`The files could not be copied: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      const left = names.filter((name) => name.startsWith(TEMPORARY_PREFIX)).map((name) => join(outcomeDir, name));
      await Promise.all([temporary, ...left].map((path) => rm(path, { recursive: true, force: true }).catch(() => undefined)));
    }

    const replaced = (entry: OutcomeRecord): boolean => removed.includes(entry) || added.some(({ record }) => record.name === entry.name);
    if (added.length > 0 || removed.length > 0) {
      await writeRecords(file, {
        entries: [...entries.filter((entry) => !replaced(entry)), ...added.map(({ record }) => record)],
        takenAway: stored.takenAway.filter((entry) => entry.by !== request.by || !added.some(({ record }) => sameName(record.wanted, entry.wanted))),
      });
    }
    const listed = await listOutcome(store, projectId);
    return {
      ok: true,
      added: added.flatMap(({ record, ...more }) => listed.filter(({ name }) => name === record.name).map((entry) => ({ ...entry, ...more }))),
      removed: removed.map((entry) => entry.name),
      notFound: asked.filter((name) => !removed.some((entry) => entry.name === name)),
      own: listed.filter((entry) => entry.by === request.by),
    };
  });
  if (result.ok && (result.added.length > 0 || result.removed.length > 0)) store.notifyChange(projectId, ['outputs']);
  return result;
}

/** The user deletes an entry, whoever put it there. False when there is none of that name. */
export async function deleteFromOutcome(store: IProjectStoreService, projectId: string, name: string): Promise<boolean> {
  const { outcomeDir } = store.pathsOf(projectId);
  return locked(projectId, async () => {
    if (name.startsWith('.') || !(await readdir(outcomeDir).catch((): string[] => [])).includes(name)) return false;
    await rm(join(outcomeDir, name), { recursive: true, force: true });
    const file = recordsFileOf(store, projectId);
    const { entries, takenAway } = await readRecords(file);
    const record = entries.find((entry) => entry.name === name);
    if (record !== undefined) {
      const { by, wanted } = record;
      await writeRecords(file, {
        entries: entries.filter((entry) => entry !== record),
        takenAway: [...takenAway.filter((entry) => entry.by !== by || entry.wanted !== wanted), { by, wanted }],
      });
    }
    return true;
  });
}
