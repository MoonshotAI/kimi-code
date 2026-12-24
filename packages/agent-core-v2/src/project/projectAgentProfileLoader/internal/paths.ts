import { isAbsolute, join, resolve } from 'pathe';

import { homeRelativePath } from '#/_base/utils/paths';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { HostFsError, OsFsErrors } from '#/os/interface/hostFsErrors';

export function resolveAgentPath(path: string, baseDir: string, osHomeDir: string): string {
  const inHome = homeRelativePath(path, osHomeDir);
  if (inHome !== undefined) return inHome === '' ? osHomeDir : join(osHomeDir, inHome);
  if (isAbsolute(path)) return path;
  return resolve(baseDir, path);
}

export async function isDirectoryPath(fs: IHostFileSystem, p: string): Promise<boolean> {
  try {
    const resolved = await fs.realpath(p);
    return (await fs.stat(resolved)).isDirectory;
  } catch (error) {
    if (isMissingPathError(error)) return false;
    throw error;
  }
}

export async function isFilePath(fs: IHostFileSystem, p: string): Promise<boolean> {
  try {
    const resolved = await fs.realpath(p);
    return (await fs.stat(resolved)).isFile;
  } catch (error) {
    if (isMissingPathError(error)) return false;
    throw error;
  }
}

export async function pathExists(fs: IHostFileSystem, p: string): Promise<boolean> {
  try {
    await fs.stat(p);
    return true;
  } catch (error) {
    if (isMissingPathError(error)) return false;
    throw error;
  }
}

function isMissingPathError(error: unknown): boolean {
  return (
    error instanceof HostFsError &&
    (error.code === OsFsErrors.codes.OS_FS_NOT_FOUND ||
      error.code === OsFsErrors.codes.OS_FS_NOT_DIRECTORY)
  );
}
