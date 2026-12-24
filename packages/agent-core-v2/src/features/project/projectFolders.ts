import type { Stats } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { extname, isAbsolute, join, normalize, resolve } from 'pathe';

import { Error2, ErrorCodes } from '#/errors';

import { canonicalPath, isSameOrInsidePath } from './projectPaths';
import type { ProjectFileEntry, ProjectFolderEntry } from './projectTypes';

const MAX_CHILDREN = 10_000;
const STAT_BATCH = 32;
const HIDDEN_NAMES: ReadonlySet<string> = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jsonl': 'application/x-ndjson; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8',
  '.toml': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.ts': 'text/typescript; charset=utf-8',
  '.tsx': 'text/typescript; charset=utf-8',
  '.jsx': 'text/javascript; charset=utf-8',
  '.vue': 'text/plain; charset=utf-8',
  '.py': 'text/x-python; charset=utf-8',
  '.sh': 'text/x-shellscript; charset=utf-8',
  '.sql': 'application/sql; charset=utf-8',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.zip': 'application/zip',
};

export function inferMimeType(fileName: string): string {
  return MIME_BY_EXT[extname(fileName).toLowerCase()] ?? 'application/octet-stream';
}

export function entryRoot(entry: ProjectFileEntry, workspacePath: string | undefined): string {
  if (entry.kind !== 'file' && entry.kind !== 'folder') {
    throw new Error2(ErrorCodes.FILE_NOT_FOUND, `"${entry.name}" is not a file or folder`);
  }
  if (isAbsolute(entry.path) || workspacePath === undefined) return normalize(entry.path);
  return resolve(workspacePath, entry.path);
}

export async function withDiskState(
  entry: ProjectFileEntry,
  workspacePath: string | undefined,
): Promise<ProjectFileEntry> {
  if (entry.kind !== 'file' && entry.kind !== 'folder') return entry;
  const path = entryRoot(entry, workspacePath);
  const info = await statOrUndefined(path);
  if (info === undefined || info.isDirectory() !== (entry.kind === 'folder')) {
    return { ...entry, missing: true };
  }
  return entry.kind === 'folder'
    ? { ...entry, childCount: await countChildren(path) }
    : { ...entry, size: info.size };
}

export async function resolveInEntry(
  root: string,
  subPath: string | undefined,
): Promise<string> {
  const relative = (subPath ?? '').trim();
  if (relative.includes('\0') || isAbsolute(relative) || relative.split(/[\\/]/).includes('..')) {
    throw escapes(relative);
  }
  const [target, canonicalRoot] = await Promise.all([
    canonicalPath(join(root, relative)),
    canonicalPath(root),
  ]);
  if (!isSameOrInsidePath(target, canonicalRoot)) throw escapes(relative);
  if ((await statOrUndefined(target)) === undefined) {
    throw new Error2(ErrorCodes.FILE_NOT_FOUND, `"${relative || root}" does not exist`);
  }
  return target;
}

export async function listFolder(
  root: string,
  subPath: string | undefined,
): Promise<readonly ProjectFolderEntry[]> {
  const dir = await resolveInEntry(root, subPath);
  const canonicalRoot = await canonicalPath(root);
  const names = await childNames(dir);
  const entries: ProjectFolderEntry[] = [];
  const prefix = normalize((subPath ?? '').trim() || '.');
  for (let index = 0; index < names.length; index += STAT_BATCH) {
    const batch = await Promise.all(
      names.slice(index, index + STAT_BATCH).map(async (name) => {
        const path = join(dir, name);
        const info = await statOrUndefined(path);
        if (info === undefined || !(info.isDirectory() || info.isFile())) return undefined;
        if (!isSameOrInsidePath(await canonicalPath(path), canonicalRoot)) return undefined;
        return {
          name,
          path: join(prefix, name),
          isDirectory: info.isDirectory(),
          ...(info.isDirectory()
            ? { childCount: await countChildren(path) }
            : { size: info.size, mimeType: inferMimeType(name) }),
          updatedAt: Math.round(info.mtimeMs),
        };
      }),
    );
    entries.push(...batch.filter((entry) => entry !== undefined));
  }
  return entries.toSorted((a, b) =>
    a.isDirectory === b.isDirectory ? a.name.localeCompare(b.name) : a.isDirectory ? -1 : 1,
  );
}

async function childNames(dir: string): Promise<readonly string[]> {
  let names: readonly string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOTDIR') throw new Error2(ErrorCodes.REQUEST_INVALID, 'Not a folder');
    if (code === 'EACCES' || code === 'EPERM') {
      throw new Error2(ErrorCodes.FS_PERMISSION_DENIED, 'The folder cannot be read');
    }
    throw error;
  }
  return names.filter((name) => !HIDDEN_NAMES.has(name)).slice(0, MAX_CHILDREN);
}

async function countChildren(dir: string): Promise<number> {
  return childNames(dir).then(
    (names) => names.length,
    () => 0,
  );
}

async function statOrUndefined(path: string): Promise<Stats | undefined> {
  return stat(path).catch(() => undefined);
}

function escapes(path: string): Error2 {
  return new Error2(ErrorCodes.FS_PATH_ESCAPES, `"${path}" is outside the folder`);
}
