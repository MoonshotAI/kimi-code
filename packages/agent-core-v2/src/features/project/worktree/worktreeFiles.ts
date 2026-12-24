import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir, readlink } from 'node:fs/promises';
import { join } from 'node:path';

import { hiddenIndexEntries, splitNul } from '#/features/worktree/app/worktreePorcelain';

import { REBUILDABLE_DIRS, type WorktreeFileStamp } from '../projectWorktrees';
import type { ProjectGit } from './projectGit';
import { isMissingError } from './worktreePaths';

const MAX_FILES_PER_IGNORED_DIR = 2_000;
const rebuildable = new Set(REBUILDABLE_DIRS);

export const DELETED_FILE = 'deleted';

export interface ChangedFile extends WorktreeFileStamp {
  readonly ignored: boolean;
  readonly staged: boolean;
}

export async function stampOf(root: string, path: string): Promise<string> {
  const absolute = join(root, path);
  const stat = await lstat(absolute).catch((error: unknown) => {
    if (isMissingError(error)) return undefined;
    throw error;
  });
  if (stat === undefined) return DELETED_FILE;
  const hash = createHash('sha256');
  if (stat.isSymbolicLink()) return `link:${hash.update(await readlink(absolute)).digest('hex')}`;
  if (stat.isDirectory()) {
    for (const file of await filesUnder(absolute, '', Number.POSITIVE_INFINITY)) {
      const inner = await lstat(join(absolute, file));
      hash.update(`${file}\0${inner.size}\0${inner.mtimeMs}\0`);
    }
    return `dir:${hash.digest('hex')}`;
  }
  if (!stat.isFile()) return `special:${stat.mode}`;
  for await (const chunk of createReadStream(absolute)) hash.update(chunk as Uint8Array);
  return hash.digest('hex');
}

export async function readChangedFiles(
  git: ProjectGit,
  root: string,
  options: { readonly skipSubmodules?: boolean; readonly index?: string } = {},
): Promise<readonly ChangedFile[]> {
  const args = [
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=all',
    '--ignored=matching',
    `--ignore-submodules=${options.skipSubmodules === true ? 'all' : 'none'}`,
    '--no-renames',
  ];
  const status = await git.run(['--no-optional-locks', ...args], root);
  if (status.exitCode !== 0 || /^warning: could not open/m.test(status.stderr)) {
    throw new Error(`Could not read the status of ${root}. ${status.stderr.trim()}`.trim());
  }
  const found = new Map<string, Omit<ChangedFile, 'sha256'> & { readonly deleted?: boolean }>();
  for (const field of splitNul(status.stdout)) {
    const code = field.slice(0, 2);
    const path = field.slice(3);
    if (code !== '!!') {
      const staged = code !== '??' && code[0] !== ' ';
      found.set(path, { path, ignored: false, staged, deleted: code.includes('D') });
      continue;
    }
    for (const file of await localOnlyFiles(root, path)) {
      if (!found.has(file)) found.set(file, { path: file, ignored: true, staged: false });
    }
  }
  for (const path of await hiddenEdits(git, root, options.index)) {
    if (!found.has(path)) found.set(path, { path, ignored: false, staged: true, deleted: true });
  }
  const changed: ChangedFile[] = [];
  for (const { deleted, ...file } of found.values()) {
    const sha256 = await stampOf(root, file.path);
    if (sha256 === DELETED_FILE && deleted !== true) {
      throw new Error(`Git lists the file ${JSON.stringify(file.path)}, but it could not be read.`);
    }
    changed.push({ ...file, sha256 });
  }
  return changed.toSorted((a, b) => (a.path < b.path ? -1 : 1));
}

async function localOnlyFiles(root: string, ignoredPath: string): Promise<readonly string[]> {
  const name = ignoredPath.split('/').findLast((segment) => segment !== '') ?? '';
  if (ignoredPath.endsWith('/')) {
    if (rebuildable.has(name)) return [];
    const files = await filesUnder(root, ignoredPath.slice(0, -1), MAX_FILES_PER_IGNORED_DIR);
    return files.length > MAX_FILES_PER_IGNORED_DIR ? [ignoredPath] : files;
  }
  if (!rebuildable.has(name)) return [ignoredPath];
  const stat = await lstat(join(root, ignoredPath));
  return stat.isSymbolicLink() ? [] : [ignoredPath];
}

export async function filesUnder(root: string, directory: string, limit: number): Promise<string[]> {
  const files: string[] = [];
  const pending = [directory];
  while (pending.length > 0 && files.length <= limit) {
    const current = pending.pop()!;
    for (const entry of await readdir(join(root, current), { withFileTypes: true })) {
      const path = current === '' ? entry.name : `${current}/${entry.name}`;
      if (entry.isDirectory()) pending.push(path);
      else files.push(path);
    }
  }
  return files.toSorted();
}

async function hiddenEdits(git: ProjectGit, root: string, index?: string): Promise<readonly string[]> {
  const hidden = hiddenIndexEntries(index ?? (await git.read(['ls-files', '-v', '-s', '-z'], root)));
  const edited: string[] = [];
  for (const entry of hidden) {
    const stat = await lstat(join(root, entry.path)).catch((error: unknown) => {
      if (isMissingError(error)) return undefined;
      throw error;
    });
    if (stat === undefined) {
      if (!entry.skipWorktree) edited.push(entry.path);
      continue;
    }
    if (entry.isSymlink !== stat.isSymbolicLink() || (!stat.isFile() && !stat.isSymbolicLink())) {
      edited.push(entry.path);
      continue;
    }
    const object = entry.isSymlink
      ? await git.read(['hash-object', '--stdin'], root, { stdin: await readlink(join(root, entry.path)) })
      : await git.read(['hash-object', '--', entry.path], root);
    if (object.trim() !== entry.object) edited.push(entry.path);
  }
  return edited;
}
