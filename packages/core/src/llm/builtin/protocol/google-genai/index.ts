import {
  GoogleGenAI as GenAIClient,
  type GenerateContentParameters,
  type GenerateContentResponse,
} from '@google/genai';

import type { ResolvedEndpoint } from '#/llm/endpoint';
import { headersToRecord } from '#/llm/protocol/kit/http';
import { defineProtocol } from '#/llm/protocol/protocol';

import { getGoogleGenAIModelCapability } from './capability';
import {
  attachGoogleGenAIResponseHeaders,
  createDecoder,
  decodeError,
  googleGenAIRequestId,
  replay,
} from './decode';
import type { GoogleGenAIExtraParams } from './extra-params';
import { googleGenAIPipeline, type Request } from './lower';

export type {
  GoogleGenAIParams,
  Request as GoogleGenAIRequest,
  NativeMessage as GoogleGenAINativeMessage,
  NativePart as GoogleGenAINativePart,
} from './lower';

export interface GoogleGenAIOptions {
  readonly vertexai?: boolean;
  readonly project?: string;
  readonly location?: string;
  readonly extras?: GoogleGenAIExtraParams;
}

const GEMINI_API_VERSION = 'v1beta';
const VERTEX_API_VERSION = 'v1beta1';

function sdkHttpBase(baseUrl: string, vertexai: boolean): string {
  const version = vertexai ? VERTEX_API_VERSION : GEMINI_API_VERSION;
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return baseUrl;
  }
  const segments = url.pathname.split('/').filter((segment) => segment.length > 0);
  if (segments.at(-1) !== version) return baseUrl;
  segments.pop();
  url.pathname = segments.length > 0 ? `/${segments.join('/')}` : '/';
  return url.toString();
}

function createClient(
  endpoint: ResolvedEndpoint,
  options: GoogleGenAIOptions | undefined,
): GenAIClient {
  const vertexai = options?.vertexai === true;
  const httpOptions: { headers?: Record<string, string>; baseUrl?: string } = {};
  if (endpoint.headers !== undefined) {
    httpOptions.headers = endpoint.headers;
  }
  if (endpoint.baseUrl !== undefined) {
    httpOptions.baseUrl = sdkHttpBase(endpoint.baseUrl, vertexai);
  }
  const client = new GenAIClient({
    apiKey: endpoint.apiKey,
    vertexai: vertexai ? true : undefined,
    project: endpoint.apiKey === undefined ? options?.project : undefined,
    location: endpoint.apiKey === undefined ? options?.location : undefined,
    httpOptions: Object.keys(httpOptions).length > 0 ? httpOptions : undefined,
  });
  const context: GoogleGenAIClientContext = {};
  clientContexts.set(client, context);
  const apiClient = (client as unknown as { apiClient: GenAIApiClient }).apiClient;
  const originalApiCall = apiClient.apiCall.bind(apiClient);
  apiClient.apiCall = async (url, requestInit) => {
    const response =
      endpoint.fetch === undefined
        ? await originalApiCall(url, requestInit)
        : await endpoint.fetch(url, requestInit);
    context.responseHeaders = headersToRecord(response.headers) ?? undefined;
    return response;
  };
  return client;
}

interface GenAIApiClient {
  apiCall(url: string, requestInit: RequestInit): Promise<Response>;
}

interface GoogleGenAIClientContext {
  responseHeaders?: Record<string, string>;
}

const clientContexts = new WeakMap<GenAIClient, GoogleGenAIClientContext>();

function createAbortException(): DOMException {
  return new DOMException('The operation was aborted.', 'AbortError');
}

async function abortPromise(signal: AbortSignal): Promise<never> {
  if (signal.aborted) {
    throw createAbortException();
  }
  return new Promise((_, reject) => {
    signal.addEventListener(
      'abort',
      () => {
        reject(createAbortException());
      },
      { once: true },
    );
  });
}

interface GenAIModels {
  generateContent(params: GenerateContentParameters): Promise<GenerateContentResponse>;
  generateContentStream(
    params: GenerateContentParameters,
  ): Promise<AsyncIterable<GenerateContentResponse>>;
}

function modelsOf(client: GenAIClient): GenAIModels {
  return client.models as unknown as GenAIModels;
}

async function* abortableStream<T>(
  stream: AsyncIterable<T>,
  signal: AbortSignal,
  responseHeaders?: Record<string, string>,
): AsyncGenerator<T> {
  try {
    for await (const chunk of stream) {
      if (signal.aborted) {
        throw createAbortException();
      }
      yield chunk;
    }
  } catch (error) {
    throw attachGoogleGenAIResponseHeaders(error, responseHeaders);
  }
}

export const googleGenAIProtocol = defineProtocol({
  ...googleGenAIPipeline,
  capability: getGoogleGenAIModelCapability,
  usesEndpointFetch: false,
  client: createClient,
  send: async (client: GenAIClient, request: Request, signal) => {
    const context = clientContexts.get(client);
    try {
      const response = await Promise.race([
        modelsOf(client).generateContent({
          ...request.params,
          config: { ...request.params.config, abortSignal: signal },
        }),
        abortPromise(signal),
      ]);
      return {
        body: response as unknown,
        headers: context?.responseHeaders ?? response.sdkHttpResponse?.headers,
      };
    } catch (error) {
      throw attachGoogleGenAIResponseHeaders(error, context?.responseHeaders);
    }
  },
  sendStream: async (client: GenAIClient, request: Request, signal) => {
    const context = clientContexts.get(client);
    try {
      const stream = await Promise.race([
        modelsOf(client).generateContentStream({
          ...request.params,
          config: { ...request.params.config, abortSignal: signal },
        }),
        abortPromise(signal),
      ]);
      return {
        body: abortableStream(stream, signal, context?.responseHeaders) as AsyncIterable<unknown>,
        headers: context?.responseHeaders,
      };
    } catch (error) {
      throw attachGoogleGenAIResponseHeaders(error, context?.responseHeaders);
    }
  },
  decoder: (_module, sink) => createDecoder(sink),
  replay: (response: unknown) => replay(response),
  requestId: googleGenAIRequestId,
  decodeError,
});
