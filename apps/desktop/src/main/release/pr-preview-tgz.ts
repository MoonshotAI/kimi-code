import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { dirname, posix, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';

const gunzipAsync = promisify(gunzip);

const BLOCK_SIZE = 512;
const DEFAULT_MAX_EXTRACTED_BYTES = 300 * 1024 * 1024;
const DEFAULT_MAX_ENTRIES = 8_000;

export interface ExtractTgzOptions {
  maxExtractedBytes?: number;
  maxEntries?: number;
  stripTopLevelPackageDir?: boolean;
}

function readTarString(block: Buffer, offset: number, length: number): string {
  const end = offset + length;
  let nul = offset;
  while (nul < end && block[nul] !== 0) nul += 1;
  return block.subarray(offset, nul).toString('utf8');
}

function readTarOctalOrBase256(block: Buffer, offset: number, length: number): number {
  const first = block[offset] ?? 0;
  if ((first & 0x80) !== 0) {
    let value = 0n;
    for (let i = offset; i < offset + length; i += 1) {
      const byte = BigInt(block[i] ?? 0);
      value = i === offset ? byte & 0x7fn : (value << 8n) | byte;
    }
    return Number(value);
  }
  const raw = readTarString(block, offset, length).trim();
  if (raw === '') return 0;
  const parsed = Number.parseInt(raw, 8);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Invalid tar numeric field: ${raw}`);
  }
  return parsed;
}

function isZeroBlock(block: Buffer): boolean {
  for (let i = 0; i < block.length; i += 1) {
    if (block[i] !== 0) return false;
  }
  return true;
}

function parsePaxHeaders(payload: Buffer): Record<string, string> {
  const text = payload.toString('utf8');
  const result: Record<string, string> = {};
  let cursor = 0;
  while (cursor < text.length) {
    const spaceIdx = text.indexOf(' ', cursor);
    if (spaceIdx === -1) break;
    const recordLength = Number.parseInt(text.slice(cursor, spaceIdx), 10);
    if (!Number.isFinite(recordLength) || recordLength <= spaceIdx - cursor) break;
    const record = text.slice(spaceIdx + 1, cursor + recordLength);
    const body = record.endsWith('\n') ? record.slice(0, -1) : record;
    const eqIdx = body.indexOf('=');
    if (eqIdx > 0) {
      result[body.slice(0, eqIdx)] = body.slice(eqIdx + 1);
    }
    cursor += recordLength;
  }
  return result;
}

function normalizeArchivePath(rawPath: string, stripPackagePrefix: boolean): string | null {
  if (rawPath.includes('\0') || rawPath.includes('\\')) {
    throw new Error(`Unsafe tar entry path: ${rawPath}`);
  }
  const trimmed = rawPath.replace(/^\.\/+/, '');
  if (trimmed === '' || trimmed.startsWith('/') || /^[a-zA-Z]:/.test(trimmed)) {
    if (trimmed === '') return null;
    throw new Error(`Absolute tar entry path rejected: ${rawPath}`);
  }
  const segments = trimmed.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (segments.some((segment) => segment === '..')) {
    throw new Error(`Path traversal tar entry rejected: ${rawPath}`);
  }
  if (segments.length === 0) return null;
  if (stripPackagePrefix && segments[0] === 'package') {
    segments.shift();
  }
  return segments.length === 0 ? null : posix.join(...segments);
}

function resolveInsideRoot(rootDir: string, normalizedRelPath: string): string {
  const rootResolved = resolve(rootDir);
  const fullPath = resolve(rootResolved, ...normalizedRelPath.split('/'));
  if (fullPath !== rootResolved && !fullPath.startsWith(`${rootResolved}${sep}`)) {
    throw new Error(`Tar entry escapes destination root: ${normalizedRelPath}`);
  }
  return fullPath;
}

export async function extractNpmTarballToDirectory(
  tgzBuffer: Buffer,
  destinationDir: string,
  options: ExtractTgzOptions = {},
): Promise<void> {
  const maxExtractedBytes = options.maxExtractedBytes ?? DEFAULT_MAX_EXTRACTED_BYTES;
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const stripPackagePrefix = options.stripTopLevelPackageDir !== false;

  const tarBuffer = await gunzipAsync(tgzBuffer, { maxOutputLength: maxExtractedBytes });
  await mkdir(destinationDir, { recursive: true });

  let offset = 0;
  let totalWritten = 0;
  let entryCount = 0;
  let paxHeaders: Record<string, string> = {};
  let gnuLongPath: string | null = null;

  while (offset + BLOCK_SIZE <= tarBuffer.length) {
    const header = tarBuffer.subarray(offset, offset + BLOCK_SIZE);
    offset += BLOCK_SIZE;
    if (isZeroBlock(header)) continue;

    const headerSize = readTarOctalOrBase256(header, 124, 12);
    const mode = readTarOctalOrBase256(header, 100, 8);
    const typeByte = header[156] ?? 0;
    const typeFlag = typeByte === 0 ? '0' : String.fromCharCode(typeByte);
    const paxSizeRaw = typeFlag !== 'x' && typeFlag !== 'g' && typeFlag !== 'L' ? paxHeaders['size'] : undefined;
    const size =
      paxSizeRaw !== undefined && /^\d+$/.test(paxSizeRaw) && Number.isSafeInteger(Number(paxSizeRaw))
        ? Number(paxSizeRaw)
        : headerSize;

    if (offset + size > tarBuffer.length) {
      throw new Error('Truncated tar archive');
    }
    const payload = tarBuffer.subarray(offset, offset + size);
    const paddedSize = Math.ceil(size / BLOCK_SIZE) * BLOCK_SIZE;
    offset += paddedSize;

    if (typeFlag === 'g') {
      continue;
    }
    if (typeFlag === 'x') {
      paxHeaders = parsePaxHeaders(payload);
      continue;
    }
    if (typeFlag === 'L') {
      gnuLongPath = readTarString(payload, 0, payload.length);
      continue;
    }

    const name = readTarString(header, 0, 100);
    const prefix = readTarString(header, 345, 155);
    const rawPath =
      paxHeaders['path'] ??
      gnuLongPath ??
      (prefix !== '' ? `${prefix}/${name}` : name);

    paxHeaders = {};
    gnuLongPath = null;

    entryCount += 1;
    if (entryCount > maxEntries) {
      throw new Error(`Tar archive exceeds maximum entry count (${maxEntries})`);
    }

    if (typeFlag !== '0' && typeFlag !== '5') {
      throw new Error(`Unsupported tar entry type '${typeFlag}' for ${rawPath}`);
    }

    const relPath = normalizeArchivePath(rawPath, stripPackagePrefix);
    if (relPath === null) continue;
    const targetPath = resolveInsideRoot(destinationDir, relPath);

    if (typeFlag === '5') {
      await mkdir(targetPath, { recursive: true });
      continue;
    }

    totalWritten += payload.length;
    if (totalWritten > maxExtractedBytes) {
      throw new Error(`Tar archive exceeds maximum extracted size (${maxExtractedBytes} bytes)`);
    }

    await mkdir(dirname(targetPath), { recursive: true });
    await writeFile(targetPath, payload);
    if (process.platform !== 'win32' && (mode & 0o111) !== 0) {
      await chmod(targetPath, 0o755);
    }
  }
}
