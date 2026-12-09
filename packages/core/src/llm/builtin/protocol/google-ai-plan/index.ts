import { defineProtocol } from '#/llm/protocol/protocol';
import type { LlmFetch, ResolvedEndpoint } from '#/llm/endpoint';
import type { ProtocolReply } from '#/llm/protocol/protocol';

import { getGoogleAIPlanModelCapability } from './capability';
import type { GoogleAIPlanOptions, GoogleAIPlanRequest, GoogleAIPlanStreamEvent } from './contract';
import { createDecoder, decodeError, GoogleAIPlanHttpError, replay } from './decode';
import { googleAIPlanMedia, googleAIPlanPipeline } from './lower';

const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
const INTERACTIONS_PATH = '/interactions:createPerUserQuota';
const MAX_CONTINUATIONS = 8;

interface GoogleAIPlanClient {
  readonly baseUrl: string;
  readonly apiKey?: string;
  readonly headers?: Record<string, string>;
  readonly fetch: LlmFetch;
}

function apiBase(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  return trimmed.endsWith('/v1beta') ? trimmed : `${trimmed}/v1beta`;
}

function createClient(endpoint: ResolvedEndpoint): GoogleAIPlanClient {
  return {
    baseUrl: apiBase(endpoint.baseUrl ?? DEFAULT_BASE_URL),
    apiKey: endpoint.apiKey,
    headers: endpoint.headers,
    fetch: endpoint.fetch ?? fetch,
  };
}
function retryAfterMs(headers: Headers): number | null {
  const value = headers.get('retry-after');
  if (value === null) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds * 1000));
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, date - Date.now());
}

function headerRecord(headers: Headers): Record<string, string> {
  const record: Record<string, string> = {};
  headers.forEach((value, key) => {
    record[key] = value;
  });
  return record;
}

function requestHeaders(client: GoogleAIPlanClient): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
    'User-Agent': 'kimi-code',
    ...client.headers,
  };
  const hasAuthorization = Object.keys(headers).some((key) => key.toLowerCase() === 'authorization');
  if (!hasAuthorization && client.apiKey !== undefined && client.apiKey.length > 0) {
    headers['Authorization'] = `Bearer ${client.apiKey}`;
  }
  return headers;
}

async function* parseSse(response: Response): AsyncGenerator<GoogleAIPlanStreamEvent> {
  const reader = response.body?.getReader();
  if (reader === undefined) {
    throw new Error('Google AI plan response has no body.');
  }
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    buffer += decoder.decode(chunk.value as Uint8Array, { stream: true });
    for (;;) {
      const index = buffer.indexOf('\n');
      if (index < 0) break;
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line.startsWith('data:') && !line.startsWith('{')) continue;
      const data = line.startsWith('data:') ? line.slice(5).trim() : line;
      if (data.length === 0 || data === '[DONE]') continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch (error) {
        throw new Error(`Invalid Google AI plan stream event: ${data}`, { cause: error });
      }
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        yield parsed as GoogleAIPlanStreamEvent;
      }
    }
  }
}

async function* streamEvents(
  client: GoogleAIPlanClient,
  request: GoogleAIPlanRequest,
  signal: AbortSignal,
): AsyncGenerator<GoogleAIPlanStreamEvent> {
  let continuation: string | undefined;
  for (let hop = 0; hop < MAX_CONTINUATIONS; hop += 1) {
    const body = {
      ...request.params,
      ...(continuation === undefined ? {} : { continuation_token: continuation }),
    };
    const response = await client.fetch(`${client.baseUrl}${INTERACTIONS_PATH}`, {
      method: 'POST',
      headers: requestHeaders(client),
      body: JSON.stringify(body),
      signal,
    });
    if (!response.ok) {
      throw new GoogleAIPlanHttpError(
        response.status,
        await response.text(),
        headerRecord(response.headers),
        retryAfterMs(response.headers),
      );
    }
    let nextContinuation: string | undefined;
    let sawContinuationStatus = false;
    for await (const event of parseSse(response)) {
      const type = event['event_type'];
      if (type === 'interaction.status_update' || type === 'interaction.completed') {
        const interaction =
          type === 'interaction.completed' ? event['interaction'] : undefined;
        const record =
          typeof interaction === 'object' && interaction !== null
            ? (interaction as Record<string, unknown>)
            : event;
        const status = typeof record['status'] === 'string' ? record['status'] : undefined;
        const token = record['continuation_token'];
        if (status === 'requires_continuation' && typeof token === 'string' && token.length > 0) {
          nextContinuation = token;
          sawContinuationStatus = true;
        }
      }
      yield event;
    }
    if (!sawContinuationStatus || nextContinuation === undefined || nextContinuation === continuation) {
      return;
    }
    continuation = nextContinuation;
  }
}

export const googleAIPlanProtocol = defineProtocol({
  ...googleAIPlanPipeline,
  capability: getGoogleAIPlanModelCapability,
  usesEndpointFetch: false,
  client: createClient,
  send: async (client, request, signal): Promise<ProtocolReply<GoogleAIPlanStreamEvent[]>> => {
    const events: GoogleAIPlanStreamEvent[] = [];
    for await (const event of streamEvents(client, request, signal)) events.push(event);
    return { body: events };
  },
  sendStream: (
    client,
    request,
    signal,
  ): Promise<ProtocolReply<AsyncIterable<GoogleAIPlanStreamEvent>>> =>
    Promise.resolve({ body: streamEvents(client, request, signal) }),
  decoder: (module, sink) => createDecoder(sink, module.model.spec.name),
  replay,
  decodeError,
});

export { GoogleAIPlanHttpError } from './decode';
export { googleAIPlanMedia } from './lower';
export type { GoogleAIPlanOptions } from './contract';
