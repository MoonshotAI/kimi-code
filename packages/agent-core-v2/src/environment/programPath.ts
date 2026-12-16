import { accessSync, constants as fsConstants, statSync } from 'node:fs';
import { delimiter, isAbsolute, join, resolve, sep } from 'node:path';

const MAX_CACHED_PROGRAM_PATHS = 256;
const programPathCache = new Map<string, string>();

function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isInsideCwd(path: string, cwd: string): boolean {
  const fold = (value: string): string => (process.platform === 'win32' ? value.toLowerCase() : value);
  const relativeCwd = fold(resolve(cwd));
  const resolved = fold(resolve(path));
  return resolved === relativeCwd || resolved.startsWith(relativeCwd + sep);
}

function assertOutsideCwd(targetPath: string, cwd: string, program: string): void {
  if (isInsideCwd(targetPath, cwd)) {
    throw new Error(
      `launcher command "${program}" resolves inside the working directory; refusing cwd match`,
    );
  }
}

export function resolveProgramPath(
  program: string,
  options?: { readonly cwd?: string; readonly pathEnv?: string },
): string {
  if (program.length === 0 || program.trim().length === 0) {
    throw new Error('launcher command must be a non-empty program name or absolute path');
  }
  const cwd = options?.cwd ?? process.cwd();
  if (program.includes('/') || program.includes('\\')) {
    if (!isAbsolute(program)) {
      throw new Error(`launcher command "${program}" must be an absolute path`);
    }
    if (!isExecutableFile(program)) {
      throw new Error(`launcher command "${program}" is not an executable file`);
    }
    assertOutsideCwd(program, cwd, program);
    return program;
  }
  const pathEnv = options?.pathEnv ?? process.env['PATH'] ?? '';
  const pathext =
    process.platform === 'win32'
      ? (process.env['PATHEXT'] ?? '.EXE;.CMD;.BAT;.COM')
      : '';
  const cacheKey = JSON.stringify([process.platform, pathext, pathEnv, program]);
  const cached = programPathCache.get(cacheKey);
  if (cached !== undefined) {
    assertOutsideCwd(cached, cwd, program);
    return cached;
  }
  const extensions = process.platform === 'win32' ? pathext.split(';') : [''];
  const hasExecutableExtension = process.platform === 'win32' && extensions.some(
    (extension) => extension.length > 0 && program.toLowerCase().endsWith(extension.toLowerCase()),
  );
  const candidateNames = hasExecutableExtension
    ? [program]
    : extensions.map((extension) => program + extension.toLowerCase());
  for (const entry of pathEnv.split(delimiter)) {
    if (entry.length === 0 || !isAbsolute(entry)) continue;
    for (const name of candidateNames) {
      const candidate = join(entry, name);
      if (!isExecutableFile(candidate)) continue;
      assertOutsideCwd(candidate, cwd, program);
      if (programPathCache.size >= MAX_CACHED_PROGRAM_PATHS) {
        const oldest = programPathCache.keys().next().value;
        if (oldest !== undefined) programPathCache.delete(oldest);
      }
      programPathCache.set(cacheKey, candidate);
      return candidate;
    }
  }
  throw new Error(`launcher command "${program}" was not found on PATH`);
}

export function invalidateProgramPathCache(resolvedPath?: string): void {
  if (resolvedPath === undefined) {
    programPathCache.clear();
    return;
  }
  const fold = (value: string): string => (process.platform === 'win32' ? value.toLowerCase() : value);
  const target = fold(resolvedPath);
  for (const [key, cached] of programPathCache) {
    if (fold(cached) === target) programPathCache.delete(key);
  }
}
