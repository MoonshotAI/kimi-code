import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';

import { worktreeProjectSchema, type WorktreeProject } from '../../protocol/worktree';

const WORKTREES_FILE = 'worktrees.json';
const DELETED_DIR = '.deleted';
const DELETED_SUFFIX = `-${WORKTREES_FILE}`;
const FOLDS_CASE = process.platform === 'darwin' || process.platform === 'win32';

type ProjectName = Pick<WorktreeProject, 'id' | 'name'>;

interface OwnedWorktree {
  readonly key: string;
  readonly repoKey: string | undefined;
  readonly branch: string | undefined;
  readonly present: boolean;
  readonly project: WorktreeProject;
}

interface UnreadableProject {
  readonly workspaceKey: string | undefined;
  readonly project: ProjectName;
}

export interface OwnershipQuery {
  readonly path: string;
  readonly repoRoot: string;
  readonly branch?: string;
}

async function resolveExisting(path: string): Promise<{ readonly path: string; readonly present: boolean }> {
  const absolute = resolve(path);
  try {
    return { path: await realpath(absolute), present: true };
  } catch {
    const parent = dirname(absolute);
    if (parent === absolute) return { path: absolute, present: false };
    return { path: join((await resolveExisting(parent)).path, basename(absolute)), present: false };
  }
}

function comparable(path: string): string {
  const normalized = path.normalize('NFC');
  return FOLDS_CASE ? normalized.toLowerCase() : normalized;
}

async function pathKey(path: string): Promise<string> {
  return comparable((await resolveExisting(path)).path);
}

function contains(directory: string, path: string): boolean {
  return path === directory || path.startsWith(directory.endsWith(sep) ? directory : `${directory}${sep}`);
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

async function listNames(directory: string): Promise<readonly string[]> {
  try {
    return (await readdir(directory)).toSorted();
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
}

async function readJson(path: string): Promise<Record<string, unknown> | undefined> {
  let content: string;
  try {
    content = await readFile(path, 'utf-8');
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
  const parsed: unknown = JSON.parse(content);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new TypeError(`${path} does not hold an object`);
  }
  return parsed as Record<string, unknown>;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

async function readRecords(
  file: string,
  project: Pick<WorktreeProject, 'id' | 'name' | 'archived' | 'deleted'>,
): Promise<readonly OwnedWorktree[]> {
  const stored = await readJson(file);
  if (stored === undefined) return [];
  const records = stored['worktrees'];
  if (!Array.isArray(records)) throw new TypeError(`${file} holds no worktree list`);
  return Promise.all(
    records.map(async (value: unknown): Promise<OwnedWorktree> => {
      const record = (value ?? {}) as Record<string, unknown>;
      const path = text(record['path']);
      const id = text(record['id']);
      if (path === undefined || id === undefined) throw new TypeError(`${file} holds an incomplete record`);
      const found = await resolveExisting(path);
      const repoRoot = text(record['repoRoot']);
      return {
        key: comparable(found.path),
        repoKey: repoRoot === undefined ? undefined : await pathKey(repoRoot),
        branch: text(record['branch']),
        present: found.present,
        project: {
          ...project,
          worktree_id: id,
          state: worktreeProjectSchema.shape.state.catch('attention').parse(record['state']),
          thread_id: text(record['threadId']) ?? text(record['lastThreadId']),
          thread_title: text(record['lastThreadTitle']),
        },
      };
    }),
  );
}

export async function isWithin(directory: string, path: string): Promise<boolean> {
  const [parent, child] = await Promise.all([pathKey(directory), pathKey(path)]);
  return contains(parent, child);
}

export async function isPlainDirectory(path: string): Promise<boolean> {
  return lstat(resolve(path)).then(
    (entry) => entry.isDirectory(),
    () => false,
  );
}

export class ProjectWorktreeOwners {
  private constructor(
    private readonly live: readonly OwnedWorktree[],
    private readonly deleted: readonly OwnedWorktree[],
    private readonly unreadable: readonly UnreadableProject[],
  ) {}

  static async load(projectsDir: string): Promise<ProjectWorktreeOwners> {
    const live: OwnedWorktree[] = [];
    const deleted: OwnedWorktree[] = [];
    const unreadable: UnreadableProject[] = [];
    for (const id of await listNames(projectsDir)) {
      if (id.startsWith('.')) continue;
      let name = id;
      let workspacePath: string | undefined;
      try {
        const meta = await readJson(join(projectsDir, id, 'project.json'));
        name = text(meta?.['name']) ?? id;
        workspacePath = text(meta?.['workspacePath']);
        const records = await readRecords(join(projectsDir, id, WORKTREES_FILE), {
          id,
          name,
          archived: meta?.['archivedAt'] !== undefined,
          deleted: false,
        });
        live.push(...records);
      } catch {
        unreadable.push({
          workspaceKey: workspacePath === undefined ? undefined : await pathKey(workspacePath),
          project: { id, name },
        });
      }
    }
    const deletedDir = join(projectsDir, DELETED_DIR);
    for (const file of await listNames(deletedDir)) {
      if (!file.endsWith(DELETED_SUFFIX)) continue;
      const id = file.slice(0, -DELETED_SUFFIX.length);
      const records = await readRecords(join(deletedDir, file), {
        id,
        name: id,
        archived: false,
        deleted: true,
      }).catch(() => []);
      deleted.push(...records);
    }
    return new ProjectWorktreeOwners(live, deleted, unreadable);
  }

  async recordAt(path: string): Promise<WorktreeProject | undefined> {
    const key = await pathKey(path);
    return this.live.find((owned) => owned.key === key)?.project;
  }

  async projectOf(worktree: OwnershipQuery): Promise<WorktreeProject | undefined> {
    const key = await pathKey(worktree.path);
    const live = this.live.find((owned) => owned.key === key) ?? (await this.movedOwner(worktree));
    return (live ?? this.deleted.find((owned) => owned.key === key))?.project;
  }

  async liveOwnerOf(worktree: OwnershipQuery): Promise<ProjectName | undefined> {
    const own = await this.projectOf(worktree);
    if (own !== undefined && !own.deleted) return own;
    const key = await pathKey(worktree.path);
    const inside = this.live.find((owned) => owned.present && contains(key, owned.key));
    if (inside !== undefined) return inside.project;
    if (this.unreadable.length === 0) return undefined;
    const repoKey = await pathKey(worktree.repoRoot);
    return this.unreadable.find(
      ({ workspaceKey }) => workspaceKey === undefined || contains(repoKey, workspaceKey),
    )?.project;
  }

  private async movedOwner(worktree: OwnershipQuery): Promise<OwnedWorktree | undefined> {
    if (worktree.branch === undefined) return undefined;
    const repoKey = await pathKey(worktree.repoRoot);
    return this.live.find(
      (owned) => !owned.present && owned.branch === worktree.branch && owned.repoKey === repoKey,
    );
  }
}
