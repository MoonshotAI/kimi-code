import { randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, openSync } from 'node:fs';
import * as nodeFs from 'node:fs';
import { open, rename, unlink } from 'node:fs/promises';
import { dirname } from 'pathe';

import { onAbort } from '#/utils/abort';

export async function syncDir(dirPath: string): Promise<void> {
  if (process.platform === 'win32') return;
  const dirFh = await open(dirPath, 'r');
  try {
    await dirFh.sync();
  } finally {
    await dirFh.close();
  }
}

export function syncDirSync(dirPath: string): void {
  if (process.platform === 'win32') return;
  const fd = openSync(dirPath, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

const WINDOWS_REPLACE_RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const WINDOWS_REPLACE_ATTEMPTS = 100;
const WINDOWS_REPLACE_RETRY_INTERVAL_MS = 10;

export async function replaceFile(source: string, target: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await rename(source, target);
      return;
    } catch (error) {
      if (!isTransientWindowsReplaceError(error) || attempt === WINDOWS_REPLACE_ATTEMPTS) throw error;
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, WINDOWS_REPLACE_RETRY_INTERVAL_MS);
    });
  }
}

export async function forceReplaceFile(source: string, target: string): Promise<void> {
  try {
    await replaceFile(source, target);
    return;
  } catch (error) {
    if (!isTransientWindowsReplaceError(error)) throw error;
  }
  try {
    await unlink(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  await rename(source, target);
}

function isTransientWindowsReplaceError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return process.platform === 'win32' && code !== undefined && WINDOWS_REPLACE_RETRY_CODES.has(code);
}

export async function writeFileAtomicDurable(
  filePath: string,
  content: string | Uint8Array,
): Promise<void> {
  const tmpPath = filePath + '.tmp';
  let renamed = false;
  try {
    const fh = await open(tmpPath, 'w');
    try {
      await fh.writeFile(content);
      await fh.sync();
    } finally {
      await fh.close();
    }
    await forceReplaceFile(tmpPath, filePath);
    renamed = true;
    await syncDir(dirname(filePath));
  } finally {
    if (!renamed) {
      try {
        await unlink(tmpPath);
      } catch {
      }
    }
  }
}

function syncFd(fd: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    nodeFs.fsync(fd, (err) => {
      if (err) {
        reject(err);
        return;
      }
      resolve();
    });
  });
}

export async function atomicWrite(
  filePath: string,
  content: string | Uint8Array,
  _syncOverride?: (fd: number) => Promise<void>,
  mode?: number,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const hex = randomBytes(4).toString('hex');
  const tmpPath = `${filePath}.tmp.${process.pid}.${hex}`;
  let renamed = false;
  try {
    const fh = await open(tmpPath, 'w', mode);
    try {
      signal?.throwIfAborted();
      await fh.writeFile(content);
      signal?.throwIfAborted();
      await (_syncOverride ?? syncFd)(fh.fd);
    } finally {
      await fh.close();
    }
    signal?.throwIfAborted();
    await forceReplaceFile(tmpPath, filePath);
    renamed = true;
  } finally {
    if (!renamed) {
      try {
        await unlink(tmpPath);
      } catch {
      }
    }
  }
}

export async function atomicWriteStream(
  filePath: string,
  source: AsyncIterable<Uint8Array>,
  mode?: number,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const hex = randomBytes(4).toString('hex');
  const tmpPath = `${filePath}.tmp.${process.pid}.${hex}`;
  let renamed = false;
  const destroyable = source as AsyncIterable<Uint8Array> & {
    destroy?(error?: Error): void;
  };
  const abortListener = signal === undefined
    ? undefined
    : onAbort(signal, () => {
        const reason = signal.reason instanceof Error ? signal.reason : undefined;
        destroyable.destroy?.(reason);
      });
  try {
    const fh = await open(tmpPath, 'w', mode);
    try {
      for await (const chunk of source) {
        signal?.throwIfAborted();
        if (chunk.byteLength > 0) {
          await fh.writeFile(chunk);
        }
      }
      signal?.throwIfAborted();
      await fh.sync();
    } finally {
      await fh.close();
    }
    signal?.throwIfAborted();
    await forceReplaceFile(tmpPath, filePath);
    renamed = true;
  } finally {
    abortListener?.[Symbol.dispose]();
    if (!renamed) {
      try {
        await unlink(tmpPath);
      } catch {
      }
    }
  }
}
