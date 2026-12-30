import { lstat, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';

import { splitNul, submodulePaths } from '#/features/worktree/app/worktreePorcelain';

import type { ProjectGit } from './projectGit';
import { readChangedFiles } from './worktreeFiles';
import { containsPath, isMissingError, pathKey } from './worktreePaths';

export interface SubmoduleCheck {
  readonly present: boolean;
  readonly work: boolean;
}

export async function checkSubmodules(
  git: ProjectGit,
  checkout: { readonly root: string; readonly index: string } | undefined,
  gitDir: string,
): Promise<SubmoduleCheck> {
  const modules = join(gitDir, 'modules');
  const mainModules = join(gitDir, '..', '..', 'modules');
  const stores = await moduleStores(modules);
  for (const store of stores) {
    const mainStore = join(mainModules, relative(modules, store));
    if (await holdsLocalCommits(git, ['--git-dir', store, '--work-tree', store], store, mainStore)) return { present: true, work: true };
  }
  const checkouts = checkout === undefined ? [] : await initializedSubmodules(git, checkout.root, checkout.index);
  for (const root of checkouts) {
    if (await checkoutHoldsWork(git, root, modules)) return { present: true, work: true };
  }
  return { present: stores.length > 0 || checkouts.length > 0, work: false };
}

async function checkoutHoldsWork(git: ProjectGit, root: string, modules: string): Promise<boolean> {
  const inside = git.with('--work-tree', root);
  if ((await readChangedFiles(inside, root, { skipSubmodules: true })).length > 0) return true;
  const store = await inside.line(['rev-parse', '--absolute-git-dir'], root);
  if (store === undefined) return true;
  const checkedAlready = containsPath(await pathKey(modules), await pathKey(store));
  if (!checkedAlready && (await holdsLocalCommits(inside, [], root))) return true;
  if (await pointsElsewhere(inside, root)) return true;
  for (const nested of await initializedSubmodules(inside, root)) {
    if (await checkoutHoldsWork(git, nested, modules)) return true;
  }
  return false;
}

async function pointsElsewhere(git: ProjectGit, root: string): Promise<boolean> {
  for (const [path, recorded] of submoduleCommits(await git.read(['ls-files', '-s', '-z'], root))) {
    if (!(await exists(join(root, path, '.git')))) continue;
    const nested = join(root, path);
    if ((await git.with('--work-tree', nested).commitOf('HEAD', nested)) !== recorded) return true;
  }
  return false;
}

function submoduleCommits(output: string): readonly (readonly [string, string])[] {
  return splitNul(output).flatMap((field) => {
    const tab = field.indexOf('\t');
    const [mode, commit = ''] = field.slice(0, tab).split(' ');
    return mode === '160000' ? [[field.slice(tab + 1), commit] as const] : [];
  });
}

async function holdsLocalCommits(
  git: ProjectGit,
  location: readonly string[],
  cwd: string,
  mainStore?: string,
): Promise<boolean> {
  if ((await git.line([...location, 'rev-parse', '--verify', '--quiet', 'refs/stash'], cwd)) !== undefined) {
    return true;
  }
  const head = await git.line([...location, 'rev-parse', '--verify', '--quiet', 'HEAD'], cwd);
  const tips = [...(head === undefined ? [] : [head]), '--branches', '--tags', '--not', '--remotes'];
  const local = (await git.read([...location, 'rev-list', ...tips], cwd)).split('\n').filter((sha) => sha !== '');
  return local.length > 0 && !(await allReachableIn(git, mainStore, local));
}

async function allReachableIn(
  git: ProjectGit,
  store: string | undefined,
  commits: readonly string[],
): Promise<boolean> {
  if (store === undefined || !(await exists(join(store, 'HEAD')))) return false;
  const missing = await git.run(['--git-dir', store, '--work-tree', store, 'rev-list', '--stdin'], store, {
    stdin: [...commits, '--not', '--branches', '--tags', '--remotes', ''].join('\n'),
  });
  return missing.exitCode === 0 && missing.stdout.trim() === '';
}

async function initializedSubmodules(
  git: ProjectGit,
  root: string,
  index?: string,
): Promise<readonly string[]> {
  const paths = submodulePaths(index ?? (await git.read(['ls-files', '-v', '-s', '-z'], root)));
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
