import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startOAuthServer } from '@moonshot-ai/testkit/services';
import { afterEach, describe, expect, it } from 'vitest';

import { OAuthManager } from '../src/oauth-manager';
import { FileTokenStorage } from '../src/storage';
import type { OAuthFlowConfig } from '../src/types';

type OAuthServer = Awaited<ReturnType<typeof startOAuthServer>>;

const STORAGE_NAME = 'kimi-code';
const dirs: string[] = [];
const servers: OAuthServer[] = [];

function validTokenReply(accessToken: string, refreshToken: string) {
  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    token_type: 'Bearer',
    scope: '',
    expires_in: 3600,
  };
}

async function setup() {
  const server = await startOAuthServer();
  servers.push(server);
  const dir = await mkdtemp(join(tmpdir(), 'kimi-oauth-edge-403-'));
  dirs.push(dir);
  const storage = new FileTokenStorage(join(dir, 'credentials'));
  await storage.save(STORAGE_NAME, {
    accessToken: 'at-stale',
    refreshToken: 'rt-original',
    tokenType: 'Bearer',
    scope: '',
    expiresIn: 600,
    expiresAt: Math.floor(Date.now() / 1000) + 60,
  });
  const config: OAuthFlowConfig = {
    name: STORAGE_NAME,
    oauthHost: server.host,
    clientId: 'test-client-id',
  };
  const manager = new OAuthManager({
    config,
    storage,
    configDir: join(dir, 'home'),
    sleep: () => Promise.resolve(),
  });
  return { server, storage, config, manager };
}

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()!.close();
  }
  while (dirs.length > 0) {
    await rm(dirs.pop()!, { recursive: true, force: true });
  }
});

describe('OAuthManager refresh non-grant errors', () => {
  it('keeps the refresh token usable after a non-grant HTTP 403 and refreshes once the endpoint recovers', async () => {
    const { server, storage, manager } = await setup();
    server.enqueue('/api/oauth/token', {
      status: 403,
      body: { error: 'forbidden', error_description: 'Blocked by edge gateway' },
    });
    for (let i = 0; i < 5; i += 1) {
      server.enqueue('/api/oauth/token', {
        status: 200,
        body: validTokenReply('at-fresh', 'rt-fresh'),
      });
    }

    await expect(manager.ensureFresh()).rejects.toThrow();

    await expect(manager.ensureFresh()).resolves.toBe('at-fresh');
    expect((await storage.load(STORAGE_NAME))?.refreshToken).toBe('rt-fresh');
    expect(server.recorded).toHaveLength(2);
    const secondForm = new URLSearchParams(server.recorded[1]!.body);
    expect(secondForm.get('refresh_token')).toBe('rt-original');
  });

  it('still revokes the stored token and stops refreshing after invalid_grant', async () => {
    const { server, config, storage, manager } = await setup();
    server.enqueue('/api/oauth/token', {
      status: 400,
      body: { error: 'invalid_grant', error_description: 'refresh token expired' },
    });
    for (let i = 0; i < 5; i += 1) {
      server.enqueue('/api/oauth/token', {
        status: 200,
        body: validTokenReply('at-should-not-need', 'rt-should-not-need'),
      });
    }

    await expect(manager.ensureFresh()).rejects.toThrow();
    const persisted = await storage.load(STORAGE_NAME);
    expect(persisted?.accessToken).toBe('');
    expect(persisted?.refreshToken).toBe('');

    await expect(manager.ensureFresh()).rejects.toThrow();
    const secondManager = new OAuthManager({
      config,
      storage,
      sleep: () => Promise.resolve(),
    });
    await expect(secondManager.ensureFresh({ force: true })).rejects.toThrow();
    expect(server.recorded).toHaveLength(1);
  });

  it('still revokes the stored token when HTTP 403 carries invalid_grant', async () => {
    const { server, storage, manager } = await setup();
    server.enqueue('/api/oauth/token', {
      status: 403,
      body: { error: 'invalid_grant' },
    });
    for (let i = 0; i < 5; i += 1) {
      server.enqueue('/api/oauth/token', {
        status: 200,
        body: validTokenReply('at-should-not-need', 'rt-should-not-need'),
      });
    }

    await expect(manager.ensureFresh()).rejects.toThrow();
    expect((await storage.load(STORAGE_NAME))?.accessToken).toBe('');
    await expect(manager.ensureFresh()).rejects.toThrow();
    expect(server.recorded).toHaveLength(1);
  });

  it.each([
    { body: { error: 'invalid_grant', code: 'FORBIDDEN' }, revokedReason: undefined },
    { body: { error: 'REASON_BUSINESS_MEMBER_REMOVED' }, revokedReason: 'REASON_BUSINESS_MEMBER_REMOVED' },
    { body: { error: 'REASON_BUSINESS_MEMBER_DISABLED' }, revokedReason: 'REASON_BUSINESS_MEMBER_DISABLED' },
    {
      body: { error: 'REASON_BUSINESS_MEMBER_REMOVED', code: 'FORBIDDEN' },
      revokedReason: 'REASON_BUSINESS_MEMBER_REMOVED',
    },
  ])('still revokes the stored token for explicit revocation signals (%j)', async ({ body, revokedReason }) => {
    const { server, storage, manager } = await setup();
    server.enqueue('/api/oauth/token', { status: 403, body });
    for (let i = 0; i < 5; i += 1) {
      server.enqueue('/api/oauth/token', {
        status: 200,
        body: validTokenReply('at-should-not-need', 'rt-should-not-need'),
      });
    }

    await expect(manager.ensureFresh()).rejects.toThrow();
    const persisted = await storage.load(STORAGE_NAME);
    expect(persisted?.accessToken).toBe('');
    expect(persisted?.refreshToken).toBe('');
    expect(persisted?.revokedReasonCode).toBe(revokedReason);

    await expect(manager.ensureFresh()).rejects.toThrow();
    expect(server.recorded).toHaveLength(1);
  });

  it('keeps the refresh token usable after an HTTP 403 without any error code', async () => {
    const { server, manager } = await setup();
    server.enqueue('/api/oauth/token', { status: 403, body: {} });
    for (let i = 0; i < 5; i += 1) {
      server.enqueue('/api/oauth/token', {
        status: 200,
        body: validTokenReply('at-fresh', 'rt-fresh'),
      });
    }

    await expect(manager.ensureFresh()).rejects.toThrow();
    await expect(manager.ensureFresh()).resolves.toBe('at-fresh');
    expect(server.recorded).toHaveLength(2);
  });
});
