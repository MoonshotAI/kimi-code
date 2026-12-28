import { say, withResponseId, withUsage } from '@moonshot-ai/testkit/model';
import { modelFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { createScopedTestHost } from '#/_base/di/test';
import { isErrorCode } from '#/_base/errors/codes';
import { isError2 } from '#/_base/errors/errors';
import { IConfigService } from '#/app/config/config';
import { ConfigErrors } from '#/app/config/errors';
import { emptyUsage } from '@moonshot-ai/core/llm/usage';
import { streamLlmRequest } from '@moonshot-ai/core/llm/stream';
import {
  type ProviderConfig,
  type ProviderRegistriesSection,
  type ProvidersSection,
} from '#/features/providerCatalog/catalog/provider/provider';
import {
  globalDefaultForProvider,
  type Model,
  modelIdsForProvider,
  toProtocolModel,
  toProtocolModelFallback,
  toProtocolProvider,
} from '#/features/providerCatalog/catalog/model/catalog';
import '#/features/providerCatalog/catalog/model/errors';
import { IHostRequestHeaders } from '#/features/providerCatalog/catalog/model/host-request-headers';
import { type ModelRecord, type ModelsSection } from '#/features/providerCatalog/catalog/model/model';
import { IModelOAuthTokens } from '#/features/providerCatalog/catalog/model/model-oauth';

import { HostRequestHeadersAdapter } from '#/features/providerCatalog/config/hostRequestHeadersAdapter';

import { StubConfigService, stubModelOAuthTokens, stubTokenProvider } from '../../../../stubs';
import { stubAgentIdentity } from '../../../../app/agentIdentity/stubs';
import { stubBootstrap } from '../../../../app/bootstrap/stubs';
import { IProviderCatalogService, ProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

const HOST_HEADERS = { 'User-Agent': 'kimi-test/1.0', 'X-Msh-Device-Id': 'device-1' };

function hostHeadersPort(spec: {
  headers: Record<string, string>;
  identitySlug?: string;
}): IHostRequestHeaders {
  return new HostRequestHeadersAdapter(
    stubBootstrap('/home', {}, { requestHeaders: spec.headers }),
    stubAgentIdentity({ slug: spec.identitySlug, hostRequestHeaders: spec.headers }),
  );
}

function createHost(
  sections: Record<string, unknown> = {},
  oauthTokens: IModelOAuthTokens = stubModelOAuthTokens(),
  hostHeaders: { headers: Record<string, string>; identitySlug?: string } = {
    headers: HOST_HEADERS,
  },
): {
  host: ReturnType<typeof createScopedTestHost>;
  config: StubConfigService;
  catalog: ProviderCatalogService;
  models: IProviderCatalogService;
  providers: IProviderCatalogService;
} {
  const config = new StubConfigService(sections);
  const host = createScopedTestHost([
    [IProviderCatalogService, new SyncDescriptor(ProviderCatalogService)],
    [IConfigService, config],
    [IModelOAuthTokens, oauthTokens],
    [IHostRequestHeaders, hostHeadersPort(hostHeaders)],
  ]);
  const providers = host.app.accessor.get(IProviderCatalogService);
  providers.loadProviderRegistries(
    (sections['providerRegistries'] ?? {}) as ProviderRegistriesSection,
  );
  providers.loadProviderConfigs(
    (sections['providers'] ?? {}) as ProvidersSection,
    sections['defaultProvider'] as string | undefined,
  );
  const models = host.app.accessor.get(IProviderCatalogService);
  models.loadModelRecords(
    (sections['models'] ?? {}) as ModelsSection,
    sections['defaultModel'] as string | undefined,
  );
  return {
    host,
    config,
    catalog: host.app.accessor.get(IProviderCatalogService) as ProviderCatalogService,
    models,
    providers,
  };
}

const kimiSections: Record<string, unknown> = {
  providers: {
    kimi: { type: 'kimi', apiKey: 'sk-test', baseUrl: 'https://api.moonshot.ai/v1' },
  },
  models: {
    k1: { provider: 'kimi', model: 'kimi-k2', maxContextSize: 262144 },
  },
};

function silentModelWrite(models: IProviderCatalogService, records: Record<string, ModelRecord>): void {
  (models as unknown as { modelStore: { records: Record<string, ModelRecord> } }).modelStore.records = records;
}

beforeEach(() => {
  vi.stubEnv('KIMI_CODE_CUSTOM_HEADERS', undefined);
});

describe('Model assembly (pure data)', () => {
  it('assembles a kimi model: protocol resolves to the vendor base, never a vendor', () => {
    const { host, catalog } = createHost(kimiSections);
    try {
      const model = catalog.get('k1');
      expect(model.id).toBe('k1');
      expect(model.spec.name).toBe('kimi-k2');
      expect(model.protocol).toBe('openai');
      expect(model.providerType).toBe('kimi');
      expect(model.providerName).toBe('kimi');
      expect(model.endpoint.baseUrl).toBe('https://api.moonshot.ai/v1');
      expect(model.spec.maxContextSize).toBe(262144);
      expect(model.endpoint.headers).toMatchObject({
        'User-Agent': 'kimi-test/1.0',
        'X-Msh-Device-Id': 'device-1',
      });
    } finally {
      host.dispose();
    }
  });

  it('the Model carries no morphs and no request driver — pure data only', () => {
    const { host, catalog } = createHost(kimiSections);
    try {
      const model: Record<string, unknown> = { ...catalog.get('k1') };
      for (const [key, value] of Object.entries(model)) {
        expect(key.startsWith('with'), `unexpected morph ${key}`).toBe(false);
        expect(typeof value, `field ${key} must be data`).not.toBe('function');
      }
      expect(model['request']).toBeUndefined();
      expect(model['thinkingEffort']).toBeUndefined();
    } finally {
      host.dispose();
    }
  });

  it('forwards only the User-Agent to vendors without a full hostHeaders declaration', () => {
    const { host, catalog } = createHost({
      providers: {
        openai: { type: 'openai', apiKey: 'sk-o', baseUrl: 'https://api.openai.com/v1' },
      },
      models: { gpt: { provider: 'openai', model: 'gpt-5', maxContextSize: 128000 } },
    });
    try {
      const model = catalog.get('gpt');
      expect(model.protocol).toBe('openai');
      expect(model.providerType).toBe('openai');
      expect(model.endpoint.headers).toEqual({ 'User-Agent': 'kimi-test/1.0' });
    } finally {
      host.dispose();
    }
  });

  describe('custom identity', () => {
    const THIRD_PARTY = {
      providers: {
        openai: { type: 'openai', apiKey: 'sk-o', baseUrl: 'https://api.openai.com/v1' },
      },
      models: { gpt: { provider: 'openai', model: 'gpt-5', maxContextSize: 128000 } },
    };

    it('rewrites the User-Agent product token for third-party vendors', () => {
      const { host, catalog } = createHost(THIRD_PARTY, stubModelOAuthTokens(), {
        headers: HOST_HEADERS,
        identitySlug: 'acme-dev',
      });
      try {
        expect(catalog.get('gpt').endpoint.headers).toEqual({ 'User-Agent': 'acme-dev/1.0' });
      } finally {
        host.dispose();
      }
    });

    it('preserves a parenthesized User-Agent suffix while rewriting', () => {
      const { host, catalog } = createHost(THIRD_PARTY, stubModelOAuthTokens(), {
        headers: { 'User-Agent': 'kimi-test/1.0 (web)' },
        identitySlug: 'acme-dev',
      });
      try {
        expect(catalog.get('gpt').endpoint.headers).toEqual({ 'User-Agent': 'acme-dev/1.0 (web)' });
      } finally {
        host.dispose();
      }
    });

    it.each([
      undefined,
      'https://api.moonshot.ai/v1',
      'https://api.moonshot.cn/v1',
      'https://api.kimi.com/coding/v1',
      'https://API.KIMI.AI:443/coding/v1/',
    ])('keeps the full host headers for the official Kimi endpoint %s', (baseUrl) => {
      const { host, catalog } = createHost(
        { ...kimiSections, providers: { kimi: { type: 'kimi', apiKey: 'sk', baseUrl } } },
        stubModelOAuthTokens(),
        { headers: HOST_HEADERS, identitySlug: 'acme-dev' },
      );
      try {
        expect(catalog.get('k1').endpoint.headers).toEqual(HOST_HEADERS);
      } finally {
        host.dispose();
      }
    });

    it.each([
      ['kimi', 'https://api.example.test/v1'],
      ['kimi', 'https://api.moonshot.ai.example.test/v1'],
      ['kimi', 'http://api.moonshot.cn/v1'],
      ['kimi', 'https://api.kimi.com:8443/coding/v1'],
      ['openai', 'https://api.moonshot.ai/v1'],
    ])('keeps configured headers but omits device identity for %s at %s', (type, baseUrl) => {
      vi.stubEnv('KIMI_CODE_CUSTOM_HEADERS', 'X-Team: editor');
      const { host, catalog } = createHost(
        {
          ...kimiSections,
          providers: {
            kimi: { type, apiKey: 'sk', baseUrl, customHeaders: { 'X-Project': 'demo' } },
          },
        },
        stubModelOAuthTokens(),
        { headers: HOST_HEADERS, identitySlug: 'acme-dev' },
      );
      try {
        expect(catalog.get('k1').endpoint.headers).toEqual({
          'User-Agent': 'acme-dev/1.0',
          'X-Team': 'editor',
          'X-Project': 'demo',
        });
      } finally {
        host.dispose();
      }
    });

    it('uses the model address when it overrides the official Kimi provider address', () => {
      const { host, catalog } = createHost({
        ...kimiSections,
        models: {
          k1: { provider: 'kimi', model: 'kimi-k2', maxContextSize: 262144, baseUrl: 'https://gateway.example.test/v1' },
        },
      });
      try {
        const { endpoint } = catalog.get('k1');
        expect(endpoint.baseUrl).toBe('https://gateway.example.test/v1');
        expect(endpoint.headers).toEqual({ 'User-Agent': 'kimi-test/1.0' });
      } finally {
        host.dispose();
      }
    });

    it('changes nothing when no identity is configured', () => {
      const { host, catalog } = createHost(THIRD_PARTY);
      try {
        expect(catalog.get('gpt').endpoint.headers).toEqual({ 'User-Agent': 'kimi-test/1.0' });
      } finally {
        host.dispose();
      }
    });

    it('never synthesizes a User-Agent the host did not provide', () => {
      const { host, catalog } = createHost(THIRD_PARTY, stubModelOAuthTokens(), {
        headers: {},
        identitySlug: 'acme-dev',
      });
      try {
        expect(catalog.get('gpt').endpoint.headers).toEqual({});
      } finally {
        host.dispose();
      }
    });

    it('rewrites the User-Agent for a lowercase host spelling', () => {
      const { host, catalog } = createHost(THIRD_PARTY, stubModelOAuthTokens(), {
        headers: { 'user-agent': 'kimi-test/1.0' },
        identitySlug: 'acme-dev',
      });
      try {
        expect(catalog.get('gpt').endpoint.headers).toEqual({ 'User-Agent': 'acme-dev/1.0' });
      } finally {
        host.dispose();
      }
    });
  });

  it('keeps an explicit foreign protocol for a kimi model (the trait path)', () => {
    const { host, catalog } = createHost({
      providers: { kimi: { type: 'kimi', apiKey: 'sk', baseUrl: 'https://api.example.test/v1' } },
      models: {
        k2: { provider: 'kimi', protocol: 'anthropic', model: 'kimi-k2', maxContextSize: 200000 },
      },
    });
    try {
      const model = catalog.get('k2');
      expect(model.protocol).toBe('anthropic');
      expect(model.providerType).toBe('kimi');
      expect(model.endpoint.baseUrl).toBe('https://api.example.test');
      expect(model.spec.thinking?.supportEfforts).toBeUndefined();
    } finally {
      host.dispose();
    }
  });

  it('infers the Anthropic effort profile for non-trait-driven anthropic vendors', () => {
    const { host, catalog } = createHost({
      providers: { claude: { type: 'anthropic', apiKey: 'sk-a' } },
      models: {
        sonnet: { provider: 'claude', model: 'claude-sonnet-4-5', maxContextSize: 200000 },
      },
    });
    try {
      const model = catalog.get('sonnet');
      expect(model.protocol).toBe('anthropic');
      expect(model.spec.thinking?.supportEfforts).toEqual(['low', 'medium', 'high']);
      expect(model.spec.thinking?.defaultEffort).toBe('high');
      expect(model.spec.capability?.thinking).toBe(true);
    } finally {
      host.dispose();
    }
  });

  it('surfaces a declared adaptive_thinking flag on the assembled model', () => {
    const { host, catalog } = createHost({
      providers: { claude: { type: 'anthropic', apiKey: 'sk-a' } },
      models: {
        custom: {
          provider: 'claude',
          model: 'my-custom-model',
          maxContextSize: 200000,
          adaptiveThinking: true,
        },
      },
    });
    try {
      expect(catalog.get('custom').spec.thinking?.adaptiveThinking).toBe(true);
    } finally {
      host.dispose();
    }
  });

  it('resolves provider env-bag credentials and endpoints through the registry', async () => {
    const { host, catalog } = createHost({
      providers: {
        kimi: { type: 'kimi', env: { KIMI_API_KEY: 'env-token', KIMI_BASE_URL: 'https://kimi-env.example.test/v1' } },
        openai: { type: 'openai', env: { OPENAI_API_KEY: 'sk-openai' } },
      },
      models: {
        k1: { provider: 'kimi', model: 'kimi-k2', maxContextSize: 1000 },
        gpt: { provider: 'openai', protocol: 'openai', model: 'gpt-5', maxContextSize: 1000 },
      },
    });
    try {
      const kimi = catalog.get('k1');
      expect(kimi.endpoint.baseUrl).toBe('https://kimi-env.example.test/v1');
      expect(kimi.endpoint.headers).toEqual({ 'User-Agent': 'kimi-test/1.0' });
      return expect(await kimi.endpoint.credentials?.resolve()).toEqual({ apiKey: 'env-token' });
    } finally {
      host.dispose();
    }
  });

  it('passes a declared offEffort through providerOptions for the OpenAI wires', () => {
    const { host, catalog } = createHost({
      providers: {
        gateway: { type: 'openai', apiKey: 'sk-gw', baseUrl: 'https://gateway.example.test/v1' },
        responses: { type: 'openai_responses', apiKey: 'sk-r' },
      },
      models: {
        grok: {
          provider: 'gateway',
          model: 'grok-4',
          maxContextSize: 256000,
          supportEfforts: ['low', 'medium', 'high'],
          offEffort: 'none',
        },
        grokResponses: {
          provider: 'responses',
          model: 'grok-4',
          maxContextSize: 256000,
          offEffort: 'none',
        },
        plain: { provider: 'gateway', model: 'gpt-4.1', maxContextSize: 1000 },
      },
    });
    try {
      expect(catalog.get('grok').providerOptions).toEqual({ offEffort: 'none' });
      expect(catalog.get('grokResponses').providerOptions).toEqual({ offEffort: 'none' });
      expect(catalog.get('plain').providerOptions).toBeUndefined();
    } finally {
      host.dispose();
    }
  });

  it('enables google-genai vertex mode through providerOptions when project and location resolve', () => {
    const { host, catalog } = createHost({
      providers: {
        vertex: {
          type: 'google-genai',
          env: { GOOGLE_CLOUD_PROJECT: 'my-project', GOOGLE_CLOUD_LOCATION: 'us-central1' },
        },
        vertexUrl: {
          type: 'google-genai',
          baseUrl: 'https://us-east4-aiplatform.googleapis.com',
          env: { GOOGLE_CLOUD_PROJECT: 'my-project' },
        },
        plain: { type: 'google-genai', apiKey: 'sk-g' },
      },
      models: {
        v: { provider: 'vertex', model: 'gemini-2.5-flash', maxContextSize: 1000 },
        v2: { provider: 'vertexUrl', model: 'gemini-2.5-flash', maxContextSize: 1000 },
        g: { provider: 'plain', model: 'gemini-2.5-flash', maxContextSize: 1000 },
      },
    });
    try {
      const vertexModel = catalog.get('v');
      expect(vertexModel.protocol).toBe('google-genai');
      expect(vertexModel.providerOptions).toEqual({
        vertexai: true,
        project: 'my-project',
        location: 'us-central1',
      });
      expect(catalog.get('v2').providerOptions).toEqual({
        vertexai: true,
        project: 'my-project',
        location: 'us-east4',
      });
      expect(catalog.get('g').providerOptions).toBeUndefined();
    } finally {
      host.dispose();
    }
  });

  it('supports flat models with an inline baseUrl (provider synthesized from the origin)', () => {
    const { host, catalog } = createHost({
      models: {
        flat: {
          protocol: 'openai',
          name: 'my-model',
          baseUrl: 'https://flat.example.test/v1',
          apiKey: 'sk-flat',
          maxContextSize: 4096,
        },
      },
    });
    try {
      const model = catalog.get('flat');
      expect(model.providerName).toBe('flat.example.test');
      expect(model.providerType).toBe('openai');
      expect(model.endpoint.baseUrl).toBe('https://flat.example.test/v1');
    } finally {
      host.dispose();
    }
  });

  it('falls back to defaultProvider when a model names no provider', () => {
    const { host, catalog } = createHost({
      ...kimiSections,
      defaultProvider: 'kimi',
      models: { inherited: { model: 'kimi-k2', maxContextSize: 1000 } },
    });
    try {
      expect(catalog.get('inherited').providerName).toBe('kimi');
    } finally {
      host.dispose();
    }
  });

  it('supports unregistered vendors when the model declares the protocol explicitly', () => {
    const { host, catalog } = createHost({
      providers: {
        mine: { type: 'my-vendor', apiKey: 'sk-m', baseUrl: 'https://vendor.example.test/v1' },
      },
      models: {
        m: { provider: 'mine', protocol: 'openai', model: 'vendor-model', maxContextSize: 1000 },
      },
    });
    try {
      const model = catalog.get('m');
      expect(model.providerType).toBe('my-vendor');
      expect(model.protocol).toBe('openai');
      expect(model.endpoint.headers).toEqual({ 'User-Agent': 'kimi-test/1.0' });
    } finally {
      host.dispose();
    }
  });

  it('throws config.invalid for unknown models, missing providers, and incomplete records', () => {
    const expectInvalid = (sections: Record<string, unknown>, id: string): void => {
      const { host, catalog } = createHost(sections);
      try {
        expect(() => catalog.get(id)).toThrowError(
          expect.objectContaining({ code: ConfigErrors.codes.CONFIG_INVALID }),
        );
      } finally {
        host.dispose();
      }
    };
    expectInvalid(kimiSections, 'nope');
    expectInvalid({ models: { ghost: { provider: 'missing', model: 'm', maxContextSize: 1 } } }, 'ghost');
    expectInvalid(
      { models: { noname: { protocol: 'openai', baseUrl: 'https://x.test', maxContextSize: 1 } } },
      'noname',
    );
    expectInvalid(
      { ...kimiSections, models: { noctx: { provider: 'kimi', model: 'm' } } },
      'noctx',
    );
  });

  it('findByName matches name, model, and aliases', () => {
    const { host, catalog } = createHost({
      ...kimiSections,
      models: {
        k1: { provider: 'kimi', model: 'kimi-k2', aliases: ['k2-latest'], maxContextSize: 1 },
        k2: { provider: 'kimi', name: 'shared-name', maxContextSize: 1 },
        k3: { provider: 'kimi', model: 'shared-name', maxContextSize: 1 },
      },
    });
    try {
      expect(catalog.findByName('kimi-k2')).toEqual(['k1']);
      expect(catalog.findByName('k2-latest')).toEqual(['k1']);
      expect(catalog.findByName('shared-name')).toEqual(['k2', 'k3']);
      expect(catalog.findByName('unknown')).toEqual([]);
    } finally {
      host.dispose();
    }
  });

  it('builds recoverable OAuth credentials for oauth-backed models', async () => {
    const tokenProvider = stubTokenProvider(['tok-1']);
    const { host, catalog } = createHost(
      {
        providers: {
          kimi: { type: 'kimi', oauth: { storage: 'file', key: 'kimi' }, baseUrl: 'https://api.moonshot.ai/v1' },
        },
        models: { k1: { provider: 'kimi', model: 'kimi-k2', maxContextSize: 1 } },
      },
      stubModelOAuthTokens(tokenProvider),
    );
    try {
      const model = catalog.get('k1');
      expect(model.endpoint.credentials?.canRecover?.(Object.assign(new Error('x'), { status: 401 }))).toBe(
        true,
      );
      await expect(model.endpoint.credentials?.resolve()).resolves.toEqual({ apiKey: 'tok-1' });
    } finally {
      host.dispose();
    }
  });

  it('resolves api_key_env credentials from process.env on every request', async () => {
    vi.stubEnv('KIMI_TEST_ACME_ENV_KEY', 'sk-first');
    const { host, catalog } = createHost({
      providers: {
        acme: { type: 'openai', apiKeyEnv: 'KIMI_TEST_ACME_ENV_KEY', baseUrl: 'https://acme.example.test/v1' },
      },
      models: { m: { provider: 'acme', protocol: 'openai', model: 'acme-1', maxContextSize: 1000 } },
    });
    try {
      const model = catalog.get('m');
      expect(await model.endpoint.credentials?.resolve()).toEqual({ apiKey: 'sk-first' });
      vi.stubEnv('KIMI_TEST_ACME_ENV_KEY', 'sk-rotated');
      expect(await model.endpoint.credentials?.resolve()).toEqual({ apiKey: 'sk-rotated' });
    } finally {
      host.dispose();
    }
  });

  it('fails credential resolution with config.invalid when the declared api_key_env variable is unset or empty', () => {
    const { host, catalog } = createHost({
      providers: {
        acme: { type: 'openai', apiKeyEnv: 'KIMI_TEST_ACME_ENV_KEY', baseUrl: 'https://acme.example.test/v1' },
      },
      models: { m: { provider: 'acme', protocol: 'openai', model: 'acme-1', maxContextSize: 1000 } },
    });
    try {
      const model = catalog.get('m');
      expect(() => model.endpoint.credentials?.resolve()).toThrowError(
        expect.objectContaining({ code: ConfigErrors.codes.CONFIG_INVALID }),
      );
      expect(() => model.endpoint.credentials?.resolve()).toThrowError(/acme[\s\S]*KIMI_TEST_ACME_ENV_KEY/);
      vi.stubEnv('KIMI_TEST_ACME_ENV_KEY', '   ');
      expect(() => model.endpoint.credentials?.resolve()).toThrowError(
        expect.objectContaining({ code: ConfigErrors.codes.CONFIG_INVALID }),
      );
    } finally {
      host.dispose();
    }
  });

  describe('for providers that belong to a provider registry', () => {
    const registrySections = (registry: Record<string, unknown>): Record<string, unknown> => ({
      providerRegistries: { corp: { url: 'https://corp.example.test/api.json', ...registry } },
      providers: {
        'corp-openai': { type: 'openai', baseUrl: 'https://corp.example.test/v1', registry: 'corp' },
        'corp-claude': { type: 'anthropic', baseUrl: 'https://corp.example.test/anthropic', registry: 'corp' },
      },
      models: {
        'corp-openai/gpt': { provider: 'corp-openai', model: 'gpt', maxContextSize: 1000 },
        'corp-claude/claude': { provider: 'corp-claude', model: 'claude', maxContextSize: 1000 },
      },
    });

    it('resolves every provider of the registry with the registry key', async () => {
      const { host, catalog } = createHost(registrySections({ apiKey: 'sk-reg' }));
      try {
        expect(await catalog.get('corp-openai/gpt').endpoint.credentials?.resolve()).toEqual({ apiKey: 'sk-reg' });
        expect(await catalog.get('corp-claude/claude').endpoint.credentials?.resolve()).toEqual({ apiKey: 'sk-reg' });
      } finally {
        host.dispose();
      }
    });

    it('resolves the registry api_key_env on every request', async () => {
      vi.stubEnv('KIMI_TEST_CORP_KEY', 'sk-env');
      const { host, catalog } = createHost(registrySections({ apiKeyEnv: 'KIMI_TEST_CORP_KEY' }));
      try {
        expect(await catalog.get('corp-openai/gpt').endpoint.credentials?.resolve()).toEqual({ apiKey: 'sk-env' });
      } finally {
        host.dispose();
      }
    });

    it('rebuilds cached models with the rotated key when the registry changes', async () => {
      const { host, catalog } = createHost(registrySections({ apiKey: 'sk-old' }));
      try {
        const before = catalog.get('corp-openai/gpt');
        expect(await before.endpoint.credentials?.resolve()).toEqual({ apiKey: 'sk-old' });

        catalog.loadProviderRegistries({ corp: { url: 'https://corp.example.test/api.json', apiKey: 'sk-new' } });

        const after = catalog.get('corp-openai/gpt');
        expect(after).not.toBe(before);
        expect(await after.endpoint.credentials?.resolve()).toEqual({ apiKey: 'sk-new' });
        expect(await catalog.get('corp-claude/claude').endpoint.credentials?.resolve()).toEqual({
          apiKey: 'sk-new',
        });
      } finally {
        host.dispose();
      }
    });

    it('keeps cached models of providers outside the changed registry', () => {
      const sections = registrySections({ apiKey: 'sk-old' });
      (sections['providers'] as Record<string, unknown>)['acme'] = {
        type: 'openai',
        apiKey: 'sk-acme',
        baseUrl: 'https://acme.example.test/v1',
      };
      (sections['models'] as Record<string, unknown>)['acme/m'] = { provider: 'acme', model: 'm', maxContextSize: 1000 };
      const { host, catalog } = createHost(sections);
      try {
        const acme = catalog.get('acme/m');
        catalog.loadProviderRegistries({ corp: { url: 'https://corp.example.test/api.json', apiKey: 'sk-new' } });
        expect(catalog.get('acme/m')).toBe(acme);
      } finally {
        host.dispose();
      }
    });

    it('uses the registry key over a stale key copy on the provider', async () => {
      const sections = registrySections({ apiKey: 'sk-reg' });
      (sections['providers'] as Record<string, Record<string, unknown>>)['corp-openai']!['apiKey'] = 'sk-stale-copy';
      const { host, catalog } = createHost(sections);
      try {
        expect(await catalog.get('corp-openai/gpt').endpoint.credentials?.resolve()).toEqual({ apiKey: 'sk-reg' });
      } finally {
        host.dispose();
      }
    });

    it('reports has_api_key from the registry', async () => {
      const withKey = createHost(registrySections({ apiKey: 'sk-reg' }));
      const withoutKey = createHost(registrySections({}));
      try {
        expect((await withKey.catalog.getProvider('corp-openai')).has_api_key).toBe(true);
        expect((await withoutKey.catalog.getProvider('corp-openai')).has_api_key).toBe(false);
      } finally {
        withKey.host.dispose();
        withoutKey.host.dispose();
      }
    });
  });
});

describe('ProviderCatalogService caching and config-event invalidation', () => {
  it('caches per id and returns the same model metadata', () => {
    const { host, catalog } = createHost(kimiSections);
    try {
      const model = catalog.get('k1');
      expect(catalog.get('k1')).toBe(model);
    } finally {
      host.dispose();
    }
  });

  it('drops only the changed entries when a watched config section changes', async () => {
    const { host, catalog, models, providers } = createHost({
      providers: {
        kimi: { type: 'kimi', apiKey: 'sk-test', baseUrl: 'https://api.moonshot.ai/v1' },
        openai: { type: 'openai', apiKey: 'sk-o', baseUrl: 'https://api.openai.com/v1' },
      },
      models: {
        k1: { provider: 'kimi', model: 'kimi-k2', maxContextSize: 262144 },
        gpt: { provider: 'openai', model: 'gpt-5', maxContextSize: 128000 },
      },
    });
    try {
      const k1Before = catalog.get('k1');
      const gptBefore = catalog.get('gpt');
      await models.setModelRecord('k1', { provider: 'kimi', model: 'kimi-k2', maxContextSize: 262144, displayName: 'K2' });
      expect(catalog.get('k1')).not.toBe(k1Before);
      expect(catalog.get('k1').displayName).toBe('K2');
      expect(catalog.get('gpt')).toBe(gptBefore);

      await providers.setProviderConfig('kimi', { type: 'kimi', apiKey: 'sk-2', baseUrl: 'https://other.example.test/v1' });
      expect(catalog.get('k1').endpoint.baseUrl).toBe('https://other.example.test/v1');
      expect(catalog.get('gpt')).toBe(gptBefore);
    } finally {
      host.dispose();
    }
  });

  it('keeps serving the stale Model on a silent registry write until notifyConfigChanged()', async () => {
    const { host, catalog, models } = createHost(kimiSections);
    try {
      const before = catalog.get('k1');

      silentModelWrite(models, {
        k1: { provider: 'kimi', model: 'kimi-k2', maxContextSize: 262144, displayName: 'silent' },
      });
      expect(catalog.get('k1')).toBe(before);

      catalog.notifyConfigChanged();
      const after = catalog.get('k1');
      expect(after).not.toBe(before);
      expect(after.displayName).toBe('silent');
    } finally {
      host.dispose();
    }
  });
});

describe('headers merge order', () => {
  it('lets provider customHeaders win over the host layer', () => {
    const { host, catalog } = createHost({
      providers: {
        kimi: {
          type: 'kimi',
          apiKey: 'sk',
          baseUrl: 'https://api.moonshot.ai/v1',
          customHeaders: { 'User-Agent': 'custom-ua', 'X-Custom': 'c' },
        },
      },
      models: { k1: { provider: 'kimi', model: 'kimi-k2', maxContextSize: 1 } },
    });
    try {
      const model: Model = catalog.get('k1');
      expect(model.endpoint.headers).toEqual({
        'User-Agent': 'custom-ua',
        'X-Msh-Device-Id': 'device-1',
        'X-Custom': 'c',
      });
    } finally {
      host.dispose();
    }
  });
});

const itWithModel = it.extend<ModelFixtures>(modelFixtures());

describe('direct generate', () => {
  itWithModel('returns the streamed text and usage on a live success', async ({ model: fakeModel }) => {
    const { host, catalog } = createHost(kimiSections, stubModelOAuthTokens());
    try {
      fakeModel.lane('side').script(withResponseId('msg-1', withUsage({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, say('pong'))));
      const model = catalog.get('k1');
      const requester = new ProviderCatalogService()
        .createRequester(model, { model: { maxOutputTokens: 512 } })
        .with({ endpoint: { fetch: fakeModel.fetch } });
      const events = [];
      for await (const event of streamLlmRequest(
        requester.request({
          profile: {
            systemPrompt: 'You are a connectivity probe. Answer with the single word "pong".',
            tools: [],
          },
          content: { messages: [{ role: 'user', content: [{ type: 'text', text: 'ping' }] }] },
          policy: { retry: { maxAttemptsPerStep: 1 } },
        }),
        { signal: new AbortController().signal },
      )) {
        events.push(event);
      }
      expect(events.find((event) => event.type === 'llm.delta.part')).toMatchObject({
        part: { type: 'text', text: 'pong' },
      });
      expect(events.find((event) => event.type === 'llm.delta.usage')).toMatchObject({
        usage: emptyUsage(),
      });
      expect(events.find((event) => event.type === 'llm.ended')).toMatchObject({
        outcome: {
          type: 'done',
          finish: { finishReason: 'completed' },
          messageId: 'msg-1',
        },
      });
    } finally {
      host.dispose();
    }
  });

  it('surfaces the translated error when the wire fails', async () => {
    const { host, catalog } = createHost({
      models: {
        flat: {
          protocol: 'openai',
          name: 'my-model',
          baseUrl: 'http://127.0.0.1:1/',
          apiKey: 'sk-x',
          maxContextSize: 4096,
        },
      },
    });
    try {
      const model = catalog.get('flat');
      const failure = await (async () => {
        const requester = new ProviderCatalogService().createRequester(model);
        for await (const event of streamLlmRequest(
          requester.request({
            profile: { systemPrompt: 'ping', tools: [] },
            content: { messages: [] },
            policy: { retry: { maxAttemptsPerStep: 1 } },
          }),
          { signal: new AbortController().signal },
        )) {
          if (event.type === 'llm.ended' && event.outcome.type === 'failed') {
            return event.outcome.error;
          }
        }
        return undefined;
      })();
      expect(failure).toBeTruthy();
    } finally {
      host.dispose();
    }
  });

  it('rejects with config.invalid for unknown models', async () => {
    const { host, catalog } = createHost(kimiSections);
    try {
      expect(() => catalog.get('nope')).toThrowError(
        expect.objectContaining({ code: ConfigErrors.codes.CONFIG_INVALID }),
      );
    } finally {
      host.dispose();
    }
  });
});

const catalogSections: Record<string, unknown> = {
  providers: {
    kimi: { type: 'kimi', apiKey: 'sk-test', baseUrl: 'https://api.example.test/v1' },
    openai: { type: 'openai' },
  },
  models: {
    k2: {
      provider: 'kimi',
      model: 'kimi-k2',
      maxContextSize: 131072,
      displayName: 'Kimi K2',
      capabilities: ['thinking'],
    },
    turbo: { provider: 'kimi', model: 'kimi-turbo', maxContextSize: 32768, displayName: 'Kimi Turbo' },
    gpt4o: { provider: 'openai', model: 'gpt-4o', maxContextSize: 128000 },
  },
  defaultModel: 'k2',
};

describe('wire projection (pure)', () => {
  it('toProtocolModel projects the materialized Model into the snake_case wire shape', () => {
    const { host, catalog } = createHost(catalogSections);
    try {
      const record = (catalogSections['models'] as Record<string, ModelRecord>)['k2']!;
      expect(toProtocolModel(catalog.get('k2'), record, 'kimi')).toEqual({
        provider: 'kimi',
        model: 'k2',
        display_name: 'Kimi K2',
        max_context_size: 131072,
        capabilities: ['thinking'],
        support_efforts: undefined,
        default_effort: undefined,
        fold: false,
        upgrade: undefined,
      });
    } finally {
      host.dispose();
    }
  });

  it('toProtocolModelFallback projects the raw record', () => {
    const record: ModelRecord = {
      provider: 'kimi',
      model: 'kimi-k2',
      maxContextSize: 131072,
      displayName: 'Kimi K2',
      capabilities: ['thinking'],
    };
    expect(toProtocolModelFallback('k2', record, 'kimi')).toEqual({
      provider: 'kimi',
      model: 'k2',
      display_name: 'Kimi K2',
      max_context_size: 131072,
      capabilities: ['thinking'],
      support_efforts: undefined,
      default_effort: undefined,
      fold: false,
    });
  });

  it('modelIdsForProvider and globalDefaultForProvider group models by provider', () => {
    const models: Record<string, ModelRecord> = {
      a: { provider: 'p1', model: 'm-a' },
      b: { provider: 'p2', model: 'm-b' },
      c: { providerId: 'p1', model: 'm-c' },
    };
    expect(modelIdsForProvider(models, 'p1')).toEqual(['a']);
    expect(globalDefaultForProvider(models, 'a', 'p1')).toBe('a');
    expect(globalDefaultForProvider(models, 'a', 'p2')).toBeUndefined();
    expect(globalDefaultForProvider(models, undefined, 'p1')).toBeUndefined();
  });

  it('toProtocolProvider prefers the provider default, then the global default', () => {
    const models: Record<string, ModelRecord> = { a: { provider: 'p1', model: 'm-a' } };
    const provider: ProviderConfig = { type: 'openai', baseUrl: 'https://x.test/v1' };
    expect(
      toProtocolProvider('p1', provider, models, 'a', {
        hasApiKey: true,
        hasOAuthToken: false,
        supportsAmbientCredential: false,
        hasCredentialConflict: false,
      }),
    ).toEqual({
      id: 'p1',
      type: 'openai',
      base_url: 'https://x.test/v1',
      default_model: 'a',
      has_api_key: true,
      status: 'connected',
      models: ['a'],
    });
    expect(
      toProtocolProvider(
        'p1',
        {
          ...provider,
          apiKeyEnv: 'ACME_KEY',
          oauth: { storage: 'file', key: 'oauth/p1' },
        },
        models,
        'a',
        {
          hasApiKey: true,
          hasOAuthToken: true,
          supportsAmbientCredential: false,
          hasCredentialConflict: true,
        },
      ),
    ).toMatchObject({ status: 'error', has_api_key: true });
    expect(
      toProtocolProvider('p1', { ...provider, defaultModel: 'own' }, models, 'a', {
        hasApiKey: false,
        hasOAuthToken: false,
        supportsAmbientCredential: false,
        hasCredentialConflict: false,
      }).default_model,
    ).toBe('own');
    expect(
      toProtocolProvider('p1', { ...provider, type: undefined }, models, undefined, {
        hasApiKey: false,
        hasOAuthToken: false,
        supportsAmbientCredential: false,
        hasCredentialConflict: false,
      }),
    ).toMatchObject({ type: 'openai', status: 'unconfigured', default_model: undefined });
    expect(
      toProtocolProvider('bedrock', { type: 'bedrock' }, models, undefined, {
        hasApiKey: false,
        hasOAuthToken: false,
        supportsAmbientCredential: true,
        hasCredentialConflict: false,
      }),
    ).toMatchObject({ type: 'bedrock', status: 'connected' });
  });
});

describe('ProviderCatalogService enumeration', () => {
  it('lists configured models as selectable aliases', async () => {
    const { host, catalog } = createHost(catalogSections);
    try {
      await expect(catalog.listModels()).resolves.toEqual([
        {
          provider: 'kimi',
          model: 'k2',
          display_name: 'Kimi K2',
          max_context_size: 131072,
          capabilities: ['thinking'],
          fold: false,
        },
        { provider: 'kimi', model: 'turbo', display_name: 'Kimi Turbo', max_context_size: 32768, fold: false },
        { provider: 'openai', model: 'gpt4o', display_name: 'gpt-4o', max_context_size: 128000, fold: false },
      ]);
    } finally {
      host.dispose();
    }
  });

  it('projects support_efforts and default_effort from the model config', async () => {
    const sections = structuredClone(catalogSections);
    (sections['models'] as Record<string, ModelRecord>)['k2'] = {
      ...(catalogSections['models'] as Record<string, ModelRecord>)['k2'],
      supportEfforts: ['low', 'high', 'max'],
      defaultEffort: 'max',
    };
    const { host, catalog } = createHost(sections);
    try {
      const [k2] = await catalog.listModels();
      expect(k2).toMatchObject({
        model: 'k2',
        support_efforts: ['low', 'high', 'max'],
        default_effort: 'max',
      });
    } finally {
      host.dispose();
    }
  });

  it('projects fold metadata from the model config', async () => {
    const sections = structuredClone(catalogSections);
    (sections['models'] as Record<string, ModelRecord>)['turbo'] = {
      ...(catalogSections['models'] as Record<string, ModelRecord>)['turbo']!,
      fold: true,
    };
    const { host, catalog } = createHost(sections);
    try {
      const items = await catalog.listModels();
      expect(items.find((item) => item.model === 'turbo')?.fold).toBe(true);
      expect(items.filter((item) => item.fold)).toHaveLength(1);
    } finally {
      host.dispose();
    }
  });

  it('lets overrides.fold override top-level fold in listModels', async () => {
    const sections = structuredClone(catalogSections);
    (sections['models'] as Record<string, ModelRecord>)['k2'] = {
      ...(catalogSections['models'] as Record<string, ModelRecord>)['k2']!,
      fold: true,
      overrides: { fold: false },
    };
    (sections['models'] as Record<string, ModelRecord>)['turbo'] = {
      ...(catalogSections['models'] as Record<string, ModelRecord>)['turbo']!,
      overrides: { fold: true },
    };
    const { host, catalog } = createHost(sections);
    try {
      const items = await catalog.listModels();
      expect(items.find((item) => item.model === 'turbo')?.fold).toBe(true);
      expect(items.find((item) => item.model === 'k2')?.fold).toBe(false);
    } finally {
      host.dispose();
    }
  });

  it('projects upgrade metadata from the model config', async () => {
    const sections = structuredClone(catalogSections);
    (sections['models'] as Record<string, ModelRecord>)['k2'] = {
      ...(catalogSections['models'] as Record<string, ModelRecord>)['k2'],
      upgrade: {
        model: 'turbo',
        migrationMarkdown: 'Use {model_to}',
        retirementAt: '2030-01-01T00:00:00Z',
      },
    };
    const { host, catalog } = createHost(sections);
    try {
      const [k2] = await catalog.listModels();
      expect(k2).toMatchObject({
        model: 'k2',
        upgrade: {
          model: 'turbo',
          migration_markdown: 'Use {model_to}',
          retirement_at: '2030-01-01T00:00:00Z',
        },
      });
    } finally {
      host.dispose();
    }
  });

  it('projects official Anthropic effort metadata inferred from the model name', async () => {
    const sections = structuredClone(catalogSections);
    (sections['providers'] as Record<string, ProviderConfig>)['anthropic'] = { type: 'anthropic' };
    (sections['models'] as Record<string, ModelRecord>)['opus'] = {
      provider: 'anthropic',
      model: 'claude-opus-4-6',
      maxContextSize: 200000,
    };
    const { host, catalog } = createHost(sections);
    try {
      const opus = (await catalog.listModels()).find((model) => model.model === 'opus');
      expect(opus).toMatchObject({
        capabilities: ['thinking'],
        support_efforts: ['low', 'medium', 'high', 'max'],
        default_effort: 'high',
      });
    } finally {
      host.dispose();
    }
  });

  it('projects latest Opus efforts for unknown Claude-marked Anthropic-compatible models', async () => {
    const sections = structuredClone(catalogSections);
    (sections['providers'] as Record<string, ProviderConfig>)['custom'] = { type: 'anthropic' };
    (sections['models'] as Record<string, ModelRecord>)['compatible'] = {
      provider: 'custom',
      model: 'custom-claude-model',
      maxContextSize: 128000,
    };
    const { host, catalog } = createHost(sections);
    try {
      const compatible = (await catalog.listModels()).find((model) => model.model === 'compatible');
      expect(compatible).toMatchObject({
        capabilities: ['thinking'],
        support_efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        default_effort: 'high',
      });
    } finally {
      host.dispose();
    }
  });

  it('does not project fallback efforts for clearly non-Claude Anthropic-compatible models', async () => {
    const sections = structuredClone(catalogSections);
    (sections['providers'] as Record<string, ProviderConfig>)['custom'] = { type: 'anthropic' };
    (sections['models'] as Record<string, ModelRecord>)['compatible'] = {
      provider: 'custom',
      model: 'compatible-model',
      maxContextSize: 128000,
    };
    const { host, catalog } = createHost(sections);
    try {
      const compatible = (await catalog.listModels()).find((model) => model.model === 'compatible');
      expect(compatible?.capabilities).toBeUndefined();
      expect(compatible?.support_efforts).toBeUndefined();
      expect(compatible?.default_effort).toBeUndefined();
    } finally {
      host.dispose();
    }
  });

  it('projects latest Opus efforts for a flat providerless Claude-marked Anthropic model', async () => {
    const { host, catalog } = createHost({
      providers: {},
      models: {
        compatible: {
          model: 'custom-claude-model',
          baseUrl: 'https://anthropic.example.test',
          protocol: 'anthropic',
          maxContextSize: 128000,
        },
      },
    });
    try {
      const compatible = (await catalog.listModels()).find((model) => model.model === 'compatible');
      expect(compatible).toMatchObject({
        capabilities: ['thinking'],
        support_efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        default_effort: 'high',
      });
    } finally {
      host.dispose();
    }
  });

  it('does not project fallback efforts for a flat providerless non-Claude Anthropic model', async () => {
    const { host, catalog } = createHost({
      providers: {},
      models: {
        compatible: {
          model: 'compatible-model',
          baseUrl: 'https://anthropic.example.test',
          protocol: 'anthropic',
          maxContextSize: 128000,
        },
      },
    });
    try {
      const compatible = (await catalog.listModels()).find((model) => model.model === 'compatible');
      expect(compatible?.capabilities).toBeUndefined();
      expect(compatible?.support_efforts).toBeUndefined();
      expect(compatible?.default_effort).toBeUndefined();
    } finally {
      host.dispose();
    }
  });

  it('does not project fallback efforts for unknown Kimi-managed Anthropic models', async () => {
    const sections = structuredClone(catalogSections);
    (sections['models'] as Record<string, ModelRecord>)['compatible'] = {
      provider: 'kimi',
      protocol: 'anthropic',
      model: 'compatible-model',
      maxContextSize: 128000,
    };
    const { host, catalog } = createHost(sections);
    try {
      const compatible = (await catalog.listModels()).find((model) => model.model === 'compatible');
      expect(compatible).toMatchObject({ provider: 'kimi', model: 'compatible' });
      expect(compatible?.capabilities).toBeUndefined();
      expect(compatible?.support_efforts).toBeUndefined();
      expect(compatible?.default_effort).toBeUndefined();
    } finally {
      host.dispose();
    }
  });

  it('projects effort fields from overrides when present', async () => {
    const sections = structuredClone(catalogSections);
    (sections['models'] as Record<string, ModelRecord>)['k2'] = {
      ...(catalogSections['models'] as Record<string, ModelRecord>)['k2'],
      supportEfforts: ['low', 'high'],
      defaultEffort: 'high',
      overrides: { supportEfforts: ['low', 'high', 'max'], defaultEffort: 'max' },
    };
    const { host, catalog } = createHost(sections);
    try {
      const [k2] = await catalog.listModels();
      expect(k2).toMatchObject({
        support_efforts: ['low', 'high', 'max'],
        default_effort: 'max',
      });
    } finally {
      host.dispose();
    }
  });

  it('drops a default effort the overridden effort list no longer offers and caps the input limit at the context size', async () => {
    const sections = structuredClone(catalogSections);
    (sections['models'] as Record<string, ModelRecord>)['k2'] = {
      ...(catalogSections['models'] as Record<string, ModelRecord>)['k2'],
      supportEfforts: ['low', 'high'],
      defaultEffort: 'high',
      maxContextSize: 1000,
      overrides: { supportEfforts: ['low', 'max'], maxInputSize: 5000 },
    };
    const { host, catalog } = createHost(sections);
    try {
      const [k2] = await catalog.listModels();
      expect(k2?.support_efforts).toEqual(['low', 'max']);
      expect(k2?.default_effort).not.toBe('high');
      const { spec } = catalog.get('k2');
      expect([spec.maxInputSize, spec.maxContextSize]).toEqual([1000, 1000]);
    } finally {
      host.dispose();
    }
  });

  it('falls back to the config projection for models that fail materialization', async () => {
    const { host, catalog } = createHost({
      providers: {},
      models: {
        bad: {
          model: 'bad-model',
          baseUrl: 'https://x.test/v1',
          apiKey: 'sk',
          oauth: { storage: 'file', key: 'oauth/bad' },
          maxContextSize: 1000,
          displayName: 'Bad',
        },
      },
    });
    try {
      await expect(catalog.listModels()).resolves.toEqual([
        { provider: '', model: 'bad', display_name: 'Bad', max_context_size: 1000, fold: false },
      ]);
    } finally {
      host.dispose();
    }
  });

  it('lists providers with per-provider models, default model, and credential state', async () => {
    const { host, catalog } = createHost(catalogSections);
    try {
      await expect(catalog.listProviders()).resolves.toEqual([
        {
          id: 'kimi',
          type: 'kimi',
          base_url: 'https://api.example.test/v1',
          default_model: 'k2',
          has_api_key: true,
          status: 'connected',
          models: ['k2', 'turbo'],
        },
        {
          id: 'openai',
          type: 'openai',
          has_api_key: false,
          status: 'unconfigured',
          models: ['gpt4o'],
        },
      ]);
    } finally {
      host.dispose();
    }
  });

  it('detects env-bag credentials through the vendor endpoint declarations', async () => {
    const { host, catalog } = createHost({
      providers: {
        kimi: { type: 'kimi', env: { KIMI_API_KEY: 'kimi-env-key' } },
        claude: { type: 'anthropic', env: { ANTHROPIC_API_KEY: 'anthropic-env-key' } },
        empty: { type: 'openai' },
      },
      models: {},
    });
    try {
      const providers = await catalog.listProviders();
      const byId = Object.fromEntries(providers.map((p) => [p.id, p]));
      expect(byId['kimi']).toMatchObject({ has_api_key: true, status: 'connected' });
      expect(byId['claude']).toMatchObject({ has_api_key: true, status: 'connected' });
      expect(byId['empty']).toMatchObject({ has_api_key: false, status: 'unconfigured' });
    } finally {
      host.dispose();
    }
  });

  it('marks an OAuth provider connected when a cached token exists', async () => {
    const { host, catalog } = createHost(
      {
        providers: { acme: { type: 'kimi', oauth: { storage: 'file', key: 'oauth/acme' } } },
        models: {},
      },
      stubModelOAuthTokens(undefined, 'cached-token'),
    );
    try {
      const [provider] = await catalog.listProviders();
      expect(provider).toMatchObject({ id: 'acme', has_api_key: false, status: 'connected' });
    } finally {
      host.dispose();
    }
  });

  it('gets a single provider by id and reports provider.not_found for an unknown one', async () => {
    const { host, catalog } = createHost(catalogSections);
    try {
      await expect(catalog.getProvider('kimi')).resolves.toMatchObject({
        id: 'kimi',
        default_model: 'k2',
        models: ['k2', 'turbo'],
      });
      await expect(catalog.getProvider('missing')).rejects.toSatisfy(
        (error) => isError2(error) && error.code === 'provider.not_found',
      );
      expect(isErrorCode('provider.not_found')).toBe(true);
      expect(isErrorCode('model.not_found')).toBe(true);
    } finally {
      host.dispose();
    }
  });
});

describe('ProviderCatalogService setDefaultModel', () => {
  it('moves the registry default pointer and returns the wire model', async () => {
    const { host, models, catalog } = createHost(catalogSections);
    try {
      await expect(catalog.setDefaultModel('turbo')).resolves.toEqual({
        default_model: 'turbo',
        model: {
          provider: 'kimi',
          model: 'turbo',
          display_name: 'Kimi Turbo',
          max_context_size: 32768,
          fold: false,
        },
      });
      expect(models.getDefaultModelId()).toBe('turbo');
    } finally {
      host.dispose();
    }
  });

  it('throws model.not_found for an unknown model', async () => {
    const { host, catalog } = createHost(catalogSections);
    try {
      await expect(catalog.setDefaultModel('missing')).rejects.toSatisfy(
        (error) => isError2(error) && error.code === 'model.not_found',
      );
    } finally {
      host.dispose();
    }
  });

  it('rejects a model that fails materialization', async () => {
    const { host, models, catalog } = createHost({
      providers: {},
      models: {
        bad: {
          model: 'bad-model',
          baseUrl: 'https://x.test/v1',
          apiKey: 'sk',
          oauth: { storage: 'file', key: 'oauth/bad' },
        },
      },
    });
    try {
      await expect(catalog.setDefaultModel('bad')).rejects.toThrow();
      expect(models.getDefaultModelId()).toBeUndefined();
    } finally {
      host.dispose();
    }
  });
});
