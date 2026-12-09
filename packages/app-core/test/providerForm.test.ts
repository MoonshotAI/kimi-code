import { describe, expect, it } from 'vitest';
import {
  buildAddProviderInput,
  buildUpdateProviderInput,
  emptyModelRow,
  formatKeyValueLines,
  importedProviderDisplayName,
  parseKeyValueLines,
  isManagedOAuthProvider,
  PROVIDER_TYPES,
  providerIdFromName,
  providerModelRows,
  validateProviderForm,
  type ModelRow,
  type ProviderFormState,
} from '../src/lib/providerForm';

function modelRow(overrides: Partial<ModelRow> = {}): ModelRow {
  return {
    model: 'gpt-4.1',
    maxContextSize: '1047576',
    displayName: '',
    capabilities: ['tool_use', 'thinking'],
    supportEfforts: [],
    adaptiveThinking: true,
    baseUrl: '',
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

  it('rejects an API key and an API key environment variable together', () => {
    expect(validateProviderForm(validForm({ apiKeyEnv: 'OPENAI_API_KEY' }))).toBe(
      'credentialConflict',
    );
    expect(validateProviderForm(validForm({ apiKey: ' ', apiKeyEnv: 'OPENAI_API_KEY' }))).toBeNull();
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

  it('rejects a default model that is not one of the model rows', () => {
    expect(validateProviderForm(validForm({ defaultModel: 'gpt-4.1' }))).toBeNull();
    expect(validateProviderForm(validForm({ defaultModel: 'missing' }))).toBe(
      'defaultModelUnknown',
    );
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
        { model: 'gpt-4.1', maxContextSize: 1047576, baseUrl: '' },
        {
          model: 'gpt-4.1-mini',
          maxContextSize: 1047576,
          displayName: 'Mini',
          capabilities: ['tool_use', 'thinking'],
          adaptiveThinking: true,
          baseUrl: '',
        },
      ],
    });
  });
});

describe('provider credentials and advanced model fields', () => {
  it('round-trips key=value lines and ignores blank or malformed lines', () => {
    expect(formatKeyValueLines({ 'X-A': '1', REGION: 'eu' })).toBe('X-A=1\nREGION=eu');
    expect(parseKeyValueLines('X-A=1\n\n malformed \nREGION = eu ')).toEqual({
      'X-A': '1',
      REGION: 'eu',
    });
    expect(parseKeyValueLines('')).toBeUndefined();
    expect(formatKeyValueLines(undefined)).toBe('');
  });

  it('sends the api key env, custom headers, env, and advanced model fields', () => {
    const input = buildAddProviderInput(
      validForm({
        apiKeyEnv: ' OPENAI_API_KEY ',
        customHeaders: 'X-A=1',
        env: 'REGION=eu',
        models: [
          modelRow({
            maxInputSize: 120000,
            maxOutputSize: 16000,
            defaultEffort: 'medium',
            offEffort: 'none',
            protocol: 'anthropic',
          }),
        ],
      }),
    );
    expect(input).toMatchObject({
      apiKeyEnv: 'OPENAI_API_KEY',
      customHeaders: { 'X-A': '1' },
      env: { REGION: 'eu' },
      models: [
        {
          maxInputSize: 120000,
          maxOutputSize: 16000,
          defaultEffort: 'medium',
          offEffort: 'none',
          protocol: 'anthropic',
        },
      ],
    });
  });

  it('clears stored headers and env only after they were loaded and emptied', () => {
    const withExtras = {
      id: 'p',
      type: 'openai',
      hasApiKey: true,
      status: 'connected' as const,
      customHeaders: { 'X-A': '1' },
      env: { REGION: 'eu' },
    };
    expect(
      buildUpdateProviderInput(
        { id: 'p', displayName: 'p', type: 'openai', apiKey: '', baseUrl: '', models: [modelRow()] },
        withExtras,
      ),
    ).toMatchObject({ customHeaders: {}, env: {} });
    expect(
      buildUpdateProviderInput(
        { id: 'p', displayName: 'p', type: 'openai', apiKey: '', baseUrl: '', models: [modelRow()] },
        { id: 'p', type: 'openai', hasApiKey: true, status: 'connected' },
      ),
    ).not.toHaveProperty('customHeaders');
  });

  it('keeps the advanced model fields through a provider save', () => {
    const rows = providerModelRows(
      { id: 'p', type: 'anthropic', hasApiKey: true, status: 'connected' },
      {
        'p/m': {
          provider: 'p',
          model: 'm',
          maxContextSize: 1000,
          maxInputSize: 800,
          maxOutputSize: 200,
          defaultEffort: 'high',
          offEffort: 'none',
        },
      },
    );
    expect(rows[0]).toMatchObject({
      maxInputSize: 800,
      maxOutputSize: 200,
      defaultEffort: 'high',
      offEffort: 'none',
    });
    const input = buildUpdateProviderInput(
      { id: 'p', displayName: 'p', type: 'anthropic', apiKey: '', baseUrl: '', models: rows },
      { id: 'p', type: 'anthropic', hasApiKey: true, status: 'connected' },
    );
    expect(input.models[0]).toMatchObject({
      maxInputSize: 800,
      maxOutputSize: 200,
      defaultEffort: 'high',
      offEffort: 'none',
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

  it('adds a numeric suffix until the id is free', () => {
    expect(providerIdFromName('openai', new Set(['openai', 'openai-2']))).toBe('openai-3');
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

  it('sends the explicit default model and clears it when the field is emptied', () => {
    expect(
      buildUpdateProviderInput(validForm({ defaultModel: 'gpt-4.1' }), existing, {
        existingDefaultModel: 'my-openai/gpt-4.1',
      }).defaultModel,
    ).toBe('gpt-4.1');
    expect(
      buildUpdateProviderInput(validForm(), existing, {
        existingDefaultModel: 'my-openai/gpt-4.1',
      }).defaultModel,
    ).toBeNull();
    expect(buildUpdateProviderInput(validForm(), existing).defaultModel).toBeUndefined();
    expect(
      buildUpdateProviderInput(
        validForm({ defaultModel: 'openai/gpt-4o', models: [modelRow({ model: 'openai/gpt-4o' })] }),
        existing,
      ).defaultModel,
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
        baseUrl: '',
      },
    ]);
  });

  it('keeps a per-model endpoint through a form round trip', () => {
    const rows = providerModelRows(provider, {
      'mock/kimi-highspeed': {
        provider: 'mock-anthropic',
        model: 'mock kimi',
        maxContextSize: 262144,
        protocol: 'openai_responses',
        baseUrl: 'https://gateway.example.test/v1',
      },
      'mock/plain': { provider: 'mock-anthropic', model: 'plain', maxContextSize: 1000 },
    });
    expect(rows.map((row) => row.baseUrl)).toEqual(['https://gateway.example.test/v1', '']);

    const input = buildUpdateProviderInput(
      {
        id: provider.id,
        displayName: 'Renamed',
        type: 'anthropic',
        apiKey: '',
        baseUrl: 'https://api.example.test/v1',
        models: rows,
      },
      provider,
    );
    expect(input.models[0]).toMatchObject({
      model: 'mock kimi',
      protocol: 'openai_responses',
      baseUrl: 'https://gateway.example.test/v1',
    });
    expect(input.models[1]?.baseUrl).toBe('');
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
      {
        model: '',
        maxContextSize: '',
        displayName: '',
        capabilities: [],
        supportEfforts: [],
        baseUrl: '',
      },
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
      baseUrl: '',
    });
  });
});
