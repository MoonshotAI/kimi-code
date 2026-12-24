import { generateWorktreeName } from '#/features/worktree/app/worktreeName';

import type { ProjectGit } from './projectGit';

const APP_BRANCH = /^kimi\/\d{4}-[a-z0-9]{4}(?:-\d+)?$/;

export function isAppBranch(branch: string | undefined): boolean {
  return branch !== undefined && APP_BRANCH.test(branch);
}

export async function freeBranchName(git: ProjectGit, repoRoot: string, name: string): Promise<string> {
  const candidate = `kimi/${name}`;
  if ((await git.branchCommit(candidate, repoRoot)) === undefined) return candidate;
  for (;;) {
    const fresh = `kimi/${generateWorktreeName()}`;
    if ((await git.branchCommit(fresh, repoRoot)) === undefined) return fresh;
  }
}

export async function newBranchName(git: ProjectGit, repoRoot: string): Promise<string> {
  return freeBranchName(git, repoRoot, generateWorktreeName());
}

export async function createBranch(git: ProjectGit, repoRoot: string, branch: string, commit: string): Promise<void> {
  await git.read(['update-ref', `refs/heads/${branch}`, commit, ''], repoRoot);
}

export async function attachHead(git: ProjectGit, path: string, branch: string): Promise<void> {
  await git.read(['symbolic-ref', '-m', 'kimi: attach', 'HEAD', `refs/heads/${branch}`], path);
}

export async function detachHead(git: ProjectGit, path: string, commit: string): Promise<void> {
  await git.read(['update-ref', '--no-deref', '-m', 'kimi: release', 'HEAD', commit], path);
}

export async function deleteBranch(git: ProjectGit, repoRoot: string, branch: string, tip: string): Promise<void> {
  await git.read(['update-ref', '-d', `refs/heads/${branch}`, tip], repoRoot);
  await git.run(['config', '--remove-section', `branch.${branch}`], repoRoot);
}
