import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { currentProcessLiveness } from '@moonshot-ai/agent-core-v2/_base/utils/processLiveness';

import { readUpdateInstallLockVersion, tryAcquireUpdateInstallLock } from '#/cli/update/install-lock';
import { getUpdateInstallLockFile } from '#/utils/paths';

const fsMocks = vi.hoisted(() => ({
  linkError: null as string | null,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    link: async (
      src: Parameters<typeof actual.link>[0],
      dst: Parameters<typeof actual.link>[1],
    ) => {
      if (fsMocks.linkError !== null) {
        throw Object.assign(new Error('link() is not supported (mocked)'), {
          code: fsMocks.linkError,
        });
      }
      return actual.link(src, dst);
    },
  };
});

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'kimi-update-install-lock-'));
  vi.stubEnv('KIMI_CODE_HOME', dir);
  fsMocks.linkError = null;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('update install lock', () => {
  it('allows only one holder until the lock is released', async () => {
    const first = await tryAcquireUpdateInstallLock({ version: '0.5.0' });
    expect(first).not.toBeNull();
    expect(getUpdateInstallLockFile()).toBe(join(dir, 'updates', 'install.lock'));

    const second = await tryAcquireUpdateInstallLock({ version: '0.5.0' });
    expect(second).toBeNull();

    await first?.release();

    const third = await tryAcquireUpdateInstallLock({ version: '0.5.0' });
    expect(third).not.toBeNull();
    await third?.release();
  });

  it('grants the lock to exactly one of many concurrent acquirers', async () => {
    const attempts = await Promise.all(
      Array.from({ length: 20 }, () => tryAcquireUpdateInstallLock({ version: '0.5.0' })),
    );
    const winners = attempts.filter((handle) => handle !== null);
    expect(winners).toHaveLength(1);
    const held = JSON.parse(readFileSync(getUpdateInstallLockFile(), 'utf-8')) as {
      version: string;
    };
    expect(held.version).toBe('0.5.0');
    await winners[0]?.release();
  });

  it('grants exactly one winner when racing to take over a stale lock', async () => {
    const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
    await new Promise((resolve) => child.once('exit', resolve));
    writeAgedLock(child.pid ?? -1);

    const attempts = await Promise.all(
      Array.from({ length: 20 }, () => tryAcquireUpdateInstallLock({ version: '0.5.0' })),
    );
    const winners = attempts.filter((handle) => handle !== null);
    expect(winners).toHaveLength(1);
    await winners[0]?.release();
  });

  it('names the version being installed only while the installation runs', async () => {
    await expect(readUpdateInstallLockVersion()).resolves.toBeUndefined();

    const lock = await tryAcquireUpdateInstallLock({ version: '0.5.0' });
    await expect(readUpdateInstallLockVersion()).resolves.toBe('0.5.0');
    await lock?.release();
    await expect(readUpdateInstallLockVersion()).resolves.toBeUndefined();

    for (const damaged of ['{', '{"pid":1}', '{"version":""}']) {
      writeFileSync(getUpdateInstallLockFile(), damaged);
      await expect(readUpdateInstallLockVersion()).resolves.toBeUndefined();
    }
  });

  it.each([
    { cleanup: 'crashed two minutes ago', age: 120_000, acquired: true },
    { cleanup: 'is still going on', age: 0, acquired: false },
  ])('takes over an abandoned lock unless another cleanup $cleanup', async ({ age, acquired }) => {
    const filePath = getUpdateInstallLockFile();
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, JSON.stringify({ version: '0.4.0' }));
    writeFileSync(`${filePath}.takeover`, 'other');
    const touched = new Date(Date.now() - age);
    utimesSync(`${filePath}.takeover`, touched, touched);

    const lock = await tryAcquireUpdateInstallLock({ version: '0.5.0' });

    expect(lock !== null).toBe(acquired);
    await expect(readUpdateInstallLockVersion()).resolves.toBe(acquired ? '0.5.0' : '0.4.0');
    expect(existsSync(`${filePath}.takeover`)).toBe(!acquired);
    await lock?.release();
  });

  it('recovers from a corrupt lock file', async () => {
    const filePath = getUpdateInstallLockFile();
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, '{', 'utf-8');
    const old = new Date(Date.now() - 2 * 60 * 1000);
    utimesSync(filePath, old, old);

    const lock = await tryAcquireUpdateInstallLock({ version: '0.5.0' });

    expect(lock).not.toBeNull();
    await lock?.release();
  });

  it('treats a young unparseable lock as a publish in progress', async () => {
    const filePath = getUpdateInstallLockFile();
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, '{', 'utf-8');

    const lock = await tryAcquireUpdateInstallLock({ version: '0.5.0' });

    expect(lock).toBeNull();
  });

  it('acquires, excludes and releases on filesystems without hard-link support', async () => {
    fsMocks.linkError = 'ENOTSUP';

    const first = await tryAcquireUpdateInstallLock({ version: '0.5.0' });
    expect(first).not.toBeNull();
    expect(await tryAcquireUpdateInstallLock({ version: '0.5.0' })).toBeNull();

    await first?.release();
    const again = await tryAcquireUpdateInstallLock({ version: '0.5.0' });
    expect(again).not.toBeNull();
    await again?.release();
  });

  it('grants exactly one winner under concurrent exclusive-create publishes', async () => {
    fsMocks.linkError = 'ENOTSUP';

    const attempts = await Promise.all(
      Array.from({ length: 20 }, () => tryAcquireUpdateInstallLock({ version: '0.5.0' })),
    );
    const winners = attempts.filter((handle) => handle !== null);
    expect(winners).toHaveLength(1);
    await winners[0]?.release();
  });

  it('takes over a stale lock without hard-link support', async () => {
    fsMocks.linkError = 'ENOTSUP';
    const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
    await new Promise((resolve) => child.once('exit', resolve));
    writeAgedLock(child.pid ?? -1);

    const lock = await tryAcquireUpdateInstallLock({ version: '0.5.0' });

    expect(lock).not.toBeNull();
    await lock?.release();
  });

  function writeAgedLock(pid: number, liveness?: string): void {
    const filePath = getUpdateInstallLockFile();
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(
      filePath,
      `${JSON.stringify({
        version: '0.5.0',
        pid,
        startedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
        ...(liveness === undefined ? {} : { liveness }),
      })}\n`,
      'utf-8',
    );
  }

  it('does not treat an aged lock as stale while its holder process is alive', async () => {
    const holder = await tryAcquireUpdateInstallLock({ version: '0.5.0' });
    expect(holder).not.toBeNull();

    const lock = await tryAcquireUpdateInstallLock({
      version: '0.5.0',
      now: new Date(Date.now() + 60 * 60 * 1000),
    });

    expect(lock).toBeNull();
    await holder?.release();
  });

  it('sweeps an aged lock whose pid now belongs to a process started after it', async () => {
    const reused = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    try {
      await new Promise((resolve) => reused.once('spawn', resolve));
      writeAgedLock(reused.pid ?? -1, 'kimi-code-live-0-00000000000000000000000000000000');

      const lock = await tryAcquireUpdateInstallLock({ version: '0.5.0' });

      expect(lock).not.toBeNull();
      const held = JSON.parse(readFileSync(getUpdateInstallLockFile(), 'utf-8')) as {
        pid: number;
        liveness?: string;
      };
      expect(held.pid).toBe(process.pid);
      expect(held.liveness).toBe(currentProcessLiveness());
      await lock?.release();
    } finally {
      reused.kill('SIGKILL');
    }
  });

  it('sweeps an aged lock whose holder process is gone', async () => {
    const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
    await new Promise((resolve) => child.once('exit', resolve));
    writeAgedLock(child.pid ?? -1);

    const lock = await tryAcquireUpdateInstallLock({ version: '0.5.0' });

    expect(lock).not.toBeNull();
    await lock?.release();
  });

  it('sweeps a young lock whose holder process is gone', async () => {
    const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
    await new Promise((resolve) => child.once('exit', resolve));
    const filePath = getUpdateInstallLockFile();
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(
      filePath,
      `${JSON.stringify({
        version: '0.5.0',
        pid: child.pid ?? -1,
        startedAt: new Date().toISOString(),
      })}\n`,
      'utf-8',
    );

    const lock = await tryAcquireUpdateInstallLock({ version: '0.5.0' });

    expect(lock).not.toBeNull();
    await lock?.release();
  });
});
