import { KIMI_CODE_PROVIDER_NAME } from '@moonshot-ai/kimi-code-account';
import { startKimiServices, type KimiServices } from '@moonshot-ai/testkit/services';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices } from '#/_base/di/test';
import { Emitter } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { IKimiCodeClientConfigService } from '#/features/systemPrompt/clientConfig/kimiCodeClientConfig';
import { KimiCodeClientConfigService } from '#/features/systemPrompt/clientConfig/kimiCodeClientConfigService';
import { CLOUD_INSTRUCTIONS_SECTION } from '#/features/systemPrompt/model/configSection';
import {
  matchModelSystemPromptRule,
  MODEL_SYSTEM_PROMPT_CONFIG_NAME,
  MODEL_SYSTEM_PROMPT_MAX_LENGTH,
  modelSystemPromptConfigSchema,
} from '#/features/systemPrompt/model/modelSystemPrompt';
import { ModelSystemPromptService } from '#/features/systemPrompt/model/modelSystemPromptService';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IOAuthService, IOAuthToolkit, type OAuthIdentityChange } from '#/features/auth/auth';
import type { Model } from '#/features/providerCatalog/catalog/model/catalog';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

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
  it('matches each tool and the system prompt independently, skipping invalid text per field', () => {
    const parsed = config(
      rule({ platform: 'kimi_code_desktop', tool_descriptions: { Bash: 'desktop' } }),
      rule({ models: ['other'], tool_descriptions: { Bash: 'other' } }),
      rule({ max_version: CLI.version, tool_descriptions: { Bash: 'old' } }),
      rule({
        models: ['kimi*'],
        system_prompt: undefined,
        tool_descriptions: {
          Bash: 'first', Read: '  ', Edit: 42, Write: 'x'.repeat(MODEL_SYSTEM_PROMPT_MAX_LENGTH + 1),
        },
      }),
      rule({ system_prompt: ' ', tool_descriptions: { Edit: 'second' } }),
      rule({ tool_descriptions: { Bash: 'later', Read: 'fallback' } }),
    );
    const matched = matchModelSystemPromptRule(parsed, { ...CLI, model: 'kimi-for-coding' });
    expect(matched?.system_prompt).toBe('cloud');
    expect(matched?.tool_descriptions).toEqual(new Map([
      ['Bash', 'first'], ['Edit', 'second'], ['Read', 'fallback'],
    ]));
    expect(match([rule({ tool_descriptions: 'malformed' })])).toBe('cloud');
  });

  it('matches the platform and exact or trailing-wildcard model names', () => {
    expect(match([rule()])).toBe('cloud');
    expect(match([rule()], { platform: 'kimi_code_desktop' })).toBeUndefined();
    expect(match([rule({ models: ['k2.5*'] })], { model: 'k2.5-turbo' })).toBe('cloud');
    expect(match([rule({ models: ['k2.5*'] })], { model: 'k2.6' })).toBeUndefined();
    expect(match([rule({ models: ['kimi'] })])).toBeUndefined();
  });

  it('treats min_version as inclusive, max_version as exclusive, and null bounds as unbounded', () => {
    const ranged = [rule({ min_version: '2.11.0', max_version: '2.12.0' })];

    expect(match(ranged, { version: '2.10.9' })).toBeUndefined();
    expect(match(ranged, { version: '2.11.0' })).toBe('cloud');
    expect(match(ranged, { version: '2.11.5' })).toBe('cloud');
    expect(match(ranged, { version: '2.12.0' })).toBeUndefined();
    expect(match([rule({ min_version: null, max_version: null })], { version: 'dev' })).toBe(
      'cloud',
    );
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

  it('skips malformed, blank, and oversized rules without dropping the rest, and rejects non-array rules', () => {
    const parsed = config(
      { platform: 'kimi_code_cli', models: 'kimi-for-coding', system_prompt: 'bad models' },
      rule({ system_prompt: ' \n ' }),
      rule({ system_prompt: 'x'.repeat(MODEL_SYSTEM_PROMPT_MAX_LENGTH + 1) }),
      rule({ system_prompt: 'kept' }),
    );

    expect(parsed.rules.map((entry) => entry.system_prompt)).toEqual(['kept']);
    expect(modelSystemPromptConfigSchema.safeParse({ rules: 'nope' }).success).toBe(false);
    expect(modelSystemPromptConfigSchema.safeParse({}).success).toBe(false);
  });
});

describe('ModelSystemPromptService', () => {
  let services: KimiServices;
  let disposables: DisposableStore;
  let telemetry: { event: string; properties: unknown }[];
  let warn: ReturnType<typeof vi.fn<(message: string, payload?: unknown) => void>>;

  const managedModel = { providerName: KIMI_CODE_PROVIDER_NAME, spec: { name: 'kimi-for-coding' } } as Model;

  beforeEach(async () => {
    services = await startKimiServices({ accessToken: 'tok' });
    disposables = new DisposableStore();
    telemetry = [];
    warn = vi.fn<(message: string, payload?: unknown) => void>();
  });

  afterEach(async () => {
    disposables.dispose();
    await services.close();
  });

  function create(
    platform = CLI.platform,
    settings: Readonly<Record<string, unknown>> = {},
  ): ModelSystemPromptService {
    const ix = createServices(disposables, {
      additionalServices: (reg) => {
        reg.define(IKimiCodeClientConfigService, KimiCodeClientConfigService);
        reg.definePartialInstance(IBootstrapService, {
          clientIdentity: { productName: 'Kimi Code CLI', version: CLI.version, platform },
          args: { requestHeaders: { 'x-host': 'test' } },
          getEnv: () => undefined,
        });
        reg.definePartialInstance(IConfigService, {
          ready: Promise.resolve(),
          get: (<T>(key: string) => settings[key] as T) as IConfigService['get'],
        });
        reg.definePartialInstance(IOAuthService, {
          onDidChangeIdentity: disposables.add(new Emitter<OAuthIdentityChange>()).event,
          getRegion: () => 'global',
          resolveTokenProvider: () => ({ getAccessToken: async () => 'tok' }),
        });
        reg.definePartialInstance(IOAuthToolkit, {});
        reg.definePartialInstance(IProviderCatalogService, {
          ready: Promise.resolve(),
          getProviderConfig: (name: string) =>
            name === KIMI_CODE_PROVIDER_NAME
              ? { type: 'kimi', baseUrl: services.baseUrl, oauth: { storage: 'file', key: 'kimi-code' } }
              : undefined,
        });
        reg.definePartialInstance(ILogService, { warn });
        reg.definePartialInstance(ITelemetryService, {
          track2: ((event: string, properties?: unknown) => {
            telemetry.push({ event, properties });
          }) as ITelemetryService['track2'],
        });
      },
    });
    return disposables.add(ix.createInstance(ModelSystemPromptService));
  }

  it('can serve only tool descriptions through the existing cloud instructions switch', async () => {
    services.clientConfig(MODEL_SYSTEM_PROMPT_CONFIG_NAME, {
      rules: [{ platform: CLI.platform, models: ['kimi*'], tool_descriptions: { Bash: 'Run commands.' } }],
    });
    await expect(create(CLI.platform, { [CLOUD_INSTRUCTIONS_SECTION]: false }).resolveForModel(managedModel))
      .resolves.toBeUndefined();
    expect(services.requests('client-configs')).toHaveLength(0);
    const service = create();
    await expect(service.resolveForModel({ ...managedModel, providerName: 'other' } as Model))
      .resolves.toBeUndefined();
    const result = await service.resolveForModel(managedModel);
    expect(result?.systemPrompt).toBeUndefined();
    expect(result?.toolDescriptions).toEqual(new Map([['Bash', 'Run commands.']]));
  });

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
    expect(telemetry.find((entry) => entry.event === 'client_config_refresh')?.properties).toMatchObject({
      name: MODEL_SYSTEM_PROMPT_CONFIG_NAME,
      outcome: 'success',
    });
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

  it('warns when skipping invalid rules and keeps previous rules when an update has a malformed rules field', async () => {
    vi.useFakeTimers();
    try {
      services.clientConfig(MODEL_SYSTEM_PROMPT_CONFIG_NAME, {
        version: 3,
        rules: [{ platform: 'kimi_code_cli', models: 'bad', system_prompt: 'drop' }, rule()],
      });
      const startup = services.holdNext('client-configs');
      const service = create();
      const first = service.resolveForModel(managedModel);
      await startup.reached();
      services.clientConfig(MODEL_SYSTEM_PROMPT_CONFIG_NAME, { rules: 'nope' });
      startup.release();

      await expect(first).resolves.toEqual({
        systemPrompt: 'cloud',
        configVersion: 3,
      });
      expect(warn).toHaveBeenCalledWith('skipped invalid model_system_prompt rules', { count: 1 });

      await vi.advanceTimersByTimeAsync(5 * 60_000 - 1);
      await service.resolveForModel(managedModel);
      await vi.advanceTimersByTimeAsync(1);
      expect(services.requests('client-configs')).toHaveLength(1);

      await expect(service.resolveForModel(managedModel)).resolves.toEqual({
        systemPrompt: 'cloud',
        configVersion: 3,
      });
      await vi.waitFor(() => {
        expect(
          telemetry.filter((entry) => entry.event === 'client_config_refresh').map((entry) => entry.properties),
        ).toContainEqual(expect.objectContaining({ name: MODEL_SYSTEM_PROMPT_CONFIG_NAME, outcome: 'invalid_schema' }));
      });
      await expect(service.resolveForModel(managedModel)).resolves.toEqual({
        systemPrompt: 'cloud',
        configVersion: 3,
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
