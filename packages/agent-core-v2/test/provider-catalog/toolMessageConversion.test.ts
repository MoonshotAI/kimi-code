import { describe, expect, it } from 'bun:test';

import { contentsOf } from '@moonshot-ai/core/llm/requester';
import { ProviderCatalogService } from '#/provider-catalog/providerCatalogService';
import type { Model } from '#/provider-catalog/model/catalog';
import type { ProtocolProviderOptions } from '#/provider-catalog/protocol/protocol';

function model(
  protocol: Model['protocol'],
  providerOptions?: ProtocolProviderOptions,
): Model {
  return {
    id: 'model-1',
    aliases: [],
    protocol,
    spec: {
      provider: 'stub',
      name: 'stub-model',
      capability: {
        image_in: false,
        video_in: false,
        audio_in: false,
        thinking: false,
        tool_use: true,
      },
      thinking: { alwaysThinking: false },
      maxContextSize: 1000,
    },
    endpoint: { baseUrl: 'https://example.test/v1', headers: {} },
    providerName: 'stub',
    providerType: 'stub',
    providerOptions,
  };
}

function protocolOptions(model: Model): { toolMessageConversion?: string } | undefined {
  const requester = new ProviderCatalogService().createRequester(model);
  return contentsOf(requester).protocol?.options as
    | { toolMessageConversion?: string }
    | undefined;
}

describe('provider catalog tool message conversion', () => {
  it('passes the configured conversion to the openai responses protocol', () => {
    const options = protocolOptions(
      model('openai_responses', { toolMessageConversion: 'extract_text' }),
    );

    expect(options?.toolMessageConversion).toBe('extract_text');
  });

  it('keeps the openai responses default when the provider does not configure one', () => {
    const options = protocolOptions(model('openai_responses'));

    expect(options?.toolMessageConversion).toBeUndefined();
  });

  it('passes the configured conversion to the openai chat protocol', () => {
    const options = protocolOptions(model('openai', { toolMessageConversion: 'keep_parts' }));

    expect(options?.toolMessageConversion).toBe('keep_parts');
  });

  it('keeps the openai chat default when the provider does not configure one', () => {
    const options = protocolOptions(model('openai'));

    expect(options?.toolMessageConversion).toBeUndefined();
  });
});
