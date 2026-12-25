import { accessSync, constants as fsConstants, statSync } from 'node:fs';
import { delimiter, isAbsolute, join, resolve, sep, win32 } from 'node:path';

const MAX_REMEMBERED_PROGRAMS = 64;
const rememberedPrograms = new Map<string, string>();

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

export function windowsSystemProgram(...segments: readonly string[]): string {
  const systemRoot = process.env['SystemRoot'];
  const root = systemRoot !== undefined && win32.isAbsolute(systemRoot) ? systemRoot : 'C:\\Windows';
  return win32.join(root, 'System32', ...segments);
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
    if (isInsideCwd(program, cwd)) {
      throw new Error(`launcher command "${program}" resolves inside the working directory; refusing cwd match`);
    }
    return program;
  }
  const found = findOnPath(program, options?.pathEnv);
  if (found === undefined) {
    throw new Error(`launcher command "${program}" was not found on PATH`);
  }
  if (isInsideCwd(found, cwd)) {
    throw new Error(`launcher command "${program}" resolves inside the working directory; refusing cwd match`);
  }
  return found;
}

// Given a bare name, Windows starts a file in the working directory before it looks at PATH.
// Other systems search only PATH, so there the name itself is enough.
export function installedProgram(program: string, pathEnv?: string): string | undefined {
  return process.platform === 'win32' ? findOnPath(program, pathEnv) : program;
}

function findOnPath(program: string, pathEnv = process.env['PATH'] ?? ''): string | undefined {
  const pathExt = process.platform === 'win32' ? (process.env['PATHEXT'] ?? '.EXE;.CMD;.BAT;.COM') : '';
  const key = `${program}\0${pathExt}\0${pathEnv}`;
  const remembered = rememberedPrograms.get(key);
  if (remembered !== undefined && isExecutableFile(remembered)) return remembered;
  const found = scanPath(program, pathEnv, pathExt);
  if (found === undefined) {
    rememberedPrograms.delete(key);
    return undefined;
  }
  if (rememberedPrograms.size >= MAX_REMEMBERED_PROGRAMS) rememberedPrograms.clear();
  rememberedPrograms.set(key, found);
  return found;
}

function scanPath(program: string, pathEnv: string, pathExt: string): string | undefined {
  const extensions = process.platform === 'win32' ? pathExt.split(';') : [''];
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
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return undefined;
}
