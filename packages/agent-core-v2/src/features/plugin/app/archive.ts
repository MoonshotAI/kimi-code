import { createWriteStream } from 'node:fs';
import { chmod, mkdir, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

import { type Entry, fromBuffer as yauzlFromBuffer } from 'yauzl';
import { ZipFile } from 'yazl';

import { Error2, ErrorCodes } from '#/errors';

export const PLUGIN_EXPORT_MAX_BYTES = 20 * 1024 * 1024;

const HTML_PREFIX_RE = /^(?:<!doctype\s+html\b|<html\b|<head\b|<body\b|<meta\b|<title\b|<script\b|<!--[\s\S]*?<html\b)/i;

export function hasZipMagicBytes(buffer: Buffer): boolean {
  return (
    buffer.byteLength >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    ((buffer[2] === 0x03 && buffer[3] === 0x04) ||
      (buffer[2] === 0x05 && buffer[3] === 0x06) ||
      (buffer[2] === 0x07 && buffer[3] === 0x08))
  );
}

export function looksLikeHtmlPayload(buffer: Buffer): boolean {
  if (buffer.byteLength === 0 || hasZipMagicBytes(buffer)) return false;
  const sample = buffer
    .subarray(0, Math.min(buffer.byteLength, 2048))
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trimStart();
  return HTML_PREFIX_RE.test(sample);
}

export function assertValidZipBuffer(buffer: Buffer, sourceUrl?: string): void {
  if (hasZipMagicBytes(buffer)) return;
  if (looksLikeHtmlPayload(buffer)) {
    const prefix = sourceUrl === undefined ? 'URL' : `URL ${sourceUrl}`;
    throw new Error2(
      ErrorCodes.PLUGIN_LOAD_FAILED,
      `${prefix} returned an HTML page (possibly a login page or repository web page) instead of a .zip archive`,
      { details: sourceUrl === undefined ? undefined : { url: sourceUrl } },
    );
  }
}

export async function downloadZip(
  url: string,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<Buffer> {
  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => {
    controller.abort();
  }, 5 * 60 * 1000);
  try {
    const resp = await fetchImpl(url, { signal: signal ?? controller.signal });
    if (!resp.ok) {
      throw new Error2(
        ErrorCodes.PLUGIN_LOAD_FAILED,
        `Failed to download zip: HTTP ${resp.status} ${resp.statusText}`,
        { details: { url, status: resp.status } },
      );
    }
    return Buffer.from(await resp.arrayBuffer());
  } finally {
    clearTimeout(timeoutHandle);
  }
}

export async function extractZip(buffer: Buffer, destDir: string): Promise<string> {
  assertValidZipBuffer(buffer);
  await mkdir(destDir, { recursive: true });
  const destDirResolved = path.resolve(destDir);
  let settled = false;

  await new Promise<void>((resolve, reject) => {
    yauzlFromBuffer(buffer, { lazyEntries: true }, (openErr, zipfile) => {
      if (openErr !== null || zipfile === undefined) {
        reject(
          new Error2(
            ErrorCodes.PLUGIN_LOAD_FAILED,
            `Failed to open zip: ${openErr?.message ?? 'unknown error'}`,
            { cause: openErr ?? undefined },
          ),
        );
        return;
      }

      const onEntry = (entry: Entry): void => {
        const fileName = entry.fileName;
        const destPath = path.resolve(destDir, fileName);

        if (destPath !== destDirResolved && !destPath.startsWith(destDirResolved + path.sep)) {
          if (!settled) {
            settled = true;
            reject(
              new Error2(
                ErrorCodes.PLUGIN_LOAD_FAILED,
                `Path traversal detected in zip entry: ${fileName}`,
                { details: { entry: fileName } },
              ),
            );
          }
          zipfile.close();
          return;
        }

        if (fileName.endsWith('/')) {
          mkdir(destPath, { recursive: true })
            .then(() => {
              zipfile.readEntry();
            })
            .catch((error) => {
              if (!settled) {
                settled = true;
                reject(error);
              }
              zipfile.close();
            });
          return;
        }

        zipfile.openReadStream(entry, (streamErr, stream) => {
          if (streamErr !== null || stream === undefined) {
            if (!settled) {
              settled = true;
              reject(
                new Error2(
                  ErrorCodes.PLUGIN_LOAD_FAILED,
                  `Failed to read ${fileName} from archive: ${streamErr?.message ?? 'unknown error'}`,
                  { cause: streamErr ?? undefined, details: { entry: fileName } },
                ),
              );
            }
            zipfile.close();
            return;
          }

          mkdir(path.dirname(destPath), { recursive: true })
            .then(() => pipeline(stream, createWriteStream(destPath)))
            .then(() => restoreFilePermissions(destPath, entry))
            .then(() => {
              zipfile.readEntry();
            })
            .catch((error) => {
              if (!settled) {
                settled = true;
                reject(error);
              }
              zipfile.close();
            });
        });
      };

      zipfile.on('entry', onEntry);
      zipfile.on('end', () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      });
      zipfile.on('error', (err: Error) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
      zipfile.readEntry();
    });
  });

  return detectPluginRoot(destDir);
}

async function restoreFilePermissions(destPath: string, entry: Entry): Promise<void> {
  const mode = entry.externalFileAttributes >>> 16;
  if (mode === 0) return;
  const permissions = mode & 0o777;
  if (permissions === 0) return;
  await chmod(destPath, permissions);
}

async function detectPluginRoot(dir: string): Promise<string> {
  if (await hasManifest(dir)) return dir;

  const entries = await readdir(dir, { withFileTypes: true });
  const childDirs = entries.filter((entry) => entry.isDirectory());
  const childDir = childDirs.length === 1 ? childDirs[0] : undefined;
  if (childDir !== undefined) {
    const child = path.join(dir, childDir.name);
    if (await hasManifest(child)) return child;
  }

  return dir;
}

async function hasManifest(dir: string): Promise<boolean> {
  const rootManifest = path.join(dir, 'kimi.plugin.json');
  const dirManifest = path.join(dir, '.kimi-plugin', 'plugin.json');
  return (await isFile(rootManifest)) || (await isFile(dirManifest));
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

export function shouldSkipPluginExportEntry(name: string): boolean {
  if (
    name === '.git' ||
    name === 'node_modules' ||
    name === '.DS_Store' ||
    name === 'ui-secrets.json'
  ) {
    return true;
  }
  if (name === '.env') return true;
  if (name.startsWith('.env.') && name !== '.env.example') return true;
  return false;
}

function isWithinDirectory(candidate: string, root: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export async function packPluginDirectoryToZip(
  rootDir: string,
  maxBytes = PLUGIN_EXPORT_MAX_BYTES,
): Promise<Buffer> {
  const rootReal = await realpath(rootDir);
  const files: Array<{
    readonly realPath: string;
    readonly zipPath: string;
    readonly mode: number;
    readonly mtime: Date;
  }> = [];

  async function walk(
    currentDir: string,
    relPrefix: string,
    activeAncestors: ReadonlySet<string>,
  ): Promise<void> {
    const entries = (await readdir(currentDir, { withFileTypes: true })).toSorted((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      if (shouldSkipPluginExportEntry(entry.name)) continue;
      const lexicalPath = path.join(currentDir, entry.name);
      const zipPath = relPrefix.length > 0 ? `${relPrefix}/${entry.name}` : entry.name;
      const targetReal = await realpath(lexicalPath).catch(() => undefined);
      if (targetReal === undefined || !isWithinDirectory(targetReal, rootReal)) {
        continue;
      }
      const targetStat = await stat(targetReal).catch(() => undefined);
      if (targetStat === undefined) continue;
      if (targetStat.isDirectory()) {
        if (activeAncestors.has(targetReal)) continue;
        const nextAncestors = new Set(activeAncestors);
        nextAncestors.add(targetReal);
        await walk(lexicalPath, zipPath, nextAncestors);
      } else if (targetStat.isFile()) {
        files.push({
          realPath: targetReal,
          zipPath,
          mode: targetStat.mode,
          mtime: targetStat.mtime,
        });
      }
    }
  }

  await walk(rootReal, '', new Set([rootReal]));

  const zip = new ZipFile();
  for (const item of files) {
    zip.addFile(item.realPath, item.zipPath, {
      mtime: item.mtime,
      mode: item.mode,
    });
  }
  zip.end();

  const chunks: Buffer[] = [];
  let totalBytes = 0;

  await new Promise<void>((resolve, reject) => {
    const stream = zip.outputStream;
    let settled = false;
    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      (stream as NodeJS.ReadableStream & { destroy?: () => void }).destroy?.();
      reject(err);
    };
    zip.on('error', (err: Error) => fail(err));
    stream.on('data', (chunk: Buffer | Uint8Array) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.byteLength;
      if (totalBytes > maxBytes) {
        fail(
          new Error2(
            ErrorCodes.FS_TOO_LARGE,
            `Exported plugin package exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB limit`,
            { details: { maxBytes } },
          ),
        );
        return;
      }
      chunks.push(buf);
    });
    stream.on('error', (err: Error) => fail(err));
    stream.on('end', () => {
      if (settled) return;
      settled = true;
      resolve();
    });
  });

  return Buffer.concat(chunks, totalBytes);
}
