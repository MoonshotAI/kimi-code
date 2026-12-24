import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { enableMainCompileCache, pruneCompileCache } from '../../../src/main/app/compile-cache';

const STATUS = { FAILED: 0, ENABLED: 1, ALREADY_ENABLED: 2, DISABLED: 3 };

let userDataDir = '';
const log = { info: vi.fn(), warn: vi.fn() };

function fakeApi(status = STATUS.ENABLED) {
  return {
    constants: { compileCacheStatus: STATUS },
    enableCompileCache: vi.fn((directory?: string) => ({ status, directory })),
    flushCompileCache: vi.fn(),
  };
}

function startupSteps() {
  const listeners = new Set<(entry: { step: string }) => void>();
  return {
    listeners,
    on: (listener: (entry: { step: string }) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit: (step: string) => {
      for (const listener of listeners) listener({ step });
    },
  };
}

beforeEach(async () => {
  vi.useFakeTimers();
  log.info.mockReset();
  log.warn.mockReset();
  userDataDir = await mkdtemp(join(tmpdir(), 'compile-cache-'));
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(userDataDir, { recursive: true, force: true });
});

describe('enableMainCompileCache', () => {
  it('keeps the cache in a per-version directory under user data', () => {
    const api = fakeApi();
    const cache = enableMainCompileCache({ userDataDir, version: '1.8.0', packaged: true, log, api: api as never });

    expect(cache?.dir).toBe(join(userDataDir, 'main-compile-cache', '1.8.0'));
    expect(api.enableCompileCache).toHaveBeenCalledExactlyOnceWith(cache?.dir);
  });

  it('stays off for an unpackaged build', () => {
    const api = fakeApi();

    expect(enableMainCompileCache({ userDataDir, version: '1.8.0', packaged: false, log, api: api as never })).toBeUndefined();
    expect(api.enableCompileCache).not.toHaveBeenCalled();
  });

  it('carries on without a cache when Node refuses or throws', () => {
    const refused = fakeApi(STATUS.DISABLED);
    const throwing = fakeApi();
    throwing.enableCompileCache.mockImplementation(() => {
      throw new Error('EACCES: permission denied');
    });

    expect(enableMainCompileCache({ userDataDir, version: '1.8.0', packaged: true, log, api: refused as never })).toBeUndefined();
    expect(enableMainCompileCache({ userDataDir, version: '1.8.0', packaged: true, log, api: throwing as never })).toBeUndefined();
    expect(log.warn).toHaveBeenCalledExactlyOnceWith('[compile-cache] enable failed: EACCES: permission denied');
  });

  it('writes the cache once, a moment after the window is ready', async () => {
    const api = fakeApi();
    const steps = startupSteps();
    const cache = enableMainCompileCache({ userDataDir, version: '1.8.0', packaged: true, log, api: api as never });
    await mkdir(cache!.dir, { recursive: true });
    cache!.flushSoonAfter(steps.on);

    steps.emit('server-ready');
    vi.advanceTimersByTime(10_000);
    expect(api.flushCompileCache).not.toHaveBeenCalled();

    steps.emit('ui-ready');
    expect(api.flushCompileCache).not.toHaveBeenCalled();
    vi.advanceTimersByTime(3000);
    expect(api.flushCompileCache).toHaveBeenCalledOnce();
    expect(steps.listeners.size).toBe(0);
  });

  it('reports a failed write instead of throwing', async () => {
    const api = fakeApi();
    api.flushCompileCache.mockImplementation(() => {
      throw new Error('ENOSPC: no space left on device');
    });
    const cache = enableMainCompileCache({ userDataDir, version: '1.8.0', packaged: true, log, api: api as never });

    expect(() => cache!.flush()).not.toThrow();
    expect(log.warn).toHaveBeenCalledExactlyOnceWith('[compile-cache] flush failed: ENOSPC: no space left on device');
  });
});

describe('pruneCompileCache', () => {
  async function seed(root: string, version: string, bytes: number): Promise<void> {
    await mkdir(join(root, version, 'v24-arm64'), { recursive: true });
    await writeFile(join(root, version, 'v24-arm64', 'entry'), Buffer.alloc(bytes));
  }

  it('drops the caches of other app versions and keeps the current one', async () => {
    const root = join(userDataDir, 'main-compile-cache');
    await seed(root, '1.7.0', 10);
    await seed(root, '1.8.0', 10);

    expect(pruneCompileCache(root, '1.8.0')).toEqual(['1.7.0']);
    expect(await readdir(root)).toEqual(['1.8.0']);
  });

  it('starts the current cache over once it outgrows its limit', async () => {
    const root = join(userDataDir, 'main-compile-cache');
    await seed(root, '1.8.0', 2048);

    expect(pruneCompileCache(root, '1.8.0', 1024)).toEqual(['1.8.0']);
    expect(await readdir(root)).toEqual([]);
  });
});
