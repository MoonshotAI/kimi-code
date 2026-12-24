import { realpath } from 'node:fs/promises';

import { basename, dirname, join, resolve } from 'pathe';

const FOLDS_CASE = process.platform === 'darwin' || process.platform === 'win32';

export interface ResolvedPath {
  readonly path: string;
  readonly present: boolean;
}

export async function resolveExisting(path: string): Promise<ResolvedPath> {
  const absolute = resolve(path);
  try {
    return { path: resolve(await realpath(absolute)), present: true };
  } catch {
    const parent = dirname(absolute);
    if (parent === absolute) return { path: absolute, present: false };
    return { path: join((await resolveExisting(parent)).path, basename(absolute)), present: false };
  }
}

export function comparablePath(path: string): string {
  const normalized = path.normalize('NFC');
  return FOLDS_CASE ? normalized.toLowerCase() : normalized;
}

export async function pathKey(path: string): Promise<string> {
  return comparablePath((await resolveExisting(path)).path);
}

export function containsPath(directory: string, path: string): boolean {
  return path === directory || path.startsWith(directory.endsWith('/') ? directory : `${directory}/`);
}

export function isMissingError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}
