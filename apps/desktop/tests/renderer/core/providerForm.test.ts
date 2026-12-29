import { describe, expect, it } from 'vitest';
import type { AppCatalogModel, AppCatalogProvider } from '../../../src/renderer/core/api/types';
import {
  applyCatalogDefaults,
  buildAddProviderInput,
  buildUpdateProviderInput,
  catalogModelToRow,
  emptyModelRow,
  findCatalogModel,
  flattenCatalogModels,
  importedProviderDisplayName,
  isManagedOAuthProvider,
  normalizeEfforts,
  PROVIDER_TYPES,
  providerIdFromName,
  providerModelRows,
  setManagedCapabilities,
  validateProviderForm,
  type ModelRow,
  type ProviderFormState,
} from '../../../src/renderer/core/lib/providerForm';

function modelRow(overrides: Partial<ModelRow> = {}): ModelRow {
  return {
    model: 'gpt-4.1',
    maxContextSize: '1047576',
    displayName: '',
    capabilities: ['tool_use', 'thinking'],
    supportEfforts: [],
    adaptiveThinking: true,
    ...overrides,
  };
}

function validForm(overrides: Partial<ProviderFormState> = {}): ProviderFormState {
  return {
    id: 'my-openai',
    displayName: 'my-openai',
    type: 'openai',
    apiKey: 'sk-test',
    baseUrl: 'https://api.openai.com/v1',
    models: [modelRow()],
    ...overrides,
  };
}

describe('PROVIDER_TYPES', () => {
  it('matches the daemon wire protocols', () => {
    expect(PROVIDER_TYPES).toEqual([
      'kimi',
      'openai',
      'openai_responses',
      'anthropic',
      'google-genai',
      'vertexai',
    ]);
  });
});

describe('validateProviderForm', () => {
  it('accepts a valid form', () => {
    expect(validateProviderForm(validForm())).toBeNull();
  });

  it('requires the provider id', () => {
    expect(validateProviderForm(validForm({ id: '  ' }))).toBe('idRequired');
  });

  it('enforces the server id pattern', () => {
    expect(validateProviderForm(validForm({ id: 'bad!id' }))).toBe('idInvalid');
    expect(validateProviderForm(validForm({ id: '-lead-dash' }))).toBe('idInvalid');
    expect(validateProviderForm(validForm({ id: 'ok-id_2' }))).toBeNull();
    expect(validateProviderForm(validForm({ id: '测试 Kimi' }))).toBeNull();
    expect(validateProviderForm(validForm({ id: 'My OpenAI' }))).toBeNull();
  });

  it('accepts any non-empty name and checks the id only while creating', () => {
    expect(validateProviderForm(validForm({ displayName: 'My gateway (EU) / prod!' }))).toBeNull();
    expect(validateProviderForm(validForm({ displayName: '  ' }))).toBe('nameRequired');
    expect(validateProviderForm(validForm({ displayName: '  ' }), { editing: true })).toBe('nameRequired');
    expect(validateProviderForm(validForm({ id: 'bad!id' }), { editing: true })).toBeNull();
  });

  it('requires the api key and base url only when the caller asks (add path)', () => {
    expect(
      validateProviderForm(validForm({ apiKey: '  ' }), { requireApiKey: true, requireBaseUrl: true }),
    ).toBe('apiKeyRequired');
    expect(
      validateProviderForm(validForm({ baseUrl: ' ' }), { requireApiKey: true, requireBaseUrl: true }),
    ).toBe('baseUrlRequired');
    expect(validateProviderForm(validForm({ apiKey: '  ', baseUrl: ' ' }))).toBeNull();
  });

  it('requires at least one model row with a model id', () => {
    expect(validateProviderForm(validForm({ models: [] }))).toBe('modelRequired');
    expect(
      validateProviderForm(validForm({ models: [modelRow({ model: ' ', maxContextSize: '128000' })] })),
    ).toBe('modelRequired');
  });

  it('requires a positive integer max context size', () => {
    const withSize = (maxContextSize: string) =>
      validateProviderForm(validForm({ models: [modelRow({ maxContextSize })] }));
    expect(withSize('')).toBe('contextSizeRequired');
    expect(withSize('abc')).toBe('contextSizeInvalid');
    expect(withSize('12.5')).toBe('contextSizeInvalid');
    expect(withSize('0')).toBe('contextSizeInvalid');
    expect(withSize('128000')).toBeNull();
  });
});

describe('buildAddProviderInput', () => {
  it('trims fields, parses the context size, and drops blank optionals', () => {
    const input = buildAddProviderInput(
      validForm({
        id: ' my-openai ',
        apiKey: '  ',
        baseUrl: ' ',
        models: [
          modelRow({ model: ' gpt-4.1 ', displayName: ' ', capabilities: [], adaptiveThinking: undefined }),
          modelRow({ model: 'gpt-4.1-mini', displayName: ' Mini ' }),
        ],
      }),
    );
    expect(input).toEqual({
      id: 'my-openai',
      type: 'openai',
      models: [
        { model: 'gpt-4.1', maxContextSize: 1047576 },
        {
          model: 'gpt-4.1-mini',
          maxContextSize: 1047576,
          displayName: 'Mini',
          capabilities: ['tool_use', 'thinking'],
          adaptiveThinking: true,
        },
      ],
    });
  });
});

describe('providerIdFromName', () => {
  const none = new Set<string>();

  it('keeps letters, digits and spaces and drops the other characters', () => {
    expect(providerIdFromName('My Gateway (EU) / prod!', none)).toBe('My Gateway EU prod');
    expect(providerIdFromName('我的网关', none)).toBe('我的网关');
    expect(providerIdFromName(' -_lead ', none)).toBe('lead');
  });

  it('falls back when nothing usable is left and stays empty for an empty name', () => {
    expect(providerIdFromName('🚀', none)).toBe('provider');
    expect(providerIdFromName('  ', none)).toBe('');
  });

  it('appends a random suffix when the id is already taken', () => {
    const id = providerIdFromName('openai', new Set(['openai']));
    expect(id).toMatch(/^openai-[\da-f]{8}$/);
    expect(providerIdFromName('openai', new Set(['openai', id]))).not.toBe(id);
  });
});

describe('importedProviderDisplayName', () => {
  it('sends a name that differs from the id and omits one that matches it for a new provider', () => {
    expect(importedProviderDisplayName(' DeepSeek (CN) ', 'DeepSeek', { existing: false, nameEdited: false })).toBe(
      'DeepSeek (CN)',
    );
    expect(importedProviderDisplayName('DeepSeek', 'DeepSeek', { existing: false, nameEdited: false })).toBeUndefined();
  });

  it('keeps the name of a provider being overwritten unless the user edited it', () => {
    expect(importedProviderDisplayName('DeepSeek (CN)', 'DeepSeek', { existing: true, nameEdited: false })).toBeUndefined();
    expect(importedProviderDisplayName('Work', 'DeepSeek', { existing: true, nameEdited: true })).toBe('Work');
    expect(importedProviderDisplayName('DeepSeek', 'DeepSeek', { existing: true, nameEdited: true })).toBe('');
  });
});

describe('buildAddProviderInput display name', () => {
  it('sends the name only when it differs from the id', () => {
    expect(buildAddProviderInput(validForm({ displayName: ' My OpenAI ' })).displayName).toBe('My OpenAI');
    expect(buildAddProviderInput(validForm({ displayName: 'my-openai' }))).not.toHaveProperty('displayName');
  });
});

describe('buildUpdateProviderInput', () => {
  const existing = {
    id: 'my-openai',
    type: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1',
    hasApiKey: true,
    status: 'connected' as const,
  };

  it('omits a blank api key (keep the stored one) and a blank base url', () => {
    const input = buildUpdateProviderInput(validForm({ apiKey: ' ', baseUrl: '' }), existing);
    expect(input).not.toHaveProperty('apiKey');
    expect(input).not.toHaveProperty('baseUrl');
  });

  it('sends a blank api key as a clear once the stored key was loaded into the form', () => {
    const input = buildUpdateProviderInput(
      validForm({ apiKey: ' ' }),
      existing,
      { includeBlankApiKey: true },
    );
    expect(input.apiKey).toBe('');
  });

  it('sends a newly entered api key and the trimmed base url', () => {
    const input = buildUpdateProviderInput(
      validForm({ apiKey: ' sk-new ', baseUrl: ' https://gw.example.com/v1 ' }),
      existing,
    );
    expect(input.apiKey).toBe('sk-new');
    expect(input.baseUrl).toBe('https://gw.example.com/v1');
  });

  it('sends the edited name as the display name and never renames the provider key', () => {
    const renamed = buildUpdateProviderInput(validForm({ displayName: ' My Gateway ' }), existing);
    expect(renamed.displayName).toBe('My Gateway');
    expect(renamed).not.toHaveProperty('newId');
    expect(buildUpdateProviderInput(validForm({ displayName: 'my-openai' }), existing).displayName).toBe('');
  });

  it('preserves the configured default model only while it matches a model row', () => {
    expect(
      buildUpdateProviderInput(validForm(), existing, {
        existingDefaultModel: 'my-openai/gpt-4.1',
      }).defaultModel,
    ).toBe('gpt-4.1');
    expect(
      buildUpdateProviderInput(
        validForm({ models: [modelRow({ model: 'gpt-4.1-mini' })] }),
        existing,
        { existingDefaultModel: 'my-openai/gpt-4.1' },
      ).defaultModel,
    ).toBeUndefined();
    expect(
      buildUpdateProviderInput(validForm(), {
        ...existing,
        defaultModel: 'my-openai/gpt-4.1',
      }).defaultModel,
    ).toBeUndefined();
    expect(
      buildUpdateProviderInput(validForm({ models: [modelRow({ model: 'openai/gpt-4o' })] }), existing, {
        existingDefaultModel: 'openrouter/openai/gpt-4o',
      }).defaultModel,
    ).toBe('openai/gpt-4o');
  });
});

describe('isManagedOAuthProvider', () => {
  it('flags only the fixed managed id + kimi type pair', () => {
    expect(isManagedOAuthProvider({ id: 'managed:kimi-code', type: 'kimi' })).toBe(true);
    expect(isManagedOAuthProvider({ id: 'managed:kimi-code', type: 'openai' })).toBe(false);
    expect(isManagedOAuthProvider({ id: 'my-kimi', type: 'kimi' })).toBe(false);
    expect(isManagedOAuthProvider({ id: 'my-openai', type: 'openai' })).toBe(false);
  });
});

describe('providerModelRows', () => {
  const provider = {
    id: 'mock-anthropic',
    type: 'anthropic',
    hasApiKey: true,
    status: 'connected' as const,
  };

  it('builds rows from config model records with bare model ids (never the alias)', () => {
    const rows = providerModelRows(provider, {
      'mock/kimi-highspeed': {
        provider: 'mock-anthropic',
        model: 'mock kimi',
        maxContextSize: 262144,
        displayName: 'Mock Anthropic (local)',
        capabilities: ['thinking', 'always_thinking', 'tool_use'],
        supportEfforts: ['low', 'max'],
        adaptiveThinking: true,
      },
      'other/x': { provider: 'other', model: 'x', max_context_size: 1 },
    });
    expect(rows).toEqual([
      {
        model: 'mock kimi',
        maxContextSize: '262144',
        displayName: 'Mock Anthropic (local)',
        capabilities: ['thinking', 'always_thinking', 'tool_use'],
        supportEfforts: ['low', 'max'],
        adaptiveThinking: true,
      },
    ]);
  });

  it('keeps a model protocol and output limit through a save that only renames the provider', () => {
    const rows = providerModelRows(provider, {
      'mock/kimi-highspeed': {
        provider: 'mock-anthropic',
        model: 'mock kimi',
        maxContextSize: 262144,
        protocol: 'openai_responses',
        maxOutputSize: 32000,
      },
      'mock/bogus': { provider: 'mock-anthropic', model: 'bogus', maxContextSize: 1000, protocol: 'unknown' },
    });
    expect(rows.map((row) => [row.protocol, row.maxOutputSize])).toEqual([
      ['openai_responses', 32000],
      [undefined, undefined],
    ]);

    const input = buildUpdateProviderInput(
      { id: provider.id, displayName: 'Renamed', type: 'anthropic', apiKey: '', baseUrl: 'https://api.example.test/v1', models: rows },
      provider,
    );
    expect(input.models[0]).toMatchObject({ model: 'mock kimi', protocol: 'openai_responses', maxOutputSize: 32000 });
    expect(input.models[1]).not.toHaveProperty('protocol');
  });

  it('shows the overridden model name so a save keeps the override', () => {
    const rows = providerModelRows(provider, {
      'mock/m': {
        provider: 'mock-anthropic',
        model: 'm',
        maxContextSize: 1000,
        displayName: 'Upstream',
        overrides: { displayName: 'Mine' },
      },
    });
    expect(rows[0]?.displayName).toBe('Mine');
  });

  it('ignores other providers and tolerates missing record fields', () => {
    expect(providerModelRows(provider, { 'a/b': { provider: 'other', model: 'b' } })).toEqual([]);
    expect(providerModelRows(provider, { 'a/b': { provider: 'mock-anthropic' } })).toEqual([
      { model: '', maxContextSize: '', displayName: '', capabilities: [], supportEfforts: [] },
    ]);
    expect(providerModelRows(provider, undefined)).toEqual([]);
  });
});

describe('emptyModelRow', () => {
  it('starts blank with tool_use + thinking on and adaptive thinking defaulted', () => {
    expect(emptyModelRow()).toEqual({
      model: '',
      maxContextSize: '',
      displayName: '',
      capabilities: ['tool_use', 'thinking'],
      supportEfforts: [],
      adaptiveThinking: true,
    });
  });
});

function catalogModel(overrides: Partial<AppCatalogModel> = {}): AppCatalogModel {
  return {
    id: 'kimi-k3',
    maxContextSize: 262144,
    reasoning: true,
    capabilities: ['image_in', 'video_in', 'thinking', 'tool_use', 'dynamically_loaded_tools'],
    maxOutputSize: 32768,
    supportEfforts: ['low', 'high', 'max'],
    ...overrides,
  };
}

function catalogProvider(id: string, models: AppCatalogModel[]): AppCatalogProvider {
  return {
    id,
    name: id,
    wireType: 'openai',
    baseUrl: null,
    guessed: false,
    needsBaseUrl: false,
    rejected: false,
    rejectReason: null,
    envKey: null,
    models,
  };
}

describe('catalogModelToRow', () => {
  it('carries thinking levels and max output so a later save does not clear them', () => {
    expect(catalogModelToRow(catalogModel())).toEqual({
      model: 'kimi-k3',
      maxContextSize: '262144',
      displayName: '',
      capabilities: ['image_in', 'video_in', 'thinking', 'tool_use', 'dynamically_loaded_tools'],
      supportEfforts: ['low', 'high', 'max'],
      adaptiveThinking: true,
      maxOutputSize: 32768,
    });
  });

  it('leaves both empty when the catalog has no data', () => {
    const row = catalogModelToRow(catalogModel({ maxOutputSize: undefined, supportEfforts: undefined }));
    expect(row.supportEfforts).toEqual([]);
    expect(row).not.toHaveProperty('maxOutputSize');
  });
});

describe('setManagedCapabilities', () => {
  it('only toggles image, video and dynamic tool tags and keeps every other tag', () => {
    expect(
      setManagedCapabilities(
        ['tool_use', 'image_in', 'always_thinking', 'audio_in'],
        new Set(['video_in', 'dynamically_loaded_tools']),
      ),
    ).toEqual(['tool_use', 'always_thinking', 'audio_in', 'video_in', 'dynamically_loaded_tools']);
  });

  it('keeps the position of tags that stay on', () => {
    expect(setManagedCapabilities(['image_in', 'tool_use'], new Set(['image_in']))).toEqual([
      'image_in',
      'tool_use',
    ]);
  });
});

describe('normalizeEfforts', () => {
  it('splits on ascii and full-width commas, trims, lowercases and dedupes in order', () => {
    expect(normalizeEfforts([' Low ', 'high,MAX', '，low', 'xhigh，', ''])).toEqual([
      'low',
      'high',
      'max',
      'xhigh',
    ]);
  });
});

describe('buildModels thinking levels', () => {
  it('adds thinking when levels are set and the row has neither thinking tag', () => {
    const input = buildAddProviderInput(
      validForm({ models: [modelRow({ capabilities: ['image_in'], supportEfforts: ['low', 'high'] })] }),
    );
    expect(input.models[0]?.capabilities).toEqual(['image_in', 'thinking']);
    expect(input.models[0]?.supportEfforts).toEqual(['low', 'high']);
  });

  it('does not add thinking to an always-thinking model', () => {
    const input = buildAddProviderInput(
      validForm({ models: [modelRow({ capabilities: ['always_thinking'], supportEfforts: ['high'] })] }),
    );
    expect(input.models[0]?.capabilities).toEqual(['always_thinking']);
  });

  it('omits cleared levels and max output so PUT removes them', () => {
    const input = buildUpdateProviderInput(
      validForm({ models: [modelRow({ supportEfforts: [], maxOutputSize: undefined })] }),
    );
    expect(input.models[0]).not.toHaveProperty('supportEfforts');
    expect(input.models[0]).not.toHaveProperty('maxOutputSize');
  });
});

describe('flattenCatalogModels', () => {
  it('puts the preferred provider first', () => {
    const models = flattenCatalogModels(
      [
        catalogProvider('openrouter', [catalogModel({ id: 'moonshotai/kimi-k3', maxOutputSize: 1 })]),
        catalogProvider('moonshotai', [catalogModel({ id: 'kimi-k3' })]),
      ],
      'moonshotai',
    );
    expect(models.map((model) => model.id)).toEqual(['kimi-k3', 'moonshotai/kimi-k3']);
  });
});

describe('findCatalogModel', () => {
  const models = [
    catalogModel({ id: 'moonshotai/kimi-k3', maxOutputSize: 1 }),
    catalogModel({ id: 'kimi-k3' }),
    catalogModel({ id: 'gpt-5' }),
  ];

  it('prefers an exact case-insensitive id match', () => {
    expect(findCatalogModel(models, ' Kimi-K3 ')?.id).toBe('kimi-k3');
  });

  it('falls back to the segment after the last slash', () => {
    expect(findCatalogModel(models, 'openai/gpt-5')?.id).toBe('gpt-5');
  });

  it('returns undefined for blank or unknown ids', () => {
    expect(findCatalogModel(models, '  ')).toBeUndefined();
    expect(findCatalogModel(models, 'my-local-model')).toBeUndefined();
  });
});

describe('applyCatalogDefaults', () => {
  it('fills blank context, max output, levels and the three capability tags', () => {
    const row = applyCatalogDefaults(
      { ...emptyModelRow(), model: 'kimi-k3' },
      catalogModel(),
      { capabilities: true },
    );
    expect(row).toMatchObject({
      maxContextSize: '262144',
      maxOutputSize: 32768,
      supportEfforts: ['low', 'high', 'max'],
      capabilities: ['tool_use', 'thinking', 'image_in', 'video_in', 'dynamically_loaded_tools'],
    });
  });

  it('keeps values the user already entered and leaves tags alone when asked', () => {
    const before = modelRow({
      maxContextSize: '1000',
      maxOutputSize: 2000,
      supportEfforts: ['medium'],
      capabilities: ['tool_use'],
    });
    const row = applyCatalogDefaults(before, catalogModel(), { capabilities: false });
    expect(row).toEqual(before);
    expect(row).not.toBe(before);
  });
});

describe('off effort and always-thinking', () => {
  it('carries the catalog off effort into the row and the saved model', () => {
    const row = catalogModelToRow(catalogModel({ offEffort: 'none' }));
    expect(row.offEffort).toBe('none');
    const input = buildAddProviderInput(validForm({ models: [row] }));
    expect(input.models[0]).toMatchObject({ supportEfforts: ['low', 'high', 'max'], offEffort: 'none' });
  });

  it('reads the stored off effort back from config', () => {
    const provider = { id: 'p', type: 'openai', models: [] } as unknown as Parameters<typeof providerModelRows>[0];
    const rows = providerModelRows(provider, {
      'p/m': { provider: 'p', model: 'm', maxContextSize: 1000, supportEfforts: ['low'], offEffort: 'none' },
    });
    expect(rows[0]?.offEffort).toBe('none');
  });

  it('fills the off effort with the levels and follows the catalog thinking tag on new rows', () => {
    const toggle = applyCatalogDefaults(
      { ...emptyModelRow(), model: 'kimi-k3' },
      catalogModel({ offEffort: 'none' }),
      { capabilities: true },
    );
    expect(toggle.offEffort).toBe('none');
    expect(toggle.capabilities).toContain('thinking');

    const always = applyCatalogDefaults(
      { ...emptyModelRow(), model: 'kimi-k3' },
      catalogModel({ capabilities: ['always_thinking', 'tool_use'] }),
      { capabilities: true },
    );
    expect(always.capabilities).toEqual(['tool_use', 'always_thinking']);
    expect(buildAddProviderInput(validForm({ models: [always] })).models[0]?.capabilities).toEqual([
      'tool_use',
      'always_thinking',
    ]);
  });

  it('keeps an existing off effort and thinking tag on rows it must not retag', () => {
    const before = modelRow({ supportEfforts: [], offEffort: 'minimal' });
    const row = applyCatalogDefaults(
      before,
      catalogModel({ offEffort: 'none', capabilities: ['always_thinking'] }),
      { capabilities: false },
    );
    expect(row.offEffort).toBe('minimal');
    expect(row.capabilities).toEqual(['tool_use', 'thinking']);
  });
});
