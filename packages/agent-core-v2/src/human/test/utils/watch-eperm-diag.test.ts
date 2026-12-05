import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { FSWatcher } from 'chokidar';
import { describe, it, vi } from 'vitest';

import { watch } from '#/utils/watch';

function captureUncaught(): { readonly errors: unknown[]; readonly stop: () => void } {
  const errors: unknown[] = [];
  const onUncaught = (error: unknown): void => {
    errors.push(error);
  };
  process.on('uncaughtException', onUncaught);
  return { errors, stop: () => process.off('uncaughtException', onUncaught) };
}

async function settleWindow(): Promise<void> {
  for (let index = 0; index < 10; index += 1) {
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 50);
    });
  }
}

const ROUNDS = 5;

describe('DIAG watch EPERM v2 on Windows', () => {
  for (const existing of [false, true]) {
    it(`product watch() on a ${existing ? 'existing' : 'missing'} file, then delete its directory`, async () => {
      const uncaught = captureUncaught();
      const consoleErrors: string[] = [];
      const consoleError = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
        consoleErrors.push(args.map(String).join(' '));
      });
      try {
        for (let round = 0; round < ROUNDS; round += 1) {
          const dir = await mkdtemp(join(tmpdir(), 'diag-file-watch-'));
          const file = join(dir, 'projects.json');
          if (existing) await writeFile(file, '{}');
          const handle = watch(file);
          await handle.ready;
          await rm(dir, { recursive: true, force: true });
          await settleWindow();
          handle.dispose();
        }
        process.stderr.write(`DIAG watch(file) existing=${String(existing)} platform=${process.platform} rounds=${ROUNDS} uncaught=${JSON.stringify(uncaught.errors.map(String))} consoleErrors=${JSON.stringify(consoleErrors)}\n`);
      } finally {
        uncaught.stop();
        consoleError.mockRestore();
      }
    });
  }

  for (const persistent of [false, true]) {
    it(`chokidar persistent=${String(persistent)} on a missing file, then delete its directory`, async () => {
      const uncaught = captureUncaught();
      const reported: unknown[] = [];
      try {
        for (let round = 0; round < ROUNDS; round += 1) {
          const dir = await mkdtemp(join(tmpdir(), 'diag-file-chokidar-'));
          const watcher = new FSWatcher({ ignoreInitial: true, persistent, followSymlinks: false });
          watcher.on('error', (error: unknown) => reported.push(error));
          await new Promise<void>((resolve) => {
            watcher.once('ready', () => resolve());
            watcher.add(join(dir, 'projects.json'));
          });
          await rm(dir, { recursive: true, force: true });
          await settleWindow();
          await watcher.close();
        }
        process.stderr.write(`DIAG chokidar(missing file) persistent=${String(persistent)} platform=${process.platform} rounds=${ROUNDS} uncaught=${JSON.stringify(uncaught.errors.map(String))} reported=${JSON.stringify(reported.map(String))}\n`);
      } finally {
        uncaught.stop();
      }
    });
  }
});
