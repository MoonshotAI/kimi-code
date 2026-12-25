import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { KIMI_CODE_PROVIDER_NAME } from '@moonshot-ai/kimi-code-account';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { IBootstrapService } from '#/app/bootstrap/bootstrap';
import {
  IKimiCodeClientConfigService,
  type KimiCodeClientConfig,
  type KimiCodeClientConfigOptions,
} from '#/app/kimiCodeClientConfig/kimiCodeClientConfig';
import { EMPTY_MANAGED_POLICY, type IManagedPolicyService } from '#/app/managedPolicy/managedPolicy';
import { ErrorCodes, Error2 } from '#/errors';
import type { Model } from '#/features/providerCatalog/catalog/model/catalog';
import type { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import { CloudSecondaryModelService } from '#/features/subagent/session/cloudSecondaryModel';
import {
  resolveSubagentBinding,
  SECONDARY_MODEL_SECTION,
} from '#/features/subagent/session/configSection';

import { StubConfigService } from '../../../stubs';

const MANAGED_URL = 'https://api.kimi.com/coding/v1';

interface ModelFixture {
  readonly name: string;
  readonly managed?: boolean;
  readonly supportEfforts?: readonly string[];
  readonly defaultEffort?: string;
  readonly alwaysThinking?: boolean;
}

function catalogOf(fixtures: Record<string, ModelFixture>): IProviderCatalogService {
  const toModel = (alias: string, fixture: ModelFixture): Model =>
    ({
      id: fixture.name,
      providerName: fixture.managed === false ? 'byok' : KIMI_CODE_PROVIDER_NAME,
      providerType: fixture.managed === false ? 'openai' : 'kimi',
      protocol: 'anthropic',
      endpoint: { baseUrl: fixture.managed === false ? 'https://example.test/v1' : MANAGED_URL },
      spec: {
        provider: fixture.managed === false ? 'byok' : KIMI_CODE_PROVIDER_NAME,
        name: fixture.name,
        capability: { thinking: true },
        thinking: {
          supportEfforts: fixture.supportEfforts,
          defaultEffort: fixture.defaultEffort,
          alwaysThinking: fixture.alwaysThinking,
        },
      },
    }) as unknown as Model;
  return {
    _serviceBrand: undefined,
    aliases: () => Object.keys(fixtures),
    providerIds: () => [KIMI_CODE_PROVIDER_NAME, 'byok'],
    findByName: (name: string) =>
      Object.entries(fixtures)
        .filter(([, fixture]) => fixture.name === name)
        .map(([alias]) => alias),
    lookup: (alias: string) => {
      const fixture = fixtures[alias];
      return fixture === undefined
        ? undefined
        : { id: alias, spec: { provider: KIMI_CODE_PROVIDER_NAME, name: fixture.name } };
    },
    get: (alias: string) => {
      const fixture = fixtures[alias];
      if (fixture === undefined) {
        throw new Error2(ErrorCodes.CONFIG_INVALID, `Model "${alias}" is not configured.`, {
          details: { model: alias },
        });
      }
      return toModel(alias, fixture);
    },
  } as unknown as IProviderCatalogService;
}

const CATALOG = catalogOf({
  'kimi-code/k3': { name: 'k3', supportEfforts: ['low', 'high', 'max'], defaultEffort: 'high' },
  'kimi-code/fast': { name: 'kimi-for-coding-highspeed', supportEfforts: ['low', 'high'] },
  'byok/fast': { name: 'byok-fast', managed: false },
});

describe('CloudSecondaryModelService', () => {
  let homeDir: string;
  let cloudValue: unknown;

  beforeEach(() => {
    homeDir = mkdtempSync(join(tmpdir(), 'kimi-cloud-secondary-'));
    cloudValue = undefined;
  });

  afterEach(() => {
    rmSync(homeDir, { recursive: true, force: true });
  });

  function createService(options?: {
    readonly config?: StubConfigService;
    readonly managedPolicy?: Partial<IManagedPolicyService>;
  }): { service: CloudSecondaryModelService; config: StubConfigService } {
    const config = options?.config ?? new StubConfigService();
    const clientConfigs: IKimiCodeClientConfigService = {
      _serviceBrand: undefined,
      track: <T,>(opts: KimiCodeClientConfigOptions<T>): KimiCodeClientConfig<T> => ({
        get: async () => opts.schema.parse(cloudValue),
        peek: () => (cloudValue === undefined ? undefined : opts.schema.parse(cloudValue)),
        dispose: () => {},
      }),
    };
    const managedPolicy = {
      managedConfig: {},
      policy: EMPTY_MANAGED_POLICY,
      ...options?.managedPolicy,
    } as IManagedPolicyService;
    const service = new CloudSecondaryModelService(
      { homeDir } as IBootstrapService,
      config,
      clientConfigs,
      managedPolicy,
    );
    return { service, config };
  }

  it('resolves managed Kimi models by name in catalog order and drops unsupported efforts', () => {
    cloudValue = {
      version: 1,
      models: {
        'kimi-for-coding-highspeed': { description: 'fast', effort: 'max' },
        k3: { description: 'deep', effort: 'max' },
        'byok-fast': 'third party',
        'does-not-exist': 'missing',
      },
      follow_main: true,
      rule: 'prefer fast',
    };
    const { service } = createService();

    expect(service.resolvePool(CATALOG)).toEqual({
      version: 1,
      pool: {
        models: {
          'kimi-code/k3': { description: 'deep', effort: 'max' },
          'kimi-code/fast': { description: 'fast' },
        },
        followMain: true,
        rule: 'prefer fast',
      },
    });
  });

  it('skips models blocked by managed policy and fails open when none remain', () => {
    cloudValue = { version: 1, models: { k3: 'deep', 'kimi-for-coding-highspeed': 'fast' } };
    const { service } = createService({
      managedPolicy: {
        policy: { ...EMPTY_MANAGED_POLICY, models: { deniedModels: ['k3'] } },
      },
    });
    expect(Object.keys(service.resolvePool(CATALOG)?.pool.models ?? {})).toEqual([
      'kimi-code/fast',
    ]);

    const pinned = createService({ managedPolicy: { managedConfig: { defaultModel: 'other' } } });
    expect(pinned.service.resolvePool(CATALOG)).toBeUndefined();
  });

  it('returns undefined when no cloud config is loaded', () => {
    const { service } = createService();
    expect(service.resolvePool(CATALOG)).toBeUndefined();
  });

  it('suppresses the dismissed version after a reset and re-engages on a newer version', async () => {
    cloudValue = { version: 2, models: { k3: 'deep' } };
    const { service, config } = createService();
    expect(service.resolvePool(CATALOG)?.version).toBe(2);

    await config.set(SECONDARY_MODEL_SECTION, null);
    expect(service.resolvePool(CATALOG)).toBeUndefined();

    const reloaded = createService({ config });
    expect(reloaded.service.resolvePool(CATALOG)).toBeUndefined();

    cloudValue = { version: 3, models: { k3: 'deep' } };
    expect(reloaded.service.resolvePool(CATALOG)?.version).toBe(3);
  });

  it('clears the dismissal once a local pool is saved', async () => {
    cloudValue = { version: 2, models: { k3: 'deep' } };
    const { service, config } = createService();
    await config.set(SECONDARY_MODEL_SECTION, null);
    expect(service.resolvePool(CATALOG)).toBeUndefined();

    await config.set(SECONDARY_MODEL_SECTION, { models: { 'kimi-code/fast': '' } });
    expect(service.resolvePool(CATALOG)?.version).toBe(2);
  });

  it('prefers a local [secondary_model] pool and falls back to cloud only when absent', () => {
    cloudValue = { version: 1, models: { k3: 'cloud' } };
    const { service } = createService();
    const cloudPool = service.resolvePool(CATALOG)?.pool;
    const own = { modelAlias: 'kimi-code/k3', thinkingLevel: 'high' };

    const localConfig = new StubConfigService({
      [SECONDARY_MODEL_SECTION]: { models: { 'kimi-code/fast': 'local' } },
    });
    expect(resolveSubagentBinding(localConfig, CATALOG, own, undefined, cloudPool)).toMatchObject({
      model: 'kimi-code/fast',
      modelSource: 'secondary_pool',
    });

    expect(
      resolveSubagentBinding(new StubConfigService(), CATALOG, own, undefined, cloudPool),
    ).toMatchObject({ model: 'kimi-code/k3', modelSource: 'secondary_pool' });
    expect(
      resolveSubagentBinding(new StubConfigService(), CATALOG, own, undefined, undefined),
    ).toMatchObject({ model: 'kimi-code/k3', modelSource: 'inherited' });
  });
});
