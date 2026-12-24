import { readdir, readFile } from 'node:fs/promises';

import { join } from 'pathe';

import type { ProjectWorktreeRecord } from '../projectWorktrees';
import { comparablePath, containsPath, isMissingError, pathKey, resolveExisting } from './worktreePaths';
import {
  DELETED_PROJECTS_DIR,
  DELETED_WORKTREES_SUFFIX,
  parseWorktreeRecords,
  WORKTREES_FILE,
} from './worktreeRecords';

export interface WorktreeOwner {
  readonly id: string;
  readonly name: string;
}

export interface OwnedWorktree {
  readonly owner: WorktreeOwner;
  readonly record: ProjectWorktreeRecord;
  readonly deleted: boolean;
}

export interface OwnershipQuery {
  readonly path: string;
  readonly repoRoot: string;
  readonly branch?: string;
}

interface LocatedWorktree extends OwnedWorktree {
  readonly key: string;
  readonly present: boolean;
}

interface UnreadableProject {
  readonly owner: WorktreeOwner;
  readonly workspaceKey: string | undefined;
}

export class ProjectWorktreeOwners {
  private constructor(
    private readonly live: readonly LocatedWorktree[],
    private readonly deleted: readonly LocatedWorktree[],
    private readonly unreadable: readonly UnreadableProject[],
  ) {}

  static async load(projectsDir: string): Promise<ProjectWorktreeOwners> {
    const live: LocatedWorktree[] = [];
    const deleted: LocatedWorktree[] = [];
    const unreadable: UnreadableProject[] = [];
    for (const id of await listNames(projectsDir)) {
      if (id.startsWith('.')) continue;
      let name = id;
      let workspacePath: string | undefined;
      try {
        const meta = await readProjectMeta(join(projectsDir, id, 'project.json'));
        name = meta.name ?? id;
        workspacePath = meta.workspacePath;
        live.push(...(await locateRecords(join(projectsDir, id, WORKTREES_FILE), { id, name }, false)));
      } catch {
        unreadable.push({
          owner: { id, name },
          workspaceKey: workspacePath === undefined ? undefined : await pathKey(workspacePath),
        });
      }
    }
    const deletedDir = join(projectsDir, DELETED_PROJECTS_DIR);
    for (const file of await listNames(deletedDir)) {
      if (!file.endsWith(DELETED_WORKTREES_SUFFIX)) continue;
      const id = file.slice(0, -DELETED_WORKTREES_SUFFIX.length);
      deleted.push(...(await locateRecords(join(deletedDir, file), { id, name: id }, true).catch(() => [])));
    }
    return new ProjectWorktreeOwners(live, deleted, unreadable);
  }

  async ownerOf(path: string): Promise<OwnedWorktree | undefined> {
    const key = await pathKey(path);
    return [...this.live, ...this.deleted].find((owned) => owned.key === key);
  }

  async liveOwnerOf(
    worktree: OwnershipQuery,
    exceptProjectId?: string,
  ): Promise<WorktreeOwner | undefined> {
    const key = await pathKey(worktree.path);
    const repoKey = await pathKey(worktree.repoRoot);
    const own = this.live.find((owned) => owned.key === key);
    if (own !== undefined && own.owner.id !== exceptProjectId) return own.owner;
    const inside = this.live.find((owned) => owned.present && owned.key !== key && containsPath(key, owned.key));
    if (inside !== undefined) return inside.owner;
    if (own !== undefined) return undefined;
    if (worktree.branch !== undefined) {
      for (const owned of this.live) {
        const moved = !owned.present && owned.record.branch === worktree.branch;
        if (moved && (await pathKey(owned.record.repoRoot)) === repoKey) return owned.owner;
      }
    }
    return this.unreadable.find(
      ({ workspaceKey }) => workspaceKey === undefined || containsPath(repoKey, workspaceKey),
    )?.owner;
  }
}

async function listNames(directory: string): Promise<readonly string[]> {
  try {
    return (await readdir(directory)).toSorted();
  } catch (error) {
    if (isMissingError(error)) return [];
    throw error;
  }
}

async function readProjectMeta(file: string): Promise<{ readonly name?: string; readonly workspacePath?: string }> {
  let content: string;
  try {
    content = await readFile(file, 'utf8');
  } catch (error) {
    if (isMissingError(error)) return {};
    throw error;
  }
  const raw = JSON.parse(content) as Record<string, unknown> | null;
  const text = (key: string): string | undefined => {
    const value = raw?.[key];
    return typeof value === 'string' && value !== '' ? value : undefined;
  };
  return { name: text('name'), workspacePath: text('workspacePath') };
}

async function locateRecords(
  file: string,
  owner: WorktreeOwner,
  deleted: boolean,
): Promise<readonly LocatedWorktree[]> {
  let content: string;
  try {
    content = await readFile(file, 'utf8');
  } catch (error) {
    if (isMissingError(error)) return [];
    throw error;
  }
  return Promise.all(
    parseWorktreeRecords(content, file).map(async (record): Promise<LocatedWorktree> => {
      const located = await resolveExisting(record.path);
      return { owner, record, deleted, key: comparablePath(located.path), present: located.present };
    }),
  );
}
