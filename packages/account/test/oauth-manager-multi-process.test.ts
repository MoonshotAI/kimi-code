import { mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createTempWorkDir, spawnInlineWorkers, type TempDirHandle } from './helpers';

const OAUTH_ENTRY_URL = new URL('../src/index.ts', import.meta.url).href;

const WORKER_SCRIPT = `
  import { readFile, writeFile, appendFile, mkdir, rm, stat } from 'node:fs/promises';
  import { join } from 'node:path';

  // The lock checks its directory every few seconds. Set once it found the directory gone and dealt with that.
  let lockLossHandled = false;
  if (process.env.KIMI_LOSE_LOCK === '1') {
    const { default: fs } = await import('node:fs');
    const realStat = fs.stat;
    fs.stat = (path, ...args) => {
      const callback = args.pop();
      realStat(path, ...args, (error, stats) => {
        const lockIsGone = error?.code === 'ENOENT' && String(path).endsWith('test-provider.lock');
        callback(error, stats);
        if (lockIsGone) lockLossHandled = true;
      });
    };
  }

  const { OAuthManager } = await import(new URL('./oauth-manager.ts', process.env.KIMI_OAUTH_ENTRY));
  const { OAuthUnauthorizedError } = await import(process.env.KIMI_OAUTH_ENTRY);

  const shareDir = process.env.KIMI_CODE_HOME;
  const tokenPath = join(shareDir, 'token.json');
  const counterPath = join(shareDir, 'refresh-count.txt');
  const readyPath = join(shareDir, 'first-load-ready.txt');
  const lockDir = join(shareDir, 'oauth');
  await mkdir(lockDir, { recursive: true });

  async function until(condition) {
    const deadline = Date.now() + 10_000;
    while (!(await condition().catch(() => false))) {
      if (Date.now() >= deadline) throw new Error('timed out waiting for the other worker');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  async function waitForFirstLoadBarrier() {
    if (process.env.KIMI_SYNC_FIRST_LOAD !== '1') return;
    await appendFile(readyPath, '.');
    const expected = Number(process.env.KIMI_WORKER_COUNT || '1');
    await until(async () => (await stat(readyPath)).size >= expected);
  }

  const config = {
    name: 'test-provider',
    oauthHost: 'https://unused.test',
    clientId: 'test',
  };

  /** File-backed TokenStorage keyed on the single provider 'test-provider'. */
  let firstLoad = true;
  const storage = {
    async load(name) {
      try {
        const raw = await readFile(tokenPath, 'utf8');
        if (firstLoad) {
          firstLoad = false;
          await waitForFirstLoadBarrier();
        }
        const parsed = JSON.parse(raw);
        return parsed[name];
      } catch {
        return undefined;
      }
    },
    async save(name, token) {
      // Read-modify-write. Good enough for the test oracle; the real
      // cross-process correctness comes from the lock, not the storage.
      let bag = {};
      try {
        bag = JSON.parse(await readFile(tokenPath, 'utf8'));
      } catch {
        bag = {};
      }
      bag[name] = token;
      await writeFile(tokenPath, JSON.stringify(bag), 'utf8');
    },
    async remove(name) {},
    async list() { return ['test-provider']; },
  };

  /** Both workers send the same refresh token; the server accepts it once. */
  async function takeTurn(refreshToken) {
    try {
      await writeFile(join(shareDir, 'used-' + refreshToken), '', { flag: 'wx' });
    } catch {
      await until(async () => !(await readFile(tokenPath, 'utf8')).includes(refreshToken));
      throw new OAuthUnauthorizedError('refresh token already used');
    }
    await until(async () => (await stat(counterPath)).size >= 2);
  }

  /** refreshImpl increments the oracle file and hands back a rotated token. */
  const refreshImpl = async (_config, refreshToken) => {
    // One byte per observed refresh; O_APPEND is atomic on POSIX.
    await appendFile(counterPath, '.');
    if (process.env.KIMI_SINGLE_USE_REFRESH === '1') await takeTurn(refreshToken);
    if (process.env.KIMI_LOSE_LOCK === '1') {
      await rm(join(lockDir, 'test-provider.lock'), { recursive: true });
      await until(async () => lockLossHandled);
    }
    const nowSec = Math.floor(Date.now() / 1000);
    return {
      accessToken: 'at-refreshed-' + String(nowSec),
      refreshToken: 'rt-rotated-' + String(nowSec),
      expiresAt: nowSec + 3600,
      scope: '',
      tokenType: 'Bearer',
      expiresIn: 3600,
    };
  };

  const manager = new OAuthManager({
    config,
    storage,
    refreshTokenImpl: refreshImpl,
    // minimal stubs — unused on ensureFresh
    requestDeviceImpl: async () => { throw new Error('unused'); },
    pollDeviceImpl: async () => { throw new Error('unused'); },
    now: () => Math.floor(Date.now() / 1000),
  });

  // Every worker attempts a forced refresh. With a cross-process lock
  // in place, only one worker's refreshImpl runs; the others read the
  // rotated storage and return its accessToken without calling
  // refreshImpl.
  try {
    const token = await manager.ensureFresh({ force: true });
    process.stdout.write('ok:' + token + '\\n');
  } catch (err) {
    process.stdout.write('err:' + (err && err.message ? err.message : String(err)) + '\\n');
  }
  // Debug trace so the test oracle can diagnose mis-locking.
  if (process.env.DEBUG_OAUTH_WORKER === '1') {
    process.stderr.write('[worker ' + process.env.KIMI_WORKER_ID + '] done\\n');
  }
`;

async function seedInitialToken(shareDir: string): Promise<void> {
  const tokenPath = join(shareDir, 'token.json');
  const nowSec = Math.floor(Date.now() / 1000);
  const token = {
    'test-provider': {
      accessToken: 'at-initial',
      refreshToken: 'rt-initial',
      expiresAt: nowSec + 60,
      scope: '',
      tokenType: 'Bearer',
      expiresIn: 3600,
    },
  };
  const { writeFile } = await import('node:fs/promises');
  await writeFile(tokenPath, JSON.stringify(token), 'utf8');
}

async function readRefreshCount(shareDir: string): Promise<number> {
  const counterPath = join(shareDir, 'refresh-count.txt');
  try {
    const s = await stat(counterPath);
    return s.size;
  } catch {
    return 0;
  }
}

const tmpHandles: TempDirHandle[] = [];

afterEach(async () => {
  while (tmpHandles.length > 0) {
    await tmpHandles.pop()!.cleanup();
  }
});

describe('OAuthManager cross-process refresh lock', () => {
  it('2 workers concurrently force-refresh → exactly one refreshImpl fires', async () => {
    const dir = await createTempWorkDir();
    tmpHandles.push(dir);
    await seedInitialToken(dir.path);

    const workers = await spawnInlineWorkers({
      count: 2,
      inlineScript: WORKER_SCRIPT,
      tmpDir: dir.path,
      shareDir: dir.path,
      timeoutMs: 30_000,
      env: {
        KIMI_OAUTH_ENTRY: OAUTH_ENTRY_URL,
        KIMI_SYNC_FIRST_LOAD: '1',
        KIMI_WORKER_COUNT: '2',
      },
    });

    for (const w of workers) {
      expect(w.exitCode, `worker ${String(w.id)} stderr: ${w.stderr}`).toBe(0);
      expect(w.stdout.startsWith('ok:')).toBe(true);
    }

    const count = await readRefreshCount(dir.path);
    expect(count).toBe(1);
  }, 45_000);

  it('stale lock (held by a killed worker) is reclaimed after stale timeout', async () => {
    const dir = await createTempWorkDir();
    tmpHandles.push(dir);
    await seedInitialToken(dir.path);
    await mkdir(join(dir.path, 'oauth'), { recursive: true });

    const { utimes } = await import('node:fs/promises');
    const lockDir = join(dir.path, 'oauth', 'test-provider.lock');
    await mkdir(lockDir, { recursive: true });
    const tenSecondsAgo = (Date.now() - 10_000) / 1000;
    await utimes(lockDir, tenSecondsAgo, tenSecondsAgo);

    const workers = await spawnInlineWorkers({
      count: 1,
      inlineScript: WORKER_SCRIPT,
      tmpDir: dir.path,
      shareDir: dir.path,
      timeoutMs: 20_000,
      env: {
        KIMI_OAUTH_ENTRY: OAUTH_ENTRY_URL,
      },
    });

    expect(workers[0]?.exitCode).toBe(0);
    expect(workers[0]?.stdout.startsWith('ok:')).toBe(true);
  }, 30_000);

  it('finishes the refresh and keeps running when its lock is taken away meanwhile', async () => {
    const dir = await createTempWorkDir();
    tmpHandles.push(dir);
    await seedInitialToken(dir.path);

    const [worker] = await spawnInlineWorkers({
      count: 1,
      inlineScript: WORKER_SCRIPT,
      tmpDir: dir.path,
      shareDir: dir.path,
      timeoutMs: 20_000,
      env: {
        KIMI_OAUTH_ENTRY: OAUTH_ENTRY_URL,
        KIMI_LOSE_LOCK: '1',
      },
    });

    expect(worker?.exitCode, worker?.stderr).toBe(0);
    expect(worker?.stdout).toMatch(/^ok:at-refreshed-/);
    expect(await readFile(join(dir.path, 'token.json'), 'utf8')).toContain('rt-rotated-');
  }, 30_000);
});

describe('OAuthManager refreshing in two processes with the lock turned off', () => {
  it('signs neither process out when the server accepts the shared refresh token once', async () => {
    const dir = await createTempWorkDir();
    tmpHandles.push(dir);
    await seedInitialToken(dir.path);

    const workers = await spawnInlineWorkers({
      count: 2,
      inlineScript: WORKER_SCRIPT,
      tmpDir: dir.path,
      shareDir: dir.path,
      timeoutMs: 30_000,
      env: {
        KIMI_OAUTH_ENTRY: OAUTH_ENTRY_URL,
        KIMI_DISABLE_OAUTH_LOCK: '1',
        KIMI_SINGLE_USE_REFRESH: '1',
        KIMI_SYNC_FIRST_LOAD: '1',
        KIMI_WORKER_COUNT: '2',
      },
    });

    expect(await readRefreshCount(dir.path)).toBe(2);
    const stored = JSON.parse(await readFile(join(dir.path, 'token.json'), 'utf8')) as Record<string, { accessToken: string }>;
    const { accessToken } = stored['test-provider']!;
    expect(accessToken).toMatch(/^at-refreshed-/);
    expect(workers.map((worker) => worker.stdout.trim())).toEqual([`ok:${accessToken}`, `ok:${accessToken}`]);
  }, 45_000);
});
