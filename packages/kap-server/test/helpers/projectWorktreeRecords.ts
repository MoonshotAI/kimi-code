import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface StoredWorktreeRecord {
  readonly path: string;
  readonly repoRoot: string;
  readonly branch?: string;
  readonly id?: string;
  readonly state?: string;
  readonly threadId?: string;
  readonly lastThreadId?: string;
  readonly lastThreadTitle?: string;
}

function worktreesFile(projectId: string, records: readonly StoredWorktreeRecord[]): string {
  return JSON.stringify({
    version: 1,
    worktrees: records.map((record, index) => ({
      id: `wt-0000000${index}`,
      projectId,
      name: record.path.split(/[/\\]/).at(-1),
      branchCreatedByApp: true,
      baseRef: 'main',
      baseCommit: '0'.repeat(40),
      targetBranch: 'main',
      state: 'in_use',
      createdAt: 1,
      updatedAt: 1,
      ...record,
    })),
  });
}

export async function storeProjectWorktrees(
  home: string,
  projectId: string,
  records: readonly StoredWorktreeRecord[],
): Promise<void> {
  await writeFile(join(home, 'projects', projectId, 'worktrees.json'), worktreesFile(projectId, records));
}

export async function storeDeletedProjectWorktrees(
  home: string,
  projectId: string,
  records: readonly StoredWorktreeRecord[],
): Promise<void> {
  const directory = join(home, 'projects', '.deleted');
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, `${projectId}-worktrees.json`), worktreesFile(projectId, records));
}
