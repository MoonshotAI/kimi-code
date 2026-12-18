import { describe, expect, it } from 'vitest';

import type { IAgentScopeHandle } from '#/_base/di/scope';
import { LifecycleScope } from '#/app/scopes';
import { ITelemetryService, noopTelemetryService } from '#/app/telemetry/telemetry';
import { Error2, ErrorCodes } from '#/errors';
import type { Model } from '#/features/providerCatalog/catalog/model/catalog';
import type { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import { resolveSubagentBinding, SECONDARY_MODEL_SECTION } from '#/features/subagent/session/configSection';
import {
  secondaryModelConfigSavedProperties,
  trackSubagentSpawnFailed,
} from '#/features/subagent/session/secondaryModelTelemetry';

import { StubConfigService } from '../../../stubs';

const OWN = { modelAlias: 'provider/main', thinkingLevel: 'medium' };

function catalogOf(
  models: Record<string, { provider?: string }>,
  providerIds: readonly string[] = [],
): IProviderCatalogService {
  const providerOf = (id: string) => models[id]?.provider ?? 'stub';
  return {
    _serviceBrand: undefined,
    aliases: () => Object.keys(models),
    providerIds: () => [...providerIds],
    lookup: (id: string) =>
      models[id] === undefined ? undefined : ({ id, spec: { provider: providerOf(id), name: id } }),
    get: (id: string) => {
      if (models[id] === undefined) {
        throw new Error2(ErrorCodes.CONFIG_INVALID, `Model "${id}" is not configured in config.toml.`, {
          details: { model: id },
        });
      }
      return { id, spec: { provider: providerOf(id), name: id } } as Model;
    },
  } as unknown as IProviderCatalogService;
}

function configWithSecondary(section: Record<string, unknown> | undefined): StubConfigService {
  return new StubConfigService(section === undefined ? {} : { [SECONDARY_MODEL_SECTION]: section });
}

describe('secondaryModelConfigSavedProperties', () => {
  const catalog = catalogOf({
    'provider/main': { provider: 'acme' },
    'provider/fast': { provider: 'acme' },
    'provider/smart': { provider: 'acme' },
    'other/cheap': { provider: 'other' },
  });

  it('reports follow mode for an unset or cleared section', () => {
    expect(secondaryModelConfigSavedProperties(configWithSecondary(undefined), catalog, 'ok')).toEqual({
      follow_main: true,
      models: '',
      providers: '',
      candidate_count: 0,
      described_model_count: 0,
      has_rule: false,
      mode: 'follow',
      outcome: 'ok',
    });
  });

  it('reports single mode for one explicit candidate without follow_main', () => {
    const props = secondaryModelConfigSavedProperties(
      configWithSecondary({ models: { 'provider/fast': { description: 'fast tasks', effort: 'low' } } }),
      catalog,
      'ok',
    );
    expect(props).toEqual({
      follow_main: false,
      models: 'provider/fast',
      providers: '',
      candidate_count: 1,
      described_model_count: 1,
      has_rule: false,
      mode: 'single',
      outcome: 'ok',
    });
    expect(JSON.stringify(props)).not.toContain('fast tasks');
  });

  it('expands providers and follow_main without leaking description or rule text', () => {
    const props = secondaryModelConfigSavedProperties(
      configWithSecondary({
        followMain: true,
        providers: ['acme'],
        models: {
          'provider/fast': { description: 'secret fast note', effort: 'high' },
          'other/cheap': '   ',
        },
        rule: 'secret routing policy',
      }),
      catalog,
      'ok',
    );
    expect(props).toEqual({
      follow_main: true,
      models: 'other/cheap,provider/fast',
      providers: 'acme',
      candidate_count: 5,
      described_model_count: 1,
      has_rule: true,
      mode: 'multi',
      outcome: 'ok',
    });
    expect(JSON.stringify(props)).not.toContain('secret');
  });

  it('reports empty mode when providers expand to zero candidates without follow_main', () => {
    expect(
      secondaryModelConfigSavedProperties(
        configWithSecondary({ providers: ['missing'] }),
        catalog,
        'ok',
      ),
    ).toMatchObject({ follow_main: false, candidate_count: 0, mode: 'empty', outcome: 'ok' });
  });

  it('records a bounded error code when saving fails', () => {
    const error = new Error2(ErrorCodes.CONFIG_INVALID, 'invalid secondary_model with secret text');
    const props = secondaryModelConfigSavedProperties(
      configWithSecondary({ models: { 'provider/fast': '' } }),
      catalog,
      'error',
      error,
    );
    expect(props).toMatchObject({ mode: 'single', outcome: 'error', error_code: 'config.invalid' });
    expect(JSON.stringify(props)).not.toContain('secret');
  });
});

describe('trackSubagentSpawnFailed', () => {
  function bindingError(section: Record<string, unknown> | undefined, requested?: string): unknown {
    const catalog = catalogOf({ 'provider/main': {}, 'provider/fast': {}, 'provider/smart': {} });
    try {
      resolveSubagentBinding(configWithSecondary(section), catalog, OWN, requested);
    } catch (error) {
      return { error, catalog };
    }
    throw new Error('expected resolveSubagentBinding to throw');
  }

  it.each<
    [string, Record<string, unknown> | undefined, string | undefined, string, string]
  >([
    [
      'requires model with multiple candidates',
      { models: { 'provider/fast': '', 'provider/smart': '' } },
      undefined,
      'model_required',
      'validation.failed',
    ],
    [
      'rejects a model outside the pool',
      { models: { 'provider/fast': '' } },
      'provider/main',
      'out_of_pool',
      'config.invalid',
    ],
    [
      'rejects a model when no pool is configured',
      undefined,
      'provider/fast',
      'out_of_pool',
      'config.invalid',
    ],
    [
      'reports an unresolvable pool alias as invalid',
      { models: { 'provider/typo': '' } },
      undefined,
      'model_invalid',
      'config.invalid',
    ],
    [
      'reports providers expanding to zero candidates as empty pool',
      { providers: ['missing'] },
      undefined,
      'empty_pool',
      'config.invalid',
    ],
  ])('classifies %s', (_label, section, requested, reason, errorCode) => {
    const { error, catalog } = bindingError(section, requested) as {
      error: unknown;
      catalog: IProviderCatalogService;
    };
    const records: Array<{ event: string; properties: unknown }> = [];
    const requester = {
      id: 'main',
      kind: LifecycleScope.Agent,
      accessor: {
        get: ((id: unknown) =>
          id === ITelemetryService
            ? {
                ...noopTelemetryService,
                track2: (event: string, properties: unknown) => records.push({ event, properties }),
              }
            : undefined) as IAgentScopeHandle['accessor']['get'],
      },
      dispose: () => {},
    } satisfies IAgentScopeHandle;

    trackSubagentSpawnFailed(
      requester,
      configWithSecondary(section),
      catalog,
      { profileName: 'coder', callerModel: OWN.modelAlias, requestedModel: requested },
      error,
    );

    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      event: 'subagent_spawn_failed',
      properties: {
        subagent_name: 'coder',
        parent_agent_id: 'main',
        caller_model: 'provider/main',
        requested_model: requested,
        reason,
        error_code: errorCode,
      },
    });
  });
});
