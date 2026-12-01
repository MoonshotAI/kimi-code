import { mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import {
  appendFile,
  link,
  mkdir,
  open,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import type { z } from 'zod';

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: string }).code === 'ENOENT'
  );
}

function isHardLinkUnsupported(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return code === 'ENOTSUP' || code === 'ENOSYS' || code === 'EPERM';
}

function assertNonConfigWrite(filePath: string): void {
  if (basename(filePath) === 'config.toml') {
    throw new Error(
      'CLI persistence helpers must not write config.toml; use core/SDK config APIs.',
    );
  }
}

function tempPathFor(filePath: string): string {
  const dir = dirname(filePath);
  const base = basename(filePath);
  const nonce = `${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}`;
  return join(dir, `.${base}.${nonce}.tmp`);
}

export async function readJsonFile<T>(
  filePath: string,
  schema: z.ZodType<T>,
  fallback: T,
): Promise<T> {
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf-8');
  } catch (error) {
    if (isNotFound(error)) return fallback;
    throw error;
  }
  const parsed = JSON.parse(raw) as unknown;
  return schema.parse(parsed);
}

export async function writeJsonFile<T>(
  filePath: string,
  schema: z.ZodType<T>,
  value: T,
): Promise<void> {
  assertNonConfigWrite(filePath);
  const parsed = schema.parse(value);
  await mkdir(dirname(filePath), { recursive: true });
  const tmpPath = tempPathFor(filePath);
  try {
    await writeFile(tmpPath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf-8');
    await rename(tmpPath, filePath);
  } catch (error) {
    await unlink(tmpPath).catch(() => {});
    throw error;
  }
}

export function writeJsonFileSync<T>(filePath: string, schema: z.ZodType<T>, value: T): void {
  assertNonConfigWrite(filePath);
  const parsed = schema.parse(value);
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = tempPathFor(filePath);
  try {
    writeFileSync(tmpPath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf-8');
    renameSync(tmpPath, filePath);
  } catch (error) {
    try {
      unlinkSync(tmpPath);
    } catch {}
    throw error;
  }
}

export async function createFileIfAbsent(filePath: string, content: string): Promise<void> {
  assertNonConfigWrite(filePath);
  await mkdir(dirname(filePath), { recursive: true });
  const tmpPath = tempPathFor(filePath);
  await writeFile(tmpPath, content, { encoding: 'utf-8', mode: 0o600 });
  try {
    await link(tmpPath, filePath);
  } catch (error) {
    if (!isHardLinkUnsupported(error)) throw error;
    await writeFile(filePath, content, { encoding: 'utf-8', mode: 0o600, flag: 'wx' });
  } finally {
    await unlink(tmpPath).catch(() => {});
  }
}

export interface JsonlLimits {
  /** Read at most this many trailing bytes; a cut first line is dropped. */
  readonly maxBytes?: number;
  /** Keep at most this many trailing entries. */
  readonly maxEntries?: number;
}

async function readTail(filePath: string, maxBytes?: number): Promise<string> {
  if (maxBytes === undefined) return readFile(filePath, 'utf-8');
  const handle = await open(filePath, 'r');
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - maxBytes);
    const length = size - start;
    if (length <= 0) return '';
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, start);
    const text = buffer.subarray(0, bytesRead).toString('utf-8');
    if (start === 0) return text;
    const newline = text.indexOf('\n');
    return newline === -1 ? '' : text.slice(newline + 1);
  } finally {
    await handle.close();
  }
}

function parseJsonlLines<T>(raw: string, lineSchema: z.ZodType<T>): T[] {
  const entries: T[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const result = lineSchema.safeParse(parsed);
      if (result.success) entries.push(result.data);
    } catch {}
  }
  return entries;
}

export async function readJsonlFile<T>(
  filePath: string,
  lineSchema: z.ZodType<T>,
  limits: JsonlLimits = {},
): Promise<T[]> {
  let raw: string;
  try {
    raw = await readTail(filePath, limits.maxBytes);
  } catch (error) {
    if (isNotFound(error)) return [];
    throw error;
  }

  const entries = parseJsonlLines(raw, lineSchema);
  if (limits.maxEntries !== undefined && entries.length > limits.maxEntries) {
    return entries.slice(entries.length - limits.maxEntries);
  }
  return entries;
}

async function compactJsonlFile(filePath: string, limits: JsonlLimits): Promise<void> {
  let raw: string;
  try {
    raw = await readTail(filePath, limits.maxBytes);
  } catch (error) {
    if (isNotFound(error)) return;
    throw error;
  }
  const lines = raw.split('\n').filter((line) => line.trim().length > 0);
  const kept =
    limits.maxEntries === undefined ? lines : lines.slice(Math.max(0, lines.length - limits.maxEntries));
  const tmpPath = tempPathFor(filePath);
  await writeFile(tmpPath, kept.length === 0 ? '' : `${kept.join('\n')}\n`, 'utf-8');
  try {
    await rename(tmpPath, filePath);
  } catch (error) {
    await unlink(tmpPath).catch(() => {});
    throw error;
  }
}

export async function appendJsonlLine<T>(
  filePath: string,
  lineSchema: z.ZodType<T>,
  value: T,
  limits: JsonlLimits = {},
): Promise<void> {
  assertNonConfigWrite(filePath);
  const parsed = lineSchema.parse(value);
  const line = `${JSON.stringify(parsed)}\n`;
  await mkdir(dirname(filePath), { recursive: true });
  if (limits.maxBytes !== undefined) {
    const size = await stat(filePath).then(
      (info) => info.size,
      () => 0,
    );
    if (size + Buffer.byteLength(line) > limits.maxBytes) {
      await compactJsonlFile(filePath, limits);
    }
  }
  await appendFile(filePath, line, 'utf-8');
}
