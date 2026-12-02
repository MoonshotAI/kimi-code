import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { IConfigService } from '#/app/config/config';
import { ErrorCodes, Error2, isError2 } from '#/errors';
import { type Model } from '#/provider-catalog/model/catalog';
import {
  SECONDARY_MODEL_LEGACY_MODEL_STRANDED_MESSAGE,
  SECONDARY_MODEL_SECTION,
  SUBAGENT_SECTION,
} from '#/session/subagent/configSection';
import { ISessionSubagentModelsValidationService } from '#/session/subagent/subagentModelsValidation';
import { SessionSubagentModelsValidationService } from '#/session/subagent/subagentModelsValidationService';

import { StubConfigService } from '../../stubs';
import { IProviderCatalogService } from '#/provider-catalog/providerCatalogService';

describe('SessionSubagentModelsValidationService', () => {
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let modelIds: Set<string>;
  let modelMeta: Map<string, Record<string, unknown>>;
  let configuredProviders: Set<string>;
  let modelProviders: Map<string, string>;

  beforeEach(() => {
    disposables = new DisposableStore();
    ix = disposables.add(new TestInstantiationService());
    modelIds = new Set();
    modelMeta = new Map();
    configuredProviders = new Set();
    modelProviders = new Map();
  });
  afterEach(() => {
    disposables.dispose();
  });

  function setup(configValues: Record<string, unknown>): void {
    ix.stub(IConfigService, new StubConfigService(configValues));
    ix.stub(IProviderCatalogService, {
      _serviceBrand: undefined,
      aliases: () => [...modelIds],
      providerIds: () => [...configuredProviders],
      lookup: (id: string) =>
        modelIds.has(id) && modelProviders.has(id)
          ? { id, spec: { provider: modelProviders.get(id)!, name: id } }
          : undefined,
      get: (id: string) => {
        if (!modelIds.has(id)) {
          throw new Error2(
            ErrorCodes.CONFIG_INVALID,
            `Model "${id}" is not configured in config.toml.`,
            { details: { model: id } },
          );
        }
        const {
          capabilities,
          supportEfforts,
          defaultEffort,
          offEffort,
          alwaysThinking,
          adaptiveThinking,
          ...rest
        } = modelMeta.get(id) ?? {};
        return {
          ...rest,
          id,
          spec: {
            provider: 'stub',
            name: id,
            capability: capabilities,
            thinking: {
              supportEfforts,
              defaultEffort,
              offEffort,
              alwaysThinking,
              adaptiveThinking,
            },
          },
        } as Model;
      },
    } as unknown as IProviderCatalogService);
    ix.set(
      ISessionSubagentModelsValidationService,
      new SyncDescriptor(SessionSubagentModelsValidationService),
    );
  }

  function resolve(): unknown {
    try {
      ix.get(ISessionSubagentModelsValidationService);
      return undefined;
    } catch (error) {
      return error;
    }
  }

  it('is a no-op when no secondary_model section is configured', () => {
    setup({});
    expect(resolve()).toBeUndefined();
  });

  it('is a no-op when only the [subagent] timeout is configured', () => {
    setup({ [SUBAGENT_SECTION]: { timeoutMs: 5000 } });
    expect(resolve()).toBeUndefined();
  });

  it('constructs fine when default_model alone forms an implicit single-entry pool', () => {
    modelIds.add('provider/fast');
    setup({ [SECONDARY_MODEL_SECTION]: { defaultModel: 'provider/fast' } });
    expect(resolve()).toBeUndefined();
  });

  it('constructs fine when the legacy model key alone forms the fallback pool', () => {
    modelIds.add('provider/fast');
    setup({ [SECONDARY_MODEL_SECTION]: { model: 'provider/fast' } });
    expect(resolve()).toBeUndefined();
  });

  it('fails session creation when the legacy model fallback does not resolve', () => {
    setup({ [SECONDARY_MODEL_SECTION]: { model: 'provider/typo' } });
    const error = resolve();
    expect(isError2(error)).toBe(true);
    expect((error as Error2).code).toBe(ErrorCodes.CONFIG_INVALID);
    expect((error as Error2).message).toContain(
      '[secondary_model.models] entry "provider/typo" could not be resolved',
    );
  });

  it('fails session creation when a pool table relies on the legacy model key for its default', () => {
    modelIds.add('provider/fast');
    setup({
      [SECONDARY_MODEL_SECTION]: {
        model: 'provider/fast',
        models: { 'provider/fast': 'fast and cheap' },
      },
    });
    const error = resolve();
    expect(isError2(error)).toBe(true);
    expect((error as Error2).code).toBe(ErrorCodes.CONFIG_INVALID);
    expect((error as Error2).message).toContain(SECONDARY_MODEL_LEGACY_MODEL_STRANDED_MESSAGE);
  });

  it('fails session creation when a pool-less default_model does not resolve', () => {
    setup({ [SECONDARY_MODEL_SECTION]: { defaultModel: 'provider/typo' } });
    const error = resolve();
    expect(isError2(error)).toBe(true);
    expect((error as Error2).code).toBe(ErrorCodes.CONFIG_INVALID);
    expect((error as Error2).message).toContain(
      '[secondary_model.models] entry "provider/typo" could not be resolved',
    );
  });

  it('constructs fine for a valid pool', () => {
    modelIds.add('provider/fast').add('provider/smart');
    setup({
      [SECONDARY_MODEL_SECTION]: {
        defaultModel: 'provider/fast',
        models: { 'provider/fast': 'fast and cheap', 'provider/smart': 'hard tasks' },
      },
    });
    expect(resolve()).toBeUndefined();
  });

  it('constructs fine when a models table has no default_model', () => {
    modelIds.add('provider/fast');
    setup({ [SECONDARY_MODEL_SECTION]: { models: { 'provider/fast': 'fast and cheap' } } });
    expect(resolve()).toBeUndefined();
  });

  it('constructs fine when default_model resolves outside the models table', () => {
    modelIds.add('provider/fast').add('provider/smart');
    setup({
      [SECONDARY_MODEL_SECTION]: {
        defaultModel: 'provider/smart',
        models: { 'provider/fast': 'fast and cheap' },
      },
    });
    expect(resolve()).toBeUndefined();
  });

  it('fails session creation when a default_model outside the models table does not resolve', () => {
    modelIds.add('provider/fast').add('provider/smart');
    setup({
      [SECONDARY_MODEL_SECTION]: {
        defaultModel: 'provider/typo',
        models: { 'provider/fast': 'fast and cheap', 'provider/smart': 'hard tasks' },
      },
    });
    const error = resolve();
    expect(isError2(error)).toBe(true);
    expect((error as Error2).code).toBe(ErrorCodes.CONFIG_INVALID);
    expect((error as Error2).message).toContain(
      '[secondary_model.models] entry "provider/typo" could not be resolved',
    );
  });

  it('accepts "primary" as an ordinary pool alias', () => {
    modelIds.add('primary').add('provider/fast');
    setup({
      [SECONDARY_MODEL_SECTION]: {
        defaultModel: 'primary',
        models: { primary: 'ordinary alias', 'provider/fast': 'fast and cheap' },
      },
    });
    expect(resolve()).toBeUndefined();
  });

  it('fails session creation when a pool key does not resolve, naming the key', () => {
    modelIds.add('provider/fast');
    setup({
      [SECONDARY_MODEL_SECTION]: {
        defaultModel: 'provider/fast',
        models: { 'provider/fast': 'fast and cheap', 'provider/typo': 'hard tasks' },
      },
    });
    const error = resolve();
    expect(isError2(error)).toBe(true);
    expect((error as Error2).code).toBe(ErrorCodes.CONFIG_INVALID);
    expect((error as Error2).message).toContain(
      '[secondary_model.models] entry "provider/typo" could not be resolved',
    );
    expect((error as Error2).message).toContain('"provider/typo" is not configured');
    expect(isError2((error as Error2).cause)).toBe(true);
  });

  it('ignores the removed force key instead of failing session creation', () => {
    setup({ [SECONDARY_MODEL_SECTION]: { force: true } });
    expect(resolve()).toBeUndefined();

    modelIds.add('provider/fast').add('provider/smart');
    setup({
      [SECONDARY_MODEL_SECTION]: {
        defaultModel: 'provider/fast',
        models: { 'provider/fast': 'fast and cheap', 'provider/smart': '' },
        force: true,
      },
    });
    expect(resolve()).toBeUndefined();
  });

  it('fails session creation when a pool entry effort is not supported by its model', () => {
    modelIds.add('provider/fast').add('provider/smart');
    modelMeta.set('provider/fast', {
      capabilities: { thinking: true },
      supportEfforts: ['low', 'high', 'max'],
    });
    modelMeta.set('provider/smart', {
      capabilities: { thinking: true },
      supportEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    });
    setup({
      [SECONDARY_MODEL_SECTION]: {
        defaultModel: 'provider/smart',
        models: {
          'provider/fast': { description: 'fast and cheap', effort: 'xhigh' },
          'provider/smart': { description: 'hard tasks', effort: 'xhigh' },
        },
      },
    });
    const error = resolve();
    expect(isError2(error)).toBe(true);
    expect((error as Error2).code).toBe(ErrorCodes.CONFIG_INVALID);
    expect((error as Error2).message).toContain('[secondary_model.models]."provider/fast".effort "xhigh"');
    expect((error as Error2).message).toContain('"provider/fast"');
    expect((error as Error2).message).toContain('low, high, max');
  });

  it('ignores the removed default_effort instead of failing session creation', () => {
    modelIds.add('provider/fast').add('provider/smart');
    modelMeta.set('provider/fast', {
      capabilities: { thinking: true },
      supportEfforts: ['low', 'high', 'max'],
    });
    modelMeta.set('provider/smart', { capabilities: { thinking: false } });
    setup({
      [SECONDARY_MODEL_SECTION]: {
        defaultModel: 'provider/fast',
        models: { 'provider/fast': 'fast and cheap', 'provider/smart': 'hard tasks' },
        defaultEffort: 'xhigh',
      },
    });
    expect(resolve()).toBeUndefined();
  });

  it('constructs fine when a pool model declares no effort list', () => {
    modelIds.add('provider/fast');
    modelMeta.set('provider/fast', { capabilities: { thinking: true } });
    setup({
      [SECONDARY_MODEL_SECTION]: {
        defaultModel: 'provider/fast',
        models: { 'provider/fast': { description: 'fast and cheap', effort: 'xhigh' } },
      },
    });
    expect(resolve()).toBeUndefined();
  });

  it('constructs fine for an adaptive-thinking pool model without the thinking capability', () => {
    modelIds.add('provider/adaptive');
    modelMeta.set('provider/adaptive', {
      capabilities: { thinking: false },
      adaptiveThinking: true,
    });
    setup({
      [SECONDARY_MODEL_SECTION]: {
        defaultModel: 'provider/adaptive',
        models: { 'provider/adaptive': { description: 'adaptive thinking', effort: 'high' } },
      },
    });
    expect(resolve()).toBeUndefined();
  });

  it('fails session creation when a pool model does not support thinking', () => {
    modelIds.add('provider/plain');
    modelMeta.set('provider/plain', { capabilities: { thinking: false } });
    setup({
      [SECONDARY_MODEL_SECTION]: {
        defaultModel: 'provider/plain',
        models: { 'provider/plain': { description: 'no thinking', effort: 'xhigh' } },
      },
    });
    const error = resolve();
    expect(isError2(error)).toBe(true);
    expect((error as Error2).code).toBe(ErrorCodes.CONFIG_INVALID);
    expect((error as Error2).message).toContain(
      'model "provider/plain" does not support thinking',
    );
  });

  it('constructs fine when an entry effort is off even for a non-thinking pool model', () => {
    modelIds.add('provider/plain');
    modelMeta.set('provider/plain', { capabilities: { thinking: false } });
    setup({
      [SECONDARY_MODEL_SECTION]: {
        defaultModel: 'provider/plain',
        models: { 'provider/plain': { description: 'no thinking', effort: 'off' } },
      },
    });
    expect(resolve()).toBeUndefined();
  });

  it('fails session creation when an entry effort is off but its model always thinks', () => {
    modelIds.add('provider/always');
    modelMeta.set('provider/always', {
      capabilities: { thinking: true },
      alwaysThinking: true,
      supportEfforts: ['low', 'high', 'max'],
    });
    setup({
      [SECONDARY_MODEL_SECTION]: {
        defaultModel: 'provider/always',
        models: { 'provider/always': { description: 'always reasoning', effort: 'off' } },
      },
    });
    const error = resolve();
    expect(isError2(error)).toBe(true);
    expect((error as Error2).code).toBe(ErrorCodes.CONFIG_INVALID);
    expect((error as Error2).message).toContain('[secondary_model.models]."provider/always".effort "off"');
    expect((error as Error2).message).toContain('"provider/always"');
  });

  it.each(['openai', 'openai_responses'] as const)(
    'fails session creation when an %s reasoning model has effort = "off" without off_effort, unless off_effort or anthropic is used',
    (protocol) => {
      modelIds.add('provider/reasoner');
      modelMeta.set('provider/reasoner', {
        protocol,
        capabilities: { thinking: true },
        supportEfforts: ['low', 'medium', 'high'],
      });
      setup({
        [SECONDARY_MODEL_SECTION]: {
          models: { 'provider/reasoner': { effort: 'off' } },
        },
      });
      const error = resolve();
      expect(isError2(error)).toBe(true);
      expect((error as Error2).code).toBe(ErrorCodes.CONFIG_INVALID);
      expect((error as Error2).message).toContain(
        '[secondary_model.models]."provider/reasoner".effort "off" cannot disable thinking for model "provider/reasoner":',
      );
      expect((error as Error2).message).toContain('declares no off effort');

      modelMeta.set('provider/reasoner', {
        protocol,
        capabilities: { thinking: true },
        supportEfforts: ['low', 'medium', 'high'],
        offEffort: 'none',
      });
      setup({
        [SECONDARY_MODEL_SECTION]: {
          models: { 'provider/reasoner': { effort: 'off' } },
        },
      });
      expect(resolve()).toBeUndefined();

      modelMeta.set('provider/reasoner', {
        protocol: 'anthropic',
        capabilities: { thinking: true },
        supportEfforts: ['low', 'medium', 'high'],
      });
      setup({
        [SECONDARY_MODEL_SECTION]: {
          models: { 'provider/reasoner': { effort: 'off' } },
        },
      });
      expect(resolve()).toBeUndefined();
    },
  );

  it('allows custom efforts on thinking-capable anthropic models while still rejecting non-thinking anthropic models', () => {
    modelIds.add('anthropic/claude').add('anthropic/plain');
    modelMeta.set('anthropic/claude', {
      protocol: 'anthropic',
      capabilities: { thinking: true },
      supportEfforts: ['low', 'high'],
    });
    modelMeta.set('anthropic/plain', {
      protocol: 'anthropic',
      capabilities: { thinking: false },
    });
    setup({
      [SECONDARY_MODEL_SECTION]: {
        models: { 'anthropic/claude': { effort: 'max' } },
      },
    });
    expect(resolve()).toBeUndefined();

    setup({
      [SECONDARY_MODEL_SECTION]: {
        models: { 'anthropic/plain': { effort: 'high' } },
      },
    });
    const error = resolve();
    expect(isError2(error)).toBe(true);
    expect((error as Error2).code).toBe(ErrorCodes.CONFIG_INVALID);
    expect((error as Error2).message).toContain(
      'model "anthropic/plain" does not support thinking',
    );
  });

  it('validates per-entry effort independently for each pool model', () => {
    modelIds.add('provider/fast');
    modelIds.add('provider/smart');
    modelMeta.set('provider/fast', {
      capabilities: { thinking: true },
      supportEfforts: ['low', 'medium'],
    });
    modelMeta.set('provider/smart', {
      capabilities: { thinking: true },
      alwaysThinking: true,
      supportEfforts: ['high', 'max'],
    });
    setup({
      [SECONDARY_MODEL_SECTION]: {
        defaultModel: 'provider/fast',
        models: {
          'provider/fast': { description: 'fast', effort: 'low' },
          'provider/smart': { description: 'smart', effort: 'max' },
        },
      },
    });
    expect(resolve()).toBeUndefined();
  });

  it('fails session creation when a pool entry specifies an unsupported effort', () => {
    modelIds.add('provider/fast');
    modelMeta.set('provider/fast', {
      capabilities: { thinking: true },
      supportEfforts: ['low', 'medium'],
    });
    setup({
      [SECONDARY_MODEL_SECTION]: {
        defaultModel: 'provider/fast',
        models: {
          'provider/fast': { description: 'fast', effort: 'max' },
        },
      },
    });
    const error = resolve();
    expect(isError2(error)).toBe(true);
    expect((error as Error2).code).toBe(ErrorCodes.CONFIG_INVALID);
    expect((error as Error2).message).toContain('[secondary_model.models]."provider/fast".effort');
  });

  it('constructs fine when follow_main joins the caller model to a pool', () => {
    modelIds.add('provider/fast');
    setup({
      [SECONDARY_MODEL_SECTION]: {
        followMain: true,
        models: { 'provider/fast': 'fast' },
        rule: 'Prefer fast models for small tasks.',
      },
    });
    expect(resolve()).toBeUndefined();
  });

  it('constructs fine when providers expand to configured models or are empty', () => {
    configuredProviders.add('acme').add('empty');
    modelIds.add('acme/fast').add('acme/smart');
    modelProviders.set('acme/fast', 'acme').set('acme/smart', 'acme');
    setup({
      [SECONDARY_MODEL_SECTION]: {
        providers: ['acme', 'empty'],
      },
    });
    expect(resolve()).toBeUndefined();
  });

  it('fails session creation when providers names an unknown provider', () => {
    setup({
      [SECONDARY_MODEL_SECTION]: {
        providers: ['typo-provider'],
      },
    });
    const error = resolve();
    expect(isError2(error)).toBe(true);
    expect((error as Error2).code).toBe(ErrorCodes.CONFIG_INVALID);
    expect((error as Error2).message).toContain(
      '[secondary_model].providers entry "typo-provider" is not a configured provider.',
    );
  });

  it('fails session creation when an entry effort is unsupported by a provider-expanded model', () => {
    configuredProviders.add('acme');
    modelIds.add('acme/smart').add('acme/plain');
    modelProviders.set('acme/smart', 'acme').set('acme/plain', 'acme');
    modelMeta.set('acme/smart', {
      capabilities: { thinking: true },
      supportEfforts: ['low', 'high'],
    });
    modelMeta.set('acme/plain', { capabilities: { thinking: false } });
    setup({
      [SECONDARY_MODEL_SECTION]: {
        providers: ['acme'],
        models: { 'acme/plain': { effort: 'high' } },
      },
    });
    const error = resolve();
    expect(isError2(error)).toBe(true);
    expect((error as Error2).code).toBe(ErrorCodes.CONFIG_INVALID);
    expect((error as Error2).message).toContain(
      '[secondary_model.models]."acme/plain".effort "high" is set but model "acme/plain" does not support thinking.',
    );
  });

  it('constructs fine when an explicit entry overrides effort for a provider-expanded model', () => {
    configuredProviders.add('acme');
    modelIds.add('acme/smart').add('acme/plain');
    modelProviders.set('acme/smart', 'acme').set('acme/plain', 'acme');
    modelMeta.set('acme/smart', {
      capabilities: { thinking: true },
      supportEfforts: ['low', 'high'],
    });
    modelMeta.set('acme/plain', { capabilities: { thinking: false } });
    setup({
      [SECONDARY_MODEL_SECTION]: {
        providers: ['acme'],
        models: {
          'acme/plain': { description: 'no thinking', effort: 'off' },
        },
      },
    });
    expect(resolve()).toBeUndefined();
  });
});
