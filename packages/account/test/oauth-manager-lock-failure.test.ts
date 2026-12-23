import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { OAuthError } from '../src/errors';
import { refreshAccessToken } from '../src/oauth';
import { OAuthManager } from '../src/oauth-manager';
import type { TokenStorage } from '../src/storage';
import type { OAuthFlowConfig, TokenInfo } from '../src/types';

const lockMock = vi.hoisted(() => ({
  lock: vi.fn(),
}));

vi.mock('proper-lockfile', () => ({
  default: {
    lock: lockMock.lock,
  },
}));

class InMemoryStorage implements TokenStorage {
  public token: TokenInfo | undefined;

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
    return this.token === undefined ? [] : ['kimi-code'];
  }
}

const config: OAuthFlowConfig = {
  name: 'kimi-code',
  oauthHost: 'https://unused.test',
  clientId: 'test-client-id',
};

function makeToken(overrides: Partial<TokenInfo> = {}): TokenInfo {
  return {
    accessToken: 'at-old',
    refreshToken: 'rt-old',
    expiresAt: 1_000_000_100,
    scope: '',
    tokenType: 'Bearer',
    expiresIn: 3600,
    ...overrides,
  };
}

describe('OAuthManager refresh lock failure', () => {
  let dir: string;

  beforeEach(() => {
    dir = join(
      tmpdir(),
      `kimi-oauth-lock-failure-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    mkdirSync(dir, { recursive: true });
    lockMock.lock.mockReset();
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it.skipIf(process.platform === 'win32')('fails closed instead of refreshing without a configured cross-process lock', async () => {
    const storage = new InMemoryStorage();
    storage.token = makeToken();
    lockMock.lock.mockRejectedValue(new Error('lock busy'));
    const refreshImpl = vi.fn().mockResolvedValue(makeToken({ accessToken: 'at-new' }));

    const mgr = new OAuthManager({
      config,
      storage,
      configDir: dir,
      now: () => 1_000_000_000,
      refreshTokenImpl: refreshImpl,
    });

    await expect(mgr.ensureFresh()).rejects.toBeInstanceOf(OAuthError);
    await expect(mgr.ensureFresh()).rejects.toThrow(/refresh lock/i);
    expect(refreshImpl).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === 'win32')('uses a lock stale window longer than heavy synchronous session restore pauses', async () => {
    const storage = new InMemoryStorage();
    storage.token = makeToken();
    let staleMs: number | undefined;
    lockMock.lock.mockImplementation(
      async (_target: string, options: { readonly stale?: number }) => {
        staleMs = options.stale;
        return async () => {};
      },
    );
    const mgr = new OAuthManager({
      config,
      storage,
      configDir: dir,
      now: () => 1_000_000_000,
      refreshTokenImpl: async () => makeToken({ accessToken: 'at-new', refreshToken: 'rt-new' }),
    });

    await expect(mgr.ensureFresh({ force: true })).resolves.toBe('at-new');
    expect(staleMs).toBe(30_000);
  });

  it.skipIf(process.platform === 'win32')('turns a compromised refresh lock into a clean OAuthError rejection and never saves a late result', async () => {
    const storage = new InMemoryStorage();
    storage.token = makeToken();
    const saveSpy = vi.spyOn(storage, 'save');
    let startedResolve!: () => void;
    const started = new Promise<void>((resolve) => {
      startedResolve = resolve;
    });
    let finishLate!: (value: TokenInfo) => void;
    const lateResult = new Promise<TokenInfo>((resolve) => {
      finishLate = resolve;
    });
    let onCompromised: ((error: Error) => void) | undefined;

    lockMock.lock.mockImplementation(
      async (_target: string, options: { onCompromised?: (error: Error) => void }) => {
        onCompromised = options.onCompromised;
        return async () => {};
      },
    );
    const mgr = new OAuthManager({
      config,
      storage,
      configDir: dir,
      now: () => 1_000_000_000,
      refreshTokenImpl: () => {
        startedResolve();
        return lateResult;
      },
    });

    const pending = mgr.ensureFresh({ force: true });
    await started;
    expect(typeof onCompromised).toBe('function');
    expect(() =>
      onCompromised?.(new Error('Unable to update lock within the stale threshold')),
    ).not.toThrow();
    await expect(pending).rejects.toThrow(/OAuth refresh lock.*compromised/i);

    finishLate(makeToken({ accessToken: 'at-late', refreshToken: 'rt-late' }));
    await Promise.resolve();
    await Promise.resolve();

    expect(saveSpy).not.toHaveBeenCalled();
    expect(storage.token?.accessToken).toBe('at-old');
  });

  it('stops retrying token grant requests after the signal is aborted during backoff sleep', async () => {
    const controller = new AbortController();
    const reason = new OAuthError('test lock compromised');
    const fetchMock = vi.fn(async () => ({
      status: 503,
      json: async () => ({ error: 'temporarily_unavailable' }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });

    const promise = refreshAccessToken(config, 'rt-old', {
      signal: controller.signal,
      sleep: async () => {
        controller.abort(reason);
        return new Promise<void>(() => {});
      },
    });

    await expect(promise).rejects.toBe(reason);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
