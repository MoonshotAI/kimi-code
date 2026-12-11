import {
  ApiError as RawGoogleGenAISDKApiError,
  GoogleGenAI as GenAIClient,
  type GenerateContentParameters,
} from '@google/genai';

import type { ResolvedEndpoint } from '#/llm/endpoint';
import { headersToRecord } from '#/llm/protocol/kit/http';

import { attachGoogleGenAIResponseHeaders } from './decode';
import type { GoogleGenAIOptions } from './index';

const GEMINI_API_VERSION = 'v1beta';
const VERTEX_API_VERSION = 'v1beta1';
const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com';
const DEFAULT_VERTEX_BASE_URL = 'https://aiplatform.googleapis.com';

const TOP_LEVEL_CONFIG_KEYS = new Set([
  'tools',
  'toolConfig',
  'safetySettings',
  'cachedContent',
  'labels',
  'modelArmorConfig',
  'serviceTier',
]);

interface VertexAuthApiClient {
  getProject(): string | undefined;
  getLocation(): string | undefined;
  getRequestUrl(): string;
  getBaseResourcePath(): string;
  getAuthHeaders(): Promise<Headers>;
}

interface RestTransportOptions {
  readonly fetchImpl: typeof fetch;
  readonly buildUrl: (model: string, stream: boolean) => string;
  readonly baseHeaders: () => Promise<Record<string, string>>;
}

export interface GoogleGenAITransport {
  send(
    params: GenerateContentParameters,
    signal: AbortSignal,
  ): Promise<{ body: unknown; headers: Record<string, string> }>;
  sendStream(
    params: GenerateContentParameters,
    signal: AbortSignal,
  ): Promise<{ body: AsyncIterable<unknown>; headers: Record<string, string> }>;
}

function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

function unversionedBaseUrl(baseUrl: string, vertexai: boolean): string {
  const version = vertexai ? VERTEX_API_VERSION : GEMINI_API_VERSION;
  const stripped = stripTrailingSlash(baseUrl);
  return stripped.endsWith(`/${version}`) ? stripped.slice(0, -(version.length + 1)) : stripped;
}

function versionedBaseUrl(baseUrl: string | undefined, vertexai: boolean): string {
  const version = vertexai ? VERTEX_API_VERSION : GEMINI_API_VERSION;
  const fallback = vertexai ? DEFAULT_VERTEX_BASE_URL : DEFAULT_GEMINI_BASE_URL;
  const stripped = stripTrailingSlash(baseUrl ?? fallback);
  return stripped.endsWith(`/${version}`) ? stripped : `${stripped}/${version}`;
}

function modelResourcePath(model: string, vertexai: boolean): string {
  if (model.length === 0) throw new Error('model is required and must be a string');
  if (model.includes('..') || model.includes('?') || model.includes('&')) {
    throw new Error('invalid model parameter');
  }
  if (vertexai) {
    if (
      model.startsWith('publishers/') ||
      model.startsWith('projects/') ||
      model.startsWith('models/')
    ) {
      return model;
    }
    if (model.includes('/')) {
      const [publisher, name] = model.split('/', 2);
      return `publishers/${publisher}/models/${name}`;
    }
    return `publishers/google/models/${model}`;
  }
  return model.startsWith('models/') || model.startsWith('tunedModels/')
    ? model
    : `models/${model}`;
}

function actionUrl(base: string, resource: string, stream: boolean): string {
  const url = `${base}/${resource}:${stream ? 'streamGenerateContent' : 'generateContent'}`;
  return stream ? `${url}?alt=sse` : url;
}

export function createGoogleGenAITransport(
  endpoint: ResolvedEndpoint,
  options: GoogleGenAIOptions | undefined,
): GoogleGenAITransport {
  const vertexai = options?.vertexai === true;
  const fetchImpl = endpoint.fetch ?? fetch;
  if (endpoint.apiKey === undefined && vertexai) {
    const sdk = new GenAIClient({
      vertexai: true,
      project: options?.project,
      location: options?.location,
      httpOptions:
        endpoint.baseUrl === undefined
          ? undefined
          : { baseUrl: unversionedBaseUrl(endpoint.baseUrl, true) || '/' },
    });
    const apiClient = (sdk as unknown as { apiClient: VertexAuthApiClient }).apiClient;
    const base = stripTrailingSlash(apiClient.getRequestUrl());
    const hasProjectLocation =
      apiClient.getProject() !== undefined && apiClient.getLocation() !== undefined;
    const prefix = hasProjectLocation ? `${apiClient.getBaseResourcePath()}/` : '';
    return createRestTransport({
      fetchImpl,
      buildUrl: (model, stream) => {
        const resource = modelResourcePath(model, true);
        const path = resource.startsWith('projects/') ? resource : `${prefix}${resource}`;
        return actionUrl(base, path, stream);
      },
      baseHeaders: async () => {
        const headers = new Headers(await apiClient.getAuthHeaders());
        for (const [key, value] of Object.entries(endpoint.headers ?? {})) {
          headers.set(key, value);
        }
        return headersToRecord(headers) ?? {};
      },
    });
  }
  const base = versionedBaseUrl(endpoint.baseUrl, vertexai);
  return createRestTransport({
    fetchImpl,
    buildUrl: (model, stream) => actionUrl(base, modelResourcePath(model, vertexai), stream),
    baseHeaders: async () => ({
      ...(endpoint.apiKey === undefined ? {} : { 'x-goog-api-key': endpoint.apiKey }),
      ...endpoint.headers,
    }),
  });
}

function createRestTransport(options: RestTransportOptions): GoogleGenAITransport {
  const execute = async (params: GenerateContentParameters, stream: boolean, signal: AbortSignal) => {
    const url = options.buildUrl(params.model, stream);
    const httpOptions = (
      params.config as { httpOptions?: { headers?: Record<string, string>; timeout?: number } } | undefined
    )?.httpOptions;
    const headers = new Headers(await options.baseHeaders());
    headers.set('content-type', 'application/json');
    for (const [key, value] of Object.entries(httpOptions?.headers ?? {})) {
      headers.set(key, value);
    }
    if (typeof httpOptions?.timeout === 'number' && httpOptions.timeout > 0) {
      headers.set('x-server-timeout', String(Math.ceil(httpOptions.timeout / 1000)));
    }
    const response = await options.fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(toRestBody(params)),
      signal,
    });
    const responseHeaders = headersToRecord(response.headers) ?? {};
    await throwIfNotOk(response, responseHeaders);
    return { response, headers: responseHeaders };
  };
  return {
    send: async (params, signal) => {
      const { response, headers } = await execute(params, false, signal);
      return { body: await response.json(), headers };
    },
    sendStream: async (params, signal) => {
      const { response, headers } = await execute(params, true, signal);
      return { body: parseSse(response, headers, signal), headers };
    },
  };
}

function toRestBody(params: GenerateContentParameters): Record<string, unknown> {
  const config = (params.config ?? {}) as Record<string, unknown>;
  const extraBody = (config['httpOptions'] as { extraBody?: Record<string, unknown> } | undefined)
    ?.extraBody;
  const body: Record<string, unknown> = { contents: params.contents };
  const generationConfig: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config)) {
    if (value === undefined || key === 'abortSignal' || key === 'httpOptions') continue;
    if (key === 'systemInstruction') {
      body['systemInstruction'] =
        typeof value === 'string' ? { role: 'user', parts: [{ text: value }] } : value;
    } else if (TOP_LEVEL_CONFIG_KEYS.has(key)) {
      body[key] = value;
    } else {
      generationConfig[key] = value;
    }
  }
  if (Object.keys(generationConfig).length > 0) {
    body['generationConfig'] = generationConfig;
  }
  return extraBody === undefined ? body : { ...body, ...extraBody };
}

async function throwIfNotOk(response: Response, headers: Record<string, string>): Promise<void> {
  if (response.ok) return;
  const text = await response.text();
  let errorBody: unknown;
  if (response.headers.get('content-type')?.includes('application/json')) {
    try {
      errorBody = JSON.parse(text);
    } catch {
      errorBody = undefined;
    }
  }
  errorBody ??= {
    error: { message: text, code: response.status, status: response.statusText },
  };
  const message = JSON.stringify(errorBody);
  const error =
    response.status >= 400 && response.status < 600
      ? new RawGoogleGenAISDKApiError({ message, status: response.status })
      : new Error(message);
  throw attachGoogleGenAIResponseHeaders(error, headers);
}

function parseSseData(data: string, headers: Record<string, string>): unknown {
  const parsed: unknown = JSON.parse(data);
  if (typeof parsed === 'object' && parsed !== null && 'error' in parsed) {
    const errorBody = (parsed as { error: { code?: unknown; status?: unknown } }).error;
    if (
      typeof errorBody?.code === 'number' &&
      errorBody.code >= 400 &&
      errorBody.code < 600
    ) {
      const message = `got status: ${String(errorBody.status)}. ${JSON.stringify(parsed)}`;
      throw attachGoogleGenAIResponseHeaders(
        new RawGoogleGenAISDKApiError({ message, status: errorBody.code }),
        headers,
      );
    }
  }
  return parsed;
}

async function* parseSse(
  response: Response,
  headers: Record<string, string>,
  signal: AbortSignal,
): AsyncGenerator {
  if (response.body === null) throw new Error('Response body is empty');
  const reader: ReadableStreamDefaultReader<Uint8Array> = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let completed = false;
  try {
    while (true) {
      if (signal.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let boundary: RegExpExecArray | null;
      while ((boundary = /(?:\r\n|\r|\n)(?:\r\n|\r|\n)/.exec(buffer)) !== null) {
        const rawEvent = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        const data = rawEvent
          .split(/\r\n|\r|\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => (line.startsWith('data: ') ? line.slice(6) : line.slice(5)))
          .join('\n');
        if (data.length === 0 || data === '[DONE]') continue;
        yield parseSseData(data, headers);
      }
      if (done) {
        completed = true;
        const trailing = buffer.trim();
        if (trailing.startsWith('data:')) {
          const data = trailing.startsWith('data: ') ? trailing.slice(6) : trailing.slice(5);
          if (data !== '[DONE]') yield parseSseData(data, headers);
        }
        break;
      }
    }
  } finally {
    if (!completed) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
