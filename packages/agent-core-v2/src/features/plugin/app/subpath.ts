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
  const trimmed = raw.trim();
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
  const withoutTrailingSlashes = trimmed.replace(/\/+$/, '');
  if (withoutTrailingSlashes.length === 0) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Invalid plugin subdirectory path "${raw}"`,
      { details: { subpath: raw } },
    );
  }
  const segments = withoutTrailingSlashes.split('/');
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
  options?: { readonly allowSingleRootWrapper?: boolean },
): Promise<string> {
  const normalized = normalizePluginSubpath(subpath);
  const containerReal = await realpath(containerRoot);
  const segments = normalized.split('/');

  let candidateDir = await findCandidateSubdir(containerReal, segments);
  if (candidateDir === undefined && options?.allowSingleRootWrapper === true) {
    const entries = await readdir(containerReal, { withFileTypes: true });
    const meaningful = entries.filter(
      (entry) => entry.name !== '__MACOSX' && entry.name !== '.DS_Store',
    );
    if (meaningful.length === 1 && meaningful[0]!.isDirectory()) {
      const wrapperPath = path.join(containerReal, meaningful[0]!.name);
      const wrapperReal = await realpath(wrapperPath);
      if (isStrictlyInside(containerReal, wrapperReal)) {
        candidateDir = await findCandidateSubdir(wrapperReal, segments);
      }
    }
  }

  if (candidateDir === undefined) {
    throw new Error2(
      ErrorCodes.PLUGIN_LOAD_FAILED,
      `Plugin subdirectory "${normalized}" does not exist in source`,
      { details: { subpath: normalized } },
    );
  }

  let targetReal: string;
  try {
    targetReal = await realpath(candidateDir);
  } catch (error) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Plugin subdirectory "${normalized}" could not be resolved`,
      { cause: error, details: { subpath: normalized } },
    );
  }

  if (!isStrictlyInside(containerReal, targetReal)) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Plugin subdirectory "${normalized}" escapes source root`,
      { details: { subpath: normalized } },
    );
  }

  const targetStat = await stat(targetReal);
  if (!targetStat.isDirectory()) {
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

async function findCandidateSubdir(
  baseReal: string,
  segments: readonly string[],
): Promise<string | undefined> {
  let current = baseReal;
  for (const segment of segments) {
    const next = path.resolve(current, segment);
    if (!isStrictlyInside(baseReal, next)) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Plugin subdirectory "${segments.join('/')}" escapes source root`,
        { details: { subpath: segments.join('/') } },
      );
    }
    let nextStat;
    try {
      nextStat = await lstat(next);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    if (nextStat.isSymbolicLink()) {
      const linkTarget = await readlink(next);
      const lexicalResolved = path.resolve(path.dirname(next), linkTarget);
      if (lexicalResolved !== baseReal && !isStrictlyInside(baseReal, lexicalResolved)) {
        throw new Error2(
          ErrorCodes.VALIDATION_FAILED,
          `Plugin subdirectory "${segments.join('/')}" escapes source root via symlink`,
          { details: { subpath: segments.join('/') } },
        );
      }
      let realNext: string;
      try {
        realNext = await realpath(next);
      } catch (error) {
        throw new Error2(
          ErrorCodes.VALIDATION_FAILED,
          `Plugin subdirectory "${segments.join('/')}" points to an invalid symlink target`,
          { cause: error, details: { subpath: segments.join('/') } },
        );
      }
      if (!isStrictlyInside(baseReal, realNext)) {
        throw new Error2(
          ErrorCodes.VALIDATION_FAILED,
          `Plugin subdirectory "${segments.join('/')}" escapes source root via symlink`,
          { details: { subpath: segments.join('/') } },
        );
      }
    }
    current = next;
  }
  return current;
}

async function walkSymlinks(containerReal: string, dir: string): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === '.git') continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      const rawLink = await readlink(fullPath);
      const lexicalTarget = path.resolve(dir, rawLink);
      if (lexicalTarget !== containerReal && !isStrictlyInside(containerReal, lexicalTarget)) {
        throw new Error2(
          ErrorCodes.VALIDATION_FAILED,
          `Plugin symlink "${entry.name}" escapes source root`,
          { details: { entry: entry.name } },
        );
      }
      let realTarget: string | undefined;
      try {
        realTarget = await realpath(fullPath);
      } catch {
        realTarget = undefined;
      }
      if (
        realTarget !== undefined &&
        realTarget !== containerReal &&
        !isStrictlyInside(containerReal, realTarget)
      ) {
        throw new Error2(
          ErrorCodes.VALIDATION_FAILED,
          `Plugin symlink "${entry.name}" escapes source root`,
          { details: { entry: entry.name } },
        );
      }
      continue;
    }
    if (entry.isDirectory()) {
      await walkSymlinks(containerReal, fullPath);
    }
  }
}

function isStrictlyInside(parentReal: string, childPath: string): boolean {
  return childPath !== parentReal && childPath.startsWith(parentReal + path.sep);
}
