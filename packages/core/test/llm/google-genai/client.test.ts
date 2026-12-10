import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ genAIConstructor: vi.fn(), apiCall: vi.fn() }));

vi.mock('@google/genai', () => ({
  GoogleGenAI: mocks.genAIConstructor.mockImplementation(function (this: unknown) {
    Object.assign(this as object, { apiClient: { apiCall: mocks.apiCall } });
  }),
}));

import { googleGenAIProtocol } from '#/llm/builtin/protocol/google-genai/index';

describe('Google GenAI client', () => {
  beforeEach(() => {
    mocks.genAIConstructor.mockClear();
    mocks.apiCall.mockReset();
  });

  it('passes Vertex project and location to the SDK when using ADC', () => {
    googleGenAIProtocol.client(
      {},
      { vertexai: true, project: 'test-project', location: 'test-location' },
    );

    expect(mocks.genAIConstructor).toHaveBeenCalledTimes(1);
    expect(mocks.genAIConstructor).toHaveBeenCalledWith({
      apiKey: undefined,
      vertexai: true,
      project: 'test-project',
      location: 'test-location',
      httpOptions: undefined,
    });
  });

  it('keeps Vertex API key requests projectless', () => {
    googleGenAIProtocol.client(
      { apiKey: 'test-key' },
      { vertexai: true, project: 'test-project', location: 'test-location' },
    );

    expect(mocks.genAIConstructor).toHaveBeenCalledTimes(1);
    expect(mocks.genAIConstructor).toHaveBeenCalledWith({
      apiKey: 'test-key',
      vertexai: true,
      project: undefined,
      location: undefined,
      httpOptions: undefined,
    });
  });

  it('wraps apiCall to capture headers while delegating to the SDK method by default', async () => {
    const sdkResponse = new Response('{}', {
      status: 200,
      headers: { 'x-request-id': 'req-from-sdk' },
    });
    mocks.apiCall.mockResolvedValue(sdkResponse);

    const client = googleGenAIProtocol.client({ apiKey: 'test-key' }, undefined) as unknown as {
      apiClient: { apiCall: (url: string, init: RequestInit) => Promise<Response> };
    };
    const reply = await client.apiClient.apiCall('https://example.com/v1beta/models/m:generateContent', {
      method: 'POST',
    });

    expect(reply).toBe(sdkResponse);
    expect(mocks.apiCall).toHaveBeenCalledTimes(1);
    expect(mocks.apiCall.mock.instances[0]).toBe(
      (client as unknown as { apiClient: object }).apiClient,
    );
  });

  it('routes apiCall through endpoint.fetch when provided', async () => {
    const customFetch = vi.fn(async () => new Response('{}', { status: 200 }));
    const client = googleGenAIProtocol.client(
      { apiKey: 'test-key', fetch: customFetch },
      undefined,
    ) as unknown as {
      apiClient: { apiCall: (url: string, init: RequestInit) => Promise<Response> };
    };

    await client.apiClient.apiCall('https://example.com/v1beta/models/m:generateContent', {
      method: 'POST',
    });

    expect(customFetch).toHaveBeenCalledTimes(1);
    expect(mocks.apiCall).not.toHaveBeenCalled();
  });
});
