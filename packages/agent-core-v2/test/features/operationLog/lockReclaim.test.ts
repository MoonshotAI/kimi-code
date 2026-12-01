import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import * as nodeFs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { RepositoryViewService as RepositoryViewServiceInstance } from '#/features/operationLog/repositoryViewService';

const realStat = nodeFs.stat;
const realRm = nodeFs.rm;
const realWriteFile = nodeFs.writeFile;
const realUtimes = nodeFs.utimes;
const realMkdtemp = nodeFs.mkdtemp;
const realMkdir = nodeFs.mkdir;
const realExports = { ...nodeFs };

interface Interleave {
  lockPath: string;
  replacedPath: string;
  armed: boolean;
  removed: string[];
  writeAttempts: number;
  maxWriteAttempts: number;
  stopError: unknown;
}

const interleave: Interleave = {
  lockPath: '',
  replacedPath: '',
  armed: false,
  removed: [],
  writeAttempts: 0,
  maxWriteAttempts: 1,
  stopError: Object.assign(new Error('stop retrying'), { code: 'EACCES' }),
};

const spinError = new Error('reclaim loop never reached its deadline');

void mock.module('node:fs/promises', () => ({
  ...realExports,
  writeFile: (path: unknown, data: unknown, options?: unknown) => {
    interleave.writeAttempts += 1;
    if (interleave.writeAttempts > interleave.maxWriteAttempts) throw interleave.stopError;
    return realWriteFile(path as string, data as string, options as never);
  },
  stat: async (path: unknown, options?: unknown) => {
    const info = await realStat(path as string, options as never);
    if (interleave.armed && String(path).endsWith('capture.lock')) {
      interleave.armed = false;
      interleave.replacedPath = String(path);
      const now = new Date();
      await realWriteFile(interleave.replacedPath, 'fresh-token', { encoding: 'utf8' });
      await realUtimes(interleave.replacedPath, now, now);
    }
    return info;
  },
  rm: (path: unknown, options?: unknown) => {
    interleave.removed.push(String(path));
    return realRm(path as string, options as never);
  },
}));

const { RepositoryViewService } = await import('#/features/operationLog/repositoryViewService');
const { OperationLogError } = await import('#/features/operationLog/operationLog');

const STALE_TOKEN = 'stale-token';

function makeService(root: string): (run: () => Promise<void>) => Promise<void> {
  const Ctor = RepositoryViewService as unknown as new (
    repoRoot: string,
    gitDir: string,
    storageRoot: string,
    actualObjectDir: string,
    shadowIndexPath: string,
    shadowObjectDir: string,
    recoveryPath: string,
    refsFromFiles: boolean,
  ) => RepositoryViewServiceInstance;
  const service = new Ctor(
    root,
    join(root, '.git'),
    root,
    join(root, '.git', 'objects'),
    join(root, 'index'),
    join(root, 'objects'),
    join(root, 'recovery'),
    false,
  );
  return (
    service as unknown as { withCaptureFileLock(run: () => Promise<void>): Promise<void> }
  ).withCaptureFileLock.bind(service);
}

describe('RepositoryViewService capture lock reclaim', () => {
  let root: string;

  beforeEach(async () => {
    root = await realMkdtemp(join(tmpdir(), 'capture-lock-'));
    interleave.lockPath = join(root, 'capture.lock');
    interleave.replacedPath = '';
    interleave.armed = false;
    interleave.removed = [];
    interleave.writeAttempts = 0;
    interleave.maxWriteAttempts = 1;
    interleave.stopError = Object.assign(new Error('stop retrying'), { code: 'EACCES' });
    const stale = new Date(Date.now() - 120_000);
    await realWriteFile(interleave.lockPath, STALE_TOKEN, { encoding: 'utf8' });
    await realUtimes(interleave.lockPath, stale, stale);
  });

  afterEach(async () => {
    await realRm(root, { recursive: true, force: true });
  });

  it('does not delete a lock another process recreated after it was judged stale', async () => {
    const withCaptureFileLock = makeService(root);

    interleave.armed = true;
    const failure = await withCaptureFileLock(() => Promise.resolve()).catch(
      (error: unknown) => error,
    );

    expect(failure).toBe(interleave.stopError);
    expect(interleave.removed).toEqual([]);
    expect(interleave.replacedPath).not.toBe('');
    expect(await Bun.file(interleave.replacedPath).text()).toBe('fresh-token');
  });

  it('gives up on its deadline when a stale lock cannot be read', async () => {
    await realRm(interleave.lockPath, { force: true });
    await realMkdir(interleave.lockPath);
    const stale = new Date(Date.now() - 120_000);
    await realUtimes(interleave.lockPath, stale, stale);
    interleave.maxWriteAttempts = 40;
    interleave.stopError = spinError;
    const withCaptureFileLock = makeService(root);

    const realNow = Date.now;
    let fakeNow = realNow();
    Date.now = () => {
      fakeNow += 20_000;
      return fakeNow;
    };
    try {
      const failure = await withCaptureFileLock(() => Promise.resolve()).catch(
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(OperationLogError);
      expect((failure as Error).message).toMatch(/locked by another process/);
      expect(interleave.writeAttempts).toBeLessThan(10);
      expect(interleave.removed).toEqual([]);
    } finally {
      Date.now = realNow;
    }
  });
});
