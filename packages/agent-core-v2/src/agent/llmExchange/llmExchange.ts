import { createHash } from 'node:crypto';

import { createDecorator } from '#/_base/di/instantiation';
import type { PromptOrigin } from '#/agent/contextMemory/types';
import type { AgentLLMRequestSource } from '#/agent/loop/requesterContract';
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

export interface LlmExchangeResponse {
  readonly message?: LlmExchangeMessageEntry;
  readonly usage?: TokenUsage;
  readonly timing?: LlmTiming;
  readonly finishReason?: string | null;
  readonly rawFinishReason?: string | null;
  readonly requestId?: string;
  readonly messageId?: string;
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
}

export interface IAgentLlmExchangeLogService {
  readonly _serviceBrand: undefined;

  beginAttempt(input: LlmExchangeCaptureInput): string;
  completeAttempt(exchangeId: string, outcome: Extract<LlmOutcome, { type: 'done' }>): void;
  failAttempt(
    exchangeId: string,
    status: 'failed' | 'aborted',
    error?: LlmExchangeResponseError,
    requestId?: string,
    usage?: TokenUsage,
    timing?: LlmTiming,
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
  if (source.requestKind === 'compaction') return 'compaction';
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
