import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { GIT_SLOW_TIMEOUT_MS, git, type GitOptions } from './git';
import { TOWER_ROOT } from './paths';

export interface BaseDirtyEntry {
  readonly path: string;
  readonly unmerged: boolean;
}

const UNMERGED_CODES = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);
const ADD_PATHS_CHUNK = 100;

export async function listBaseDirtyEntries(
  cwd: string,
  options: GitOptions = {},
): Promise<readonly BaseDirtyEntry[]> {
  const out = await git(
    cwd,
    ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=normal'],
    { timeoutMs: GIT_SLOW_TIMEOUT_MS, ...options },
  );
  const entries: BaseDirtyEntry[] = [];
  for (const record of out.split('\0')) {
    if (record.length < 4) continue;
    const code = record.slice(0, 2);
    const raw = record.slice(3).replace(/\/+$/, '');
    if (raw.length === 0 || raw.split('/').includes(TOWER_ROOT)) continue;
    entries.push({ path: raw, unmerged: UNMERGED_CODES.has(code) });
  }
  return entries;
}

export async function snapshotBaseWip(
  cwd: string,
  base: string,
  paths: readonly string[],
  message: string,
  options: GitOptions = {},
): Promise<string | null> {
  if (paths.length === 0) return null;
  const slowOptions: GitOptions = { timeoutMs: GIT_SLOW_TIMEOUT_MS, ...options };
  const topLevel = await git(cwd, ['rev-parse', '--show-toplevel'], slowOptions);
  const baseTip = await git(topLevel, ['rev-parse', base], slowOptions);
  const indexDir = await mkdtemp(join(tmpdir(), 'tower-wip-index-'));
  const env = {
    GIT_INDEX_FILE: join(indexDir, 'index'),
    GIT_LITERAL_PATHSPECS: '1',
  };
  const indexOptions: GitOptions = { ...slowOptions, env };
  try {
    await git(topLevel, ['read-tree', baseTip], indexOptions);
    for (let i = 0; i < paths.length; i += ADD_PATHS_CHUNK) {
      await git(topLevel, ['add', '-A', '--', ...paths.slice(i, i + ADD_PATHS_CHUNK)], indexOptions);
    }
    const tree = await git(topLevel, ['write-tree'], indexOptions);
    const baseTree = await git(topLevel, ['rev-parse', `${baseTip}^{tree}`], slowOptions);
    if (tree === baseTree) return null;
    return await git(topLevel, ['commit-tree', tree, '-p', baseTip, '-m', message], indexOptions);
  } finally {
    await rm(indexDir, { recursive: true, force: true });
  }
}
