import { lstat, readlink, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, normalize, relative, resolve } from 'pathe';

const MAX_LINKS = 32;

export function isInsideDir(targetPath: string, dirPath: string): boolean {
  return isSameOrInsidePath(targetPath, dirPath) && relative(normalize(dirPath), normalize(targetPath)) !== '';
}

export function isSameOrInsidePath(targetPath: string, rootPath: string): boolean {
  const rel = relative(normalize(rootPath), normalize(targetPath));
  return rel === '' || (rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel));
}

export async function canonicalPath(path: string): Promise<string> {
  let current = normalize(path);
  const tail: string[] = [];
  let links = 0;
  for (;;) {
    try {
      return join(normalize(await realpath(current)), ...tail.toReversed());
    } catch {
      const target = await readLinkOrUndefined(current);
      if (target !== undefined && links < MAX_LINKS) {
        links += 1;
        current = resolve(dirname(current), target);
        continue;
      }
      const parent = dirname(current);
      if (parent === current) return join(current, ...tail.toReversed());
      tail.push(basename(current));
      current = parent;
    }
  }
}

async function readLinkOrUndefined(path: string): Promise<string | undefined> {
  try {
    return (await lstat(path)).isSymbolicLink() ? await readlink(path) : undefined;
  } catch {
    return undefined;
  }
}
