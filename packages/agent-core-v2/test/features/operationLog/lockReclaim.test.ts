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
const realExports = { ...nodeFs };

interface Interleave {
  lockPath: string;
  replacedPath: string;
  armed: boolean;
  removed: string[];
  writeAttempts: number;
}

const interleave: Interleave = {
  lockPath: '',
  replacedPath: '',
  armed: false,
  removed: [],
  writeAttempts: 0,
};

const sentinel = Object.assign(new Error('stop retrying'), { code: 'EACCES' });

void mock.module('node:fs/promises', () => ({
  ...realExports,
  writeFile: (path: unknown, data: unknown, options?: unknown) => {
    interleave.writeAttempts += 1;
    if (interleave.writeAttempts > 1) throw sentinel;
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

const STALE_TOKEN = 'stale-token';

describe('RepositoryViewService capture lock reclaim', () => {
  let root: string;

  beforeEach(async () => {
    root = await realMkdtemp(join(tmpdir(), 'capture-lock-'));
    interleave.lockPath = join(root, 'capture.lock');
    interleave.replacedPath = '';
    interleave.armed = false;
    interleave.removed = [];
    interleave.writeAttempts = 0;
    const stale = new Date(Date.now() - 120_000);
    await realWriteFile(interleave.lockPath, STALE_TOKEN, { encoding: 'utf8' });
    await realUtimes(interleave.lockPath, stale, stale);
  });

  afterEach(async () => {
    await realRm(root, { recursive: true, force: true });
  });

  it('does not delete a lock another process recreated after it was judged stale', async () => {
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
    const withCaptureFileLock = (
      service as unknown as { withCaptureFileLock(run: () => Promise<void>): Promise<void> }
    ).withCaptureFileLock.bind(service);

    interleave.armed = true;
    const failure = await withCaptureFileLock(() => Promise.resolve()).catch(
      (error: unknown) => error,
    );

    expect(failure).toBe(sentinel);
    expect(interleave.removed).toEqual([]);
    expect(interleave.replacedPath).not.toBe('');
    expect(await Bun.file(interleave.replacedPath).text()).toBe('fresh-token');
  });
});
