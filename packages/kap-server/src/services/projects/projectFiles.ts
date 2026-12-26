import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath, type FileHandle } from 'node:fs/promises';
import { basename, isAbsolute, relative, sep } from 'node:path';

import {
  Error2,
  ErrorCodes,
  inferMimeType,
  resolveMadeFile,
  type IProjectStoreService,
  type KimiProjectMeta,
  type ProjectFileEntry,
  type ProjectFolderEntry,
} from '@moonshot-ai/agent-core-v2';

const UNKNOWN_MIME_TYPE = 'application/octet-stream';
const SEARCH_MAX_DEPTH = 6;
const SEARCH_MAX_FOLDERS = 2000;
const SEARCH_SKIPPED_FOLDERS: ReadonlySet<string> = new Set(['.git', 'node_modules']);

export interface ProjectFileContent {
  readonly name: string;
  readonly mimeType: string;
  readonly size: number;
  readonly etag: string;
  body(): Buffer | NodeJS.ReadableStream;
  discard(): Promise<void>;
}

export interface ProjectFileSearchHit {
  readonly fileId: string;
  readonly path?: string;
  readonly name: string;
  readonly isDirectory: boolean;
  readonly size?: number;
  readonly updatedAt: number;
}

export function requireProjectFile(meta: KimiProjectMeta, fileId: string): ProjectFileEntry {
  const entry = meta.files.find((file) => file.id === fileId);
  if (entry === undefined) throw fileNotFound(fileId);
  return entry;
}

export function requireProjectFolder(meta: KimiProjectMeta, fileId: string): ProjectFileEntry {
  const entry = requireProjectFile(meta, fileId);
  if (entry.kind !== 'folder') {
    throw new Error2(ErrorCodes.REQUEST_INVALID, `Project file "${fileId}" is not a folder`);
  }
  return entry;
}

export function folderSubPath(raw: string | undefined): string | undefined {
  if (raw === undefined || raw === '') return undefined;
  const segments = raw.split(/[\\/]/);
  if (isAbsolute(raw) || /^[A-Za-z]:/.test(raw) || raw.includes('\0') || segments.includes('..')) {
    throw pathEscapes(raw);
  }
  return raw;
}

export async function openProjectFileContent(
  store: IProjectStoreService,
  meta: KimiProjectMeta,
  fileId: string,
  options: { readonly path?: string; readonly head?: number },
): Promise<ProjectFileContent> {
  const subPath = folderSubPath(options.path);
  const made = await resolveMadeFile(store, meta.id, fileId, subPath);
  if (made !== undefined) {
    const label = subPath ?? basename(made.target);
    return openFile(await insideOf(made.root, made.target, label), basename(made.target), undefined, options.head);
  }
  if (subPath !== undefined) {
    const folder = requireProjectFolder(meta, fileId);
    const target = await store.resolveFilePath(meta.id, fileId, subPath);
    return openFile(await insideOf(folder.path, target, subPath), basename(target), undefined, options.head);
  }

  const entry = meta.files.find((file) => file.id === fileId);
  if (entry?.kind === 'folder') {
    throw new Error2(ErrorCodes.OS_FS_IS_DIRECTORY, `Project file "${fileId}" is a folder`);
  }
  const resolved = await store.resolveFileContent(meta.id, fileId);
  if (resolved === undefined) throw fileNotFound(fileId);
  if (resolved.textContent !== undefined) {
    return bytesContent(resolved.name, resolved.mimeType, Buffer.from(resolved.textContent, 'utf8'), options.head);
  }
  if (resolved.absolutePath === undefined) throw fileNotFound(fileId);
  const path =
    resolved.source === 'output'
      ? await insideOf(store.pathsOf(meta.id).outputsDir, resolved.absolutePath, resolved.name)
      : await realPathOf(resolved.absolutePath, resolved.name);
  return openFile(path, basename(resolved.absolutePath), resolved.mimeType, options.head, resolved.name);
}

export function sortFolderEntries(entries: readonly ProjectFolderEntry[]): ProjectFolderEntry[] {
  return entries.toSorted((a, b) =>
    a.isDirectory === b.isDirectory
      ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
      : Number(b.isDirectory) - Number(a.isDirectory),
  );
}

export async function searchProjectFiles(
  store: IProjectStoreService,
  meta: KimiProjectMeta,
  query: string,
  limit: number,
): Promise<ProjectFileSearchHit[]> {
  const needle = query.trim().toLowerCase();
  if (needle === '') return [];
  const hits: ProjectFileSearchHit[] = [];
  for (const file of meta.files) {
    if (hits.length >= limit) return hits;
    if (file.name.toLowerCase().includes(needle)) {
      hits.push({
        fileId: file.id,
        name: file.name,
        isDirectory: file.kind === 'folder',
        size: file.size,
        updatedAt: file.updatedAt,
      });
    }
  }

  let level = meta.files
    .filter((file) => file.kind === 'folder' && file.missing !== true)
    .map((file) => ({ fileId: file.id, path: undefined as string | undefined }));
  let visited = 0;
  for (let depth = 1; depth <= SEARCH_MAX_DEPTH && level.length > 0; depth += 1) {
    const next: typeof level = [];
    for (const folder of level) {
      if (visited >= SEARCH_MAX_FOLDERS) return hits;
      visited += 1;
      for (const child of await readableEntries(store, meta.id, folder.fileId, folder.path)) {
        if (child.name.toLowerCase().includes(needle)) {
          hits.push({
            fileId: folder.fileId,
            path: child.path,
            name: child.name,
            isDirectory: child.isDirectory,
            size: child.size,
            updatedAt: child.updatedAt,
          });
          if (hits.length >= limit) return hits;
        }
        if (child.isDirectory && !SEARCH_SKIPPED_FOLDERS.has(child.name)) {
          next.push({ fileId: folder.fileId, path: child.path });
        }
      }
    }
    level = next;
  }
  return hits;
}

async function readableEntries(
  store: IProjectStoreService,
  projectId: string,
  fileId: string,
  path: string | undefined,
): Promise<readonly ProjectFolderEntry[]> {
  try {
    return sortFolderEntries(await store.listFileEntries(projectId, fileId, path));
  } catch (error) {
    if (isUnreadableFolder(error)) return [];
    throw error;
  }
}

function isUnreadableFolder(error: unknown): boolean {
  if (error instanceof Error2) {
    return (
      error.code === ErrorCodes.FILE_NOT_FOUND ||
      error.code === ErrorCodes.FS_PATH_ESCAPES ||
      error.code === ErrorCodes.FS_PATH_NOT_FOUND ||
      error.code === ErrorCodes.OS_FS_NOT_FOUND ||
      error.code === ErrorCodes.OS_FS_NOT_DIRECTORY ||
      error.code === ErrorCodes.OS_FS_PERMISSION_DENIED
    );
  }
  return ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes(errnoOf(error) ?? '');
}

async function realPathOf(path: string, label: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    throw fileError(error, label);
  }
}

async function insideOf(root: string, target: string, label: string): Promise<string> {
  const realRoot = await realPathOf(root, label);
  const realTarget = await realPathOf(target, label);
  const rel = relative(realRoot, realTarget);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw pathEscapes(label);
  return realTarget;
}

async function openFile(
  realPath: string,
  fileName: string,
  storedMimeType: string | undefined,
  head: number | undefined,
  displayName = fileName,
): Promise<ProjectFileContent> {
  let handle: FileHandle;
  try {
    handle = await open(
      realPath,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
  } catch (error) {
    throw fileError(error, displayName);
  }
  try {
    const info = await handle.stat({ bigint: true });
    if (info.isDirectory()) {
      throw new Error2(ErrorCodes.OS_FS_IS_DIRECTORY, `"${displayName}" is a folder`);
    }
    if (!info.isFile()) throw fileNotFound(displayName);
    const size = Math.min(Number(info.size), head ?? Number.MAX_SAFE_INTEGER);
    return {
      name: displayName,
      mimeType: contentTypeOf(fileName, storedMimeType),
      size,
      etag: etagOf(`${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`, head),
      body: () => (size === 0 ? emptyBody(handle) : handle.createReadStream({ start: 0, end: size - 1 })),
      discard: () => handle.close(),
    };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

function emptyBody(handle: FileHandle): Buffer {
  void handle.close();
  return Buffer.alloc(0);
}

function bytesContent(
  name: string,
  mimeType: string,
  bytes: Buffer,
  head: number | undefined,
): ProjectFileContent {
  const body = head === undefined ? bytes : bytes.subarray(0, head);
  return {
    name,
    mimeType,
    size: body.byteLength,
    etag: etagOf(createHash('sha256').update(bytes).digest('hex'), head),
    body: () => body,
    discard: () => Promise.resolve(),
  };
}

function etagOf(identity: string, head: number | undefined): string {
  const hash = createHash('sha256')
    .update(head === undefined ? identity : `${identity}:head=${head}`)
    .digest('hex');
  return `"${hash.slice(0, 32)}"`;
}

export function matchesEtag(ifNoneMatch: unknown, etag: string): boolean {
  if (typeof ifNoneMatch !== 'string') return false;
  return ifNoneMatch
    .split(',')
    .map((value) => value.trim().replace(/^W\//, ''))
    .some((value) => value === '*' || value === etag);
}

function contentTypeOf(fileName: string, storedMimeType: string | undefined): string {
  const inferred = inferMimeType(fileName);
  return inferred === UNKNOWN_MIME_TYPE ? (storedMimeType ?? UNKNOWN_MIME_TYPE) : inferred;
}

function fileError(error: unknown, label: string): unknown {
  const code = errnoOf(error);
  if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP') return fileNotFound(label);
  if (code === 'EACCES' || code === 'EPERM') {
    return new Error2(ErrorCodes.OS_FS_PERMISSION_DENIED, `"${label}" may not be read`);
  }
  return error;
}

function errnoOf(error: unknown): string | undefined {
  const code = (error as { readonly code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

function fileNotFound(label: string): Error2 {
  return new Error2(ErrorCodes.FILE_NOT_FOUND, `Project file "${label}" not found`);
}

function pathEscapes(path: string): Error2 {
  return new Error2(ErrorCodes.FS_PATH_ESCAPES, `path "${path}" is outside the project file`);
}
