import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import * as nodeFs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const realStat = nodeFs.stat;
const realRm = nodeFs.rm;
const realWriteFile = nodeFs.writeFile;
const realUtimes = nodeFs.utimes;
const realMkdtemp = nodeFs.mkdtemp;
const realMkdir = nodeFs.mkdir;
const realExports = { ...nodeFs };

interface Interleave {
  replacedPath: string;
  armed: boolean;
  removed: string[];
  writeAttempts: number;
  maxWriteAttempts: number;
  stopError: unknown;
}

const interleave: Interleave = {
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
    if (interleave.armed && String(path).endsWith('.lock')) {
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

const { FileSnapshotStore } = await import('#/features/snapshot/fileSnapshotStore');

const STALE_TOKEN = 'stale-token';

describe('FileSnapshotStore lock reclaim', () => {
  let root: string;
  let lockPath: string;

  beforeEach(async () => {
    root = await realMkdtemp(join(tmpdir(), 'snapshot-lock-'));
    lockPath = join(root, '.lock');
    interleave.replacedPath = '';
    interleave.armed = false;
    interleave.removed = [];
    interleave.writeAttempts = 0;
    interleave.maxWriteAttempts = 1;
    interleave.stopError = Object.assign(new Error('stop retrying'), { code: 'EACCES' });
    const stale = new Date(Date.now() - 120_000);
    await realWriteFile(lockPath, STALE_TOKEN, { encoding: 'utf8' });
    await realUtimes(lockPath, stale, stale);
  });

  afterEach(async () => {
    await realRm(root, { recursive: true, force: true });
  });

  it('does not delete a lock another process recreated after it was judged stale', async () => {
    const store = new FileSnapshotStore(root);
    const openFileLock = (
      store as unknown as { openFileLock(): Promise<() => Promise<void>> }
    ).openFileLock.bind(store);

    interleave.armed = true;
    const failure = await openFileLock().catch((error: unknown) => error);

    expect(failure).toBe(interleave.stopError);
    expect(interleave.removed).toEqual([]);
    expect(interleave.replacedPath).not.toBe('');
    expect(await Bun.file(interleave.replacedPath).text()).toBe('fresh-token');
  });

  it('gives up on its deadline when a stale lock cannot be read', async () => {
    await realRm(lockPath, { force: true });
    await realMkdir(lockPath);
    const stale = new Date(Date.now() - 120_000);
    await realUtimes(lockPath, stale, stale);
    interleave.maxWriteAttempts = 40;
    interleave.stopError = spinError;
    const store = new FileSnapshotStore(root);
    const openFileLock = (
      store as unknown as { openFileLock(): Promise<() => Promise<void>> }
    ).openFileLock.bind(store);

    const realNow = Date.now;
    let fakeNow = realNow();
    Date.now = () => {
      fakeNow += 20_000;
      return fakeNow;
    };
    try {
      const failure = await openFileLock().catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toMatch(/Timed out waiting for the snapshot lock/);
      expect(interleave.writeAttempts).toBeLessThan(10);
      expect(interleave.removed).toEqual([]);
    } finally {
      Date.now = realNow;
    }
  });
});
