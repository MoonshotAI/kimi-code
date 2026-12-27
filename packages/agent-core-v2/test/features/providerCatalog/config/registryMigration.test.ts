import { parse as parseToml } from 'smol-toml';
import { describe, expect, it } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigRegistry, IConfigService } from '#/app/config/config';
import { ConfigRegistry, ConfigService } from '#/app/config/configService';
import { IManagedPolicyService } from '#/app/managedPolicy/managedPolicy';
import {
  PROVIDER_REGISTRIES_SECTION,
  PROVIDERS_SECTION,
} from '#/features/providerCatalog/config/configSection';
import {
  migrateLegacyRegistrySources,
  planLegacyRegistryMigration,
} from '#/features/providerCatalog/config/registryMigration';
import { TomlAtomicDocumentStore } from '#/persistence/backends/node-fs/atomicDocumentStore';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { IAtomicTomlDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';

import { stubLog } from '../../../_base/log/stubs';
import { stubBootstrap } from '../../../app/bootstrap/stubs';
import { stubManagedPolicyService } from '../../../app/managedPolicy/stubs';

const URL_A = 'https://llm.corp.example.test/api.json';
const URL_B = 'https://other.example.test/api.json';

function legacy(url: string, sourceKey: string, own: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'openai',
    baseUrl: 'https://corp.example.test/v1',
    apiKey: sourceKey,
    source: { kind: 'apiJson', url, apiKey: sourceKey },
    ...own,
  };
}

describe('planLegacyRegistryMigration', () => {
  it('returns nothing when no provider carries a legacy source', () => {
    expect(planLegacyRegistryMigration({ acme: { type: 'openai', apiKey: 'sk' } }, {})).toBeUndefined();
  });

  it('groups providers by URL into one registry, drops source, and copies the registry key onto each provider', () => {
    const plan = planLegacyRegistryMigration(
      {
        a: legacy(URL_A, 'sk-a'),
        b: { ...legacy(URL_A, 'sk-a'), displayName: 'B', searchUrl: 'https://corp.example.test/search' },
        c: legacy(URL_B, 'sk-c'),
        manual: { type: 'openai', apiKey: 'sk-manual' },
      },
      {},
    );
    expect(plan?.registries).toEqual({
      'llm-corp-example-test': { url: URL_A, apiKey: 'sk-a' },
      'other-example-test': { url: URL_B, apiKey: 'sk-c' },
    });
    expect(plan?.providers).toEqual({
      a: {
        type: 'openai',
        baseUrl: 'https://corp.example.test/v1',
        registry: 'llm-corp-example-test',
        apiKey: 'sk-a',
      },
      b: {
        type: 'openai',
        baseUrl: 'https://corp.example.test/v1',
        displayName: 'B',
        searchUrl: 'https://corp.example.test/search',
        registry: 'llm-corp-example-test',
        apiKey: 'sk-a',
      },
      c: {
        type: 'openai',
        baseUrl: 'https://corp.example.test/v1',
        registry: 'other-example-test',
        apiKey: 'sk-c',
      },
    });
    expect(plan?.ambiguous).toEqual([]);
  });

  it('keeps a key the user rotated on a provider over the stale source key', () => {
    const plan = planLegacyRegistryMigration(
      { a: legacy(URL_A, 'sk-old', { apiKey: 'sk-new' }), b: legacy(URL_A, 'sk-old') },
      {},
    );
    expect(plan?.registries).toEqual({ 'llm-corp-example-test': { url: URL_A, apiKey: 'sk-new' } });
    expect(plan?.providers['a']).toMatchObject({ apiKey: 'sk-new' });
    expect(plan?.providers['b']).toMatchObject({ apiKey: 'sk-new' });
    expect(plan?.ambiguous).toEqual([]);
  });

  it('flags a URL whose providers carry several deliberate credentials', () => {
    const plan = planLegacyRegistryMigration(
      {
        a: legacy(URL_A, 'sk-old', { apiKey: 'sk-new-a' }),
        b: legacy(URL_A, 'sk-old', { apiKey: 'sk-new-b' }),
      },
      {},
    );
    expect(plan?.registries).toEqual({ 'llm-corp-example-test': { url: URL_A, apiKey: 'sk-new-a' } });
    expect(plan?.ambiguous).toEqual([{ registryId: 'llm-corp-example-test', providerIds: ['a', 'b'] }]);
  });

  it('flags a URL that was imported with different keys', () => {
    const plan = planLegacyRegistryMigration({ a: legacy(URL_A, 'sk-1'), b: legacy(URL_A, 'sk-2') }, {});
    expect(plan?.registries).toEqual({ 'llm-corp-example-test': { url: URL_A, apiKey: 'sk-1' } });
    expect(plan?.ambiguous).toHaveLength(1);
  });

  it('prefers an api_key_env binding a provider declared', () => {
    const plan = planLegacyRegistryMigration(
      {
        a: legacy(URL_A, 'sk-old'),
        b: { ...legacy(URL_A, 'sk-old'), apiKey: undefined, apiKeyEnv: 'CORP_KEY' },
      },
      {},
    );
    expect(plan?.registries).toEqual({ 'llm-corp-example-test': { url: URL_A, apiKeyEnv: 'CORP_KEY' } });
    for (const provider of Object.values(plan?.providers ?? {})) {
      expect(provider).toMatchObject({ apiKeyEnv: 'CORP_KEY' });
      expect(provider).not.toHaveProperty('apiKey');
    }
  });

  it('migrates a public registry without a credential', () => {
    const plan = planLegacyRegistryMigration({ a: legacy(URL_A, '') }, {});
    expect(plan?.registries).toEqual({ 'llm-corp-example-test': { url: URL_A } });
  });

  it('joins a registry that already exists for the URL and keeps its credential', () => {
    const plan = planLegacyRegistryMigration(
      { stale: legacy(URL_A, 'sk-stale') },
      { corp: { url: URL_A, apiKey: 'sk-current' }, 'llm-corp-example-test': { url: URL_B } },
    );
    expect(plan?.registries).toEqual({});
    expect(plan?.providers['stale']).toMatchObject({ registry: 'corp', apiKey: 'sk-current' });
  });

  it('skips OAuth-managed and reserved provider ids', () => {
    const plan = planLegacyRegistryMigration(
      {
        oauthed: { ...legacy(URL_A, 'sk'), apiKey: undefined, oauth: { storage: 'file', key: 'k' } },
        'moonshot-cn': legacy(URL_A, 'sk'),
      },
      {},
    );
    expect(plan).toBeUndefined();
  });
});

describe('migrateLegacyRegistrySources', () => {
  async function createConfig(toml: string) {
    const disposables = new DisposableStore();
    const ix = disposables.add(new TestInstantiationService());
    ix.set(IManagedPolicyService, stubManagedPolicyService());
    const storage = new InMemoryStorageService();
    await storage.write('', 'config.toml', new TextEncoder().encode(toml));
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-registry-migration'));
    ix.stub(IFileSystemStorageService, storage);
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;
    const readToml = async (): Promise<Record<string, Record<string, Record<string, unknown>>>> =>
      parseToml(new TextDecoder().decode(await storage.read('', 'config.toml'))) as Record<
        string,
        Record<string, Record<string, unknown>>
      >;
    return { config, disposables, readToml };
  }

  const LEGACY_TOML = [
    'default_model = "corp-openai/gpt"',
    '',
    '[providers.corp-openai]',
    'type = "openai"',
    'base_url = "https://corp.example.test/v1"',
    'api_key = "sk-new"',
    '',
    '[providers.corp-openai.source]',
    'kind = "apiJson"',
    `url = "${URL_A}"`,
    'apiKey = "sk-old"',
    '',
    '[providers.corp-claude]',
    'type = "anthropic"',
    'base_url = "https://corp.example.test/anthropic"',
    'api_key = "sk-old"',
    '',
    '[providers.corp-claude.source]',
    'kind = "apiJson"',
    `url = "${URL_A}"`,
    'apiKey = "sk-old"',
    '',
    '[providers.manual]',
    'type = "openai"',
    'api_key = "sk-manual"',
    '',
    '[models."corp-openai/gpt"]',
    'provider = "corp-openai"',
    'model = "gpt"',
    'max_context_size = 1000',
    '',
  ].join('\n');

  it('rewrites config.toml with one registry key copied onto each provider and leaves other entries alone', async () => {
    const { config, disposables, readToml } = await createConfig(LEGACY_TOML);
    try {
      await migrateLegacyRegistrySources(config);

      const toml = await readToml();
      expect(toml['provider_registries']).toEqual({
        'llm-corp-example-test': { url: URL_A, api_key: 'sk-new' },
      });
      expect(toml['providers']?.['corp-openai']).toEqual({
        type: 'openai',
        base_url: 'https://corp.example.test/v1',
        registry: 'llm-corp-example-test',
        api_key: 'sk-new',
      });
      expect(toml['providers']?.['corp-claude']).toEqual({
        type: 'anthropic',
        base_url: 'https://corp.example.test/anthropic',
        registry: 'llm-corp-example-test',
        api_key: 'sk-new',
      });
      expect(toml['providers']?.['manual']).toEqual({ type: 'openai', api_key: 'sk-manual' });
      expect(toml['models']?.['corp-openai/gpt']).toMatchObject({ provider: 'corp-openai' });
      expect(config.get(PROVIDER_REGISTRIES_SECTION)).toEqual({
        'llm-corp-example-test': { url: URL_A, apiKey: 'sk-new' },
      });
    } finally {
      disposables.dispose();
    }
  });

  it('is a no-op once nothing is left to migrate', async () => {
    const { config, disposables, readToml } = await createConfig(LEGACY_TOML);
    try {
      await migrateLegacyRegistrySources(config);
      const first = await readToml();
      await migrateLegacyRegistrySources(config);
      expect(await readToml()).toEqual(first);
      expect(Object.keys(config.get<Record<string, unknown>>(PROVIDERS_SECTION) ?? {}).toSorted()).toEqual([
        'corp-claude',
        'corp-openai',
        'manual',
      ]);
    } finally {
      disposables.dispose();
    }
  });
});
