import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'pathe';

import { Error2, ErrorCodes } from '#/errors';

import {
  THREADS_FILE_VERSION,
  type CoordinatorRecord,
  type PendingProjectMessage,
  type PersistedQueuedPrompt,
  type ProjectThreadRecord,
  type ProjectThreadStatus,
  type ThreadsFileV2,
  type ThreadTurnEnd,
  type ThreadUsage,
} from './projectTypes';
import type { ThreadRest } from './threadRest';

export const THREADS_FILE_NAME = 'threads.json';

/** Folder choices of a thread that has not been given its folder yet. */
export interface ThreadPlacement {
  readonly threadId: string;
  readonly request?: boolean;
  readonly base?: string;
  readonly branch?: string;
  readonly includeUncommitted?: boolean;
  /** true: ask for the folder at the first tool that needs one, not before the turn. */
  readonly lazy?: boolean;
}

/** A turn that ended and that the coordinator has not been told about yet. */
export interface OwedReport {
  readonly messageId: string;
  readonly threadId: string;
  readonly turn: ThreadTurnEnd;
  readonly status: ProjectThreadStatus;
  readonly recap?: string;
  /** When the reported turn began; the report names the pins made since. Missing in files of earlier versions. */
  readonly pinsSince?: number;
  /** What the app did with the finished work, for the coordinator's model. */
  readonly news?: string;
}

/** `threads.json` as written; the fields added here are private to the thread service. */
export interface StoredThreadsFile extends ThreadsFileV2 {
  /** Owner of the file. A forked session starts with a copy that names the source session. */
  sessionId?: string;
  /** Delivery order of queued prompts and messages, per agent. */
  queueOrder?: Record<string, string[]>;
  placements?: ThreadPlacement[];
  owedReports?: OwedReport[];
  /** What deleted threads had used, by role id; '' for threads without a role. */
  deletedUsage?: Record<string, ThreadUsage>;
  /** The last start or end of a turn, or message of the user. */
  activityAt?: number;
  /** Threads copied from the session this one was forked from. */
  inherited?: string[];
  /** Threads that had a turn open when the file was written. */
  running?: string[];
  /** By thread id, what a thread goes back to when nothing that woke it waits any more and its questions are answered. */
  resting?: Record<string, ThreadRest>;
}

export interface LoadedThreadsFile {
  readonly sessionId?: string;
  readonly threads: readonly ProjectThreadRecord[];
  readonly coordinatorUsage?: ThreadUsage;
  readonly coordinator: CoordinatorRecord;
  readonly pendingMessages: readonly PendingProjectMessage[];
  readonly queuedPrompts: readonly PersistedQueuedPrompt[];
  readonly queueOrder: Readonly<Record<string, readonly string[]>>;
  readonly placements: readonly ThreadPlacement[];
  readonly owedReports: readonly OwedReport[];
  readonly deletedUsage: Readonly<Record<string, ThreadUsage>>;
  readonly activityAt?: number;
  readonly inherited: readonly string[];
  readonly running: ReadonlySet<string>;
  readonly resting: Readonly<Record<string, ThreadRest>>;
  /** Threads stored by an earlier version with its read-only setting, which is gone: they need a folder again. */
  readonly formerlyReadOnly: readonly string[];
}

/** Fields left in files by the removed automatic model switching; dropped when read and never written again. */
interface FormerSwitchFields {
  readonly roleModel?: unknown;
  readonly modelLimits?: unknown;
  readonly modelPauses?: unknown;
  readonly requestedThinking?: unknown;
  readonly failedModels?: unknown;
}

function withoutSwitchState<T extends FormerSwitchFields>(record: T): Omit<T, keyof FormerSwitchFields> {
  const {
    roleModel: _roleModel,
    modelLimits: _limits,
    modelPauses: _pauses,
    requestedThinking: _thinking,
    failedModels: _failed,
    ...rest
  } = record;
  return rest;
}

/** Fields of the read-only setting of earlier versions; such threads load as ordinary ones. */
interface FormerReadOnlyFields {
  readonly readOnly?: unknown;
  readonly readOnlyByRole?: unknown;
  readonly readOnlyViolation?: ProjectThreadRecord['mainFolderChanges'];
}

const EMPTY_FILE: LoadedThreadsFile = {
  threads: [],
  coordinator: {},
  pendingMessages: [],
  queuedPrompts: [],
  queueOrder: {},
  placements: [],
  owedReports: [],
  deletedUsage: {},
  inherited: [],
  running: new Set(),
  resting: {},
  formerlyReadOnly: [],
};

const activeWrites = new Map<string, Promise<unknown>>();

export async function readThreadsFile(filePath: string): Promise<LoadedThreadsFile> {
  await activeWrites.get(filePath)?.catch(() => undefined);
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return EMPTY_FILE;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    await copyFile(filePath, `${filePath}.unreadable`);
    return EMPTY_FILE;
  }
  return parseThreadsFile(parsed);
}

export function parseThreadsFile(parsed: unknown): LoadedThreadsFile {
  if (!isRecord(parsed)) return EMPTY_FILE;
  const version = parsed['version'] ?? 1;
  if (typeof version !== 'number' || version > THREADS_FILE_VERSION) {
    throw new Error2(
      ErrorCodes.PROJECT_STATE_INVALID,
      `threads.json has version ${String(version)}; this app reads up to version ${String(THREADS_FILE_VERSION)}`,
    );
  }
  const file = parsed as Partial<StoredThreadsFile>;
  type StoredThread = ProjectThreadRecord & FormerSwitchFields & FormerReadOnlyFields;
  const stored = listOf(
    file.threads,
    (entry) => typeof entry['id'] === 'string' && typeof entry['title'] === 'string',
  ) as readonly StoredThread[];
  const threads = stored.map((storedThread): ProjectThreadRecord => {
    const { readOnly: _readOnly, readOnlyByRole: _byRole, readOnlyViolation, ...withLegacy } = storedThread;
    const entry = withoutSwitchState(withLegacy);
    return {
      ...entry,
      ...(version < 2 && entry.role !== undefined
        ? { role: kebabRole(entry.role), roleName: entry.role }
        : {}),
      // Changes of the main folder by a thread in a worktree are still worth telling; the rest went with the setting.
      ...(readOnlyViolation !== undefined && entry.mainFolderChanges === undefined && entry.workspace?.kind === 'worktree'
        ? { mainFolderChanges: readOnlyViolation }
        : {}),
      status: entry.status ?? 'idle',
    };
  });
  const coordinator = isRecord(file.coordinator)
    ? withoutSwitchState(file.coordinator as CoordinatorRecord & FormerSwitchFields)
    : {};
  return {
    sessionId: typeof file.sessionId === 'string' ? file.sessionId : undefined,
    threads,
    coordinatorUsage: isRecord(file.coordinatorUsage) ? file.coordinatorUsage : undefined,
    coordinator,
    pendingMessages: (listOf(file.pendingMessages, (entry) => typeof entry['id'] === 'string' && typeof entry['to'] === 'string') as readonly PendingProjectMessage[]),
    queuedPrompts: (listOf(file.queuedPrompts, (entry) => typeof entry['promptId'] === 'string' && typeof entry['agentId'] === 'string') as readonly PersistedQueuedPrompt[]),
    queueOrder: isRecord(file.queueOrder) ? file.queueOrder : {},
    placements: (listOf(file.placements, (entry) => typeof entry['threadId'] === 'string') as readonly ThreadPlacement[]),
    owedReports: (listOf(file.owedReports, (entry) => typeof entry['threadId'] === 'string' && typeof entry['messageId'] === 'string' && isRecord(entry['turn'])) as readonly OwedReport[]),
    deletedUsage: isRecord(file.deletedUsage) ? file.deletedUsage : {},
    ...(typeof file.activityAt === 'number' ? { activityAt: file.activityAt } : {}),
    inherited: Array.isArray(file.inherited) ? file.inherited : [],
    running: new Set(Array.isArray(file.running) ? file.running : []),
    resting: parseResting(file.resting),
    formerlyReadOnly: stored.filter((entry) => entry.readOnly === true).map((entry) => entry.id),
  };
}

export function parseResting(value: unknown): Readonly<Record<string, ThreadRest>> {
  if (!isRecord(value)) return {};
  const entries = Object.entries<Partial<ThreadRest> | null>(value);
  return Object.fromEntries(
    entries.flatMap(([threadId, rest]) => {
      if (typeof rest?.status !== 'string') return [];
      return [[threadId, { ...rest, status: rest.status, wokenBy: Array.isArray(rest.wokenBy) ? rest.wokenBy : [] }]];
    }),
  );
}

export async function writeThreadsFile(filePath: string, content: StoredThreadsFile): Promise<void> {
  const text = `${JSON.stringify(content, null, 2)}\n`;
  const previous = activeWrites.get(filePath) ?? Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(async () => {
      await mkdir(dirname(filePath), { recursive: true });
      const tempPath = join(dirname(filePath), `.tmp-threads-${randomUUID()}`);
      await writeFile(tempPath, text, 'utf8');
      await rename(tempPath, filePath);
    });
  activeWrites.set(filePath, next);
  try {
    await next;
  } finally {
    if (activeWrites.get(filePath) === next) activeWrites.delete(filePath);
  }
}

export function kebabRole(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, '-')
    .replaceAll(/^-+|-+$/g, '');
  return slug.length > 0 ? slug : name;
}

function listOf(value: unknown, accepts: (entry: Record<string, unknown>) => boolean): readonly unknown[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry) => isRecord(entry) && accepts(entry));
}

function isRecord(value: unknown): value is Record<string, never> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
