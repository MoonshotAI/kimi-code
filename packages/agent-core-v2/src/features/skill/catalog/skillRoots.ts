import { promises as fs } from 'node:fs';
import nodePath from 'node:path';
import path from 'pathe';

import { findUpwardRoot, homeRelativePath, isWindowsAbsolutePath } from '#/_base/utils/paths';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';

import type { SkillRoot, SkillSource } from './types';

const USER_BRAND_DIRS = ['skills'] as const;
const USER_GENERIC_DIRS = ['.agents/skills'] as const;
const PROJECT_BRAND_DIRS = ['.kimi-code/skills'] as const;
const PROJECT_GENERIC_DIRS = ['.agents/skills'] as const;

export type SkillRootsFs = Pick<IHostFileSystem, 'stat' | 'realpath'>;

export interface SkillRootsOptions {
  readonly mergeAllAvailableSkills?: boolean;
}

const nodeFs: SkillRootsFs = {
  stat: async (p) => {
    const s = await fs.stat(p);
    return { isFile: s.isFile(), isDirectory: s.isDirectory(), size: s.size };
  },
  realpath: (p) => fs.realpath(p),
};

export async function userRoots(
  homeDir: string,
  osHomeDir: string,
  options: SkillRootsOptions = {},
): Promise<readonly SkillRoot[]> {
  const roots: SkillRoot[] = [];
  const mergeAllAvailableSkills = options.mergeAllAvailableSkills ?? true;
  await pushBrandGroup(nodeFs, roots, USER_BRAND_DIRS, homeDir, 'user', mergeAllAvailableSkills);
  await pushFirstExisting(nodeFs, roots, USER_GENERIC_DIRS, osHomeDir, 'user');
  return roots;
}

export async function projectRoots(
  workDir: string,
  options: SkillRootsOptions = {},
  fs: SkillRootsFs = nodeFs,
): Promise<readonly SkillRoot[]> {
  const projectRoot = await findProjectRoot(fs, workDir);
  const workspaceDir = await realpathOrSelf(fs, projectRoot);
  const roots: SkillRoot[] = [];
  const mergeAllAvailableSkills = options.mergeAllAvailableSkills ?? true;
  await pushBrandGroup(fs, roots, PROJECT_BRAND_DIRS, projectRoot, 'project', mergeAllAvailableSkills, workspaceDir);
  await pushFirstExisting(fs, roots, PROJECT_GENERIC_DIRS, projectRoot, 'project', workspaceDir);
  return roots;
}

export async function projectRootsForDirs(
  workDirs: readonly string[],
  options: SkillRootsOptions = {},
  fs: SkillRootsFs = nodeFs,
): Promise<readonly SkillRoot[]> {
  const roots: SkillRoot[] = [];
  for (const workDir of workDirs) {
    for (const root of await projectRoots(workDir, options, fs)) {
      if (!roots.some((kept) => kept.path === root.path)) roots.push(root);
    }
  }
  return roots;
}

export interface ProjectSkillRootCandidates {
  readonly projectRoot: string;
  readonly candidates: readonly string[];
}

export async function projectSkillRootCandidates(
  workDir: string,
  fs: SkillRootsFs = nodeFs,
): Promise<ProjectSkillRootCandidates> {
  const projectRoot = await realpathOrSelf(fs, await findProjectRoot(fs, workDir));
  return {
    projectRoot,
    candidates: [...PROJECT_BRAND_DIRS, ...PROJECT_GENERIC_DIRS].map((dir) =>
      path.join(projectRoot, dir),
    ),
  };
}

export async function configuredRoots(
  dirs: readonly string[],
  workDirs: readonly string[],
  osHomeDir: string,
  source: SkillSource,
  fs: SkillRootsFs = nodeFs,
): Promise<readonly SkillRoot[]> {
  const roots: SkillRoot[] = [];
  for (const dir of await configuredRootCandidates(dirs, workDirs, osHomeDir, fs)) {
    await pushExistingRoot(fs, roots, dir, source);
  }
  return roots;
}

export async function configuredRootCandidates(
  dirs: readonly string[],
  workDirs: readonly string[],
  osHomeDir: string,
  fs: SkillRootsFs = nodeFs,
): Promise<readonly string[]> {
  const candidates: string[] = [];
  for (const workDir of new Set(workDirs)) {
    const projectRoot = await findProjectRoot(fs, workDir);
    for (const dir of dirs) {
      const candidate = resolveConfiguredDir(dir, projectRoot, osHomeDir);
      if (!candidates.includes(candidate)) candidates.push(candidate);
    }
  }
  return candidates;
}

async function findProjectRoot(fs: SkillRootsFs, workDir: string): Promise<string> {
  const pathApi = isWindowsAbsolutePath(workDir) ? nodePath.win32
    : nodePath.posix.isAbsolute(workDir) ? nodePath.posix
      : nodePath;
  return findUpwardRoot(workDir, '.git', (p) => exists(fs, p), pathApi);
}

async function pushFirstExisting(
  fs: SkillRootsFs,
  out: SkillRoot[],
  dirs: readonly string[],
  base: string,
  source: SkillSource,
  workspaceDir?: string,
): Promise<void> {
  for (const dir of dirs) {
    if (await pushExistingRoot(fs, out, path.join(base, dir), source, workspaceDir)) return;
  }
}

async function pushBrandGroup(
  fs: SkillRootsFs,
  out: SkillRoot[],
  dirs: readonly string[],
  base: string,
  source: SkillSource,
  mergeAllAvailableSkills: boolean,
  workspaceDir?: string,
): Promise<void> {
  if (!mergeAllAvailableSkills) {
    await pushFirstExisting(fs, out, dirs, base, source, workspaceDir);
    return;
  }
  for (const dir of dirs) {
    await pushExistingRoot(fs, out, path.join(base, dir), source, workspaceDir);
  }
}

async function pushExistingRoot(
  fs: SkillRootsFs,
  out: SkillRoot[],
  dir: string,
  source: SkillSource,
  workspaceDir?: string,
): Promise<boolean> {
  if (!(await isDir(fs, dir))) return false;
  const resolved = await realpath(fs, dir);
  if (!out.some((root) => root.path === resolved)) out.push({ path: resolved, source, workspaceDir });
  return true;
}

function resolveConfiguredDir(dir: string, projectRoot: string, osHomeDir: string): string {
  const inHome = homeRelativePath(dir, osHomeDir);
  if (inHome !== undefined) return inHome === '' ? osHomeDir : path.join(osHomeDir, inHome);
  if (path.isAbsolute(dir)) return dir;
  return path.resolve(projectRoot, dir);
}

async function isDir(fs: SkillRootsFs, p: string): Promise<boolean> {
  try {
    return (await fs.stat(p)).isDirectory;
  } catch {
    return false;
  }
}

async function realpath(fs: SkillRootsFs, p: string): Promise<string> {
  return (await fs.realpath(p)).replaceAll('\\', '/');
}

export async function realpathOrSelf(fs: SkillRootsFs, p: string): Promise<string> {
  try {
    return await realpath(fs, p);
  } catch {
    return p.replaceAll('\\', '/');
  }
}

async function exists(fs: SkillRootsFs, p: string): Promise<boolean> {
  try {
    await fs.stat(p);
    return true;
  } catch {
    return false;
  }
}
