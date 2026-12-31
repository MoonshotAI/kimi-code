import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { KIMI_CODE_PROVIDER_NAME } from '@moonshot-ai/kimi-code-account';
import { useFileWatching } from '@moonshot-ai/testkit/vitest/preset';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { Emitter } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { PERMISSION_SECTION } from '#/features/permission/agent/permissionRules/configSection';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigRegistry, IConfigService } from '#/app/config/config';
import { ConfigRegistry } from '#/app/config/configService';
import {
  IKimiCodeClientConfigService,
  type KimiCodeClientConfig,
  type KimiCodeClientConfigOptions,
} from '#/features/systemPrompt/clientConfig/kimiCodeClientConfig';
import { EMPTY_MANAGED_POLICY, IManagedPolicyService } from '#/features/managedPolicy/managedPolicy';
import { Error2, ErrorCodes } from '#/errors';
import type { ProviderCatalogChanged } from '#human/provider-catalog/catalog';
import type { Model } from '#/features/providerCatalog/catalog/model/catalog';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import { CloudSecondaryModelService } from '#/features/subagent/session/cloudSecondaryModel';
import {
  resolveSubagentBinding,
  resolveSubagentModelPool,
  SECONDARY_MODEL_SECTION,
} from '#/features/subagent/session/configSection';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { TomlAtomicDocumentStore } from '#/persistence/backends/node-fs/atomicDocumentStore';
import { IAtomicTomlDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';

import { stubLog } from '../../../_base/log/stubs';
import { stubBootstrap } from '../../../app/bootstrap/stubs';
import { registerTestConfigService } from '../../../app/config/stubs';
import { stubManagedPolicyService } from '../../managedPolicy/stubs';

const MANAGED_URL = 'https://api.kimi.com/coding/v1';

interface ModelFixture {
  readonly name: string;
  readonly managed?: boolean;
  readonly supportEfforts?: readonly string[];
  readonly defaultEffort?: string;
  readonly alwaysThinking?: boolean;
}

function createCatalog(
  initial: Record<string, ModelFixture>,
  disposables: DisposableStore,
): {
  catalog: IProviderCatalogService;
  setFixtures: (next: Record<string, ModelFixture>) => void;
} {
  let fixtures = { ...initial };
  const changed = disposables.add(new Emitter<ProviderCatalogChanged>());
  const toModel = (fixture: ModelFixture): Model =>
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
  const catalog = {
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
      return toModel(fixture);
    },
    onChanged: (listener: (event: ProviderCatalogChanged) => void) => changed.event(listener),
  } as unknown as IProviderCatalogService;
  return {
    catalog,
    setFixtures: (next) => {
      fixtures = { ...next };
      changed.fire({} as ProviderCatalogChanged);
    },
  };
}

const DEFAULT_FIXTURES: Record<string, ModelFixture> = {
  'kimi-code/k3': { name: 'k3', supportEfforts: ['low', 'high', 'max'], defaultEffort: 'high' },
  'kimi-code/fast': { name: 'kimi-for-coding-highspeed', supportEfforts: ['low', 'high'] },
  'byok/fast': { name: 'byok-fast', managed: false },
};

describe('CloudSecondaryModelService (effective secondary_model overlay)', () => {
  let homeDir: string;
  let disposables: DisposableStore;

  beforeEach(() => {
    homeDir = mkdtempSync(join(tmpdir(), 'kimi-cloud-secondary-'));
    disposables = new DisposableStore();
  });

  afterEach(() => {
    disposables.dispose();
    rmSync(homeDir, { recursive: true, force: true });
  });

  async function setup(options?: {
    readonly toml?: string;
    readonly cloudValue?: unknown;
    readonly identityKey?: string;
    readonly deferStartup?: boolean;
    readonly managedPolicy?: Partial<IManagedPolicyService>;
  }) {
    let cloudValue = options?.cloudValue;
    let identityKey = options?.identityKey ?? 'id-account-a';
    let releaseStartup!: () => void;
    const startupGate =
      options?.deferStartup === true
        ? new Promise<void>((resolve) => {
            releaseStartup = resolve;
          })
        : Promise.resolve();
    const cloudChanged = disposables.add(new Emitter<void>());
    let minRefreshIntervalMs: number | undefined;

    const ix = disposables.add(new TestInstantiationService());
    const storage = new InMemoryStorageService();
    await storage.write('', 'config.toml', new TextEncoder().encode(options?.toml ?? ''));
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap(homeDir, {}));
    ix.stub(IFileSystemStorageService, storage);
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.stub(IManagedPolicyService, {
      ...stubManagedPolicyService(),
      managedConfig: {},
      policy: EMPTY_MANAGED_POLICY,
      ...options?.managedPolicy,
    });
    registerTestConfigService(ix);
    const config = ix.get(IConfigService);
    await config.ready;

    const { catalog, setFixtures } = createCatalog(DEFAULT_FIXTURES, disposables);
    ix.stub(IProviderCatalogService, catalog);

    let parseSchema: ((value: unknown) => unknown) | undefined;
    const clientConfigs: IKimiCodeClientConfigService = {
      _serviceBrand: undefined,
      fetch: async () => { throw new Error('Cloud model defaults require a tracked identity'); },
      track: <T,>(opts: KimiCodeClientConfigOptions<T>): KimiCodeClientConfig<T> => {
        minRefreshIntervalMs = opts.minRefreshIntervalMs;
        parseSchema = (raw) => opts.schema.parse(raw);
        return {
          ready: startupGate,
          onDidChange: cloudChanged.event,
          get: async () => {
            await startupGate;
            return cloudValue === undefined ? undefined : opts.schema.parse(cloudValue);
          },
          peek: () =>
            cloudValue === undefined
              ? undefined
              : { identityKey, config: opts.schema.parse(cloudValue) },
          refreshInBackground: () => {},
          dispose: () => {},
        };
      },
    };
    ix.stub(IKimiCodeClientConfigService, clientConfigs);

    const service = disposables.add(ix.createInstance(CloudSecondaryModelService));

    const setCloud = (nextValue: unknown, nextIdentityKey = identityKey): void => {
      cloudValue = nextValue;
      identityKey = nextIdentityKey;
      if (parseSchema !== undefined && nextValue !== undefined) {
        parseSchema(nextValue);
      }
      cloudChanged.fire();
    };
    const completeStartup = (nextValue: unknown): void => {
      cloudValue = nextValue;
      releaseStartup();
      cloudChanged.fire();
    };
    const readDiskToml = async (): Promise<string> => {
      const bytes = await storage.read('', 'config.toml');
      return bytes === undefined ? '' : new TextDecoder().decode(bytes);
    };

    return {
      config,
      catalog,
      service,
      storage,
      setCloud,
      completeStartup,
      setFixtures,
      readDiskToml,
      minRefreshIntervalMs,
    };
  }

  it('edits the visible pool and keeps the remaining candidates and rule locally', async () => {
    const { config, setCloud } = await setup({
      cloudValue: {
        version: 1,
        models: { k3: 'deep', 'kimi-for-coding-highspeed': 'quick' },
        rule: 'choose by task',
      },
    });
    await config.set(SECONDARY_MODEL_SECTION, { models: { 'kimi-code/k3': null } });
    const remaining = { models: { 'kimi-code/fast': 'quick' }, rule: 'choose by task' };
    expect(config.inspect(SECONDARY_MODEL_SECTION).userValue).toEqual(remaining);
    setCloud({ version: 2, models: { k3: 'updated' } });
    expect(config.get(SECONDARY_MODEL_SECTION)).toEqual(remaining);
  });

  it('rebases a pending cloud edit on a newer local pool saved by another process', async () => {
    const { config, storage } = await setup({
      cloudValue: { version: 1, models: { k3: 'cloud' }, rule: 'cloud rule' },
    });
    const otherPool = '[secondary_model.models]\n"kimi-code/fast" = "other process"\n';
    await storage.write('', 'config.toml', new TextEncoder().encode(otherPool));
    await config.set(SECONDARY_MODEL_SECTION, { models: { 'kimi-code/k3': 'edited' } });
    expect(config.inspect(SECONDARY_MODEL_SECTION).userValue).toEqual({
      models: { 'kimi-code/fast': 'other process', 'kimi-code/k3': 'edited' },
    });
  });

  it('does not dismiss a cloud version when a reset fails to persist', async () => {
    const { config, storage, setCloud } = await setup({
      cloudValue: { version: 1, models: { k3: 'deep' } },
    });
    await storage.write('', 'config.toml', new TextEncoder().encode('['));
    await expect(config.set(SECONDARY_MODEL_SECTION, null)).rejects.toThrow();
    setCloud({ version: 1, models: { k3: 'updated' } });
    expect(config.get(SECONDARY_MODEL_SECTION)).toEqual({ models: { 'kimi-code/k3': 'updated' } });
  });

  it('rejects a malformed edit without treating it as a reset', async () => {
    const { config, readDiskToml } = await setup({
      cloudValue: { version: 1, models: { k3: 'deep' } },
    });
    await expect(config.set(SECONDARY_MODEL_SECTION, { models: false })).rejects.toThrow();
    expect(config.get(SECONDARY_MODEL_SECTION)).toEqual({ models: { 'kimi-code/k3': 'deep' } });
    expect(await readDiskToml()).toBe('');
  });

  it('preserves a local rule when clearing the last candidate even if it matches the cloud rule', async () => {
    const { config } = await setup({
      toml: '[secondary_model]\nrule = "prefer fast"\n[secondary_model.models]\n"kimi-code/k3" = "local"\n',
      cloudValue: { version: 1, models: { k3: 'deep' }, rule: 'prefer fast' },
    });
    await config.set(SECONDARY_MODEL_SECTION, { followMain: true, models: null });
    expect(config.inspect(SECONDARY_MODEL_SECTION).userValue).toEqual({
      followMain: true,
      rule: 'prefer fast',
    });
  });

  it('honors a reset after startup failed when a subsequent refresh succeeds', async () => {
    const { config, service, setCloud } = await setup();
    await service.ready;
    await config.set(SECONDARY_MODEL_SECTION, null);
    setCloud({ version: 1, models: { k3: 'deep' } });
    expect(config.get(SECONDARY_MODEL_SECTION)).toBeUndefined();
    setCloud({ version: 2, models: { k3: 'updated' } });
    expect(config.get(SECONDARY_MODEL_SECTION)).toEqual({ models: { 'kimi-code/k3': 'updated' } });
  });

  it('only updates secondaryModel and preserves the last valid permission rules on cloud changes', async () => {
    const { config, storage, setCloud } = await setup({
      toml: '[[permission.rules]]\ndecision="deny"\npattern="Bash(rm *)"\n',
      cloudValue: { version: 1, models: { k3: 'deep' } },
    });
    const rules = config.get<{ rules: unknown[] }>(PERMISSION_SECTION).rules;
    expect(rules).toHaveLength(1);
    await storage.write('', 'config.toml', new TextEncoder().encode('[permission]\nrules="bad"\n'));
    await config.reload();
    expect(config.get(PERMISSION_SECTION)).toMatchObject({ rules });
    const domains: string[] = [];
    disposables.add(config.onDidChangeConfiguration(({ domain }) => domains.push(domain)));
    setCloud({ version: 2, models: { k3: 'updated' } });
    expect(config.get(PERMISSION_SECTION)).toMatchObject({ rules });
    expect(domains).toEqual([SECONDARY_MODEL_SECTION]);
  });

  it('exposes the resolved cloud pool through config.get and config.getAll without writing config.toml', async () => {
    const { config, catalog, readDiskToml } = await setup({
      cloudValue: {
        version: 1,
        models: {
          'kimi-for-coding-highspeed': { description: 'fast', effort: 'max' },
          k3: { description: 'deep', effort: 'max' },
          'byok-fast': 'third party',
          'does-not-exist': 'missing',
        },
        follow_main: true,
        rule: 'prefer fast',
      },
    });

    const expected = {
      models: {
        'kimi-code/k3': { description: 'deep', effort: 'max' },
        'kimi-code/fast': 'fast',
      },
      followMain: true,
      rule: 'prefer fast',
    };
    expect(config.get(SECONDARY_MODEL_SECTION)).toEqual(expected);
    expect(config.getAll()[SECONDARY_MODEL_SECTION]).toEqual(expected);
    expect(config.inspect(SECONDARY_MODEL_SECTION).userValue).toBeUndefined();
    expect(await readDiskToml()).toBe('');
    expect(resolveSubagentModelPool(config, catalog)).toEqual({
      models: {
        'kimi-code/k3': { description: 'deep', effort: 'max' },
        'kimi-code/fast': { description: 'fast' },
      },
      followMain: true,
      rule: 'prefer fast',
    });
  });

  it('skips models blocked by managed policy and falls back to inheriting when none remain', async () => {
    const denied = await setup({
      cloudValue: { version: 1, models: { k3: 'deep', 'kimi-for-coding-highspeed': 'fast' } },
      managedPolicy: {
        policy: { ...EMPTY_MANAGED_POLICY, models: { deniedModels: ['k3'] } },
      },
    });
    expect(denied.config.get(SECONDARY_MODEL_SECTION)).toEqual({
      models: { 'kimi-code/fast': 'fast' },
    });

    const pinned = await setup({
      cloudValue: { version: 1, models: { k3: 'deep' } },
      managedPolicy: { managedConfig: { defaultModel: 'other' } },
    });
    expect(pinned.config.get(SECONDARY_MODEL_SECTION)).toBeUndefined();
  });

  it('yields to a local [secondary_model] pool and binds from cloud only when local pool is absent', async () => {
    const own = { modelAlias: 'kimi-code/k3', thinkingLevel: 'high' };
    const withLocal = await setup({
      toml: '[secondary_model.models]\n"kimi-code/fast" = "local"\n',
      cloudValue: { version: 1, models: { k3: 'cloud' } },
    });
    expect(
      resolveSubagentBinding(withLocal.config, withLocal.catalog, own),
    ).toMatchObject({ model: 'kimi-code/fast', modelSource: 'secondary_pool' });

    const cloudOnly = await setup({
      cloudValue: { version: 1, models: { k3: 'cloud' } },
    });
    expect(
      resolveSubagentBinding(cloudOnly.config, cloudOnly.catalog, own),
    ).toMatchObject({ model: 'kimi-code/k3', modelSource: 'secondary_pool' });
  });

  it('dismisses the active version when reset to null, isolates dismissals per identity, and re-engages on newer versions', async () => {
    const { config, setCloud } = await setup({
      cloudValue: { version: 2, models: { k3: 'deep' } },
      identityKey: 'account-a',
    });
    expect(config.get(SECONDARY_MODEL_SECTION)).toEqual({
      models: { 'kimi-code/k3': 'deep' },
    });

    await config.set(SECONDARY_MODEL_SECTION, null);
    expect(config.get(SECONDARY_MODEL_SECTION)).toBeUndefined();

    setCloud({ version: 2, models: { k3: 'deep' } }, 'account-b');
    expect(config.get(SECONDARY_MODEL_SECTION)).toEqual({
      models: { 'kimi-code/k3': 'deep' },
    });

    setCloud({ version: 2, models: { k3: 'deep' } }, 'account-a');
    expect(config.get(SECONDARY_MODEL_SECTION)).toBeUndefined();

    setCloud({ version: 3, models: { k3: 'deep' } }, 'account-a');
    expect(config.get(SECONDARY_MODEL_SECTION)).toEqual({
      models: { 'kimi-code/k3': 'deep' },
    });
  });

  it('preserves an explicit reset that runs before the startup cloud fetch arrives', async () => {
    const { config, completeStartup } = await setup({
      deferStartup: true,
    });
    expect(config.get(SECONDARY_MODEL_SECTION)).toBeUndefined();

    await config.set(SECONDARY_MODEL_SECTION, null);
    completeStartup({ version: 1, models: { k3: 'deep' } });

    expect(config.get(SECONDARY_MODEL_SECTION)).toBeUndefined();
  });

  describe('shared dismissal file', () => {
    useFileWatching();

    it('clears the dismissal once a local pool is saved and picks up external state-file updates', async () => {
      const { config, storage } = await setup({
        cloudValue: { version: 2, models: { k3: 'deep' } },
        identityKey: 'account-a',
      });
      await config.set(SECONDARY_MODEL_SECTION, null);
      expect(config.get(SECONDARY_MODEL_SECTION)).toBeUndefined();

      await config.set(SECONDARY_MODEL_SECTION, { models: { 'kimi-code/fast': 'local' } });
      expect(config.get(SECONDARY_MODEL_SECTION)).toEqual({
        models: { 'kimi-code/fast': 'local' },
      });

      await storage.write('', 'config.toml', new TextEncoder().encode(''));
      await config.reload();
      expect(config.get(SECONDARY_MODEL_SECTION)).toEqual({
        models: { 'kimi-code/k3': 'deep' },
      });

      writeFileSync(
        join(homeDir, 'secondary-model-cloud.json'),
        JSON.stringify({ dismissed_versions: { 'account-a': 2 } }),
      );
      await expect
        .poll(() => config.get(SECONDARY_MODEL_SECTION), { timeout: 3000 })
        .toBeUndefined();
    });
  });

  it('retains the higher dismissed version when a stale snapshot resets an older version', async () => {
    const { config, setCloud } = await setup({
      cloudValue: { version: 2, models: { k3: 'deep' } },
      identityKey: 'account-a',
    });
    await config.set(SECONDARY_MODEL_SECTION, null);
    expect(config.get(SECONDARY_MODEL_SECTION)).toBeUndefined();

    setCloud({ version: 1, models: { k3: 'deep' } }, 'account-a');
    await config.set(SECONDARY_MODEL_SECTION, null);

    setCloud({ version: 2, models: { k3: 'deep' } }, 'account-a');
    expect(config.get(SECONDARY_MODEL_SECTION)).toBeUndefined();

    setCloud({ version: 3, models: { k3: 'deep' } }, 'account-a');
    expect(config.get(SECONDARY_MODEL_SECTION)).toEqual({
      models: { 'kimi-code/k3': 'deep' },
    });
  });

  it('saves a new rule when the user clears the last cloud candidate', async () => {
    const { config } = await setup({
      cloudValue: { version: 1, models: { k3: 'deep' }, rule: 'prefer fast' },
    });
    const edited = { followMain: true, rule: 'prefer deep' };
    await config.set(SECONDARY_MODEL_SECTION, { ...edited, models: null });
    await config.reload();
    expect(config.inspect(SECONDARY_MODEL_SECTION).userValue).toEqual(edited);
  });

  it('strips a cloud-supplied rule when the desktop client clears all candidate models back to follow-main', async () => {
    const { config, readDiskToml } = await setup({
      cloudValue: {
        version: 1,
        models: { k3: 'deep' },
        follow_main: true,
        rule: 'prefer fast',
      },
      identityKey: 'account-a',
    });
    expect(config.get(SECONDARY_MODEL_SECTION)).toEqual({
      models: { 'kimi-code/k3': 'deep' },
      followMain: true,
      rule: 'prefer fast',
    });

    await config.set(SECONDARY_MODEL_SECTION, {
      followMain: true,
      rule: 'prefer fast',
      models: { 'kimi-code/k3': null },
    });
    expect(config.get(SECONDARY_MODEL_SECTION)).toBeUndefined();
    expect(config.inspect(SECONDARY_MODEL_SECTION).userValue).toBeUndefined();
    expect(await readDiskToml()).toBe('');
  });

  it('respects an explicit local [secondary_model] follow_main = true in config.toml and does not leak pendingDismiss across logins', async () => {
    const explicitFollow = await setup({
      toml: '[secondary_model]\nfollow_main = true\n',
      cloudValue: { version: 1, models: { k3: 'cloud' } },
    });
    expect(explicitFollow.config.get(SECONDARY_MODEL_SECTION)).toEqual({
      followMain: true,
    });

    const signedOut = await setup({
      cloudValue: undefined,
      identityKey: 'account-a',
    });
    await signedOut.service.ready;
    await signedOut.config.set(SECONDARY_MODEL_SECTION, null);
    signedOut.setCloud(undefined);
    signedOut.setCloud({ version: 1, models: { k3: 'deep' } }, 'account-b');
    expect(signedOut.config.get(SECONDARY_MODEL_SECTION)).toEqual({
      models: { 'kimi-code/k3': 'deep' },
    });
  });

  it('limits background refresh attempts to once every five minutes', async () => {
    const { minRefreshIntervalMs } = await setup();
    expect(minRefreshIntervalMs).toBe(5 * 60_000);
  });
});
