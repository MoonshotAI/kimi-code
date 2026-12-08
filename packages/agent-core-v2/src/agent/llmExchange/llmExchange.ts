import { createHash } from 'node:crypto';

import { createDecorator } from '#/_base/di/instantiation';
import type { PromptOrigin } from '#/agent/contextMemory/types';
import type { AgentLLMRequestSource } from '#/agent/usage/usage';
import type { ToolSource } from '#/tool/toolContract';
import type { ContentPart, Message, ToolCall, ToolDescription } from '@moonshot-ai/core/llm/message';
import type { LlmRequest } from '@moonshot-ai/core/llm/request';
import type { LlmOutcome, LlmTiming } from '@moonshot-ai/core/llm/response';
import type { TokenUsage } from '@moonshot-ai/core/llm/usage';

export const AGENT_LLM_EXCHANGES_RECORD_KEY = 'llm-exchanges.jsonl';

export type LlmExchangeKind = 'turn' | 'compaction' | 'prediction' | 'operation';
export type LlmExchangeStatus = 'in_flight' | 'completed' | 'failed' | 'aborted';

export interface LlmExchangeToolEntry {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly source: ToolSource;
}

export interface LlmExchangeMessageEntry {
  readonly role: 'system' | 'user' | 'assistant' | 'tool';
  readonly content: readonly ContentPart[];
  readonly model?: string;
  readonly toolCalls?: readonly ToolCall[];
  readonly toolCallId?: string;
  readonly tools?: readonly LlmExchangeToolEntry[];
  readonly origin?: PromptOrigin;
  readonly isError?: boolean;
  readonly note?: string;
  readonly durationMs?: number;
}

export interface LlmExchangeResponseError {
  readonly kind?: string;
  readonly message: string;
  readonly statusCode?: number;
}

export interface LlmExchangeHttpInfo {
  readonly method: string;
  readonly url?: string;
  readonly statusCode?: number;
  readonly requestHeaders?: Readonly<Record<string, string>>;
  readonly responseHeaders?: Readonly<Record<string, string>>;
}

export interface LlmExchangeResponse {
  readonly message?: LlmExchangeMessageEntry;
  readonly usage?: TokenUsage;
  readonly timing?: LlmTiming;
  readonly finishReason?: string | null;
  readonly rawFinishReason?: string | null;
  readonly requestId?: string;
  readonly messageId?: string;
  readonly statusCode?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly error?: LlmExchangeResponseError;
}

export interface LlmExchangeRecord {
  readonly id: string;
  readonly seq: number;
  readonly kind: LlmExchangeKind;
  readonly status: LlmExchangeStatus;
  readonly attempt: number;
  readonly mainLine: boolean;
  readonly recoveryProjection?: string;
  readonly turnId?: number;
  readonly step?: number;
  readonly startedAt: number;
  readonly finishedAt?: number;
  readonly provider: string;
  readonly protocol: string;
  readonly model: string;
  readonly modelAlias: string;
  readonly maxContextTokens?: number;
  readonly maxOutputTokens?: number;
  readonly thinkingEffort?: string;
  readonly temperature?: number;
  readonly topP?: number;
  readonly systemPrompt: string;
  readonly systemPromptHash: string;
  readonly tools: readonly LlmExchangeToolEntry[];
  readonly toolsHash: string;
  readonly messages: readonly LlmExchangeMessageEntry[];
  readonly messageHashes: readonly string[];
  readonly wireBody: unknown;
  readonly http?: LlmExchangeHttpInfo;
  readonly response?: LlmExchangeResponse;
}

export interface LlmExchangeCaptureInput {
  readonly source: AgentLLMRequestSource;
  readonly modelAlias: string;
  readonly protocol: string;
  readonly maxContextTokens?: number;
  readonly attempt: number;
  readonly recoveryProjection?: string;
  readonly startedAt: number;
  readonly request: LlmRequest;
}

export interface LlmExchangeNextPreview {
  readonly provider?: string;
  readonly protocol?: string;
  readonly model?: string;
  readonly modelAlias?: string;
  readonly maxContextTokens?: number;
  readonly maxOutputTokens?: number;
  readonly thinkingEffort?: string;
  readonly systemPrompt: string;
  readonly systemPromptHash: string;
  readonly tools: readonly LlmExchangeToolEntry[];
  readonly toolsHash: string;
  readonly messages: readonly LlmExchangeMessageEntry[];
  readonly messageHashes: readonly string[];
  readonly wireBody?: unknown;
  readonly http?: LlmExchangeHttpInfo;
}

export interface IAgentLlmExchangeLogService {
  readonly _serviceBrand: undefined;

  beginAttempt(input: LlmExchangeCaptureInput): string | undefined;
  recordResponseHeaders?(
    exchangeId: string,
    headers: Readonly<Record<string, string>>,
  ): void;
  completeAttempt(exchangeId: string, outcome: Extract<LlmOutcome, { type: 'done' }>): void;
  failAttempt(
    exchangeId: string,
    status: 'failed' | 'aborted',
    error?: LlmExchangeResponseError,
    requestId?: string,
    usage?: TokenUsage,
    timing?: LlmTiming,
    responseHeaders?: Readonly<Record<string, string>>,
  ): void;
  readExchanges(): Promise<readonly LlmExchangeRecord[]>;
  buildNextPreview(input: {
    readonly provider?: string;
    readonly protocol?: string;
    readonly model?: string;
    readonly modelAlias?: string;
    readonly maxContextTokens?: number;
    readonly maxOutputTokens?: number;
    readonly thinkingEffort?: string;
    readonly systemPrompt: string;
    readonly tools: readonly ToolDescription[];
    readonly messages: readonly Message[];
    readonly wireBody?: unknown;
    readonly http?: LlmExchangeHttpInfo;
  }): LlmExchangeNextPreview;
}

export const IAgentLlmExchangeLogService = createDecorator<IAgentLlmExchangeLogService>(
  'agentLlmExchangeLogService',
);

const MEDIA_MIN_REDACT_LEN = 512;

export function sha256Json(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function sha256Text(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function classifyExchangeKind(source: AgentLLMRequestSource): LlmExchangeKind {
  if (source.type === 'turn') return 'turn';
  if (source.requestKind === 'full_compaction') return 'compaction';
  if (source.requestKind === 'prompt_prediction') return 'prediction';
  return 'operation';
}

function redactDataUrl(url: string): string {
  if (url.length <= MEDIA_MIN_REDACT_LEN) return url;
  const base64Idx = url.indexOf(';base64,');
  if (url.startsWith('data:') && base64Idx !== -1) {
    const prefix = url.slice(0, base64Idx + 8);
    return `${prefix}[encoded media · ${url.length - prefix.length} chars]`;
  }
  return `[encoded media · ${url.length} chars]`;
}

export function redactContentPartMedia(part: ContentPart): ContentPart {
  if (part.type === 'image_url') {
    return {
      ...part,
      imageUrl: { ...part.imageUrl, url: redactDataUrl(part.imageUrl.url) },
    };
  }
  if (part.type === 'audio_url') {
    return {
      ...part,
      audioUrl: { ...part.audioUrl, url: redactDataUrl(part.audioUrl.url) },
    };
  }
  if (part.type === 'video_url') {
    return {
      ...part,
      videoUrl: { ...part.videoUrl, url: redactDataUrl(part.videoUrl.url) },
    };
  }
  return part;
}

export function redactWireMediaPayloads(value: unknown): unknown {
  if (typeof value === 'string') {
    if (value.length > MEDIA_MIN_REDACT_LEN && value.startsWith('data:') && value.includes(';base64,')) {
      return redactDataUrl(value);
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(redactWireMediaPayloads);
  }
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (obj['type'] === 'base64' && typeof obj['data'] === 'string' && obj['data'].length > MEDIA_MIN_REDACT_LEN) {
      return {
        ...obj,
        data: `[encoded media · ${obj['data'].length} chars]`,
      };
    }
    if (typeof obj['inlineData'] === 'object' && obj['inlineData'] !== null) {
      const inline = obj['inlineData'] as Record<string, unknown>;
      if (typeof inline['data'] === 'string' && inline['data'].length > MEDIA_MIN_REDACT_LEN) {
        return {
          ...obj,
          inlineData: {
            ...inline,
            data: `[encoded media · ${inline['data'].length} chars]`,
          },
        };
      }
    }
    return Object.fromEntries(
      Object.entries(obj).map(([key, entry]) => [key, redactWireMediaPayloads(entry)]),
    );
  }
  return value;
}

export function encodeRequestWireBody(request: LlmRequest): unknown {
  try {
    const protocolOptions: unknown = request.protocol.options;
    const encoded: unknown = request.protocol.base.encode(
      {
        model: { ...request.model, spec: request.model.spec },
        profile: request.profile ?? {},
        content: request.content,
        options: protocolOptions,
      },
      { report: () => {} },
    );
    const unwrapped =
      encoded !== null && typeof encoded === 'object' && 'params' in (encoded as Record<string, unknown>)
        ? (encoded as { params: unknown; betas?: readonly string[] })
        : undefined;
    const rawBody: unknown =
      unwrapped !== undefined
        ? unwrapped.betas !== undefined && unwrapped.betas.length > 0 && typeof unwrapped.params === 'object' && unwrapped.params !== null
          ? { ...(unwrapped.params as Record<string, unknown>), _betas: unwrapped.betas }
          : unwrapped.params
        : encoded;
    return redactWireMediaPayloads(rawBody);
  } catch {
    return undefined;
  }
}

const SENSITIVE_HEADER_PATTERN =
  /(?:^|[-_])(?:auth|authorization|proxy[-_]?authorization|cookie|set[-_]?cookie|secret|password|passwd|credential|signature|api[-_]?key|access[-_]?token|refresh[-_]?token|session[-_]?token|security[-_]?token|bearer)(?:$|[-_])/i;

const SAFE_RATE_HEADER_PATTERN = /ratelimit|usage|token[-_]?count/i;

const MASKED_CREDENTIAL = '••••••••';

export function redactHttpHeaderValue(name: string, value: string): string {
  const lower = name.trim().toLowerCase();
  const trimmed = value.trim();
  if (lower === 'authorization' || lower === 'proxy-authorization') {
    const spaceIdx = trimmed.indexOf(' ');
    if (spaceIdx > 0) {
      const scheme = trimmed.slice(0, spaceIdx);
      return `${scheme} ${MASKED_CREDENTIAL}`;
    }
    return MASKED_CREDENTIAL;
  }
  if (!SAFE_RATE_HEADER_PATTERN.test(lower) && SENSITIVE_HEADER_PATTERN.test(lower)) {
    return MASKED_CREDENTIAL;
  }
  if (/^(?:Bearer|Basic)\s+\S+/i.test(trimmed)) {
    const scheme = trimmed.slice(0, trimmed.indexOf(' '));
    return `${scheme} ${MASKED_CREDENTIAL}`;
  }
  if (/^(?:sk-|rk-|pk-|ak-|eyJ)[A-Za-z0-9._-]{8,}/.test(trimmed)) {
    return MASKED_CREDENTIAL;
  }
  return value;
}

export function redactHttpHeaders(
  headers: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  if (headers === undefined) return {};
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(headers)) {
    if (typeof val !== 'string' || key.trim().length === 0) continue;
    out[key.toLowerCase()] = redactHttpHeaderValue(key, val);
  }
  return out;
}

export function resolveProtocolEndpointUrl(
  protocol: string,
  baseUrl: string | undefined,
  model: string,
  stream = true,
  betaApi = false,
): string | undefined {
  const cleanBase = baseUrl?.trim().replace(/\/+$/, '');
  if (!cleanBase) return undefined;
  switch (protocol) {
    case 'openai':
      return `${cleanBase}/chat/completions`;
    case 'openai_responses':
    case 'openai-responses':
      return `${cleanBase}/responses`;
    case 'anthropic': {
      const messagesPath = cleanBase.endsWith('/v1')
        ? `${cleanBase}/messages`
        : `${cleanBase}/v1/messages`;
      return betaApi ? `${messagesPath}?beta=true` : messagesPath;
    }
    case 'google-genai':
    case 'google_genai': {
      if (cleanBase.includes('/models/')) return cleanBase;
      const action = stream ? 'streamGenerateContent' : 'generateContent';
      return `${cleanBase}/models/${encodeURIComponent(model)}:${action}`;
    }
    default:
      return cleanBase;
  }
}

export function buildOutboundRequestHttpInfo(
  request: LlmRequest,
  protocol: string,
  wireBody: unknown,
): LlmExchangeHttpInfo {
  const stream = request.protocol.stream !== false;
  const protoOpts = request.protocol.options as { readonly betaApi?: boolean } | undefined;
  const betaApi = protoOpts?.betaApi === true;
  const baseUrl = request.endpoint?.baseUrl ?? request.endpoint?.defaultBaseUrl;
  const url = resolveProtocolEndpointUrl(protocol, baseUrl, request.model.spec.name, stream, betaApi);

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: stream ? 'text/event-stream' : 'application/json',
  };

  if (request.endpoint?.credentials !== undefined) {
    if (protocol === 'anthropic') {
      headers['x-api-key'] = MASKED_CREDENTIAL;
    } else if (protocol === 'google-genai' || protocol === 'google_genai') {
      headers['x-goog-api-key'] = MASKED_CREDENTIAL;
    } else {
      headers['authorization'] = `Bearer ${MASKED_CREDENTIAL}`;
    }
  }

  if (
    protocol === 'anthropic' &&
    !betaApi &&
    wireBody !== null &&
    typeof wireBody === 'object' &&
    Array.isArray((wireBody as Record<string, unknown>)['_betas'])
  ) {
    const betas = ((wireBody as Record<string, unknown>)['_betas'] as readonly unknown[]).filter(
      (b): b is string => typeof b === 'string' && b.length > 0,
    );
    if (betas.length > 0) {
      headers['anthropic-beta'] = betas.join(',');
    }
  }

  Object.assign(headers, redactHttpHeaders(request.endpoint?.headers));

  return {
    method: 'POST',
    ...(url === undefined ? {} : { url }),
    requestHeaders: headers,
  };
}

export function normalizeExchangeTool(
  tool: ToolDescription,
  sources: ReadonlyMap<string, ToolSource>,
): LlmExchangeToolEntry {
  const inferredSource: ToolSource =
    sources.get(tool.name) ?? (tool.name.startsWith('mcp__') ? 'mcp' : 'builtin');
  return {
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters ?? {},
    source: inferredSource,
  };
}

export function normalizeExchangeMessage(
  message: Message,
  sources: ReadonlyMap<string, ToolSource>,
): LlmExchangeMessageEntry {
  const attrs = message.attributes as Record<string, unknown> | undefined;
  const origin = attrs?.['origin'] as PromptOrigin | undefined;
  const isError = attrs?.['isError'] === true ? true : undefined;
  const note = typeof attrs?.['note'] === 'string' ? attrs['note'] : undefined;
  const durationMs = typeof attrs?.['durationMs'] === 'number' ? attrs['durationMs'] : undefined;
  const content = message.content.map(redactContentPartMedia);

  const base = {
    role: message.role,
    content,
    ...(origin === undefined ? {} : { origin }),
    ...(isError === undefined ? {} : { isError }),
    ...(note === undefined ? {} : { note }),
    ...(durationMs === undefined ? {} : { durationMs }),
  };

  if (message.role === 'assistant') {
    const msgModel = message.attributes?.model?.model;
    return {
      ...base,
      ...(msgModel ? { model: msgModel } : {}),
      ...(message.toolCalls.length > 0 ? { toolCalls: message.toolCalls } : {}),
    };
  }
  if (message.role === 'tool') {
    return {
      ...base,
      toolCallId: message.toolCallId,
    };
  }
  if (message.role === 'system' && message.tools !== undefined && message.tools.length > 0) {
    return {
      ...base,
      tools: message.tools.map((tool) => normalizeExchangeTool(tool, sources)),
    };
  }
  return base;
}
