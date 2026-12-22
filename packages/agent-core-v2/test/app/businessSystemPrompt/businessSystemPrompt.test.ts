import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { KIMI_CODE_PROVIDER_NAME } from '@moonshot-ai/kimi-code-account';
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
} from '#/app/businessSystemPrompt/businessSystemPrompt';
import { BusinessSystemPromptService } from '#/app/businessSystemPrompt/businessSystemPromptService';
import { IConfigService } from '#/app/config/config';
import { IKimiCodeClientConfigService } from '#/app/kimiCodeClientConfig/kimiCodeClientConfig';
import { KimiCodeClientConfigService } from '#/app/kimiCodeClientConfig/kimiCodeClientConfigService';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IOAuthService, type OAuthIdentityChange } from '#/features/auth/auth';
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

describe('BusinessSystemPromptService', () => {
  let services: KimiServices;
  let disposables: DisposableStore;

  beforeEach(() => {
    services = createKimiServices({ accessToken: 'access-token' });
    vi.stubGlobal('fetch', services.fetch);
    disposables = new DisposableStore();
  });

  afterEach(async () => {
    disposables.dispose();
    vi.unstubAllGlobals();
    await services.close();
  });

  it('captures the organization prompt from the business_system_prompt client config', async () => {
    services.clientConfig(BUSINESS_SYSTEM_PROMPT_CONFIG_NAME, {
      enabled: true,
      system_prompt: ' organization rule ',
    });
    const ix = createServices(disposables, {
      additionalServices: (reg) => {
        reg.define(IKimiCodeClientConfigService, KimiCodeClientConfigService);
        reg.definePartialInstance(IConfigService, { ready: Promise.resolve() });
        reg.definePartialInstance(IProviderCatalogService, {
          ready: Promise.resolve(),
          getProviderConfig: (name) =>
            name === KIMI_CODE_PROVIDER_NAME
              ? { type: 'kimi', baseUrl: services.baseUrl, oauth: { storage: 'file', key: 'business-prompt-test' } }
              : undefined,
        });
        reg.definePartialInstance(IOAuthService, {
          onDidChangeIdentity: disposables.add(new Emitter<OAuthIdentityChange>()).event,
          resolveTokenProvider: () => ({ getAccessToken: async () => 'access-token' }),
          getRegion: () => 'global',
        });
        reg.definePartialInstance(IBootstrapService, {
          clientIdentity: { productName: 'kimi-code-cli', version: 'test', platform: 'kimi_code_cli' },
          args: { requestHeaders: {} },
          getEnv: () => undefined,
        });
        reg.definePartialInstance(ILogService, { warn: () => {} });
        reg.definePartialInstance(ITelemetryService, { track2: () => {} });
      },
    });
    const service = disposables.add(ix.createInstance(BusinessSystemPromptService));

    await expect(service.captureForNewSession()).resolves.toBe('organization rule');
    expect(services.requests('client-configs')[0]?.json).toEqual({
      name: BUSINESS_SYSTEM_PROMPT_CONFIG_NAME,
    });
  });
});
