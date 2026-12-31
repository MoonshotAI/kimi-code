import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  KIMI_CODE_PROVIDER_NAME,
  KimiOAuthToolkit,
  resolveKimiCodeRuntimeAuth,
  resolveKimiTokenStorageName,
  type TokenInfo,
  type TokenStorage,
} from '@moonshot-ai/kimi-code-account';
import { createKimiServices, serviceError, type KimiServices } from '@moonshot-ai/testkit/services';

import { fromFunctionRecipe } from '#/_base/di/functionService';
import { DisposableStore, type IDisposable } from '#/_base/di/lifecycle';
import { createServices } from '#/_base/di/test';
import { Emitter } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import {
  BUSINESS_BROWSER_SETTINGS_CONFIG_NAME,
  cloudBrowserSettingsConfigSchema,
  DEFAULT_CLOUD_BROWSER_REFRESH_INTERVAL_HOURS,
  type ICloudBrowserPolicyService,
} from '#/features/browserPolicy/cloudBrowserPolicy';
import { cloudBrowserPolicyService } from '#/features/browserPolicy/cloudBrowserPolicyService';
import { IConfigService } from '#/app/config/config';
import { IKimiCodeClientConfigService } from '#/features/systemPrompt/clientConfig/kimiCodeClientConfig';
import { KimiCodeClientConfigService } from '#/features/systemPrompt/clientConfig/kimiCodeClientConfigService';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IOAuthService, IOAuthToolkit, type OAuthIdentityChange } from '#/features/auth/auth';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

const HOUR_MS = 3_600_000;

const BUSINESS_WORKSPACES = {
  workspaces: [
    {
      type: 'business',
      current: true,
      business: { id: 'biz-1', name: 'Acme', status: 'STATUS_ACTIVE' },
      roles: [],
    },
  ],
};

describe('business_browser_settings config', () => {
  it('maps builtin_browser_enabled=false to disabled with a 24 hour default interval', () => {
    expect(cloudBrowserSettingsConfigSchema.parse({ builtin_browser_enabled: false })).toEqual({
      policy: { mode: 'disabled' },
      refreshIntervalHours: DEFAULT_CLOUD_BROWSER_REFRESH_INTERVAL_HOURS,
    });
  });

  it('maps builtin_browser_enabled=true to no restriction and reads the remote interval', () => {
    expect(
      cloudBrowserSettingsConfigSchema.parse({
        builtin_browser_enabled: true,
        refresh_interval_hours: 6,
      }),
    ).toEqual({ policy: undefined, refreshIntervalHours: 6 });
  });

  it.each([0, -1, '6', 24 * 31])(
    'falls back to 24 hours when refresh_interval_hours is invalid (%j)',
    (refresh_interval_hours) => {
      expect(
        cloudBrowserSettingsConfigSchema.parse({
          builtin_browser_enabled: false,
          refresh_interval_hours,
        }),
      ).toEqual({
        policy: { mode: 'disabled' },
        refreshIntervalHours: DEFAULT_CLOUD_BROWSER_REFRESH_INTERVAL_HOURS,
      });
    },
  );

  it.each([null, {}, { builtin_browser_enabled: 'no' }, { builtin_browser_enabled: 0 }])(
    'rejects malformed config %#',
    (config) => {
      expect(cloudBrowserSettingsConfigSchema.safeParse(config).success).toBe(false);
    },
  );
});

describe('CloudBrowserPolicyService', () => {
  let services: KimiServices;
  let disposables: DisposableStore;
  let homeDir: string;
  let tokens: Map<string, TokenInfo>;
  let identityEvents: Emitter<OAuthIdentityChange>;
  let platform: 'kimi_code_cli' | 'kimi_code_desktop' | 'other_platform';

  beforeEach(() => {
    services = createKimiServices();
    vi.stubGlobal('fetch', services.fetch);
    disposables = new DisposableStore();
    homeDir = mkdtempSync(join(tmpdir(), 'kimi-cloud-browser-policy-'));
    tokens = new Map();
    identityEvents = disposables.add(new Emitter<OAuthIdentityChange>());
    platform = 'kimi_code_desktop';
  });

  afterEach(async () => {
    disposables.dispose();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await services.close();
    rmSync(homeDir, { recursive: true, force: true });
  });

  function createService(userId: string): ICloudBrowserPolicyService & IDisposable {
    const accessToken = `${Buffer.from(JSON.stringify({ alg: 'ES256', typ: 'JWT' })).toString('base64url')}.${Buffer.from(JSON.stringify({ user_id: userId })).toString('base64url')}.signature`;
    const oauth = { storage: 'file' as const, key: 'cloud-browser-test' };
    const { oauthRef } = resolveKimiCodeRuntimeAuth({
      configuredBaseUrl: services.baseUrl,
      configuredOAuthRef: oauth,
      env: {},
    });
    const storage: TokenStorage = {
      load: async (name) => tokens.get(name),
      save: async (name, token) => {
        tokens.set(name, token);
      },
      remove: async (name) => {
        tokens.delete(name);
      },
      list: async () => [...tokens.keys()],
    };
    tokens.set(resolveKimiTokenStorageName({ oauthKey: oauthRef.key }), {
      accessToken,
      refreshToken: `refresh-${userId}`,
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
      scope: '',
      tokenType: 'Bearer',
      expiresIn: 3600,
    });
    const ix = createServices(disposables, {
      additionalServices: (reg) => {
        reg.define(IKimiCodeClientConfigService, KimiCodeClientConfigService);
        reg.definePartialInstance(IConfigService, { ready: Promise.resolve() });
        reg.definePartialInstance(IProviderCatalogService, {
          ready: Promise.resolve(),
          getProviderConfig: (name) =>
            name === KIMI_CODE_PROVIDER_NAME
              ? { type: 'kimi', baseUrl: services.baseUrl, oauth }
              : undefined,
        });
        reg.definePartialInstance(IOAuthService, {
          onDidChangeIdentity: identityEvents.event,
          resolveTokenProvider: () => ({ getAccessToken: async () => accessToken }),
          getRegion: () => 'global',
        });
        reg.defineInstance(
          IOAuthToolkit,
          new KimiOAuthToolkit({ homeDir, storage }) as unknown as IOAuthToolkit,
        );
        reg.definePartialInstance(IBootstrapService, {
          homeDir,
          clientIdentity: {
            productName: platform === 'kimi_code_desktop' ? 'kimi-code-desktop' : 'kimi-code-cli',
            version: 'test',
            platform,
          },
          args: { requestHeaders: {} },
          getEnv: () => undefined,
        });
        reg.definePartialInstance(ILogService, { warn: () => {} });
        reg.definePartialInstance(ITelemetryService, { track2: () => {} });
      },
    });
    return disposables.add(
      ix.createInstance(
        fromFunctionRecipe(cloudBrowserPolicyService) as new () => ICloudBrowserPolicyService & IDisposable,
      ),
    );
  }

  it('requests business_browser_settings in a business workspace and disables only on explicit false', async () => {
    services.accountReply('workspaces', { status: 200, body: BUSINESS_WORKSPACES });
    services.clientConfig(BUSINESS_BROWSER_SETTINGS_CONFIG_NAME, { builtin_browser_enabled: false });
    const service = createService('u_business');

    await service.ready;

    expect(service.browserPolicy()).toEqual({ mode: 'disabled' });
    const requests = services.requests('client-configs');
    expect(requests).toHaveLength(1);
    expect(requests[0]?.json).toEqual({ name: BUSINESS_BROWSER_SETTINGS_CONFIG_NAME });
  });

  it('leaves the browser enabled when builtin_browser_enabled is true', async () => {
    services.accountReply('workspaces', { status: 200, body: BUSINESS_WORKSPACES });
    services.clientConfig(BUSINESS_BROWSER_SETTINGS_CONFIG_NAME, { builtin_browser_enabled: true });
    const service = createService('u_business');

    await service.ready;

    expect(service.browserPolicy()).toBeUndefined();
  });

  it('never requests business_browser_settings in a personal workspace and makes zero requests once cached', async () => {
    services.clientConfig(BUSINESS_BROWSER_SETTINGS_CONFIG_NAME, { builtin_browser_enabled: false });
    const first = createService('u_personal');
    await first.ready;
    expect(first.browserPolicy()).toBeUndefined();
    expect(services.requests('client-configs')).toHaveLength(0);
    first.dispose();

    await services.reset();
    const cached = createService('u_personal');
    await cached.ready;
    expect(cached.browserPolicy()).toBeUndefined();
    expect(services.requests()).toHaveLength(0);
  });

  it.each([400, 404, 500, 503])('fails open on HTTP %i', async (status) => {
    services.accountReply('workspaces', { status: 200, body: BUSINESS_WORKSPACES });
    services.clientConfig(BUSINESS_BROWSER_SETTINGS_CONFIG_NAME, serviceError(status));
    const service = createService('u_business');

    await service.ready;

    expect(service.browserPolicy()).toBeUndefined();
  });

  it.each([{}, { builtin_browser_enabled: 'false' }])('fails open on malformed config %#', async (config) => {
    services.accountReply('workspaces', { status: 200, body: BUSINESS_WORKSPACES });
    services.clientConfig(BUSINESS_BROWSER_SETTINGS_CONFIG_NAME, config);
    const service = createService('u_business');

    await service.ready;

    expect(service.browserPolicy()).toBeUndefined();
  });

  it('does not restore a previous disabled state across restarts on error or offline', async () => {
    services.accountReply('workspaces', { status: 200, body: BUSINESS_WORKSPACES });
    services.clientConfig(BUSINESS_BROWSER_SETTINGS_CONFIG_NAME, { builtin_browser_enabled: false });
    const first = createService('u_business');
    await first.ready;
    expect(first.browserPolicy()).toEqual({ mode: 'disabled' });
    first.dispose();

    services.clientConfig(BUSINESS_BROWSER_SETTINGS_CONFIG_NAME, serviceError(400));
    const onError = createService('u_business');
    await onError.ready;
    expect(onError.browserPolicy()).toBeUndefined();
    onError.dispose();

    await services.close();
    const offline = createService('u_business');
    await offline.ready;
    expect(offline.browserPolicy()).toBeUndefined();
  });

  it('refreshes on a 24 hour timer by default and stops after dispose', async () => {
    services.accountReply('workspaces', { status: 200, body: BUSINESS_WORKSPACES });
    services.clientConfig(BUSINESS_BROWSER_SETTINGS_CONFIG_NAME, { builtin_browser_enabled: true });
    vi.useFakeTimers();
    const service = createService('u_business');
    await service.ready;
    expect(services.requests('client-configs')).toHaveLength(1);

    services.clientConfig(BUSINESS_BROWSER_SETTINGS_CONFIG_NAME, { builtin_browser_enabled: false });
    await vi.advanceTimersByTimeAsync(24 * HOUR_MS - 1);
    expect(services.requests('client-configs')).toHaveLength(1);
    expect(service.browserPolicy()).toBeUndefined();

    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(service.browserPolicy()).toEqual({ mode: 'disabled' }));
    expect(services.requests('client-configs')).toHaveLength(2);

    service.dispose();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(48 * HOUR_MS);
    expect(services.requests('client-configs')).toHaveLength(2);
  });

  it('uses the remote refresh_interval_hours and falls back to 24 hours when omitted', async () => {
    services.accountReply('workspaces', { status: 200, body: BUSINESS_WORKSPACES });
    services.clientConfig(BUSINESS_BROWSER_SETTINGS_CONFIG_NAME, {
      builtin_browser_enabled: true,
      refresh_interval_hours: 2,
    });
    vi.useFakeTimers();
    const service = createService('u_business');
    await service.ready;
    expect(services.requests('client-configs')).toHaveLength(1);

    services.clientConfig(BUSINESS_BROWSER_SETTINGS_CONFIG_NAME, { builtin_browser_enabled: false });
    await vi.advanceTimersByTimeAsync(2 * HOUR_MS);
    await vi.waitFor(() => expect(service.browserPolicy()).toEqual({ mode: 'disabled' }));
    expect(services.requests('client-configs')).toHaveLength(2);

    services.clientConfig(BUSINESS_BROWSER_SETTINGS_CONFIG_NAME, { builtin_browser_enabled: true });
    await vi.advanceTimersByTimeAsync(2 * HOUR_MS);
    expect(services.requests('client-configs')).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(22 * HOUR_MS);
    await vi.waitFor(() => expect(service.browserPolicy()).toBeUndefined());
    expect(services.requests('client-configs')).toHaveLength(3);
  });

  it('schedules the 24 hour timer even when the startup request fails', async () => {
    services.accountReply('workspaces', { status: 200, body: BUSINESS_WORKSPACES });
    services.clientConfig(BUSINESS_BROWSER_SETTINGS_CONFIG_NAME, serviceError(400));
    vi.useFakeTimers();
    const service = createService('u_business');
    await service.ready;
    expect(service.browserPolicy()).toBeUndefined();
    expect(services.requests('client-configs')).toHaveLength(1);

    services.clientConfig(BUSINESS_BROWSER_SETTINGS_CONFIG_NAME, { builtin_browser_enabled: false });
    await vi.advanceTimersByTimeAsync(24 * HOUR_MS);
    await vi.waitFor(() => expect(service.browserPolicy()).toEqual({ mode: 'disabled' }));
    expect(services.requests('client-configs')).toHaveLength(2);
  });

  it('clears immediately on logout', async () => {
    services.accountReply('workspaces', { status: 200, body: BUSINESS_WORKSPACES });
    services.clientConfig(BUSINESS_BROWSER_SETTINGS_CONFIG_NAME, { builtin_browser_enabled: false });
    const service = createService('u_business');
    await service.ready;
    expect(service.browserPolicy()).toEqual({ mode: 'disabled' });

    identityEvents.fire({ provider: KIMI_CODE_PROVIDER_NAME, kind: 'logged_out' });
    expect(service.browserPolicy()).toBeUndefined();
  });

  it('does not fetch on unsupported host platforms', async () => {
    platform = 'other_platform';
    const service = createService('u_business');
    await service.ready;
    expect(service.browserPolicy()).toBeUndefined();
    expect(services.requests()).toHaveLength(0);
  });
});
