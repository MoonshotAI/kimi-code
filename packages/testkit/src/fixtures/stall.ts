import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { open, readdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const STALL_LOG_ENV = 'TESTKIT_STALL_LOG';
export const STALL_WATCH_ENV = 'TESTKIT_STALL_WATCH';
export const STALL_PRELOAD = pathToFileURL(join(import.meta.dirname, 'stall-preload.ts'));

const LOG_NAME = /^stall-[\w-]+\.log$/;
const FIRST_REPORT_MS = 1000;
const DISK_CHECK_MS = 1000;

export function stallWatchEnabled(): boolean {
  return process.env[STALL_WATCH_ENV] !== 'off';
}

export function stallWatchEnv(dir: string, label: string): Record<string, string> {
  return stallWatchEnabled() ? { [STALL_LOG_ENV]: join(dir, `stall-${label}.log`) } : {};
}

export async function stallLogs(dir: string): Promise<{ readonly name: string; readonly path: string }[]> {
  const names = await readdir(dir).catch(() => []);
  return names.filter((name) => LOG_NAME.test(name)).toSorted().map((name) => ({ name, path: join(dir, name) }));
}

export interface DiskWatch {
  stop(): void;
}

export interface DiskWatchOptions {
  readonly checkMs?: number;
  readonly flush?: () => Promise<void>;
}

export function watchDisk(dir: string, options: DiskWatchOptions = {}): DiskWatch {
  if (!stallWatchEnabled()) return { stop: () => undefined };
  const log = join(dir, 'stall-disk.log');
  let stopped = false;
  let since: number | undefined;
  let nextReport = FIRST_REPORT_MS;
  const checkMs = options.checkMs ?? DISK_CHECK_MS;
  let lastTick = performance.now();
  let ownLate = 0;
  const noteOwnDelay = (): void => {
    ownLate = Math.max(ownLate, performance.now() - lastTick - checkMs);
  };
  const report = (state: 'ongoing' | 'over', waited: number): void => {
    if (stopped) return;
    try {
      appendFileSync(log, `${new Date().toISOString()} WARN  stall  kind=disk-flush state=${state} waitedMs=${Math.round(waited)} testProcessLateMs=${Math.round(ownLate)}\n`);
    } catch {
      stopped = true;
    }
  };
  const owned = options.flush === undefined ? diskFlush() : undefined;
  const flush = options.flush ?? owned!.flush;
  const timer = setInterval(() => {
    noteOwnDelay();
    lastTick = performance.now();
    if (since !== undefined) {
      const waited = performance.now() - since;
      if (waited < nextReport) return;
      report('ongoing', waited);
      nextReport *= 2;
      return;
    }
    const started = performance.now();
    since = started;
    ownLate = 0;
    flush().then(
      () => {
        const waited = performance.now() - started;
        noteOwnDelay();
        if (waited >= FIRST_REPORT_MS) report('over', waited);
        since = undefined;
        nextReport = FIRST_REPORT_MS;
      },
      () => {
        stopped = true;
        clearInterval(timer);
      },
    );
  }, checkMs);
  timer.unref();
  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
      owned?.close();
    },
  };
}

function diskFlush(): { flush: () => Promise<void>; close: () => void } {
  const path = join(tmpdir(), `testkit-disk-${randomUUID()}`);
  const handle = open(path, 'w');
  handle.catch(() => undefined);
  let last: Promise<void> = Promise.resolve();
  return {
    flush: () => {
      last = handle.then(async (file) => {
        await file.write('.', 0);
        await file.sync();
      });
      return last;
    },
    close: () => {
      void last
        .catch(() => undefined)
        .then(async () => (await handle).close())
        .then(() => unlink(path))
        .catch(() => undefined);
    },
  };
}
