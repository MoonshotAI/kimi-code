import { open, type FileHandle } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';import { resolve } from 'pathe';

import { Error2, ErrorCodes } from '#/errors';

export interface ZipSource {
  readonly stream: Readable;
  readonly size: number;
  readonly mtime: Date;
  readonly mode: number;
  readonly identity: ZipSourceIdentity;
  readonly sourcePath?: string;
  close(): Promise<void>;
}

export interface ZipSourceIdentity {
  readonly device: bigint;
  readonly inode: bigint;
}

export interface ExportLockRetryOptions {
  readonly maxRetries?: number;
  readonly baseDelayMs?: number;
  readonly onRetry?: (code: string) => void;
}

const TRANSIENT_EXPORT_LOCK_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const DEFAULT_LOCK_RETRIES = 3;
const DEFAULT_LOCK_RETRY_DELAY_MS = 200;
const MAX_LOCK_RETRY_DELAY_MS = 500;

export function exportErrnoCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  const code = (error as NodeJS.ErrnoException).code;
  return typeof code === 'string' ? code : undefined;
}

export function isTransientExportLockError(error: unknown): boolean {
  const code = exportErrnoCode(error);
  return code !== undefined && TRANSIENT_EXPORT_LOCK_CODES.has(code);
}

export async function openExportFile(
  source: string,
  signal?: AbortSignal,
  lock: ExportLockRetryOptions = {},
): Promise<FileHandle> {
  const maxRetries = lock.maxRetries ?? DEFAULT_LOCK_RETRIES;
  for (let attempt = 0; ; attempt += 1) {
    signal?.throwIfAborted();
    try {
      return await open(source, 'r');
    } catch (error) {
      const code = exportErrnoCode(error);
      if (attempt >= maxRetries || code === undefined || !TRANSIENT_EXPORT_LOCK_CODES.has(code)) {
        if (error instanceof Error && (error as NodeJS.ErrnoException).path === undefined) {
          (error as NodeJS.ErrnoException).path = source;
        }
        throw error;
      }
      lock.onRetry?.(code);
      const backoff = (lock.baseDelayMs ?? DEFAULT_LOCK_RETRY_DELAY_MS) * 2 ** attempt;
      await delay(Math.min(MAX_LOCK_RETRY_DELAY_MS, backoff), undefined, { signal });
    }
  }
}

export async function openZipSource(
  source: string,
  signal?: AbortSignal,
  lock?: ExportLockRetryOptions,
): Promise<ZipSource> {
  const handle = await openExportFile(source, signal, lock);
  let stream: Readable | undefined;
  try {
    signal?.throwIfAborted();
    const file = await handle.stat({ bigint: true });
    if (!file.isFile()) {
      throw new Error2(ErrorCodes.FS_IS_DIRECTORY, `not a file: ${source}`, {
        details: { path: source },
      });
    }
    const size = Number(file.size);
    if (!Number.isSafeInteger(size)) {
      throw new Error2(
        ErrorCodes.SESSION_EXPORT_TOO_LARGE,
        `file is too large to export: ${source}`,
        {
          details: { path: source },
        },
      );
    }
    signal?.throwIfAborted();
    stream =
      size === 0
        ? Readable.from([])
        : handle.createReadStream({
            autoClose: false,
            start: 0,
            end: size - 1,
            signal,
          });
    let closing: Promise<void> | undefined;
    return {
      stream,
      size,
      mtime: file.mtime,
      mode: Number(file.mode),
      identity: { device: file.dev, inode: file.ino },
      sourcePath: resolve(source),
      close: () => {
        closing ??= closeZipSource(stream!, handle);
        return closing;
      },
    };
  } catch (error) {
    stream?.destroy();
    await handle.close().catch(() => {});
    throw error;
  }
}

async function closeZipSource(stream: Readable, handle: FileHandle): Promise<void> {
  stream.destroy();
  await finished(stream, { cleanup: true }).catch(() => {});
  await handle.close();
}
