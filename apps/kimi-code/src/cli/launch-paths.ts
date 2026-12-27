import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { homeRelativePath } from '@moonshot-ai/agent-core-v2/_base/utils/paths';
import { resolve } from 'pathe';

import type { CLIOptions } from './options';

export function resolveLaunchPaths(
  opts: Pick<CLIOptions, 'agentFiles' | 'skillsDirs'>,
  launchDir: string,
): { readonly agentFiles: string[]; readonly skillDirs: string[] } {
  const checkoutRoot = findCheckoutRoot(launchDir) ?? launchDir;
  return {
    agentFiles: opts.agentFiles.map((file) => resolveFrom(launchDir, file)),
    skillDirs: opts.skillsDirs.map((dir) => resolveFrom(checkoutRoot, dir)),
  };
}

export function resolveAdditionalDirs(
  addDirs: readonly string[] | undefined,
  launchDir: string,
): string[] | undefined {
  if (addDirs === undefined || addDirs.length === 0) return undefined;
  return addDirs.map((dir) => resolveFrom(launchDir, dir));
}

function resolveFrom(base: string, path: string): string {
  return homeRelativePath(path, homedir()) === undefined ? resolve(base, path) : path;
}

function findCheckoutRoot(dir: string): string | undefined {
  if (existsSync(join(dir, '.git'))) return dir;
  const parent = dirname(dir);
  return parent === dir ? undefined : findCheckoutRoot(parent);
}
