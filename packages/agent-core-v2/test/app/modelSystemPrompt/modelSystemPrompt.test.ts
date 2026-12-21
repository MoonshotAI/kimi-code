import { KIMI_CODE_PROVIDER_NAME, OAuthUnauthorizedError } from '@moonshot-ai/kimi-code-account';
import { serviceError, startKimiServices, type KimiServices } from '@moonshot-ai/testkit/services';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Emitter } from '#/_base/event';
import type { IBootstrapService } from '#/app/bootstrap/bootstrap';
import type { IConfigService } from '#/app/config/config';
import { CLOUD_INSTRUCTIONS_SECTION } from '#/app/modelSystemPrompt/configSection';
import {
  matchModelSystemPromptRule,
  MODEL_SYSTEM_PROMPT_CONFIG_NAME,
  MODEL_SYSTEM_PROMPT_MAX_LENGTH,
  modelSystemPromptConfigSchema,
} from '#/app/modelSystemPrompt/modelSystemPrompt';
import { ModelSystemPromptService } from '#/app/modelSystemPrompt/modelSystemPromptService';
import { noopTelemetryService, type ITelemetryService } from '#/app/telemetry/telemetry';
import type { IOAuthService, OAuthIdentityChange } from '#/features/auth/auth';
import type { Model } from '#/features/providerCatalog/catalog/model/catalog';
import type { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

const CLI = { platform: 'kimi_code_cli', version: '2.11.0' };

function rule(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    platform: 'kimi_code_cli',
    models: ['kimi-for-coding'],
    system_prompt: 'cloud',
    ...overrides,
  };
}

function config(...rules: Record<string, unknown>[]) {
  return modelSystemPromptConfigSchema.parse({ version: 3, rules });
}

function match(rules: Record<string, unknown>[], target: Partial<typeof CLI> & { model?: string } = {}) {
  return matchModelSystemPromptRule(config(...rules), { ...CLI, model: 'kimi-for-coding', ...target })
    ?.system_prompt;
}

describe('model_system_prompt rules', () => {
  it('matches the platform and exact or trailing-wildcard model names', () => {
    expect(match([rule()])).toBe('cloud');
    expect(match([rule()], { platform: 'kimi_code_desktop' })).toBeUndefined();
    expect(match([rule({ models: ['k2.5*'] })], { model: 'k2.5-turbo' })).toBe('cloud');
    expect(match([rule({ models: ['k2.5*'] })], { model: 'k2.6' })).toBeUndefined();
    expect(match([rule({ models: ['kimi'] })])).toBeUndefined();
  });

  it('treats min_version as inclusive and max_version as exclusive', () => {
    const ranged = [rule({ min_version: '2.11.0', max_version: '2.12.0' })];

    expect(match(ranged, { version: '2.10.9' })).toBeUndefined();
    expect(match(ranged, { version: '2.11.0' })).toBe('cloud');
    expect(match(ranged, { version: '2.11.5' })).toBe('cloud');
    expect(match(ranged, { version: '2.12.0' })).toBeUndefined();
  });

  it('does not match a rule whose version bound or the client version is not valid semver', () => {
    expect(match([rule({ min_version: 'v2' })])).toBeUndefined();
    expect(match([rule({ max_version: 'latest' })])).toBeUndefined();
    expect(match([rule({ min_version: '2.0.0' })], { version: 'dev' })).toBeUndefined();
    expect(match([rule()], { version: 'dev' })).toBe('cloud');
  });

  it('uses the first matching rule', () => {
    expect(
      match([
        rule({ models: ['other'], system_prompt: 'other' }),
        rule({ max_version: '2.11.0', system_prompt: 'old' }),
        rule({ system_prompt: 'first' }),
        rule({ system_prompt: 'second' }),
      ]),
    ).toBe('first');
  });

  it('skips malformed, blank, and oversized rules without dropping the rest', () => {
    const parsed = config(
      { platform: 'kimi_code_cli', models: 'kimi-for-coding', system_prompt: 'bad models' },
      rule({ system_prompt: ' \n ' }),
      rule({ system_prompt: 'x'.repeat(MODEL_SYSTEM_PROMPT_MAX_LENGTH + 1) }),
      rule({ system_prompt: 'kept' }),
    );

    expect(parsed.rules.map((entry) => entry.system_prompt)).toEqual(['kept']);
    expect(modelSystemPromptConfigSchema.parse({ rules: 'nope' })).toEqual({ rules: [] });
  });
});

describe('ModelSystemPromptService', () => {
  let services: KimiServices;
  let identity: Emitter<OAuthIdentityChange>;
  let telemetry: { event: string; properties: unknown }[];
  let accessToken: string | undefined;
  const services_: ModelSystemPromptService[] = [];

  const managedModel = { providerName: KIMI_CODE_PROVIDER_NAME, spec: { name: 'kimi-for-coding' } } as Model;

  beforeEach(async () => {
    services = await startKimiServices({ accessToken: 'tok' });
    identity = new Emitter<OAuthIdentityChange>();
    telemetry = [];
    accessToken = 'tok';
  });

  afterEach(async () => {
    for (const service of services_.splice(0)) service.dispose();
    identity.dispose();
    await services.close();
  });

  function create(
    platform = CLI.platform,
    settings: Readonly<Record<string, unknown>> = {},
  ): ModelSystemPromptService {
    const bootstrap = {
      clientIdentity: { productName: 'Kimi Code CLI', version: CLI.version, platform },
      args: { requestHeaders: { 'x-host': 'test' } },
      getEnv: () => undefined,
    } as unknown as IBootstrapService;
    const config = {
      ready: Promise.resolve(),
      get: (key: string) => settings[key],
    } as unknown as IConfigService;
    const oauth = {
      onDidChangeIdentity: identity.event,
      getRegion: () => 'global',
      resolveTokenProvider: () => ({
        getAccessToken: async () => {
          if (accessToken === undefined) throw new OAuthUnauthorizedError('logged out');
          return accessToken;
        },
      }),
    } as unknown as IOAuthService;
    const providers = {
      ready: Promise.resolve(),
      getProviderConfig: (name: string) =>
        name === KIMI_CODE_PROVIDER_NAME
          ? { type: 'kimi', baseUrl: services.baseUrl, oauth: { storage: 'file', key: 'kimi-code' } }
          : undefined,
    } as unknown as IProviderCatalogService;
    const recorder = {
      ...noopTelemetryService,
      track2: (event: string, properties?: unknown) => telemetry.push({ event, properties }),
    } as ITelemetryService;
    const service = new ModelSystemPromptService(bootstrap, config, oauth, providers, recorder);
    services_.push(service);
    return service;
  }

  function refreshOutcomes(): unknown[] {
    return telemetry
      .filter((entry) => entry.event === 'model_system_prompt_refresh')
      .map((entry) => (entry.properties as { outcome: string }).outcome);
  }

  it('waits for the startup fetch and serves the matching rule', async () => {
    services.clientConfig(MODEL_SYSTEM_PROMPT_CONFIG_NAME, { version: 3, rules: [rule()] });
    const hold = services.holdNext('client-configs');
    const service = create();
    let settled = false;

    const resolved = service.resolveForModel(managedModel).finally(() => {
      settled = true;
    });
    await vi.waitFor(() => {
      expect(services.requests('client-configs')).toHaveLength(1);
    });
    expect(settled).toBe(false);
    hold.release();

    await expect(resolved).resolves.toEqual({ systemPrompt: 'cloud', configVersion: 3 });
    expect(services.requests('client-configs')[0]).toMatchObject({
      authorization: 'Bearer tok',
      json: { name: MODEL_SYSTEM_PROMPT_CONFIG_NAME },
      headers: expect.objectContaining({ 'x-host': 'test' }),
    });
    expect(refreshOutcomes()[0]).toBe('success');
  });

  it('serves a config update to the next resolve after a background refresh', async () => {
    services.clientConfig(MODEL_SYSTEM_PROMPT_CONFIG_NAME, { rules: [rule({ system_prompt: 'first' })] });
    const service = create();
    await expect(service.resolveForModel(managedModel)).resolves.toMatchObject({ systemPrompt: 'first' });

    services.clientConfig(MODEL_SYSTEM_PROMPT_CONFIG_NAME, { rules: [rule({ system_prompt: 'second' })] });

    await vi.waitFor(async () => {
      expect(await service.resolveForModel(managedModel)).toMatchObject({ systemPrompt: 'second' });
    });
  });

  it('falls back to the local instructions when the fetch fails, and reports why', async () => {
    services.clientConfig(MODEL_SYSTEM_PROMPT_CONFIG_NAME, serviceError(500));
    const failing = create();
    await expect(failing.resolveForModel(managedModel)).resolves.toBeUndefined();
    expect(refreshOutcomes()[0]).toBe('http_error');

    services.clientConfig(MODEL_SYSTEM_PROMPT_CONFIG_NAME, 'not an object');
    const invalid = create();
    await expect(invalid.resolveForModel(managedModel)).resolves.toBeUndefined();
    expect(refreshOutcomes()).toContain('invalid_schema');
  });

  it('ignores models outside the official OAuth provider and hosts outside Kimi Code', async () => {
    services.clientConfig(MODEL_SYSTEM_PROMPT_CONFIG_NAME, { rules: [rule()] });
    const cli = create();
    const sdk = create('kimi_code_sdk');

    await expect(
      cli.resolveForModel({ ...managedModel, providerName: 'openrouter' } as Model),
    ).resolves.toBeUndefined();
    await expect(sdk.resolveForModel(managedModel)).resolves.toBeUndefined();
    await expect(cli.resolveForModel(managedModel)).resolves.toMatchObject({ systemPrompt: 'cloud' });
  });

  it('neither fetches nor serves cloud instructions when cloud_instructions is false', async () => {
    services.clientConfig(MODEL_SYSTEM_PROMPT_CONFIG_NAME, { rules: [rule()] });
    const service = create(CLI.platform, { [CLOUD_INSTRUCTIONS_SECTION]: false });

    await expect(service.resolveForModel(managedModel)).resolves.toBeUndefined();
    expect(services.requests('client-configs')).toHaveLength(0);
  });

  it('drops the config on Kimi Code logout and fetches it again after login', async () => {
    services.clientConfig(MODEL_SYSTEM_PROMPT_CONFIG_NAME, { rules: [rule()] });
    const service = create();
    await expect(service.resolveForModel(managedModel)).resolves.toBeDefined();

    accessToken = undefined;
    identity.fire({ provider: KIMI_CODE_PROVIDER_NAME, kind: 'logged_out' });
    await expect(service.resolveForModel(managedModel)).resolves.toBeUndefined();

    accessToken = 'tok';
    identity.fire({ provider: KIMI_CODE_PROVIDER_NAME, kind: 'authenticated' });
    await vi.waitFor(async () => {
      expect(await service.resolveForModel(managedModel)).toMatchObject({ systemPrompt: 'cloud' });
    });
  });
});
