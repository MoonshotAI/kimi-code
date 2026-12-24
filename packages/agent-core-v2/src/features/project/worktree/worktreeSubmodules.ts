import { lstat, readdir } from 'node:fs/promises';

import { join } from 'pathe';

import { submodulePaths } from '#/features/worktree/app/worktreePorcelain';

import type { ProjectGit } from './projectGit';
import { readChangedFiles } from './worktreeFiles';
import { isMissingError } from './worktreePaths';

export interface SubmoduleCheck {
  readonly present: boolean;
  readonly work: boolean;
}

export async function checkSubmodules(
  git: ProjectGit,
  root: string | undefined,
  gitDir: string,
): Promise<SubmoduleCheck> {
  const stores = await moduleStores(join(gitDir, 'modules'));
  for (const store of stores) {
    if (await holdsLocalCommits(git, ['--git-dir', store], store)) return { present: true, work: true };
  }
  const checkouts = root === undefined ? [] : await initializedSubmodules(git, root);
  for (const checkout of checkouts) {
    if (await checkoutHoldsWork(git, checkout)) return { present: true, work: true };
  }
  return { present: stores.length > 0 || checkouts.length > 0, work: false };
}

async function checkoutHoldsWork(git: ProjectGit, root: string): Promise<boolean> {
  if ((await readChangedFiles(git, root)).length > 0) return true;
  if (await holdsLocalCommits(git, [], root)) return true;
  for (const nested of await initializedSubmodules(git, root)) {
    if (await checkoutHoldsWork(git, nested)) return true;
  }
  return false;
}

async function holdsLocalCommits(git: ProjectGit, location: readonly string[], cwd: string): Promise<boolean> {
  if ((await git.line([...location, 'rev-parse', '--verify', '--quiet', 'refs/stash'], cwd)) !== undefined) {
    return true;
  }
  const head = await git.line([...location, 'rev-parse', '--verify', '--quiet', 'HEAD'], cwd);
  const tips = [...(head === undefined ? [] : [head]), '--branches', '--not', '--remotes', '--tags'];
  return (await git.read([...location, 'rev-list', '--count', ...tips], cwd)).trim() !== '0';
}

async function initializedSubmodules(git: ProjectGit, root: string): Promise<readonly string[]> {
  const paths = submodulePaths(await git.read(['ls-files', '-v', '-s', '-z'], root));
  const initialized: string[] = [];
  for (const path of paths) {
    if (await exists(join(root, path, '.git'))) initialized.push(join(root, path));
  }
  return initialized;
}

async function moduleStores(directory: string): Promise<readonly string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch((error: unknown) => {
    if (isMissingError(error)) return [];
    throw error;
  });
  const names = new Set(entries.map((entry) => entry.name));
  if (names.has('HEAD') && names.has('objects')) {
    return [directory, ...(await moduleStores(join(directory, 'modules')))];
  }
  const found: string[] = [];
  for (const entry of entries) {
    if (entry.isDirectory()) found.push(...(await moduleStores(join(directory, entry.name))));
  }
  return found;
}

export async function exists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    (error: unknown) => {
      if (isMissingError(error)) return false;
      throw error;
    },
  );
}
