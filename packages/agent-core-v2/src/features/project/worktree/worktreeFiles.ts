import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir, readlink } from 'node:fs/promises';

import { join } from 'pathe';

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

export async function readChangedFiles(git: ProjectGit, root: string): Promise<readonly ChangedFile[]> {
  const args = [
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=all',
    '--ignored=matching',
    '--ignore-submodules=none',
    '--no-renames',
  ];
  const status = await git.run(['--no-optional-locks', ...args], root);
  if (status.exitCode !== 0 || /^warning: could not open/m.test(status.stderr)) {
    throw new Error(`Could not read the status of ${root}. ${status.stderr.trim()}`.trim());
  }
  const found = new Map<string, Omit<ChangedFile, 'sha256'>>();
  for (const field of splitNul(status.stdout)) {
    const code = field.slice(0, 2);
    const path = field.slice(3);
    if (code !== '!!') {
      found.set(path, { path, ignored: false, staged: code !== '??' && code[0] !== ' ' });
      continue;
    }
    for (const file of await localOnlyFiles(root, path)) {
      if (!found.has(file)) found.set(file, { path: file, ignored: true, staged: false });
    }
  }
  for (const path of await hiddenEdits(git, root)) {
    if (!found.has(path)) found.set(path, { path, ignored: false, staged: true });
  }
  const changed: ChangedFile[] = [];
  for (const file of found.values()) changed.push({ ...file, sha256: await stampOf(root, file.path) });
  return changed.toSorted((a, b) => (a.path < b.path ? -1 : 1));
}

async function localOnlyFiles(root: string, ignoredPath: string): Promise<readonly string[]> {
  const isDirectory = ignoredPath.endsWith('/');
  const segments = ignoredPath.split('/').filter((segment) => segment !== '');
  const directories = isDirectory ? segments : segments.slice(0, -1);
  if (directories.some((segment) => rebuildable.has(segment))) return [];
  if (isDirectory) {
    const files = await filesUnder(root, ignoredPath.slice(0, -1), MAX_FILES_PER_IGNORED_DIR);
    return files.length > MAX_FILES_PER_IGNORED_DIR ? [ignoredPath] : files;
  }
  if (!rebuildable.has(segments.at(-1) ?? '')) return [ignoredPath];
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
      if (!entry.isDirectory()) files.push(path);
      else if (!rebuildable.has(entry.name)) pending.push(path);
    }
  }
  return files.toSorted();
}

async function hiddenEdits(git: ProjectGit, root: string): Promise<readonly string[]> {
  const hidden = hiddenIndexEntries(await git.read(['ls-files', '-v', '-s', '-z'], root));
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
