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

function catalogOf(
  models: Record<string, Record<string, unknown>>,
  providerIds: readonly string[] = [],
): IProviderCatalogService {
  const providerOf = (id: string) => (models[id]?.['provider'] as string | undefined) ?? 'stub';
  return {
    _serviceBrand: undefined,
    aliases: () => Object.keys(models),
    providerIds: () => [...providerIds],
    lookup: (id: string) => (models[id] === undefined ? undefined : { id, spec: { provider: providerOf(id), name: id } }),
    get: (id: string) => {
      const meta = models[id];
      if (meta === undefined) {
        throw new Error2(ErrorCodes.CONFIG_INVALID, `Model "${id}" is not configured in config.toml.`, {
          details: { model: id },
        });
      }
      const { provider: _provider, capabilities, supportEfforts, defaultEffort, offEffort, alwaysThinking, adaptiveThinking, ...rest } =
        meta;
      return {
        ...rest,
        id,
        spec: {
          provider: providerOf(id),
          name: id,
          capability: capabilities,
          thinking: { supportEfforts, defaultEffort, offEffort, alwaysThinking, adaptiveThinking },
        },
      } as Model;
    },
  } as unknown as IProviderCatalogService;
}

function bind(section: Record<string, unknown> | undefined, catalog: IProviderCatalogService, requested?: string): unknown {
  try {
    return resolveSubagentBinding(
      new StubConfigService(section === undefined ? {} : { [SECONDARY_MODEL_SECTION]: section }),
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
  return { models: { [alias]: { effort } } };
}

describe('resolveSubagentBinding pool validation at spawn', () => {
  it('fails only the spawn that binds an unresolvable pool alias, naming it', () => {
    const catalog = catalogOf({ 'provider/fast': {} });
    const section = { models: { 'provider/fast': 'fast and cheap', 'provider/typo': 'hard tasks' } };

    expect(bind(section, catalog, 'provider/fast')).toMatchObject({
      model: 'provider/fast',
      modelSource: 'secondary_pool',
    });
    const error = bind(section, catalog, 'provider/typo');
    expectConfigInvalid(error, '"provider/typo" is not configured', 'comes from [secondary_model.models]');
    expect(isError2((error as Error2).cause)).toBe(true);
  });

  it('fails every spawn when the only pool alias does not resolve', () => {
    expectConfigInvalid(bind({ models: { 'provider/typo': '' } }, catalogOf({})), '"provider/typo" is not configured');
  });

  it('validates only the bound entry effort against its own model', () => {
    const catalog = catalogOf({
      'provider/fast': { capabilities: { thinking: true }, supportEfforts: ['low', 'high', 'max'] },
      'provider/smart': { capabilities: { thinking: true }, alwaysThinking: true, supportEfforts: ['high', 'xhigh'] },
    });
    const section = {
      models: {
        'provider/fast': { description: 'fast and cheap', effort: 'xhigh' },
        'provider/smart': { description: 'hard tasks', effort: 'xhigh' },
      },
    };

    expect(bind(section, catalog, 'provider/smart')).toEqual({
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

  it('names unknown providers only when they leave no candidate', () => {
    const catalog = catalogOf(
      { 'acme/fast': { provider: 'acme' }, solo: { provider: 'implicit-bucket' } },
      ['acme', 'empty'],
    );

    expectConfigInvalid(
      bind({ providers: ['typo'] }, catalog),
      '[secondary_model].providers "typo" is not a configured provider, and follow_main is not enabled',
    );
    expectConfigInvalid(
      bind({ providers: ['typo', 'gone'] }, catalog),
      '[secondary_model].providers "typo", "gone" are not configured providers',
    );
    expectConfigInvalid(
      bind({ providers: ['empty'] }, catalog),
      '[secondary_model].providers (empty) currently expand to no models in [models], and follow_main is not enabled',
    );
    expect(bind({ providers: ['acme', 'typo'] }, catalog)).toMatchObject({ model: 'acme/fast' });
    expect(bind({ providers: ['implicit-bucket'] }, catalog)).toMatchObject({ model: 'solo' });
    expect(bind({ providers: ['typo'], followMain: true }, catalog)).toMatchObject({ modelSource: 'inherited' });
  });

  it('rejects the reserved inherit alias as a pool entry, whether written explicitly or expanded from providers', () => {
    const catalog = catalogOf({ inherit: { provider: 'other' }, 'other/fast': { provider: 'other' } }, ['other']);

    expect(bind(undefined, catalog)).toMatchObject({ modelSource: 'inherited' });
    expect(bind({ models: { 'other/fast': '' } }, catalog)).toMatchObject({ model: 'other/fast' });
    for (const section of [{ models: { inherit: 'bad' } }, { providers: ['other'] }]) {
      expectConfigInvalid(bind(section, catalog), '"inherit"');
    }
  });
});
