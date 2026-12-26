import { describe, expect, it } from 'vitest';

import {
  ProtocolSchema,
  type Protocol,
  type ProtocolAdapterConfig,
} from '#/features/providerCatalog/catalog/protocol/protocol';
import { protocolKeepsUnsignedThinking } from '#/features/providerCatalog/catalog/protocol/protocol-base';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

describe('ProtocolSchema', () => {
  it('accepts the four real wire protocols', () => {
    for (const protocol of [
      'anthropic',
      'openai',
      'openai_responses',
      'google-genai',
    ]) {
      expect(ProtocolSchema.parse(protocol)).toBe(protocol);
    }
  });

  it('rejects vendor names and unknown values', () => {
    expect(ProtocolSchema.safeParse('kimi').success).toBe(false);
    expect(ProtocolSchema.safeParse('vertexai').success).toBe(false);
    expect(ProtocolSchema.safeParse('azure').success).toBe(false);
    expect(ProtocolSchema.safeParse('').success).toBe(false);
    expect(ProtocolSchema.safeParse(42).success).toBe(false);
  });
});

describe('ProtocolAdapterConfig', () => {
  it('carries a free-form providerType string, unenumerated at parse time', () => {
    const config: ProtocolAdapterConfig = {
      protocol: 'openai',
      providerType: 'vendor-registered-elsewhere',
      modelName: 'vendor-model-1',
    };
    expect(config.providerType).toBe('vendor-registered-elsewhere');

    const withoutVendor: ProtocolAdapterConfig = {
      protocol: 'anthropic',
      modelName: 'claude-sonnet-4',
    };
    expect(withoutVendor.providerType).toBeUndefined();
  });
});

describe('IProviderCatalogService', () => {
  it('keeps the established DI identity', () => {
    expect(IProviderCatalogService.toString()).toBe('providerCatalogService');
  });
});

describe('protocolKeepsUnsignedThinking', () => {
  it.for<{ protocol: Protocol | undefined; modelName: string; expected: boolean }>([
    { protocol: 'anthropic', modelName: 'claude-opus-4-5', expected: false },
    { protocol: 'anthropic', modelName: 'claude-sonnet-9-9', expected: false },
    { protocol: 'anthropic', modelName: 'deepseek-v4', expected: true },
    { protocol: 'openai_responses', modelName: 'gpt-5.2', expected: false },
    { protocol: 'openai', modelName: 'gpt-5.2', expected: true },
    { protocol: 'google-genai', modelName: 'gemini-3-pro', expected: true },
    { protocol: undefined, modelName: 'custom-model', expected: true },
  ])('protocol $protocol with model $modelName keeps unsigned thinking: $expected', ({ protocol, modelName, expected }) => {
    expect(protocolKeepsUnsignedThinking(protocol, modelName)).toBe(expected);
  });
});
