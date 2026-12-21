import { lstat, readdir, readlink, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

import { Error2, ErrorCodes } from '#/errors';

const WINDOWS_DRIVE_PREFIX_RE = /^[A-Za-z]:/;
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

export function normalizePluginSubpath(raw: string): string {
  if (CONTROL_CHAR_RE.test(raw) || raw.includes('\\')) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Invalid plugin subdirectory path "${raw}"`,
      { details: { subpath: raw } },
    );
  }
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (trimmed.length === 0) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      'Plugin subdirectory path cannot be empty',
      { details: { subpath: raw } },
    );
  }
  if (trimmed.startsWith('/') || WINDOWS_DRIVE_PREFIX_RE.test(trimmed)) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Plugin subdirectory must be a relative path (got "${raw}")`,
      { details: { subpath: raw } },
    );
  }
  const segments = trimmed.split('/');
  for (const segment of segments) {
    if (segment.length === 0 || segment === '.' || segment === '..') {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Invalid plugin subdirectory path "${raw}"`,
        { details: { subpath: raw } },
      );
    }
  }
  return segments.join('/');
}

export async function resolveContainedPluginSubdir(
  containerRoot: string,
  subpath: string,
): Promise<string> {
  const normalized = normalizePluginSubpath(subpath);
  const containerReal = await realpath(containerRoot);
  const segments = normalized.split('/');

  let current = containerReal;
  for (const segment of segments) {
    const next = path.resolve(current, segment);
    if (!isStrictlyInside(containerReal, next)) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Plugin subdirectory "${normalized}" escapes source root`,
        { details: { subpath: normalized } },
      );
    }
    let nextStat;
    try {
      nextStat = await lstat(next);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error2(
          ErrorCodes.PLUGIN_LOAD_FAILED,
          `Plugin subdirectory "${normalized}" does not exist in source`,
          { cause: error, details: { subpath: normalized } },
        );
      }
      throw error;
    }
    if (nextStat.isSymbolicLink()) {
      await assertSymlinkStaysInside(containerReal, next, normalized);
    }
    current = next;
  }

  const targetReal = await realpath(current);
  if (!isStrictlyInside(containerReal, targetReal)) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Plugin subdirectory "${normalized}" escapes source root`,
      { details: { subpath: normalized } },
    );
  }
  if (!(await stat(targetReal)).isDirectory()) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Plugin subdirectory "${normalized}" is not a directory`,
      { details: { subpath: normalized } },
    );
  }

  await assertNoEscapingSymlinks(containerReal, targetReal);
  return targetReal;
}

export async function assertNoEscapingSymlinks(
  containerRoot: string,
  targetDir: string,
): Promise<void> {
  const containerReal = await realpath(containerRoot);
  const targetReal = await realpath(targetDir);
  if (targetReal !== containerReal && !isStrictlyInside(containerReal, targetReal)) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      'Plugin root escapes container root via symlink',
    );
  }
  await walkSymlinks(containerReal, targetReal);
}

async function walkSymlinks(containerReal: string, dir: string): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === '.git') continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      await assertSymlinkStaysInside(containerReal, fullPath, entry.name);
      continue;
    }
    if (entry.isDirectory()) {
      await walkSymlinks(containerReal, fullPath);
    }
  }
}

async function assertSymlinkStaysInside(
  containerReal: string,
  linkPath: string,
  label: string,
): Promise<void> {
  const rawTarget = await readlink(linkPath);
  const lexicalTarget = path.resolve(path.dirname(linkPath), rawTarget);
  if (lexicalTarget !== containerReal && !isStrictlyInside(containerReal, lexicalTarget)) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Plugin symlink "${label}" escapes source root`,
      { details: { entry: label } },
    );
  }
  const realTarget = await realpath(linkPath).catch(() => undefined);
  if (
    realTarget === undefined ||
    (realTarget !== containerReal && !isStrictlyInside(containerReal, realTarget))
  ) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Plugin symlink "${label}" escapes source root`,
      { details: { entry: label } },
    );
  }
}

function isStrictlyInside(parentReal: string, childPath: string): boolean {
  return childPath !== parentReal && childPath.startsWith(parentReal + path.sep);
}
