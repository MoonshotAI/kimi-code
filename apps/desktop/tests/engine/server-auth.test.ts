import { mkdtempSync, rmSync, writeFileSync, chmodSync, utimesSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@moonshot-ai/kap-server', () => ({
  serverTokenPath: (homeDir: string) => join(homeDir, 'server.token'),
  loadOrCreateServerToken: async (homeDir: string) => {
    const tokenPath = join(homeDir, 'server.token');
    try {
      const existing = readFileSync(tokenPath, 'utf8').trim();
      if (existing.length > 0) return existing;
    } catch {}
    const token = 'mock-generated-token';
    writeFileSync(tokenPath, token, { mode: 0o600 });
    return token;
  },
}));

import { createDesktopAuthTokenService } from '../../src/engine/server-auth';

const SECRET = 'per-launch-secret';

describe('createDesktopAuthTokenService', () => {
  let homeDir: string;
  let tokenPath: string;

  beforeEach(() => {
    homeDir = mkdtempSync(join(tmpdir(), 'kimi-server-auth-'));
    tokenPath = join(homeDir, 'server.token');
  });

  afterEach(() => {
    rmSync(homeDir, { recursive: true, force: true });
  });

  function writeToken(token: string, mode = 0o600): void {
    writeFileSync(tokenPath, token, { mode });
    chmodSync(tokenPath, mode);
  }

  it('creates the shared token file when missing and accepts it alongside the secret', async () => {
    const service = createDesktopAuthTokenService(homeDir, SECRET);
    const token = service.getToken();
    expect(token.length).toBeGreaterThan(0);
    expect(readFileSync(tokenPath, 'utf8').trim()).toBe(token);
    await expect(service.isValid(token)).resolves.toBe(true);
    await expect(service.isValid(SECRET)).resolves.toBe(true);
    await expect(service.isValid('some-other-token')).resolves.toBe(false);
  });

  it.skipIf(process.platform === 'win32')('creates the shared token file with private permissions', () => {
    createDesktopAuthTokenService(homeDir, SECRET);
    expect(statSync(tokenPath).mode & 0o777).toBe(0o600);
  });

  it('accepts the persisted server token alongside the secret', async () => {
    writeToken('server-token-1');
    const service = createDesktopAuthTokenService(homeDir, SECRET);
    await expect(service.isValid('server-token-1')).resolves.toBe(true);
    await expect(service.isValid(SECRET)).resolves.toBe(true);
    await expect(service.isValid('server-token-2')).resolves.toBe(false);
    expect(service.getToken()).toBe('server-token-1');
  });

  it('follows a token rotation without invalidating the per-launch secret', async () => {
    writeToken('server-token-1');
    const service = createDesktopAuthTokenService(homeDir, SECRET);
    await expect(service.isValid('server-token-1')).resolves.toBe(true);

    writeToken('rotated-token');
    utimesSync(tokenPath, new Date(), new Date(Date.now() + 5_000));

    await expect(service.isValid('rotated-token')).resolves.toBe(true);
    await expect(service.isValid('server-token-1')).resolves.toBe(false);
    await expect(service.isValid(SECRET)).resolves.toBe(true);
    expect(service.getToken()).toBe('rotated-token');
  });

  it('drops the cached token when the token file is deleted', async () => {
    writeToken('cached-token');
    const service = createDesktopAuthTokenService(homeDir, SECRET);
    await expect(service.isValid('cached-token')).resolves.toBe(true);

    rmSync(tokenPath);
    await expect(service.isValid('cached-token')).resolves.toBe(false);
    expect(service.getToken()).toBe('');
    await expect(service.isValid(SECRET)).resolves.toBe(true);

    writeToken('recreated-token');
    await expect(service.isValid('recreated-token')).resolves.toBe(true);
    await expect(service.isValid('cached-token')).resolves.toBe(false);
  });

  it.skipIf(process.platform === 'win32')('ignores a token file that is readable by group or others', async () => {
    writeToken('world-readable-token', 0o644);
    const service = createDesktopAuthTokenService(homeDir, SECRET);
    await expect(service.isValid('world-readable-token')).resolves.toBe(false);
    await expect(service.isValid(SECRET)).resolves.toBe(true);
  });

  it.skipIf(process.platform === 'win32')('drops the cached token the moment the file turns permissive', async () => {
    writeToken('cached-token', 0o600);
    const service = createDesktopAuthTokenService(homeDir, SECRET);
    await expect(service.isValid('cached-token')).resolves.toBe(true);

    chmodSync(tokenPath, 0o644);
    await expect(service.isValid('cached-token')).resolves.toBe(false);
    expect(service.getToken()).toBe('');

    chmodSync(tokenPath, 0o600);
    await expect(service.isValid('cached-token')).resolves.toBe(true);
  });

  it('trims whitespace around the persisted token', async () => {
    writeToken('  padded-token\n');
    const service = createDesktopAuthTokenService(homeDir, SECRET);
    await expect(service.isValid('padded-token')).resolves.toBe(true);
    expect(service.getToken()).toBe('padded-token');
  });
});
