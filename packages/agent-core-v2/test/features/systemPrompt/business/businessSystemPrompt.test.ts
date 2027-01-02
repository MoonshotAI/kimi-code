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
import { createKimiServices, type KimiServices } from '@moonshot-ai/testkit/services';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices } from '#/_base/di/test';
import { Emitter } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import {
  BUSINESS_SYSTEM_PROMPT_CONFIG_NAME,
  BUSINESS_SYSTEM_PROMPT_MAX_LENGTH,
  businessSystemPromptConfigSchema,
} from '#/features/systemPrompt/business/businessSystemPrompt';
import { BusinessSystemPromptService } from '#/features/systemPrompt/business/businessSystemPromptService';
import { IConfigService } from '#/app/config/config';
import { IKimiCodeClientConfigService } from '#/features/systemPrompt/clientConfig/kimiCodeClientConfig';
import { KimiCodeClientConfigService } from '#/features/systemPrompt/clientConfig/kimiCodeClientConfigService';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IOAuthService, IOAuthToolkit, type OAuthIdentityChange } from '#/features/auth/auth';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

describe('business_system_prompt config', () => {
  it('trims a valid prompt', () => {
    expect(
      businessSystemPromptConfigSchema.parse({ enabled: true, system_prompt: '  organization rule  ' }),
    ).toBe('organization rule');
  });

  it.each([
    { enabled: false, system_prompt: 'disabled' },
    { enabled: true, system_prompt: ' \n\t ' },
  ])('parses a disabled or blank prompt to undefined (enabled=$enabled)', (config) => {
    expect(businessSystemPromptConfigSchema.parse(config)).toBeUndefined();
  });

  it.each([
    null,
    {},
    { enabled: 'yes', system_prompt: 'rule' },
    { enabled: true, system_prompt: 1 },
    { enabled: true, system_prompt: 'x'.repeat(BUSINESS_SYSTEM_PROMPT_MAX_LENGTH + 1) },
  ])('rejects malformed config %#', (config) => {
    expect(businessSystemPromptConfigSchema.safeParse(config).success).toBe(false);
  });
});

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

describe('BusinessSystemPromptService', () => {
  let services: KimiServices;
  let disposables: DisposableStore;
  let homeDir: string;
  let tokens: Map<string, TokenInfo>;

  beforeEach(() => {
    services = createKimiServices();
    vi.stubGlobal('fetch', services.fetch);
    disposables = new DisposableStore();
    homeDir = mkdtempSync(join(tmpdir(), 'kimi-business-prompt-'));
    tokens = new Map();
  });

  afterEach(async () => {
    disposables.dispose();
    vi.unstubAllGlobals();
    await services.close();
    rmSync(homeDir, { recursive: true, force: true });
  });

  function createService(userId: string): BusinessSystemPromptService {
    const accessToken = `${Buffer.from(JSON.stringify({ alg: 'ES256', typ: 'JWT' })).toString('base64url')}.${Buffer.from(JSON.stringify({ user_id: userId })).toString('base64url')}.signature`;
    const oauth = { storage: 'file' as const, key: 'business-prompt-test' };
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
          onDidChangeIdentity: disposables.add(new Emitter<OAuthIdentityChange>()).event,
          resolveTokenProvider: () => ({ getAccessToken: async () => accessToken }),
          getRegion: () => 'global',
        });
        reg.defineInstance(
          IOAuthToolkit,
          new KimiOAuthToolkit({ homeDir, storage }) as unknown as IOAuthToolkit,
        );
        reg.definePartialInstance(IBootstrapService, {
          clientIdentity: { productName: 'kimi-code-cli', version: 'test', platform: 'kimi_code_cli' },
          args: { requestHeaders: {} },
          getEnv: () => undefined,
        });
        reg.definePartialInstance(ILogService, { warn: () => {} });
        reg.definePartialInstance(ITelemetryService, { track2: () => {} });
      },
    });
    return disposables.add(ix.createInstance(BusinessSystemPromptService));
  }

  it('captures the organization prompt from the business_system_prompt client config in a business workspace', async () => {
    services.accountReply('workspaces', { status: 200, body: BUSINESS_WORKSPACES });
    services.clientConfig(BUSINESS_SYSTEM_PROMPT_CONFIG_NAME, {
      enabled: true,
      system_prompt: ' organization rule ',
    });
    const service = createService('u_business');

    await expect(service.captureForNewSession()).resolves.toBe('organization rule');
    expect(services.requests('client-configs')[0]?.json).toEqual({
      name: BUSINESS_SYSTEM_PROMPT_CONFIG_NAME,
    });
  });

  it('refreshes on the first new session after five minutes and serves the update to later sessions', async () => {
    vi.useFakeTimers();
    try {
      services.accountReply('workspaces', { status: 200, body: BUSINESS_WORKSPACES });
      services.clientConfig(BUSINESS_SYSTEM_PROMPT_CONFIG_NAME, { enabled: true, system_prompt: 'V1' });
      const service = createService('u_business');
      await expect(service.captureForNewSession()).resolves.toBe('V1');

      services.clientConfig(BUSINESS_SYSTEM_PROMPT_CONFIG_NAME, { enabled: true, system_prompt: 'V2' });
      await vi.advanceTimersByTimeAsync(5 * 60_000 - 1);
      await expect(service.captureForNewSession()).resolves.toBe('V1');
      await vi.advanceTimersByTimeAsync(1);
      expect(services.requests('client-configs')).toHaveLength(1);

      await expect(service.captureForNewSession()).resolves.toBe('V1');
      await vi.waitFor(async () => {
        await expect(service.captureForNewSession()).resolves.toBe('V2');
      });
      expect(services.requests('client-configs')).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips the business_system_prompt request in a personal workspace', async () => {
    services.clientConfig(BUSINESS_SYSTEM_PROMPT_CONFIG_NAME, {
      enabled: true,
      system_prompt: 'organization rule',
    });
    const service = createService('u_personal');

    await expect(service.captureForNewSession()).resolves.toBeUndefined();
    await expect(service.captureForNewSession()).resolves.toBeUndefined();
    expect(services.requests('client-configs')).toHaveLength(0);
  });
});
