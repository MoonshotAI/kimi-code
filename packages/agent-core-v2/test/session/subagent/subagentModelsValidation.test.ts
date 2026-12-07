import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { IConfigService } from '#/app/config/config';
import { ErrorCodes, Error2, isError2 } from '#/errors';
import { type Model } from '#/features/providerCatalog/catalog/model/catalog';
import {
  SECONDARY_MODEL_LEGACY_MODEL_STRANDED_MESSAGE,
  SECONDARY_MODEL_SECTION,
  SUBAGENT_SECTION,
} from '#/session/subagent/configSection';
import { ISessionSubagentModelsValidationService } from '#/session/subagent/subagentModelsValidation';
import { SessionSubagentModelsValidationService } from '#/session/subagent/subagentModelsValidationService';

import { StubConfigService } from '../../stubs';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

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

  it('constructs fine when a models table has no default_model and sets follow_main and rule', () => {
    modelIds.add('provider/fast');
    setup({
      [SECONDARY_MODEL_SECTION]: {
        followMain: true,
        rule: 'Prefer fast models for small tasks.',
        models: { 'provider/fast': 'fast and cheap' },
      },
    });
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

  it('validates each pool entry effort against its own model', () => {
    modelIds.add('provider/fast').add('provider/smart');
    modelMeta.set('provider/fast', {
      capabilities: { thinking: true },
      supportEfforts: ['low', 'high', 'max'],
    });
    modelMeta.set('provider/smart', {
      capabilities: { thinking: true },
      alwaysThinking: true,
      supportEfforts: ['high', 'xhigh'],
    });
    const withEfforts = (fast: string, smart: string) => ({
      [SECONDARY_MODEL_SECTION]: {
        defaultModel: 'provider/smart',
        models: {
          'provider/fast': { description: 'fast and cheap', effort: fast },
          'provider/smart': { description: 'hard tasks', effort: smart },
        },
      },
    });

    setup(withEfforts('low', 'xhigh'));
    expect(resolve()).toBeUndefined();

    setup(withEfforts('xhigh', 'high'));
    const error = resolve();
    expect(isError2(error)).toBe(true);
    expect((error as Error2).code).toBe(ErrorCodes.CONFIG_INVALID);
    expect((error as Error2).message).toContain('[secondary_model.models]."provider/fast".effort "xhigh"');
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

  it('requires off_effort for entry effort off only when the wire protocol encodes reasoning effort', () => {
    modelIds
      .add('openai/reasoner')
      .add('openai/with-off')
      .add('responses/reasoner')
      .add('anthropic/reasoner')
      .add('kimi/reasoner');
    modelMeta.set('openai/reasoner', {
      protocol: 'openai',
      providerType: 'openai',
      capabilities: { thinking: true },
      supportEfforts: ['low', 'high'],
    });
    modelMeta.set('openai/with-off', {
      protocol: 'openai',
      providerType: 'openai',
      capabilities: { thinking: true },
      supportEfforts: ['low', 'high'],
      offEffort: 'none',
    });
    modelMeta.set('responses/reasoner', {
      protocol: 'openai_responses',
      capabilities: { thinking: true },
      supportEfforts: ['low', 'high'],
    });
    modelMeta.set('anthropic/reasoner', {
      protocol: 'anthropic',
      capabilities: { thinking: true },
      supportEfforts: ['low', 'high'],
    });
    modelMeta.set('kimi/reasoner', {
      protocol: 'openai',
      providerType: 'kimi',
      capabilities: { thinking: true },
      supportEfforts: ['low', 'high'],
    });
    const poolWith = (alias: string) => ({
      [SECONDARY_MODEL_SECTION]: {
        models: { [alias]: { effort: 'off' } },
      },
    });

    for (const allowed of ['openai/with-off', 'anthropic/reasoner', 'kimi/reasoner']) {
      setup(poolWith(allowed));
      expect(resolve()).toBeUndefined();
    }

    for (const rejected of ['openai/reasoner', 'responses/reasoner']) {
      setup(poolWith(rejected));
      const error = resolve();
      expect(isError2(error)).toBe(true);
      expect((error as Error2).code).toBe(ErrorCodes.CONFIG_INVALID);
      expect((error as Error2).message).toContain(
        `[secondary_model.models]."${rejected}".effort "off"`,
      );
      expect((error as Error2).message).toContain('off_effort');
    }
  });

  it('accepts configured, empty, and model-implied providers but rejects unknown providers', () => {
    configuredProviders.add('acme').add('empty');
    modelIds.add('acme/fast').add('solo');
    modelProviders.set('acme/fast', 'acme').set('solo', 'implicit-bucket');
    setup({
      [SECONDARY_MODEL_SECTION]: { providers: ['acme', 'empty', 'implicit-bucket'] },
    });
    expect(resolve()).toBeUndefined();

    setup({ [SECONDARY_MODEL_SECTION]: { providers: ['typo-provider'] } });
    const error = resolve();
    expect(isError2(error)).toBe(true);
    expect((error as Error2).code).toBe(ErrorCodes.CONFIG_INVALID);
    expect((error as Error2).message).toContain(
      '[secondary_model].providers entry "typo-provider" is not a configured provider.',
    );
  });

  it('rejects providers that expand to zero candidates without follow_main instead of silently inheriting', () => {
    configuredProviders.add('empty');
    setup({ [SECONDARY_MODEL_SECTION]: { providers: ['empty'] } });
    const error = resolve();
    expect(isError2(error)).toBe(true);
    expect((error as Error2).code).toBe(ErrorCodes.CONFIG_INVALID);
    expect((error as Error2).message).toContain(
      '[secondary_model].providers (empty) currently expand to no models in [models], and follow_main is not enabled',
    );

    setup({ [SECONDARY_MODEL_SECTION]: { providers: ['empty'], followMain: true } });
    expect(resolve()).toBeUndefined();

    modelIds.add('other/fast');
    modelProviders.set('other/fast', 'other');
    setup({
      [SECONDARY_MODEL_SECTION]: { providers: ['empty'], models: { 'other/fast': '' } },
    });
    expect(resolve()).toBeUndefined();
  });

  it('rejects the reserved inherit alias as a pool entry, whether written explicitly or expanded from providers', () => {
    modelIds.add('inherit');
    modelProviders.set('inherit', 'other');
    modelIds.add('other/fast');
    modelProviders.set('other/fast', 'other');
    configuredProviders.add('other');

    for (const secondaryModel of [
      undefined,
      { models: { 'other/fast': '' } },
      { followMain: true, models: { 'other/fast': '' } },
    ]) {
      setup(secondaryModel === undefined ? {} : { [SECONDARY_MODEL_SECTION]: secondaryModel });
      expect(resolve()).toBeUndefined();
    }

    for (const secondaryModel of [
      { models: { inherit: 'bad' } },
      { defaultModel: 'inherit' },
      { providers: ['other'] },
    ]) {
      setup({ [SECONDARY_MODEL_SECTION]: secondaryModel });
      const error = resolve();
      expect(isError2(error)).toBe(true);
      expect((error as Error2).code).toBe(ErrorCodes.CONFIG_INVALID);
      expect((error as Error2).message).toContain('"inherit"');
    }
  });
});
