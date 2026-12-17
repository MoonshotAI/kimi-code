import { describe, expect, it } from 'vitest';

import { ErrorCodes, Error2, isError2 } from '#/errors';
import { type Model } from '#/features/providerCatalog/catalog/model/catalog';
import type { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import {
  SECONDARY_MODEL_SECTION,
  resolveSubagentBinding,
} from '#/features/subagent/session/configSection';

import { StubConfigService } from '../../../stubs';

const OWN = { modelAlias: 'provider/main', thinkingLevel: 'medium' };

function catalogOf(models: Record<string, Record<string, unknown>>): IProviderCatalogService {
  return {
    _serviceBrand: undefined,
    get: (id: string) => {
      const meta = models[id];
      if (meta === undefined) {
        throw new Error2(ErrorCodes.CONFIG_INVALID, `Model "${id}" is not configured in config.toml.`, {
          details: { model: id },
        });
      }
      const { capabilities, supportEfforts, defaultEffort, offEffort, alwaysThinking, adaptiveThinking, ...rest } =
        meta;
      return {
        ...rest,
        id,
        spec: {
          provider: 'stub',
          name: id,
          capability: capabilities,
          thinking: { supportEfforts, defaultEffort, offEffort, alwaysThinking, adaptiveThinking },
        },
      } as Model;
    },
  } as unknown as IProviderCatalogService;
}

function bind(section: Record<string, unknown>, catalog: IProviderCatalogService, requested?: string): unknown {
  try {
    return resolveSubagentBinding(
      new StubConfigService({ [SECONDARY_MODEL_SECTION]: section }),
      catalog,
      OWN,
      requested,
    );
  } catch (error) {
    return error;
  }
}

function expectConfigInvalid(result: unknown, ...fragments: string[]): void {
  expect(isError2(result)).toBe(true);
  expect((result as Error2).code).toBe(ErrorCodes.CONFIG_INVALID);
  for (const fragment of fragments) expect((result as Error2).message).toContain(fragment);
}

function singleEntryPool(alias: string, effort: string): Record<string, unknown> {
  return { defaultModel: alias, models: { [alias]: { effort } } };
}

describe('resolveSubagentBinding pool validation at spawn', () => {
  it('fails only the spawn that binds an unresolvable pool alias, naming it', () => {
    const catalog = catalogOf({ 'provider/fast': {} });
    const section = {
      defaultModel: 'provider/fast',
      models: { 'provider/fast': 'fast and cheap', 'provider/typo': 'hard tasks' },
    };

    expect(bind(section, catalog)).toMatchObject({ model: 'provider/fast', modelSource: 'secondary_pool' });
    const error = bind(section, catalog, 'provider/typo');
    expectConfigInvalid(error, '"provider/typo" is not configured', 'comes from [secondary_model.models]');
    expect(isError2((error as Error2).cause)).toBe(true);
  });

  it.each([
    ['a pool-less default_model', { defaultModel: 'provider/typo' }],
    ['the legacy model key', { model: 'provider/typo' }],
  ])('fails every spawn when %s does not resolve', (_label, section) => {
    expectConfigInvalid(bind(section, catalogOf({})), '"provider/typo" is not configured');
  });

  it('fails spawns that omit the model when the pool default is missing or outside the pool', () => {
    const catalog = catalogOf({ 'provider/fast': {}, 'provider/smart': {} });
    const models = { 'provider/fast': 'fast and cheap', 'provider/smart': 'hard tasks' };

    expectConfigInvalid(
      bind({ models }, catalog),
      '[secondary_model].default_model is required when [secondary_model.models] is configured',
    );
    expectConfigInvalid(
      bind({ defaultModel: 'provider/typo', models }, catalog),
      'Invalid model "provider/typo". Available models: provider/fast, provider/smart.',
    );
    expect(bind({ models }, catalog, 'provider/smart')).toMatchObject({ model: 'provider/smart' });
  });

  it('validates only the bound entry effort against its own model', () => {
    const catalog = catalogOf({
      'provider/fast': { capabilities: { thinking: true }, supportEfforts: ['low', 'high', 'max'] },
      'provider/smart': { capabilities: { thinking: true }, alwaysThinking: true, supportEfforts: ['high', 'xhigh'] },
    });
    const section = {
      defaultModel: 'provider/smart',
      models: {
        'provider/fast': { description: 'fast and cheap', effort: 'xhigh' },
        'provider/smart': { description: 'hard tasks', effort: 'xhigh' },
      },
    };

    expect(bind(section, catalog)).toEqual({
      model: 'provider/smart',
      thinking: 'xhigh',
      modelSource: 'secondary_pool',
    });
    expectConfigInvalid(
      bind(section, catalog, 'provider/fast'),
      '[secondary_model.models]."provider/fast".effort "xhigh"',
      'low, high, max',
    );
  });

  it.each([
    ['a model that declares no effort list', { capabilities: { thinking: true } }, 'xhigh'],
    ['an adaptive-thinking model without the thinking capability', { capabilities: { thinking: false }, adaptiveThinking: true }, 'high'],
    ['off on a non-thinking model', { capabilities: { thinking: false } }, 'off'],
  ])('accepts an entry effort for %s', (_label, meta, effort) => {
    expect(bind(singleEntryPool('provider/x', effort), catalogOf({ 'provider/x': meta }))).toMatchObject({
      model: 'provider/x',
      thinking: effort,
      modelSource: 'secondary_pool',
    });
  });

  it.each([
    ['a concrete effort on a non-thinking model', { capabilities: { thinking: false } }, 'xhigh', 'model "provider/x" does not support thinking'],
    [
      'off on a model that always thinks',
      { capabilities: { thinking: true }, alwaysThinking: true, supportEfforts: ['low', 'high', 'max'] },
      'off',
      '[secondary_model.models]."provider/x".effort "off"',
    ],
  ])('rejects %s', (_label, meta, effort, fragment) => {
    expectConfigInvalid(bind(singleEntryPool('provider/x', effort), catalogOf({ 'provider/x': meta })), fragment);
  });

  it('requires off_effort for entry effort off only when the wire protocol encodes reasoning effort', () => {
    const reasoner = { capabilities: { thinking: true }, supportEfforts: ['low', 'high'] };
    const catalog = catalogOf({
      'openai/reasoner': { ...reasoner, protocol: 'openai', providerType: 'openai' },
      'openai/with-off': { ...reasoner, protocol: 'openai', providerType: 'openai', offEffort: 'none' },
      'responses/reasoner': { ...reasoner, protocol: 'openai_responses' },
      'anthropic/reasoner': { ...reasoner, protocol: 'anthropic' },
      'kimi/reasoner': { ...reasoner, protocol: 'openai', providerType: 'kimi' },
    });

    for (const allowed of ['openai/with-off', 'anthropic/reasoner', 'kimi/reasoner']) {
      expect(bind(singleEntryPool(allowed, 'off'), catalog)).toMatchObject({ model: allowed, thinking: 'off' });
    }
    for (const rejected of ['openai/reasoner', 'responses/reasoner']) {
      expectConfigInvalid(
        bind(singleEntryPool(rejected, 'off'), catalog),
        `[secondary_model.models]."${rejected}".effort "off"`,
        'off_effort',
      );
    }
  });
});
