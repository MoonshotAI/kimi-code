import { describe, expect, it } from 'vitest';

import { ENV_MODEL_PROVIDER_KEY } from '#/features/providerCatalog/config/configSection';
import { ENV_MODEL_ALIAS_KEY, kimiModelEnvOverlay } from '#/features/providerCatalog/config/envOverlay';

type Env = Record<string, string>;

function apply(effective: Record<string, unknown>, env: Env): readonly string[] {
  return kimiModelEnvOverlay.apply(effective, (name) => env[name], (_domain, value) => value);
}

describe('kimiModelEnvOverlay.apply', () => {
  it('does nothing with no KIMI_MODEL_* env', () => {
    const effective: Record<string, unknown> = {};
    expect(apply(effective, {})).toEqual([]);
    expect(effective).toEqual({});
  });

  it('applies only modelOverrides when KIMI_MODEL_NAME is unset', () => {
    const effective: Record<string, unknown> = {};
    const changed = apply(effective, {
      KIMI_MODEL_TEMPERATURE: '0.7',
      KIMI_MODEL_TOP_P: '0.95',
      KIMI_MODEL_THINKING_KEEP: 'all',
      KIMI_MODEL_MAX_COMPLETION_TOKENS: '8192',
      KIMI_CODE_MODEL_STREAM: 'false',
    });
    expect(changed).toEqual(['modelOverrides']);
    expect(effective['modelOverrides']).toEqual({
      temperature: 0.7,
      topP: 0.95,
      thinkingKeep: 'all',
      maxCompletionTokens: 8192,
      stream: false,
    });
  });

  it.each<{
    label: string;
    initial: Record<string, unknown>;
    env: Env;
    expectedChanged: readonly string[];
    expectedOverrides: Record<string, unknown>;
  }>([
    {
      label: 'stream env overrides file stream and keeps file temperature',
      initial: { modelOverrides: { temperature: 0.2, stream: true } },
      env: { KIMI_CODE_MODEL_STREAM: '0' },
      expectedChanged: ['modelOverrides'],
      expectedOverrides: { temperature: 0.2, stream: false },
    },
    {
      label: 'stream env true overrides file stream false',
      initial: { modelOverrides: { stream: false } },
      env: { KIMI_CODE_MODEL_STREAM: 'true' },
      expectedChanged: ['modelOverrides'],
      expectedOverrides: { stream: true },
    },
    {
      label: 'temperature env keeps file stream false',
      initial: { modelOverrides: { stream: false, topP: 0.8 } },
      env: { KIMI_MODEL_TEMPERATURE: '0.5' },
      expectedChanged: ['modelOverrides'],
      expectedOverrides: { temperature: 0.5, topP: 0.8, stream: false },
    },
    {
      label: 'unset env leaves file modelOverrides untouched',
      initial: { modelOverrides: { stream: false } },
      env: {},
      expectedChanged: [],
      expectedOverrides: { stream: false },
    },
  ])('merges modelOverrides field by field: $label', ({ initial, env, expectedChanged, expectedOverrides }) => {
    const effective: Record<string, unknown> = structuredClone(initial);
    const changed = apply(effective, env);
    expect(changed).toEqual(expectedChanged);
    expect(effective['modelOverrides']).toEqual(expectedOverrides);
  });

  it('synthesizes the env model, selects it, and defaults the provider through the registry', () => {
    const effective: Record<string, unknown> = {};
    const changed = apply(effective, { KIMI_MODEL_NAME: 'kimi-k2-custom' });
    expect(changed).toEqual(
      expect.arrayContaining(['models', 'providers', 'defaultModel']),
    );
    expect((effective['models'] as Record<string, unknown>)[ENV_MODEL_ALIAS_KEY]).toEqual({
      provider: ENV_MODEL_PROVIDER_KEY,
      model: 'kimi-k2-custom',
      maxContextSize: 262144,
      capabilities: ['image_in', 'thinking'],
    });
    expect((effective['providers'] as Record<string, unknown>)[ENV_MODEL_PROVIDER_KEY]).toEqual({
      type: 'kimi',
      baseUrl: 'https://api.moonshot.ai/v1',
    });
    expect(effective['defaultModel']).toBe(ENV_MODEL_ALIAS_KEY);
  });

  it('honors the vendor endpoint env chain for the default baseUrl', () => {
    const effective: Record<string, unknown> = {};
    apply(effective, {
      KIMI_MODEL_NAME: 'kimi-k2-custom',
      KIMI_BASE_URL: 'https://kimi-proxy.example.test/v1',
    });
    expect((effective['providers'] as Record<string, unknown>)[ENV_MODEL_PROVIDER_KEY]).toEqual({
      type: 'kimi',
      baseUrl: 'https://kimi-proxy.example.test/v1',
    });
  });

  it('keeps an existing env-provider type and baseUrl untouched', () => {
    const effective: Record<string, unknown> = {
      providers: {
        [ENV_MODEL_PROVIDER_KEY]: { type: 'openai', baseUrl: 'https://proxy.example.test/v1' },
      },
    };
    const changed = apply(effective, { KIMI_MODEL_NAME: 'my-model' });
    expect(changed).not.toContain('providers');
    expect((effective['providers'] as Record<string, unknown>)[ENV_MODEL_PROVIDER_KEY]).toEqual({
      type: 'openai',
      baseUrl: 'https://proxy.example.test/v1',
    });
  });

  it('parses the optional model fields and validates their shapes', () => {
    const effective: Record<string, unknown> = {};
    apply(effective, {
      KIMI_MODEL_NAME: 'my-model',
      KIMI_MODEL_MAX_CONTEXT_SIZE: '131072',
      KIMI_MODEL_MAX_OUTPUT_SIZE: '4096',
      KIMI_MODEL_CAPABILITIES: 'image_in, tool_use',
      KIMI_MODEL_DISPLAY_NAME: 'Mine',
      KIMI_MODEL_REASONING_KEY: 'reasoning_content',
      KIMI_MODEL_ADAPTIVE_THINKING: 'true',
      KIMI_CODE_MODEL_STREAM: 'off',
    });
    expect((effective['models'] as Record<string, unknown>)[ENV_MODEL_ALIAS_KEY]).toEqual({
      provider: ENV_MODEL_PROVIDER_KEY,
      model: 'my-model',
      maxContextSize: 131072,
      maxOutputSize: 4096,
      capabilities: ['image_in', 'tool_use'],
      displayName: 'Mine',
      reasoningKey: 'reasoning_content',
      adaptiveThinking: true,
    });
    expect(effective['modelOverrides']).toEqual({ stream: false });

    expect(() => apply({}, { KIMI_MODEL_NAME: 'm', KIMI_MODEL_MAX_CONTEXT_SIZE: 'abc' })).toThrowError(
      /KIMI_MODEL_MAX_CONTEXT_SIZE must be a positive integer/,
    );
    expect(() => apply({}, { KIMI_MODEL_TEMPERATURE: 'hot' })).toThrowError(
      /KIMI_MODEL_TEMPERATURE must be a number/,
    );
    expect(() => apply({}, { KIMI_CODE_MODEL_STREAM: 'maybe' })).toThrow(
      /KIMI_CODE_MODEL_STREAM must be a boolean/,
    );
  });
});

describe('kimiModelEnvOverlay.strip', () => {
  it('removes the synthesized values on the write path and strips only env-bound override fields', () => {
    const strip = kimiModelEnvOverlay.strip!;
    expect(
      strip('models', { keep: { model: 'a' }, [ENV_MODEL_ALIAS_KEY]: { model: 'b' } }, {}),
    ).toEqual({ keep: { model: 'a' } });
    expect(strip('defaultModel', ENV_MODEL_ALIAS_KEY, { default_model: 'raw-default' })).toBe(
      'raw-default',
    );
    expect(strip('defaultModel', 'other-model', {})).toBe('other-model');

    const noEnv = () => undefined;
    expect(strip('modelOverrides', { temperature: 1, stream: false }, {}, noEnv)).toEqual({
      temperature: 1,
      stream: false,
    });

    const env: Env = { KIMI_MODEL_TEMPERATURE: '0.7', KIMI_CODE_MODEL_STREAM: 'false' };
    const getEnv = (name: string) => env[name];
    expect(
      strip(
        'modelOverrides',
        { temperature: 0.7, topP: 0.9, stream: false },
        { model_overrides: { top_p: 0.9, stream: true } },
        getEnv,
      ),
    ).toEqual({ topP: 0.9, stream: true });
    expect(
      strip('modelOverrides', { temperature: 0.7, stream: false }, {}, getEnv),
    ).toBeUndefined();
    expect(
      strip('modelOverrides', { stream: false }, {}, (name) =>
        name === 'KIMI_CODE_MODEL_STREAM' ? 'maybe' : undefined,
      ),
    ).toEqual({ stream: false });
    expect(strip('providers', { p: { type: 'kimi' } }, {})).toEqual({ p: { type: 'kimi' } });
  });
});
