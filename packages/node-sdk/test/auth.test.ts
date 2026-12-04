import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { IOAuthService } from '@moonshot-ai/agent-core-v2';
import {
  BUSINESS_WORKSPACE_DISABLED_ERROR_CODE,
  BUSINESS_WORKSPACE_DISABLED_MESSAGE,
  BusinessMembershipRevokedError,
  KIMI_CODE_PROVIDER_NAME,
  OAuthWorkspaceSwitchError,
  type DeviceAuthorization,
} from '@moonshot-ai/kimi-code-oauth';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { KimiAuthFacade, type KimiAuthIdentityChange } from '#/auth';
import { SDKRpcClientV2 } from '#/sdk-rpc-client-v2';
import type { TelemetryClient } from '#/telemetry';
import { TEST_IDENTITY } from './test-identity';

interface ToolkitStub {
  login: (...args: readonly unknown[]) => Promise<unknown>;
  logout: (...args: readonly unknown[]) => Promise<unknown>;
  switchWorkspace: (...args: readonly unknown[]) => Promise<unknown>;
  getCachedAccessToken: (...args: readonly unknown[]) => Promise<string | undefined>;
}

const deviceAuth: DeviceAuthorization = {
  userCode: 'ABCD-EFGH',
  deviceCode: 'device-code',
  verificationUri: 'https://example.com/device',
  verificationUriComplete: 'https://example.com/device?code=ABCD-EFGH',
  expiresIn: 900,
  interval: 5,
};

const provisionedLogin = {
  providerName: KIMI_CODE_PROVIDER_NAME,
  ok: true as const,
  provision: {
    providerName: KIMI_CODE_PROVIDER_NAME,
    defaultModel: 'model',
    defaultThinking: false,
    models: [],
  },
};

describe('KimiAuthFacade identity notifications', () => {
  let homeDir: string;
  let configPath: string;
  let onIdentityChanged: ReturnType<typeof vi.fn<(change: KimiAuthIdentityChange) => void>>;
  let facade: KimiAuthFacade;
  let toolkit: ToolkitStub;

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-auth-facade-'));
    configPath = join(homeDir, 'config.toml');
    await writeFile(configPath, '', 'utf8');
    onIdentityChanged = vi.fn<(change: KimiAuthIdentityChange) => void>();
    facade = new KimiAuthFacade({ homeDir, configPath, onIdentityChanged });
    toolkit = Reflect.get(facade, 'toolkit') as ToolkitStub;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(homeDir, { recursive: true, force: true });
  });

  it('notifies after login provisions the managed config', async () => {
    vi.spyOn(toolkit, 'login').mockImplementation(async (_provider, options) => {
      (options as { onTokenGranted?: () => void }).onTokenGranted?.();
      return {
        providerName: KIMI_CODE_PROVIDER_NAME,
        ok: true,
        provision: {
          providerName: KIMI_CODE_PROVIDER_NAME,
          defaultModel: 'model',
          defaultThinking: false,
          models: [],
        },
      };
    });

    await facade.login();

    expect(onIdentityChanged).toHaveBeenNthCalledWith(1, {
      providerName: KIMI_CODE_PROVIDER_NAME,
      kind: 'logged_out',
    });
    expect(onIdentityChanged).toHaveBeenNthCalledWith(2, {
      providerName: KIMI_CODE_PROVIDER_NAME,
      kind: 'authenticated',
    });
  });

  it('clears the previous identity when login provisioning fails after token grant', async () => {
    vi.spyOn(toolkit, 'login').mockImplementation(async (_provider, options) => {
      (options as { onTokenGranted?: () => void }).onTokenGranted?.();
      throw new Error('config is read-only');
    });

    await expect(facade.login()).rejects.toThrow('config is read-only');
    expect(onIdentityChanged).toHaveBeenCalledExactlyOnceWith({
      providerName: KIMI_CODE_PROVIDER_NAME,
      kind: 'logged_out',
    });
  });

  it('keeps the previous identity when login fails before token grant', async () => {
    vi.spyOn(toolkit, 'login').mockRejectedValue(new Error('device authorization expired'));

    await expect(facade.login()).rejects.toThrow('device authorization expired');
    expect(onIdentityChanged).not.toHaveBeenCalled();
  });

  it('notifies after logout removes the managed token', async () => {
    vi.spyOn(toolkit, 'logout').mockResolvedValue({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
    });

    await facade.logout();

    expect(onIdentityChanged).toHaveBeenCalledExactlyOnceWith({
      providerName: KIMI_CODE_PROVIDER_NAME,
      kind: 'logged_out',
    });
  });

  it('notifies after switching the managed workspace', async () => {
    const target = { kind: 'personal' } as const;
    vi.spyOn(toolkit, 'switchWorkspace').mockResolvedValue({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
      target,
    });

    await facade.switchWorkspace(target);

    expect(onIdentityChanged).toHaveBeenCalledExactlyOnceWith({
      providerName: KIMI_CODE_PROVIDER_NAME,
      kind: 'authenticated',
    });
  });

  it('forwards facade changes into the engine after reloading config', async () => {
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    const clientToolkit = Reflect.get(client.auth, 'toolkit') as ToolkitStub;
    vi.spyOn(clientToolkit, 'login').mockResolvedValue({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
      provision: {
        providerName: KIMI_CODE_PROVIDER_NAME,
        defaultModel: 'model',
        defaultThinking: false,
        models: [],
      },
    });
    const changed = vi.fn();
    client.engineAccessor.get(IOAuthService).onDidChangeIdentity(changed);
    try {
      await client.auth.login();

      await vi.waitFor(() => expect(changed).toHaveBeenCalledExactlyOnceWith({
        provider: KIMI_CODE_PROVIDER_NAME,
        kind: 'authenticated',
      }));
    } finally {
      await client.close();
    }
  });
});

describe('KimiAuthFacade telemetry', () => {
  let homeDir: string;
  let configPath: string;
  let telemetry: {
    track: ReturnType<typeof vi.fn<TelemetryClient['track']>>;
    flush: ReturnType<typeof vi.fn<() => Promise<void>>>;
  };
  let facade: KimiAuthFacade;
  let toolkit: ToolkitStub;

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-auth-facade-tel-'));
    configPath = join(homeDir, 'config.toml');
    await writeFile(configPath, '', 'utf8');
    telemetry = {
      track: vi.fn<TelemetryClient['track']>(),
      flush: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    };
    facade = new KimiAuthFacade({
      homeDir,
      configPath,
      telemetry,
    });
    toolkit = Reflect.get(facade, 'toolkit') as ToolkitStub;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(homeDir, { recursive: true, force: true });
  });

  it('derives oauth_login_finished already_logged_in from actual device authorization', async () => {
    const onDeviceCode = vi.fn();
    vi.spyOn(toolkit, 'login').mockImplementation(async (_provider, options) => {
      (options as { onDeviceCode?: (auth: DeviceAuthorization) => void }).onDeviceCode?.(deviceAuth);
      return provisionedLogin;
    });

    await facade.login(KIMI_CODE_PROVIDER_NAME, { onDeviceCode });

    expect(onDeviceCode).toHaveBeenCalledWith(deviceAuth);
    expect(telemetry.track).toHaveBeenCalledWith('oauth_login_finished', {
      provider: KIMI_CODE_PROVIDER_NAME,
      status: 'authenticated',
      duration_ms: expect.any(Number),
      already_logged_in: false,
    });

    vi.spyOn(toolkit, 'login').mockResolvedValue(provisionedLogin);
    await facade.login();
    expect(telemetry.track).toHaveBeenLastCalledWith('oauth_login_finished', {
      provider: KIMI_CODE_PROVIDER_NAME,
      status: 'authenticated',
      duration_ms: expect.any(Number),
      already_logged_in: true,
    });
  });

  it('awaits asynchronous onDeviceCode callbacks and propagates their rejections', async () => {
    let finishCallback!: () => void;
    let callbackFinished = false;
    const onDeviceCode = vi.fn(async () => {
      await new Promise<void>((resolve) => {
        finishCallback = () => {
          callbackFinished = true;
          resolve();
        };
      });
    });
    let releaseLogin!: () => void;
    vi.spyOn(toolkit, 'login').mockImplementation(async (_provider, options) => {
      await (options as {
        onDeviceCode?: (auth: DeviceAuthorization) => void | Promise<void>;
      }).onDeviceCode?.(deviceAuth);
      expect(callbackFinished).toBe(true);
      await new Promise<void>((resolve) => {
        releaseLogin = resolve;
      });
      return provisionedLogin;
    });

    const pending = facade.login(KIMI_CODE_PROVIDER_NAME, { onDeviceCode });
    await vi.waitFor(() => expect(onDeviceCode).toHaveBeenCalledWith(deviceAuth));
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    finishCallback();
    await vi.waitFor(() => expect(releaseLogin).toBeDefined());
    releaseLogin();
    await pending;
    expect(telemetry.track).toHaveBeenCalledWith('oauth_login_finished', expect.objectContaining({
      status: 'authenticated',
      already_logged_in: false,
    }));

    vi.spyOn(toolkit, 'login').mockImplementation(async (_provider, options) => {
      await (options as {
        onDeviceCode?: (auth: DeviceAuthorization) => void | Promise<void>;
      }).onDeviceCode?.(deviceAuth);
      return provisionedLogin;
    });
    await expect(
      facade.login(KIMI_CODE_PROVIDER_NAME, {
        onDeviceCode: async () => {
          throw new Error('callback failed');
        },
      }),
    ).rejects.toThrow('callback failed');
  });

  it('reports login failure error_type and omits it when cancelled', async () => {
    vi.spyOn(toolkit, 'login').mockRejectedValueOnce(
      new BusinessMembershipRevokedError('REASON_BUSINESS_MEMBER_REMOVED'),
    );
    await expect(facade.login()).rejects.toThrow();
    expect(telemetry.track).toHaveBeenLastCalledWith('oauth_login_finished', {
      provider: KIMI_CODE_PROVIDER_NAME,
      status: 'denied',
      duration_ms: expect.any(Number),
      already_logged_in: false,
      error_type: 'REASON_BUSINESS_MEMBER_REMOVED',
    });

    const controller = new AbortController();
    vi.spyOn(toolkit, 'login').mockImplementationOnce(async () => {
      controller.abort();
      throw new Error('aborted');
    });
    await expect(
      facade.login(KIMI_CODE_PROVIDER_NAME, { signal: controller.signal }),
    ).rejects.toThrow('aborted');
    expect(telemetry.track).toHaveBeenLastCalledWith('oauth_login_finished', {
      provider: KIMI_CODE_PROVIDER_NAME,
      status: 'cancelled',
      duration_ms: expect.any(Number),
      already_logged_in: false,
    });
  });

  it('tracks and flushes logout before removing managed credentials', async () => {
    const logoutSpy = vi.spyOn(toolkit, 'logout').mockResolvedValue({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
    });
    const tokenSpy = vi
      .spyOn(toolkit, 'getCachedAccessToken')
      .mockResolvedValue('cached-token');
    telemetry.flush.mockImplementation(async () => {
      expect(logoutSpy).not.toHaveBeenCalled();
    });

    await facade.logout();

    expect(telemetry.track).toHaveBeenCalledWith('logout', {
      provider: KIMI_CODE_PROVIDER_NAME,
      trigger: 'user',
    });
    expect(telemetry.flush).toHaveBeenCalledOnce();
    expect(logoutSpy).toHaveBeenCalledOnce();

    await facade.logout(undefined, { reason: 'revoked' });
    expect(telemetry.track).toHaveBeenLastCalledWith('logout', {
      provider: KIMI_CODE_PROVIDER_NAME,
      trigger: 'revoked',
    });

    telemetry.track.mockClear();
    telemetry.flush.mockClear();
    tokenSpy.mockResolvedValue(undefined);
    await facade.logout();
    expect(telemetry.track).not.toHaveBeenCalled();
    expect(telemetry.flush).not.toHaveBeenCalled();
    expect(logoutSpy).toHaveBeenCalledTimes(3);
  });

  it('reports oauth_workspace_switch_finished success and error_type', async () => {
    vi.spyOn(toolkit, 'switchWorkspace').mockResolvedValueOnce({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
      target: { kind: 'business', businessId: 'biz_1' },
    });

    await facade.switchWorkspace({ kind: 'business', businessId: 'biz_1' });

    expect(telemetry.track).toHaveBeenLastCalledWith('oauth_workspace_switch_finished', {
      provider: KIMI_CODE_PROVIDER_NAME,
      target_type: 'business',
      business_id: 'biz_1',
      outcome: 'ok',
      duration_ms: expect.any(Number),
    });

    vi.spyOn(toolkit, 'switchWorkspace').mockRejectedValueOnce(
      new OAuthWorkspaceSwitchError(BUSINESS_WORKSPACE_DISABLED_MESSAGE, {
        status: 403,
        oauthError: BUSINESS_WORKSPACE_DISABLED_ERROR_CODE,
        committed: false,
      }),
    );
    await expect(
      facade.switchWorkspace({ kind: 'business', businessId: 'biz_disabled' }),
    ).rejects.toThrow(BUSINESS_WORKSPACE_DISABLED_MESSAGE);
    expect(telemetry.track).toHaveBeenLastCalledWith('oauth_workspace_switch_finished', {
      provider: KIMI_CODE_PROVIDER_NAME,
      target_type: 'business',
      business_id: 'biz_disabled',
      outcome: 'error',
      duration_ms: expect.any(Number),
      error_type: BUSINESS_WORKSPACE_DISABLED_ERROR_CODE,
    });
  });
});
