import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  genAIConstructor: vi.fn(),
  getRequestUrl: vi.fn(),
  getProject: vi.fn(),
  getLocation: vi.fn(),
  getBaseResourcePath: vi.fn(),
  getAuthHeaders: vi.fn(),
}));

vi.mock('@google/genai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@google/genai')>()),
  GoogleGenAI: mocks.genAIConstructor.mockImplementation(function (this: unknown) {
    Object.assign(this as object, {
      apiClient: {
        getRequestUrl: mocks.getRequestUrl,
        getProject: mocks.getProject,
        getLocation: mocks.getLocation,
        getBaseResourcePath: mocks.getBaseResourcePath,
        getAuthHeaders: mocks.getAuthHeaders,
      },
    });
  }),
}));

import { googleGenAIProtocol } from '#/llm/builtin/protocol/google-genai/index';

describe('Google GenAI client', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getRequestUrl.mockReturnValue('https://us-central1-aiplatform.googleapis.com/v1beta1');
    mocks.getProject.mockReturnValue('test-project');
    mocks.getLocation.mockReturnValue('test-location');
    mocks.getBaseResourcePath.mockReturnValue('projects/test-project/locations/test-location');
    mocks.getAuthHeaders.mockResolvedValue(new Headers({ authorization: 'Bearer adc-token' }));
  });

  it('uses SDK ADC resolution for project, location, and bearer headers when Vertex has no API key', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ candidates: [] }), { status: 200 }),
    );
    const transport = googleGenAIProtocol.client(
      { fetch: fetchImpl, headers: { 'x-custom': 'vertex' } },
      { vertexai: true, project: 'test-project', location: 'test-location' },
    );
    await transport.send({ model: 'gemini-test', contents: [] }, new AbortController().signal);

    expect(mocks.genAIConstructor).toHaveBeenCalledTimes(1);
    expect(mocks.genAIConstructor).toHaveBeenCalledWith({
      vertexai: true,
      project: 'test-project',
      location: 'test-location',
      httpOptions: undefined,
    });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      'https://us-central1-aiplatform.googleapis.com/v1beta1/projects/test-project/locations/test-location/publishers/google/models/gemini-test:generateContent',
    );
    const headers = new Headers(init?.headers);
    expect(headers.get('authorization')).toBe('Bearer adc-token');
    expect(headers.get('x-custom')).toBe('vertex');
    expect(headers.get('x-goog-api-key')).toBeNull();
  });

  it('keeps Vertex API key requests projectless without constructing the SDK client', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ candidates: [] }), { status: 200 }),
    );
    const transport = googleGenAIProtocol.client(
      { apiKey: 'test-key', fetch: fetchImpl },
      { vertexai: true, project: 'test-project', location: 'test-location' },
    );
    await transport.send({ model: 'gemini-test', contents: [] }, new AbortController().signal);

    expect(mocks.genAIConstructor).not.toHaveBeenCalled();
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      'https://aiplatform.googleapis.com/v1beta1/publishers/google/models/gemini-test:generateContent',
    );
    expect(new Headers(init?.headers).get('x-goog-api-key')).toBe('test-key');
  });
});
