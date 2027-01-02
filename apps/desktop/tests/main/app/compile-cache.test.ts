import { readdirSync } from 'node:fs';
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
  log.info.mockReset();
  log.warn.mockReset();
  userDataDir = await mkdtemp(join(tmpdir(), 'compile-cache-'));
});

afterEach(async () => {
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

  it('cleans up old versions once the window is ready', async () => {
    const steps = startupSteps();
    const cache = enableMainCompileCache({ userDataDir, version: '1.8.0', packaged: true, log, api: fakeApi() as never });
    const root = join(userDataDir, 'main-compile-cache');
    await mkdir(join(root, '1.7.0'), { recursive: true });
    await mkdir(cache!.dir);
    cache!.pruneAfterStartup(steps.on);

    steps.emit('server-ready');
    expect((await readdir(root)).toSorted()).toEqual(['1.7.0', '1.8.0']);
    steps.emit('ui-ready');
    await vi.waitFor(() => expect(log.info).toHaveBeenCalledWith(expect.stringContaining('1.7.0')));
    expect(await readdir(root)).toEqual(['1.8.0']);
    expect(steps.listeners.size).toBe(0);
  });

  it('reports a cleanup failure when the cache directory is missing', async () => {
    const steps = startupSteps();
    const cache = enableMainCompileCache({ userDataDir, version: '1.8.0', packaged: true, log, api: fakeApi() as never });
    cache!.pruneAfterStartup(steps.on);
    steps.emit('ui-ready');
    await vi.waitFor(() => expect(log.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('ENOENT')));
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

    const cleanup = pruneCompileCache(root, '1.8.0');
    expect(readdirSync(root).toSorted()).toEqual(['1.7.0', '1.8.0']);
    expect(await cleanup).toEqual(['1.7.0']);
    expect(await readdir(root)).toEqual(['1.8.0']);
  });

  it('starts the current cache over once it outgrows its limit', async () => {
    const root = join(userDataDir, 'main-compile-cache');
    await seed(root, '1.8.0', 2048);

    expect(await pruneCompileCache(root, '1.8.0', 1024)).toEqual(['1.8.0']);
    const active = join(root, '1.8.0', 'v24-arm64');
    await writeFile(join(active, 'next-launch'), 'compiled');
    expect(await readdir(active)).toEqual(['next-launch']);
  });
});
