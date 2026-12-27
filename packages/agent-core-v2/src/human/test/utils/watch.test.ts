import fs, { existsSync, readdirSync, realpathSync, type FSWatcher } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { FSWatcher as ChokidarFSWatcher } from 'chokidar';

import { useFileWatching } from '@moonshot-ai/testkit/vitest/preset';
import { shortPathOf } from '@moonshot-ai/testkit/fixtures';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createWatchService,
  setWatchEnabled,
  watch,
  watchCandidates,
  type WatchChange,
  type WatchHandle,
  type WatchRuntime,
} from '#/utils/watch';

useFileWatching();

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const longTempDir = (prefix: string): Promise<string> =>
  mkdtemp(join(realpathSync.native(tmpdir()), prefix));

async function untilWatching(
  events: readonly WatchChange[],
  writeDir: string,
  reportedDir = writeDir,
): Promise<void> {
  const reported = join(reportedDir, 'watch-probe.txt');
  let writes = 0;
  await vi.waitFor(
    async () => {
      if (events.some((event) => event.path === reported)) return;
      writes += 1;
      await writeFile(join(writeDir, 'watch-probe.txt'), String(writes));
      throw new Error('the watcher has not reported the probe file yet');
    },
    { timeout: 5000, interval: 100 },
  );
}

class TestNativeWatcher {
  private errorListener: ((error: NodeJS.ErrnoException) => void) | undefined;
  closed = false;
  closeCalls = 0;

  on(_event: 'error', listener: (error: NodeJS.ErrnoException) => void): this {
    this.errorListener = listener;
    return this;
  }

  close(): void {
    this.closed = true;
    this.closeCalls += 1;
  }

  fail(code = 'EIO'): void {
    this.errorListener?.(Object.assign(new Error('native watch failed'), { code }));
  }
}

interface TestNativeAttempt {
  readonly root: string;
  readonly watcher: TestNativeWatcher;
  emit(filename: string | null): void;
}

interface TestRetry {
  readonly delayMs: number;
  readonly active: boolean;
  run(): void;
}

function signalRig(options?: {
  readonly synchronousFailures?: number;
  readonly nativeCode?: string;
  readonly platform?: NodeJS.Platform;
  readonly resolvePath?: (path: string) => string;
  readonly nativeStartSettleMs?: number;
}): {
  readonly runtime: WatchRuntime;
  readonly service: ReturnType<typeof createWatchService>;
  readonly attempts: TestNativeAttempt[];
  readonly retries: TestRetry[];
  attempt(index: number): TestNativeAttempt;
  retry(index: number): TestRetry;
} {
  const attempts: TestNativeAttempt[] = [];
  const retries: TestRetry[] = [];
  let synchronousFailures = options?.synchronousFailures ?? 0;
  const runtime: WatchRuntime = {
    platform: options?.platform ?? 'darwin',
    resolvePath: options?.resolvePath,
    watchNative: (root, listener) => {
      if (synchronousFailures > 0) {
        synchronousFailures -= 1;
        throw Object.assign(new Error('native watch creation failed'), {
          code: options?.nativeCode ?? 'EIO',
        });
      }
      const watcher = new TestNativeWatcher();
      attempts.push({
        root,
        watcher,
        emit: (filename) => {
          listener('rename', filename);
        },
      });
      return watcher;
    },
    scheduleRetry: (callback, delayMs) => {
      let active = true;
      retries.push({
        delayMs,
        get active() {
          return active;
        },
        run: () => {
          if (!active) return;
          active = false;
          callback();
        },
      });
      return {
        dispose: () => {
          active = false;
        },
      };
    },
    reportError: () => undefined,
    ...(options?.nativeStartSettleMs === undefined
      ? {}
      : { nativeStartSettleMs: options.nativeStartSettleMs }),
  };
  return {
    runtime,
    service: createWatchService(runtime),
    attempts,
    retries,
    attempt: (index) => requiredAt(attempts, index),
    retry: (index) => requiredAt(retries, index),
  };
}

function requiredAt<T>(values: readonly T[], index: number): T {
  const value = values[index];
  if (value === undefined) throw new Error(`missing test value at index ${index}`);
  return value;
}

describe('watch signal mode', () => {
  let handle: WatchHandle | undefined;

  afterEach(() => {
    handle?.dispose();
    handle = undefined;
  });

  it('keeps a shared native watch open until its last logical subscriber is disposed', async () => {
    const rig = signalRig({ resolvePath: (path) => path === '/repo/./' ? '/repo' : path });
    const events: WatchChange[] = [];
    handle = rig.service.watch('/repo', { signal: true });
    const second = createWatchService(rig.runtime).watch('/repo/./', { signal: true });
    try {
      second.onDidChange((event) => events.push(event));
      await Promise.all([handle.ready, second.ready]);
      expect(rig.attempts).toHaveLength(1);
      handle.dispose();
      expect(rig.attempt(0).watcher.closed).toBe(false);
      rig.attempt(0).emit('skills/example/SKILL.md');
      expect(events).toEqual([{ path: '/repo/./', action: 'modified', kind: 'directory' }]);
    } finally {
      second.dispose();
    }
    expect(rig.attempt(0).watcher.closed).toBe(true);
    expect(rig.attempt(0).watcher.closeCalls).toBe(1);
    const replacement = rig.service.watch('/repo', { signal: true });
    replacement.dispose();
    expect(rig.attempts).toHaveLength(2);
    expect(rig.attempt(1).watcher.closed).toBe(true);
  });

  it('applies each logical subscriber filter to the shared native event', () => {
    const rig = signalRig();
    const firstEvents: WatchChange[] = [];
    const secondEvents: WatchChange[] = [];
    handle = rig.service.watch('/repo', { signal: true, ignored: (path) => path === join('/repo', 'first', 'SKILL.md') });
    const second = rig.service.watch('/repo', { signal: true, ignored: (path) => path === join('/repo', 'second', 'SKILL.md') });
    try {
      handle.onDidChange((event) => firstEvents.push(event));
      second.onDidChange((event) => secondEvents.push(event));
      expect(rig.attempts).toHaveLength(1);
      rig.attempt(0).emit('first/SKILL.md');
      expect(firstEvents).toEqual([]);
      expect(secondEvents).toHaveLength(1);
      rig.attempt(0).emit('second/SKILL.md');
      expect(firstEvents).toHaveLength(1);
      expect(secondEvents).toHaveLength(1);
    } finally {
      second.dispose();
    }
  });

  it('keeps different paths, recursive modes and runtimes on independent native watches', () => {
    const rig = signalRig();
    handle = rig.service.watch('/repo', { signal: true });
    const others = [
      rig.service.watch('/other', { signal: true }),
      rig.service.watch('/repo', { listing: false }),
      createWatchService({ ...rig.runtime }).watch('/repo', { signal: true }),
    ];
    try {
      expect(rig.attempts).toHaveLength(4);
      handle.dispose();
      expect(rig.attempt(0).watcher.closed).toBe(true);
      expect(rig.attempts.slice(1).every((attempt) => !attempt.watcher.closed)).toBe(true);
    } finally {
      for (const other of others) other.dispose();
    }
  });

  it('does not merge case-sensitive Windows paths without a runtime path mapping', () => {
    const rig = signalRig({ platform: 'win32' });
    const events: WatchChange[] = [];
    handle = rig.service.watch('C:\\Repo\\Skills', { signal: true });
    const second = rig.service.watch('C:\\repo\\Skills', { signal: true });
    try {
      second.onDidChange((event) => events.push(event));
      expect(rig.attempts).toHaveLength(2);
      rig.attempt(0).emit('example.md');
      expect(events).toEqual([]);
      rig.attempt(1).emit('example.md');
      expect(events).toEqual([{ path: 'C:\\repo\\Skills', action: 'modified', kind: 'directory' }]);
    } finally {
      second.dispose();
    }
  });

  it('evicts failed native watches before new subscribers and independent retries join', () => {
    const rig = signalRig({ nativeStartSettleMs: 100 });
    const events: WatchChange[][] = [[], [], []];
    handle = rig.service.watch('/repo', { signal: true });
    const second = rig.service.watch('/repo', { signal: true });
    let third: WatchHandle | undefined;
    try {
      handle.onDidChange((event) => events[0]!.push(event));
      second.onDidChange((event) => events[1]!.push(event));
      expect(rig.attempts).toHaveLength(1);
      rig.attempt(0).watcher.fail();
      expect(rig.attempt(0).watcher.closed).toBe(true);
      expect(rig.retries.slice(0, 2).every((retry) => !retry.active)).toBe(true);
      expect(rig.retries.filter((retry) => retry.delayMs === 1000)).toHaveLength(2);
      third = rig.service.watch('/repo', { signal: true });
      third.onDidChange((event) => events[2]!.push(event));
      for (const retry of rig.retries.filter((retry) => retry.delayMs === 1000)) retry.run();
      expect(rig.attempts).toHaveLength(2);
      rig.attempt(1).emit('skills/example/SKILL.md');
      expect(events.every((received) => received.length > 0)).toBe(true);
      handle.dispose();
      second.dispose();
      expect(rig.attempt(1).watcher.closed).toBe(false);
    } finally {
      second.dispose();
      third?.dispose();
    }
    expect(rig.attempt(1).watcher.closed).toBe(true);
    expect(rig.attempt(0).watcher.closeCalls).toBe(1);
    expect(rig.attempt(1).watcher.closeCalls).toBe(1);
    expect(rig.retries.every((retry) => !retry.active)).toBe(true);
  });

  it('does not cache a synchronous native creation failure for later subscribers', () => {
    const rig = signalRig({ synchronousFailures: 1 });
    handle = rig.service.watch('/repo', { signal: true });
    const second = rig.service.watch('/repo', { signal: true });
    try {
      rig.retry(0).run();
      expect(rig.attempts).toHaveLength(1);
      expect(rig.attempt(0).watcher.closed).toBe(false);
      second.dispose();
      expect(rig.attempt(0).watcher.closed).toBe(false);
    } finally {
      second.dispose();
    }
  });

  it('emits a coarse root invalidation when a native signal path changes', () => {
    const rig = signalRig();
    const events: WatchChange[] = [];
    handle = rig.service.watch('/repo', { signal: true });
    handle.onDidChange((event) => events.push(event));

    rig.attempt(0).emit('skills/demo/SKILL.md');

    expect(events).toEqual([{ path: '/repo', action: 'modified', kind: 'directory' }]);
  });

  it('does not invalidate when a native signal path is ignored', () => {
    const rig = signalRig();
    const events: WatchChange[] = [];
    handle = rig.service.watch('/repo', {
      signal: true,
      ignored: (path) => path.includes('node_modules'),
    });
    handle.onDidChange((event) => events.push(event));

    rig.attempt(0).emit('node_modules/pkg/index.js');

    expect(events).toEqual([]);
  });

  it('watches the resolved root and reports changes under the requested path', () => {
    const rig = signalRig({
      platform: 'win32',
      resolvePath: (path) => path.replace('/RUNNER~1/', '/runneradmin/'),
    });
    const events: WatchChange[] = [];
    const ignoredPaths: string[] = [];
    handle = rig.service.watch('/Users/RUNNER~1/repo', {
      signal: true,
      ignored: (path) => {
        ignoredPaths.push(path);
        return path.includes('node_modules');
      },
    });
    handle.onDidChange((event) => events.push(event));

    rig.attempt(0).emit('node_modules/pkg/index.js');
    rig.attempt(0).emit('src/index.ts');

    expect(rig.attempt(0).root).toBe('/Users/runneradmin/repo');
    expect(ignoredPaths).toEqual([
      join('/Users/RUNNER~1/repo', 'node_modules/pkg/index.js'),
      join('/Users/RUNNER~1/repo', 'src/index.ts'),
    ]);
    expect(events).toEqual([
      { path: '/Users/RUNNER~1/repo', action: 'modified', kind: 'directory' },
    ]);
  });

  it('does not invalidate when an ignored native signal path is a child starting with two dots', () => {
    const rig = signalRig();
    const events: WatchChange[] = [];
    handle = rig.service.watch('/repo', {
      signal: true,
      ignored: (path) => path.includes('..cache'),
    });
    handle.onDidChange((event) => events.push(event));

    rig.attempt(0).emit(join('..cache', 'index.json'));

    expect(events).toEqual([]);
  });

  it('maps resolved children starting with two dots back to the requested path', () => {
    const rig = signalRig({
      platform: 'win32',
      resolvePath: (path) => path.replace('/RUNNER~1/', '/runneradmin/'),
    });
    const ignoredPaths: string[] = [];
    handle = rig.service.watch('/Users/RUNNER~1/repo', {
      signal: true,
      ignored: (path) => {
        ignoredPaths.push(path);
        return false;
      },
    });

    rig.attempt(0).emit(join('..cache', 'index.json'));

    expect(ignoredPaths).toEqual([join('/Users/RUNNER~1/repo', '..cache/index.json')]);
  });

  it('increases the retry delay after consecutive native failures', () => {
    const rig = signalRig();
    handle = rig.service.watch('/repo', { signal: true });

    rig.attempt(0).watcher.fail();
    rig.retry(0).run();
    rig.attempt(1).watcher.fail();
    rig.retry(1).run();
    rig.attempt(2).watcher.fail();

    expect(rig.retries.map((retry) => retry.delayMs)).toEqual([1000, 2000, 4000]);
  });

  it('invalidates again after a native watch is rearmed', () => {
    const rig = signalRig();
    const events: WatchChange[] = [];
    handle = rig.service.watch('/repo', { signal: true });
    handle.onDidChange((event) => events.push(event));

    rig.attempt(0).watcher.fail();
    rig.retry(0).run();

    expect(events).toEqual([
      { path: '/repo', action: 'modified', kind: 'directory' },
      { path: '/repo', action: 'modified', kind: 'directory' },
    ]);
  });

  it('invalidates after recovering from a synchronous native-watch creation failure', () => {
    const rig = signalRig({ synchronousFailures: 1 });
    const events: WatchChange[] = [];
    handle = rig.service.watch('/repo', { signal: true });
    handle.onDidChange((event) => events.push(event));

    rig.retry(0).run();

    expect(rig.attempts).toHaveLength(1);
    expect(events).toEqual([{ path: '/repo', action: 'modified', kind: 'directory' }]);
  });

  it('resets the retry delay after the recovered native watch emits an event', () => {
    const rig = signalRig();
    handle = rig.service.watch('/repo', { signal: true });

    rig.attempt(0).watcher.fail();
    rig.retry(0).run();
    rig.attempt(1).emit('skills/demo/SKILL.md');
    rig.attempt(1).watcher.fail();

    expect(rig.retries.map((retry) => retry.delayMs)).toEqual([1000, 1000]);
  });

  it('cancels a pending native retry when the watch handle is disposed', () => {
    const rig = signalRig();
    handle = rig.service.watch('/repo', { signal: true });
    rig.attempt(0).watcher.fail();

    handle.dispose();
    handle = undefined;
    rig.retry(0).run();

    expect(rig.retry(0).active).toBe(false);
    expect(rig.attempt(0).watcher.closed).toBe(true);
    expect(rig.attempts).toHaveLength(1);
  });

  it.each([
    { mode: 'an entry watch', options: { listing: false } },
    { mode: 'a signal watch', options: { signal: true } },
  ])('invalidates $mode once after the native start settle window', ({ options }) => {
    const rig = signalRig({ nativeStartSettleMs: 100 });
    const events: WatchChange[] = [];
    handle = rig.service.watch('/repo', options);
    handle.onDidChange((event) => events.push(event));

    expect(rig.retries.map((retry) => retry.delayMs)).toEqual([100]);
    expect(events).toEqual([]);

    rig.retry(0).run();

    expect(events).toEqual([{ path: '/repo', action: 'modified', kind: 'directory' }]);
  });

  it('settles a rearmed native watch again and drops the settle of the failed one', () => {
    const rig = signalRig({ nativeStartSettleMs: 100 });
    const events: WatchChange[] = [];
    handle = rig.service.watch('/repo', { signal: true });
    handle.onDidChange((event) => events.push(event));

    rig.attempt(0).watcher.fail();
    rig.retry(1).run();
    rig.retry(2).run();

    expect(rig.retries.map((retry) => retry.delayMs)).toEqual([100, 1000, 100]);
    expect(rig.retry(0).active).toBe(false);
    expect(events).toEqual([
      { path: '/repo', action: 'modified', kind: 'directory' },
      { path: '/repo', action: 'modified', kind: 'directory' },
      { path: '/repo', action: 'modified', kind: 'directory' },
    ]);
  });

  it('cancels a pending native start settle when the watch handle is disposed', () => {
    const rig = signalRig({ nativeStartSettleMs: 100 });
    const events: WatchChange[] = [];
    handle = rig.service.watch('/repo', { listing: false });
    handle.onDidChange((event) => events.push(event));

    handle.dispose();
    handle = undefined;
    rig.retry(0).run();

    expect(rig.retry(0).active).toBe(false);
    expect(events).toEqual([]);
  });

  it('falls back to chokidar when native recursive watch is unavailable on the platform', async () => {
    const root = await longTempDir('watch-fallback-');
    const rig = signalRig();
    const events: WatchChange[] = [];
    try {
      handle = rig.service.watch(root, { signal: true });
      handle.onDidChange((event) => events.push(event));

      rig.attempt(0).watcher.fail('ERR_FEATURE_UNAVAILABLE_ON_PLATFORM');
      await handle.ready;
      await wait(500);

      const file = join(root, 'a.txt');
      await writeFile(file, 'v1');
      await wait(300);

      expect(events[0]).toEqual({ path: root, action: 'modified', kind: 'directory' });
      expect(events.some((e) => e.path === file && e.action === 'created')).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reports chokidar changes under the requested path when the watched root resolves elsewhere', async () => {
    const base = await longTempDir('watch-resolved-');
    const target = join(base, 'long-name');
    const requested = join(base, 'LONG~1');
    await mkdir(target);
    await symlink(target, requested, 'junction');
    const resolvedTarget = await realpath(target);
    const service = createWatchService({
      platform: 'win32',
      resolvePath: (path) => (path === requested ? resolvedTarget : path),
      watchNative: () => {
        throw new Error('native watch must not be used without signal mode');
      },
      scheduleRetry: () => ({ dispose: () => {} }),
      reportError: () => undefined,
    });
    const events: WatchChange[] = [];
    const ignoredPaths: string[] = [];
    try {
      handle = service.watch(requested, {
        depth: 0,
        ignored: (path) => {
          ignoredPaths.push(path);
          return false;
        },
      });
      handle.onDidChange((event) => events.push(event));
      await handle.ready;
      await untilWatching(events, target, requested);

      await writeFile(join(target, 'config.toml'), 'x');

      await expect
        .poll(() => events.some((e) => e.path === join(requested, 'config.toml') && e.action === 'created'))
        .toBe(true);
      expect(events.every((e) => e.path.startsWith(requested))).toBe(true);
      expect(ignoredPaths.every((path) => path.startsWith(requested))).toBe(true);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it('uses chokidar for signal watches on platforms without native recursive watch', async () => {
    const root = await longTempDir('watch-linux-signal-');
    let nativeCalls = 0;
    const service = createWatchService({
      platform: 'linux',
      watchNative: () => {
        nativeCalls += 1;
        throw new Error('native watch must not be used on linux');
      },
      scheduleRetry: () => ({ dispose: () => {} }),
      reportError: () => undefined,
    });
    const events: WatchChange[] = [];
    try {
      handle = service.watch(root, { signal: true });
      handle.onDidChange((event) => events.push(event));
      await handle.ready;
      await untilWatching(events, root);

      const file = join(root, 'a.txt');
      await writeFile(file, 'v1');
      await wait(300);

      expect(nativeCalls).toBe(0);
      expect(events.some((e) => e.path === file && e.action === 'created')).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('watch chokidar mode', () => {
  let root: string;
  let handle: WatchHandle | undefined;

  afterEach(async () => {
    handle?.dispose();
    handle = undefined;
    if (root) await rm(root, { recursive: true, force: true });
    root = '';
  });

  async function start(options?: Parameters<typeof watch>[1]): Promise<WatchChange[]> {
    const events: WatchChange[] = [];
    handle = watch(root, options);
    handle.onDidChange((e) => events.push(e));
    await handle.ready;
    return events;
  }

  it('reports create / modify / delete for a file and skips preexisting files', async () => {
    root = await mkdtemp(join(tmpdir(), 'watch-'));
    const preexisting = join(root, 'pre.txt');
    await writeFile(preexisting, 'v0');
    const events = await start();
    await untilWatching(events, root);

    const file = join(root, 'a.txt');
    const actions = () => events.filter((e) => e.path === file).map((e) => e.action);
    await writeFile(file, 'v1');
    await expect.poll(actions).toContain('created');
    await writeFile(file, 'v2');
    await expect.poll(actions).toContain('modified');
    await rm(file);
    await expect.poll(actions).toContain('deleted');

    expect(events.some((e) => e.path === preexisting)).toBe(false);
    expect(events.find((e) => e.path === file)?.kind).toBe('file');
  });

  it('reports an error from the file watch on a watched file instead of throwing it', async () => {
    root = await mkdtemp(join(tmpdir(), 'watch-error-'));
    const file = join(root, 'projects.json');
    await writeFile(file, '{}');
    const opened: FSWatcher[] = [];
    const nativeWatch = fs.watch;
    const watchSpy = vi.spyOn(fs, 'watch').mockImplementation(((...args: Parameters<typeof fs.watch>) => {
      const watcher = nativeWatch(...args);
      opened.push(watcher);
      return watcher;
    }) as typeof fs.watch);
    syncBuiltinESMExports();
    onTestFinished(() => {
      watchSpy.mockRestore();
      syncBuiltinESMExports();
    });
    const reported: unknown[] = [];
    handle = createWatchService({
      platform: process.platform,
      watchNative: () => {
        throw new Error('a plain file watch does not use the native signal watch');
      },
      scheduleRetry: () => ({ dispose: () => {} }),
      reportError: (error) => reported.push(error),
    }).watch(file);
    await handle.ready;
    expect(opened).toHaveLength(1);

    const failure = Object.assign(new Error('EPERM: operation not permitted, watch'), {
      code: 'EPERM',
      errno: -4048,
      syscall: 'watch',
    });
    expect(() => opened[0]!.emit('error', failure)).not.toThrow();
    await expect.poll(() => reported).toEqual([failure]);
  });

  it('does not emit sibling flood names when watching candidate paths', async () => {
    root = await mkdtemp(join(tmpdir(), 'watch-candidates-'));
    const kimi = join(root, '.kimi-code');
    const sessions = join(kimi, 'sessions', 's1.json');
    await mkdir(join(kimi, 'sessions'), { recursive: true });
    await writeFile(join(root, 'ck_0001'), 'x');
    await writeFile(sessions, 'old');
    const events: WatchChange[] = [];
    const file = join(kimi, 'local.toml');
    handle = watchCandidates(root, [file]);
    handle.onDidChange((e) => events.push(e));
    await handle.ready;

    await writeFile(join(root, 'ck_0002'), 'y');
    await writeFile(sessions, 'new');
    await wait(300);
    expect(events.some((e) => e.path.includes('ck_') || e.path.includes('sessions'))).toBe(false);

    await writeFile(file, 'hello');
    await expect.poll(() => events.some((e) => e.path === file), { timeout: 5000 }).toBe(true);
    expect(events.some((e) => e.path === kimi || e.path === root || e.path.includes('sessions'))).toBe(
      false,
    );
  });

  it('prunes events matching a custom ignored predicate', async () => {
    root = await mkdtemp(join(tmpdir(), 'watch-'));
    const events = await start({ ignored: (path) => path.includes('node_modules') });
    await untilWatching(events, root);

    await mkdir(join(root, 'node_modules', 'pkg'), { recursive: true });
    await writeFile(join(root, 'node_modules', 'pkg', 'index.js'), 'x');
    await writeFile(join(root, 'index.ts'), 'x');
    await wait(300);

    expect(events.some((e) => e.path.includes('node_modules'))).toBe(false);
    await expect.poll(() => events.some((e) => e.path === join(root, 'index.ts'))).toBe(true);
  });

  it('does not report changes below the configured depth', async () => {
    root = await mkdtemp(join(tmpdir(), 'watch-'));
    const events = await start({ depth: 0 });
    await untilWatching(events, root);

    await mkdir(join(root, 'sub'));
    await writeFile(join(root, 'top.txt'), 'x');
    await writeFile(join(root, 'sub', 'nested.txt'), 'x');
    await wait(300);

    await expect.poll(() => events.some((e) => e.path === join(root, 'top.txt'))).toBe(true);
    await expect.poll(() => events.some((e) => e.path === join(root, 'sub'))).toBe(true);
    expect(events.some((e) => e.path.endsWith('nested.txt'))).toBe(false);
  });

  it('does not start a filesystem watch when watch is disabled', async () => {
    root = await mkdtemp(join(tmpdir(), 'watch-disabled-'));
    setWatchEnabled(false);
    try {
      const events = await start();
      await writeFile(join(root, 'a.txt'), 'x');
      await wait(300);
      expect(events).toHaveLength(0);
    } finally {
      setWatchEnabled(true);
    }
  });

  it('stops firing after the handle is disposed', async () => {
    root = await mkdtemp(join(tmpdir(), 'watch-'));
    const events = await start();

    handle?.dispose();
    handle = undefined;

    await writeFile(join(root, 'after-dispose.txt'), 'x');
    await wait(300);

    expect(events).toHaveLength(0);
  });

  it('unrefs chokidar throttle timers and clears active ones on dispose', async () => {
    root = await mkdtemp(join(tmpdir(), 'watch-throttle-'));
    const file = join(root, 'a.txt');
    await writeFile(file, 'v1');
    const rootName = basename(root);
    const trackedTimers: ReturnType<typeof setTimeout>[] = [];
    const clearedTimers = new Set<ReturnType<typeof setTimeout>>();
    const watchers = new Set<ChokidarFSWatcher>();
    const originalClearTimeout = globalThis.clearTimeout;
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout').mockImplementation(((
      id: Parameters<typeof clearTimeout>[0],
    ) => {
      if (id !== undefined) clearedTimers.add(id as ReturnType<typeof setTimeout>);
      return originalClearTimeout(id);
    }) as typeof clearTimeout);
    const throttleHost = ChokidarFSWatcher.prototype as unknown as {
      _throttle(
        this: ChokidarFSWatcher,
        actionType: string,
        path: string,
        timeout: number,
      ): { timeoutObject?: ReturnType<typeof setTimeout> } | false;
    };
    const originalThrottle = throttleHost._throttle;
    const throttleSpy = vi
      .spyOn(throttleHost, '_throttle')
      .mockImplementation(function (this: ChokidarFSWatcher, actionType, path, timeout) {
        const result = originalThrottle.call(this, actionType, path, timeout);
        if (typeof path === 'string' && path.includes(rootName)) {
          watchers.add(this);
          if (result !== false && result.timeoutObject !== undefined) {
            trackedTimers.push(result.timeoutObject);
          }
        }
        return result;
      });
    onTestFinished(() => {
      throttleSpy.mockRestore();
      clearSpy.mockRestore();
    });

    const events = await start();
    await untilWatching(events, root);

    const modified = Promise.withResolvers<void>();
    let activeAtDispose: ReturnType<typeof setTimeout>[] = [];
    let refStatesBeforeDispose: boolean[] = [];
    let clearedOnDispose = 0;

    handle?.onDidChange((event) => {
      if (event.path !== file || event.action !== 'modified' || handle === undefined) return;
      const current = handle;
      handle = undefined;
      activeAtDispose = trackedTimers.filter((timer) => !clearedTimers.has(timer));
      refStatesBeforeDispose = activeAtDispose.map((timer) => timer.hasRef());
      current.dispose();
      clearedOnDispose = activeAtDispose.filter((timer) => clearedTimers.has(timer)).length;
      modified.resolve();
    });

    const writePromise = writeFile(file, 'v2-updated');
    const waitTimeout = setTimeout(() => {
      modified.reject(new Error(`timed out waiting for modified event on ${file}`));
    }, 5000);
    try {
      await Promise.all([writePromise, modified.promise]);
    } finally {
      clearTimeout(waitTimeout);
    }

    expect(activeAtDispose.length).toBeGreaterThan(0);
    expect(refStatesBeforeDispose).toEqual(activeAtDispose.map(() => false));
    expect(clearedOnDispose).toBe(activeAtDispose.length);

    const [watcherInstance] = watchers;
    expect(watcherInstance).toBeDefined();
    const timerCountAfterDispose = trackedTimers.length;
    const postDisposeThrottle = (
      watcherInstance as unknown as {
        _throttle(actionType: string, path: string, timeout: number): unknown;
      }
    )._throttle('readdir', root, 1000);
    expect(postDisposeThrottle).toBe(false);
    expect(trackedTimers.length).toBe(timerCountAfterDispose);
  });

  it('unrefs and clears real chokidar readdir 1000ms throttle timers on dispose', async () => {
    root = await mkdtemp(join(tmpdir(), 'watch-readdir-throttle-'));
    const rootName = basename(root);
    const clearedTimers = new Set<ReturnType<typeof setTimeout>>();
    const originalClearTimeout = globalThis.clearTimeout;
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout').mockImplementation(((
      id: Parameters<typeof clearTimeout>[0],
    ) => {
      if (id !== undefined) clearedTimers.add(id as ReturnType<typeof setTimeout>);
      return originalClearTimeout(id);
    }) as typeof clearTimeout);
    const throttleHost = ChokidarFSWatcher.prototype as unknown as {
      _throttle(
        this: ChokidarFSWatcher,
        actionType: string,
        path: string,
        timeout: number,
      ): { timeoutObject?: ReturnType<typeof setTimeout> } | false;
    };
    const originalThrottle = throttleHost._throttle;
    const observed = Promise.withResolvers<{
      readonly timeout: number;
      readonly activeBeforeDispose: boolean;
      readonly hasRefBeforeDispose: boolean;
      readonly clearedOnDispose: boolean;
    }>();
    let captured = false;
    const throttleSpy = vi
      .spyOn(throttleHost, '_throttle')
      .mockImplementation(function (this: ChokidarFSWatcher, actionType, path, timeout) {
        const result = originalThrottle.call(this, actionType, path, timeout);
        if (
          !captured &&
          actionType === 'readdir' &&
          typeof path === 'string' &&
          path.includes(rootName) &&
          result !== false &&
          result.timeoutObject !== undefined
        ) {
          captured = true;
          const timer = result.timeoutObject;
          queueMicrotask(() => {
            const activeBeforeDispose = !clearedTimers.has(timer);
            const hasRefBeforeDispose = timer.hasRef();
            handle?.dispose();
            handle = undefined;
            observed.resolve({
              timeout,
              activeBeforeDispose,
              hasRefBeforeDispose,
              clearedOnDispose: clearedTimers.has(timer),
            });
          });
        }
        return result;
      });
    onTestFinished(() => {
      throttleSpy.mockRestore();
      clearSpy.mockRestore();
    });

    handle = watch(root);
    const waitTimeout = setTimeout(() => {
      observed.reject(new Error(`timed out waiting for chokidar readdir throttle on ${root}`));
    }, 5000);
    try {
      const snapshot = await observed.promise;
      expect(snapshot.timeout).toBe(1000);
      expect(snapshot.activeBeforeDispose).toBe(true);
      expect(snapshot.hasRefBeforeDispose).toBe(false);
      expect(snapshot.clearedOnDispose).toBe(true);
    } finally {
      clearTimeout(waitTimeout);
    }
  });

  it('clears timeoutObject fallback entries and isolates throwing clear callbacks during dispose', async () => {
    root = await mkdtemp(join(tmpdir(), 'watch-throttle-fallback-'));
    const rootName = basename(root);
    const clearedTimers = new Set<ReturnType<typeof setTimeout>>();
    const watchers = new Set<ChokidarFSWatcher>();
    const originalClearTimeout = globalThis.clearTimeout;
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout').mockImplementation(((
      id: Parameters<typeof clearTimeout>[0],
    ) => {
      if (id !== undefined) clearedTimers.add(id as ReturnType<typeof setTimeout>);
      return originalClearTimeout(id);
    }) as typeof clearTimeout);
    const throttleHost = ChokidarFSWatcher.prototype as unknown as {
      _throttle(
        this: ChokidarFSWatcher,
        actionType: string,
        path: string,
        timeout: number,
      ): { timeoutObject?: ReturnType<typeof setTimeout> } | false;
    };
    const originalThrottle = throttleHost._throttle;
    const throttleSpy = vi
      .spyOn(throttleHost, '_throttle')
      .mockImplementation(function (this: ChokidarFSWatcher, actionType, path, timeout) {
        const result = originalThrottle.call(this, actionType, path, timeout);
        if (typeof path === 'string' && path.includes(rootName)) {
          watchers.add(this);
        }
        return result;
      });
    const fallbackTimer = setTimeout(() => {}, 10_000);
    const throwingTimer = setTimeout(() => {}, 10_000);
    const survivorTimer = setTimeout(() => {}, 10_000);
    fallbackTimer.unref();
    throwingTimer.unref();
    survivorTimer.unref();
    onTestFinished(() => {
      throttleSpy.mockRestore();
      clearSpy.mockRestore();
      originalClearTimeout(fallbackTimer);
      originalClearTimeout(throwingTimer);
      originalClearTimeout(survivorTimer);
    });

    await start();
    const [watcherInstance] = watchers;
    expect(watcherInstance).toBeDefined();

    const throttled = (
      watcherInstance as unknown as {
        _throttled: Map<string, Map<string, { timeoutObject?: ReturnType<typeof setTimeout>; clear?: () => void }>>;
      }
    )._throttled;
    const survivorClear = vi.fn(() => {
      clearTimeout(survivorTimer);
    });
    throttled.set('synthetic-fallback', new Map([['path-a', { timeoutObject: fallbackTimer }]]));
    throttled.set(
      'synthetic-drift',
      new Map([
        [
          'throws',
          {
            timeoutObject: throwingTimer,
            clear: () => {
              throw new Error('chokidar API drift');
            },
          },
        ],
        ['survives', { timeoutObject: survivorTimer, clear: survivorClear }],
      ]),
    );
    const closeSpy = vi.spyOn(watcherInstance!, 'close');

    expect(() => handle?.dispose()).not.toThrow();
    handle = undefined;

    expect(clearedTimers.has(fallbackTimer)).toBe(true);
    expect(clearedTimers.has(throwingTimer)).toBe(true);
    expect(survivorClear).toHaveBeenCalledTimes(1);
    expect(clearedTimers.has(survivorTimer)).toBe(true);
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it.skipIf(process.platform !== 'win32')(
    'reports changes under an 8.3 short path on Windows',
    async () => {
      root = await mkdtemp(join(tmpdir(), 'watch-'));
      const long = join(root, 'long directory name');
      await mkdir(long);
      const short = shortPathOf(long);
      expect(basename(short)).toMatch(/~\d/);
      expect(existsSync(short)).toBe(true);
      await writeFile(join(long, 'config.toml'), 'v1');
      const events: WatchChange[] = [];
      handle = watch(short, { depth: 0 });
      handle.onDidChange((e) => events.push(e));
      await handle.ready;

      await writeFile(join(long, 'config.toml'), 'v2');
      await writeFile(join(long, 'added.toml'), 'v1');

      await expect
        .poll(() => events, { timeout: 10000 })
        .toEqual(
          expect.arrayContaining([
            { path: join(short, 'config.toml'), action: 'modified', kind: 'file' },
            { path: join(short, 'added.toml'), action: 'created', kind: 'file' },
          ]),
        );
    },
    30000,
  );

  it.skipIf(process.platform !== 'darwin')(
    'signal mode keeps the fd footprint bounded on a fat subtree',
    async () => {
      root = await mkdtemp(join(tmpdir(), 'watch-fat-'));
      const fat = join(root, 'fat');
      await mkdir(fat, { recursive: true });
      for (let i = 0; i < 1200; i++) {
        await writeFile(join(fat, `f${i}.txt`), 'x');
      }

      const fdsBefore = readdirSync('/dev/fd').length;
      await start({ recursive: true, signal: true });
      const fdsAfter = readdirSync('/dev/fd').length;

      expect(fdsAfter - fdsBefore).toBeLessThan(50);
    },
    30000,
  );
});
