import { generateWorktreeName } from '#/features/worktree/app/worktreeName';

import type { ProjectGit } from './projectGit';

/** `kimi/` is the prefix of earlier versions; their branches are treated like new ones. */
const APP_BRANCH = /^(?:agent[/-]|kimi\/)\d{4}-[a-z0-9]{4}(?:-\d+)?$/;

export function isAppBranch(branch: string | undefined): boolean {
  return branch !== undefined && APP_BRANCH.test(branch);
}

/** Git cannot hold `agent/…` beside a branch that is called `agent`. */
export async function appBranchName(git: ProjectGit, repoRoot: string, name: string): Promise<string> {
  const taken = (await git.branchCommit('agent', repoRoot)) !== undefined;
  return `${taken ? 'agent-' : 'agent/'}${name}`;
}

export async function freeBranchName(git: ProjectGit, repoRoot: string, name: string): Promise<string> {
  let candidate = await appBranchName(git, repoRoot, name);
  while ((await git.branchCommit(candidate, repoRoot)) !== undefined) {
    candidate = await appBranchName(git, repoRoot, generateWorktreeName());
  }
  return candidate;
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
