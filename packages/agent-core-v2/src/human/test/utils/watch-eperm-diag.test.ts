import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { FSWatcher } from 'chokidar';
import { describe, expect, it, vi } from 'vitest';

import { watch, type WatchChange } from '#/utils/watch';

function captureUncaught(): { readonly errors: unknown[]; readonly stop: () => void } {
  const errors: unknown[] = [];
  const onUncaught = (error: unknown): void => {
    errors.push(error);
  };
  process.on('uncaughtException', onUncaught);
  return { errors, stop: () => process.off('uncaughtException', onUncaught) };
}

async function settleWindow(): Promise<void> {
  for (let index = 0; index < 20; index += 1) {
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 50);
    });
  }
}

describe('DIAG watch EPERM on Windows', () => {
  for (const persistent of [false, true]) {
    it(`chokidar persistent=${String(persistent)}: delete a watched subdirectory`, async () => {
      const root = await mkdtemp(join(tmpdir(), 'diag-chokidar-'));
      const sub = join(root, 'sub');
      await mkdir(sub);
      await writeFile(join(sub, 'a.txt'), 'x');
      const uncaught = captureUncaught();
      const reported: unknown[] = [];
      const events: string[] = [];
      const watcher = new FSWatcher({ ignoreInitial: true, persistent, followSymlinks: false });
      watcher.on('all', (name: string, path: string) => events.push(`${name} ${path}`));
      watcher.on('error', (error: unknown) => reported.push(error));
      await new Promise<void>((resolve) => {
        watcher.once('ready', () => resolve());
        watcher.add(root);
      });
      try {
        await rm(sub, { recursive: true, force: true });
        await vi.waitFor(() => {
          expect(events.some((event) => event.startsWith('unlinkDir'))).toBe(true);
        }, { timeout: 5000, interval: 50 });
        await settleWindow();
        process.stderr.write(`DIAG chokidar persistent=${String(persistent)} platform=${process.platform} uncaught=${JSON.stringify(uncaught.errors.map(String))} reported=${JSON.stringify(reported.map(String))} events=${JSON.stringify(events)}\n`);
      } finally {
        uncaught.stop();
        await watcher.close();
        await rm(root, { recursive: true, force: true });
      }
    });
  }

  for (const target of ['subdirectory', 'root'] as const) {
    it(`product watch(): delete the watched ${target}`, async () => {
      const root = await mkdtemp(join(tmpdir(), 'diag-watch-'));
      const sub = join(root, 'sub');
      await mkdir(sub);
      await writeFile(join(sub, 'a.txt'), 'x');
      const uncaught = captureUncaught();
      const consoleErrors: unknown[] = [];
      const consoleError = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
        consoleErrors.push(args.map(String).join(' '));
      });
      const events: WatchChange[] = [];
      const handle = watch(root);
      handle.onDidChange((event) => events.push(event));
      await handle.ready;
      try {
        await rm(target === 'root' ? root : sub, { recursive: true, force: true });
        if (target === 'subdirectory') {
          await vi.waitFor(() => {
            expect(events.some((event) => event.path === sub && event.action === 'deleted')).toBe(true);
          }, { timeout: 5000, interval: 50 });
        }
        await settleWindow();
        process.stderr.write(`DIAG watch() target=${target} platform=${process.platform} uncaught=${JSON.stringify(uncaught.errors.map(String))} consoleErrors=${JSON.stringify(consoleErrors)} events=${JSON.stringify(events.map((event) => `${event.action} ${event.path}`))}\n`);
      } finally {
        uncaught.stop();
        consoleError.mockRestore();
        handle.dispose();
        await rm(root, { recursive: true, force: true });
      }
    });
  }
});
