import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';

import { dirname, join } from 'pathe';
import lockfile from 'proper-lockfile';

import { Error2, ErrorCodes } from '#/errors';

import {
  WORKTREES_FILE_VERSION,
  type ProjectWorktreeRecord,
  type WorktreesFileV1,
} from '../projectWorktrees';
import { isMissingError } from './worktreePaths';

export const WORKTREES_FILE = 'worktrees.json';
export const DELETED_PROJECTS_DIR = '.deleted';
export const DELETED_WORKTREES_SUFFIX = `-${WORKTREES_FILE}`;

const LOCK_NAME = '.worktrees-lock';
const LOCK_RETRIES = { retries: 200, factor: 1, minTimeout: 25, maxTimeout: 150 };
const LOCK_STALE_MS = 10_000;

export type RecordsMutation<T> = (records: readonly ProjectWorktreeRecord[]) => {
  readonly records?: readonly ProjectWorktreeRecord[];
  readonly result: T;
};

export function parseWorktreeRecords(content: string, file: string): ProjectWorktreeRecord[] {
  const invalid = (reason: string): Error2 =>
    new Error2(ErrorCodes.PROJECT_STATE_INVALID, `${file} ${reason}`, { details: { file } });
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw invalid('is not valid JSON');
  }
  const payload = parsed as Partial<WorktreesFileV1> | null;
  if (typeof payload !== 'object' || payload === null || !Array.isArray(payload.worktrees)) {
    throw invalid('holds no worktree list');
  }
  if (payload.version !== WORKTREES_FILE_VERSION) throw invalid('was written by a newer version of the app');
  for (const record of payload.worktrees) {
    if (typeof record?.id !== 'string' || typeof record.path !== 'string' || typeof record.repoRoot !== 'string') {
      throw invalid('holds an incomplete record');
    }
  }
  return payload.worktrees;
}

export class WorktreeRecords {
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(
    readonly projectsDir: string,
    private readonly onDidWrite: (projectId: string) => void,
  ) {}

  liveFile(projectId: string): string {
    return join(this.projectsDir, projectId, WORKTREES_FILE);
  }

  deletedFile(projectId: string): string {
    return join(this.projectsDir, DELETED_PROJECTS_DIR, `${projectId}${DELETED_WORKTREES_SUFFIX}`);
  }

  async read(projectId: string): Promise<readonly ProjectWorktreeRecord[]> {
    return readRecords(await this.currentFile(projectId));
  }

  async mutate<T>(projectId: string, mutation: RecordsMutation<T>): Promise<T> {
    const run = async (): Promise<{ readonly result: T; readonly announce: boolean }> => {
      await mkdir(this.projectsDir, { recursive: true });
      const release = await lockfile.lock(join(this.projectsDir, `${LOCK_NAME}-${projectId}`), {
        realpath: false,
        retries: LOCK_RETRIES,
        stale: LOCK_STALE_MS,
        onCompromised: () => {},
      });
      try {
        const file = await this.currentFile(projectId);
        const before = await readRecords(file);
        const { records, result } = mutation(before);
        if (records === undefined) return { result, announce: false };
        await writeRecords(file, records);
        return { result, announce: visibleState(before) !== visibleState(records) };
      } finally {
        await release().catch(() => {});
      }
    };
    const previous = this.queues.get(projectId) ?? Promise.resolve();
    const next = previous.then(run, run);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(projectId, settled);
    void settled.then(() => {
      if (this.queues.get(projectId) === settled) this.queues.delete(projectId);
    });
    const { result, announce } = await next;
    if (announce) this.onDidWrite(projectId);
    return result;
  }

  private async currentFile(projectId: string): Promise<string> {
    const live = this.liveFile(projectId);
    const exists = await stat(join(this.projectsDir, projectId, 'project.json')).then(
      () => true,
      (error: unknown) => {
        if (isMissingError(error)) return false;
        throw error;
      },
    );
    return exists ? live : this.deletedFile(projectId);
  }
}

function visibleState(records: readonly ProjectWorktreeRecord[]): string {
  return JSON.stringify(records.map(({ operation: _operation, updatedAt: _updatedAt, ...visible }) => visible));
}

async function readRecords(file: string): Promise<readonly ProjectWorktreeRecord[]> {
  let content: string;
  try {
    content = await readFile(file, 'utf8');
  } catch (error) {
    if (isMissingError(error)) return [];
    throw error;
  }
  return parseWorktreeRecords(content, file);
}

async function writeRecords(file: string, worktrees: readonly ProjectWorktreeRecord[]): Promise<void> {
  const payload: WorktreesFileV1 = { version: WORKTREES_FILE_VERSION, worktrees: [...worktrees] };
  await mkdir(dirname(file), { recursive: true });
  const staged = join(dirname(file), `.${WORKTREES_FILE}-${randomUUID()}.tmp`);
  try {
    const handle = await open(staged, 'w');
    try {
      await handle.writeFile(`${JSON.stringify(payload, null, 2)}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(staged, file);
  } catch (error) {
    await rm(staged, { force: true }).catch(() => {});
    throw error;
  }
}
