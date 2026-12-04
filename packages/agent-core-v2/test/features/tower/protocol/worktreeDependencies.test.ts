import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'bun:test';

import { ensureWorktreeDependencies } from '#/features/tower/protocol/worktreeDependencies';

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'tower-worktree-deps-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('ensureWorktreeDependencies', () => {
  it('leaves a worktree that already has node_modules alone', async () => {
    const dir = await tempDir();
    await mkdir(join(dir, 'node_modules'));
    let runs = 0;
    const status = await ensureWorktreeDependencies(dir, {
      run: () => {
        runs += 1;
        return Promise.resolve();
      },
    });
    expect(status).toEqual({ kind: 'present' });
    expect(runs).toBe(0);
  });

  it('installs with the frozen lockfile when node_modules is missing', async () => {
    const dir = await tempDir();
    await writeFile(join(dir, 'bun.lock'), '');
    const calls: string[] = [];
    const status = await ensureWorktreeDependencies(dir, {
      run: (cwd) => {
        calls.push(cwd);
        return Promise.resolve();
      },
    });
    expect(status).toEqual({ kind: 'installed' });
    expect(calls).toEqual([dir]);
  });

  it('skips a checkout that does not use Bun', async () => {
    const dir = await tempDir();
    let runs = 0;
    const status = await ensureWorktreeDependencies(dir, {
      run: () => {
        runs += 1;
        return Promise.resolve();
      },
    });
    expect(status).toEqual({ kind: 'skipped' });
    expect(runs).toBe(0);
  });

  it('reports a failed install with its first error line', async () => {
    const dir = await tempDir();
    await writeFile(join(dir, 'bun.lock'), '');
    const status = await ensureWorktreeDependencies(dir, {
      run: () => Promise.reject(new Error('network unavailable\nretry later')),
    });
    expect(status).toEqual({ kind: 'failed', reason: 'network unavailable' });
  });
});
