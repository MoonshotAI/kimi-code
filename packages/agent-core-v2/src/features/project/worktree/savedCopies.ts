import { cp, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { splitNul } from '#/features/worktree/app/worktreePorcelain';

import type { WorktreeFileStamp } from '../projectWorktrees';
import type { ProjectGit } from './projectGit';
import { DELETED_FILE, filesUnder, stampOf } from './worktreeFiles';
import { exists } from './worktreeSubmodules';

export interface SaveCopiesInput {
  readonly savedDir: string;
  readonly name: string;
  readonly worktreePath: string;
  readonly branch?: string;
  readonly head?: string;
  readonly files: readonly WorktreeFileStamp[];
  readonly autostash?: string;
  readonly savedAt: number;
}

export async function saveCopies(git: ProjectGit, input: SaveCopiesInput): Promise<string> {
  const { worktreePath, files } = input;
  const target = await claimFolder(input.savedDir, input.name);
  try {
    if (input.head !== undefined) {
      await writePatch(git, worktreePath, join(target, 'changes.patch'), ['HEAD']);
      await writePatch(git, worktreePath, join(target, 'staged.patch'), ['--cached', 'HEAD']);
    }
    if (input.autostash !== undefined) {
      await writePatch(git, worktreePath, join(target, 'autostash.patch'), [`${input.autostash}^1`, input.autostash]);
    }
    for (const file of files) {
      if (file.sha256 === DELETED_FILE) continue;
      const path = withoutTrailingSlash(file.path);
      await copyEntry(worktreePath, join(target, 'files'), path);
      const copied = await sameContent(worktreePath, join(target, 'files'), path);
      if (!copied || (await stampOf(worktreePath, path)) !== file.sha256) {
        throw new Error(`${path} changed while it was being saved.`);
      }
    }
    const manifest = {
      version: 1,
      worktree: worktreePath,
      branch: input.branch,
      commit: input.head,
      autostash: input.autostash,
      files,
      savedAt: new Date(input.savedAt).toISOString(),
    };
    await writeFile(join(target, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    return target;
  } catch (error) {
    await rm(target, { recursive: true, force: true });
    throw error;
  }
}

export async function carryUncommitted(
  git: ProjectGit,
  mainPath: string,
  worktreePath: string,
): Promise<{ readonly applied: boolean; readonly files: readonly string[] }> {
  const staging = await mkdtemp(join(tmpdir(), 'kimi-worktree-'));
  try {
    const patch = join(staging, 'changes.patch');
    await writePatch(git, mainPath, patch, ['HEAD']);
    if ((await stat(patch)).size > 0) {
      const applied = await git.run(['apply', '--whitespace=nowarn', '--', patch], worktreePath);
      if (applied.exitCode !== 0) return { applied: false, files: [] };
    }
    const tracked = splitNul(await git.read(['diff', '--name-only', '--no-renames', '-z', 'HEAD'], mainPath));
    const untracked = splitNul(await git.read(['ls-files', '-z', '--others', '--exclude-standard'], mainPath));
    const copied: string[] = [];
    for (const file of untracked) {
      if (file.endsWith('/') || (await exists(join(worktreePath, file)))) continue;
      await copyEntry(mainPath, worktreePath, file);
      copied.push(file);
    }
    return { applied: true, files: [...tracked, ...copied] };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function writePatch(
  git: ProjectGit,
  cwd: string,
  output: string,
  range: readonly string[],
): Promise<void> {
  const format = ['--binary', '--no-ext-diff', '--no-textconv', '--no-color', '--src-prefix=a/', '--dst-prefix=b/'];
  await git.read(['diff', ...format, '--ignore-submodules=all', `--output=${output}`, ...range], cwd);
}

async function claimFolder(parent: string, name: string): Promise<string> {
  await mkdir(parent, { recursive: true });
  for (let attempt = 1; ; attempt++) {
    const target = join(parent, attempt === 1 ? name : `${name}-${attempt}`);
    try {
      await mkdir(target);
      return target;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
}

async function copyEntry(fromRoot: string, toRoot: string, path: string): Promise<void> {
  const target = join(toRoot, path);
  await mkdir(dirname(target), { recursive: true });
  await cp(join(fromRoot, path), target, {
    recursive: true,
    verbatimSymlinks: true,
    preserveTimestamps: true,
    errorOnExist: true,
    force: false,
  });
}

async function sameContent(fromRoot: string, toRoot: string, path: string): Promise<boolean> {
  const [source, copy] = await Promise.all([stampOf(fromRoot, path), stampOf(toRoot, path)]);
  if (!source.startsWith('dir:')) return source === copy;
  const files = await filesUnder(fromRoot, path, Number.POSITIVE_INFINITY);
  if (files.join('\0') !== (await filesUnder(toRoot, path, Number.POSITIVE_INFINITY)).join('\0')) return false;
  for (const file of files) {
    if ((await stampOf(fromRoot, file)) !== (await stampOf(toRoot, file))) return false;
  }
  return true;
}

function withoutTrailingSlash(path: string): string {
  return path.endsWith('/') ? path.slice(0, -1) : path;
}
