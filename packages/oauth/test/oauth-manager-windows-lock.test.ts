/**
 * Windows refresh-lock behavior of OAuthManager.
 *
 * The Windows branch of `acquireRefreshLock` uses a `wx`-created lock file
 * instead of `proper-lockfile`. These cases pin the two properties the POSIX
 * path gets from `proper-lockfile` (mtime renewal while held, a stale window
 * that can never rob a live holder) plus the handle/cleanup contract when
 * writing the owner pid fails.
 *
 * Platform: win32 only — every other platform takes the `proper-lockfile`
 * branch and never reaches this code.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, open, rm, stat, unlink, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { OAuthManager } from '../src/oauth-manager';
import type { TokenStorage } from '../src/storage';
import type { OAuthFlowConfig, TokenInfo } from '../src/types';

const config: OAuthFlowConfig = {
  name: 'kimi-code',
  oauthHost: 'https://unused.test',
  clientId: 'test-client-id',
};

class InMemoryStorage implements TokenStorage {
  public token: TokenInfo | undefined = {
    accessToken: 'at-old',
    refreshToken: 'rt-old',
    expiresAt: 1_000_000_100,
    scope: '',
    tokenType: 'Bearer',
    expiresIn: 3600,
  };

  async load(): Promise<TokenInfo | undefined> {
    return this.token;
  }

  async save(_name: string, token: TokenInfo): Promise<void> {
    this.token = token;
  }

  async remove(): Promise<void> {
    this.token = undefined;
  }

  async list(): Promise<string[]> {
    return this.token === undefined ? [] : [config.name];
  }
}

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function makeConfigDir(): Promise<{ dir: string; lockFile: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'kimi-oauth-winlock-'));
  tempDirs.push(dir);
  await mkdir(join(dir, 'oauth'), { recursive: true });
  return { dir, lockFile: join(dir, 'oauth', `${config.name}.winlock`) };
}

function refreshedToken(): TokenInfo {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    accessToken: `at-${nowSec}`,
    refreshToken: `rt-${nowSec}`,
    scope: '',
    tokenType: 'Bearer',
    expiresIn: 3600,
    expiresAt: nowSec + 3600,
  };
}

describe.skipIf(process.platform !== 'win32')('OAuthManager Windows refresh lock', () => {
  it('re-touches the lock file while a refresh is in flight', async () => {
    const { dir, lockFile } = await makeConfigDir();
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const manager = new OAuthManager({
      config,
      storage: new InMemoryStorage(),
      configDir: dir,
      refreshTokenImpl: async () => {
        await held;
        return refreshedToken();
      },
    });

    const pending = manager.ensureFresh({ force: true });
    try {
      for (let i = 0; i < 100 && !existsSync(lockFile); i += 1) {
        await delay(10);
      }
      expect(existsSync(lockFile)).toBe(true);
      const acquiredAt = (await stat(lockFile)).mtimeMs;

      await delay(2_500);
      const laterAt = (await stat(lockFile)).mtimeMs;
      // A holder that is still alive must keep the file's mtime fresh, exactly
      // as proper-lockfile's `update` does on POSIX.
      expect(laterAt).toBeGreaterThan(acquiredAt + 500);
    } finally {
      release?.();
      await pending;
    }
  }, 30_000);

  it('does not reclaim a lock that is still inside the refresh window', async () => {
    const { dir, lockFile } = await makeConfigDir();
    await open(lockFile, 'w').then(async (handle) => {
      await handle.writeFile('999999');
      await handle.close();
    });
    // Held by a peer that is mid-refresh: 30 s old, far beyond the old 5 s
    // stale threshold but well inside one refresh.
    const thirtySecondsAgo = (Date.now() - 30_000) / 1000;
    await utimes(lockFile, thirtySecondsAgo, thirtySecondsAgo);

    let refreshCalls = 0;
    const manager = new OAuthManager({
      config,
      storage: new InMemoryStorage(),
      configDir: dir,
      refreshTokenImpl: async () => {
        refreshCalls += 1;
        return refreshedToken();
      },
    });

    const pending = manager.ensureFresh({ force: true });
    try {
      await delay(1_500);
      expect(existsSync(lockFile)).toBe(true);
      expect(refreshCalls).toBe(0);
    } finally {
      // Let the waiter through so the test does not leave a retry loop behind.
      await unlink(lockFile).catch(() => undefined);
      await pending;
    }
    expect(refreshCalls).toBe(1);
  }, 30_000);

  it('still reclaims a lock left behind by a crashed holder', async () => {
    const { dir, lockFile } = await makeConfigDir();
    await open(lockFile, 'w').then(async (handle) => {
      await handle.writeFile('999999');
      await handle.close();
    });
    // Older than the longest a single refresh can hold the lock.
    const longAgo = (Date.now() - 400_000) / 1000;
    await utimes(lockFile, longAgo, longAgo);

    let refreshCalls = 0;
    const manager = new OAuthManager({
      config,
      storage: new InMemoryStorage(),
      configDir: dir,
      refreshTokenImpl: async () => {
        refreshCalls += 1;
        return refreshedToken();
      },
    });

    await manager.ensureFresh({ force: true });
    expect(refreshCalls).toBe(1);
    expect(existsSync(lockFile)).toBe(false);
  }, 30_000);

  it('closes the lock handle and drops the lock when writing the owner pid fails', async () => {
    const { dir, lockFile } = await makeConfigDir();
    const manager = new OAuthManager({
      config,
      storage: new InMemoryStorage(),
      configDir: dir,
      refreshTokenImpl: async () => refreshedToken(),
    });

    const probe = await open(join(dir, 'probe'), 'w');
    const proto = Object.getPrototypeOf(probe) as {
      writeFile: (...args: unknown[]) => Promise<void>;
      close: (...args: unknown[]) => Promise<void>;
    };
    await probe.close();

    const originalWriteFile = proto.writeFile;
    const originalClose = proto.close;
    let closeCalls = 0;
    proto.writeFile = async () => {
      throw new Error('write failed');
    };
    proto.close = async function (this: unknown, ...args: unknown[]) {
      closeCalls += 1;
      return originalClose.apply(this, args);
    };

    try {
      await expect(manager.ensureFresh({ force: true })).rejects.toThrow();
      // The handle created by `open(lockFile, 'wx')` must not leak.
      expect(closeCalls).toBe(1);
      // ...and the half-written lock must not block peers until it goes stale.
      expect(existsSync(lockFile)).toBe(false);
    } finally {
      proto.writeFile = originalWriteFile;
      proto.close = originalClose;
    }
  }, 30_000);
});

describe.skipIf(process.platform === 'win32')('OAuthManager Windows refresh lock (non-Windows skip)', () => {
  it('skipped off Windows — the POSIX path goes through proper-lockfile', () => {
    expect(process.platform).not.toBe('win32');
  });
});
