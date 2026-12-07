import {
  APIConnectionError as RawOpenAISDKConnectionError,
  APIConnectionTimeoutError as RawOpenAISDKConnectionTimeoutError,
  APIError as RawOpenAISDKAPIError,
  OpenAIError as RawOpenAISDKError,
} from 'openai';
import { v4 as randomUUID } from 'uuid';

import { headersToRecord, parseRetryAfterMs } from '#/llm/protocol/kit/http';
import {
  isTransientHttpStatus,
  toLlmStatusErrorMessage,
  toLlmStreamErrorMessage,
  isUnreachableConnection,
  toLlmTransportErrorMessage,
} from '#/llm/protocol/rules/status';
import {
  type LlmRemoteErrorMessage,
  NO_FINISH,
  type FinishInfo,
  type FinishReason,
  type TokenUsage,
} from '#/llm/response';
import type { StreamedMessagePart, ThinkPart } from '#/llm/message';
import type { DecodeSink, Decoder } from '#/llm/protocol/protocol';

export type RawUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
  cached_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number } | null;
};

export type RawStreamToolCallDelta = {
  index?: number | string;
  id?: string;
  function?: { name?: string; arguments?: string } | null;
  extras?: Record<string, unknown> | null;
  extra_content?: Record<string, unknown> | null;
};

export type RawChunk = {
  id?: string;
  choices?: {
    delta?: {
      content?: string | null;
      reasoning_content?: string | null;
      tool_calls?: RawStreamToolCallDelta[];
    };
    finish_reason?: string | null;
    usage?: RawUsage | null;
  }[];
  usage?: RawUsage | null;
};

type RawToolCall = {
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string } | null;
  extras?: Record<string, unknown> | null;
  extra_content?: Record<string, unknown> | null;
};

export type RawResponse = {
  id?: string;
  choices?: {
    message?: {
      content?: string | null;
      reasoning_content?: string | null;
      tool_calls?: RawToolCall[];
    } | null;
    finish_reason?: string | null;
    usage?: RawUsage | null;
  }[];
  usage?: RawUsage | null;
};

export const KNOWN_REASONING_KEYS: readonly string[] = [
  'reasoning_content',
  'reasoning_details',
  'reasoning',
];

export const DEFAULT_REASONING_KEY = KNOWN_REASONING_KEYS[0]!;

export const REASONING_DETAILS_KEY = 'reasoning_details';

export function extractReasoningStrings(source: unknown): { key: string; value: string }[] {
  if (typeof source !== 'object' || source === null) return [];
  const record = source as Record<string, unknown>;
  const found: { key: string; value: string }[] = [];
  for (const key of KNOWN_REASONING_KEYS) {
    const value = record[key];
    if (typeof value === 'string') found.push({ key, value });
  }
  return found;
}

export interface ReasoningDetailsElement {
  readonly type?: string;
  readonly index: number;
  readonly summary?: string;
  readonly encrypted?: string;
}

function toReasoningDetailsElement(
  value: unknown,
  position: number,
): ReasoningDetailsElement | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const type = typeof record['type'] === 'string' ? record['type'] : undefined;
  if (type !== undefined && type !== 'summary' && type !== 'encrypted') return undefined;
  const index = typeof record['index'] === 'number' ? record['index'] : position;
  const summary = typeof record['summary'] === 'string' ? record['summary'] : undefined;
  const encrypted = typeof record['encrypted'] === 'string' ? record['encrypted'] : undefined;
  return { type, index, summary, encrypted };
}

export function extractReasoningDetails(source: unknown): ReasoningDetailsElement[] | undefined {
  if (typeof source !== 'object' || source === null) return undefined;
  const value = (source as Record<string, unknown>)[REASONING_DETAILS_KEY];
  if (!Array.isArray(value)) return undefined;
  const elements: ReasoningDetailsElement[] = [];
  for (const [position, item] of value.entries()) {
    const element = toReasoningDetailsElement(item, position);
    if (element !== undefined) elements.push(element);
  }
  return elements;
}

export function convertReasoningDetails(
  elements: readonly ReasoningDetailsElement[],
  hiddenSummary = false,
): StreamedMessagePart[] {
  const parts: StreamedMessagePart[] = [];
  for (const element of elements) {
    if (element.type !== 'encrypted' && element.summary !== undefined && element.summary.length > 0) {
      parts.push({
        type: 'think',
        think: element.summary,
        detailsIndex: element.index,
        hidden: hiddenSummary ? true : undefined,
        reasoningKey: REASONING_DETAILS_KEY,
      } satisfies ThinkPart);
    }
    if (element.type !== 'summary' && element.encrypted !== undefined && element.encrypted.length > 0) {
      parts.push({
        type: 'think',
        think: '',
        encrypted: element.encrypted,
        detailsIndex: element.index,
        reasoningKey: REASONING_DETAILS_KEY,
      } satisfies ThinkPart);
    }
  }
  return parts;
}

interface BufferedStreamToolCall {
  id?: string;
  arguments: string;
  emitted: boolean;
  extras?: Record<string, unknown>;
}

function normalizeFinishReason(raw: string | null | undefined): FinishInfo {
  if (raw === null || raw === undefined) {
    return NO_FINISH;
  }
  const finishReason: FinishReason = (() => {
    switch (raw) {
      case 'stop':
        return 'completed';
      case 'tool_calls':
      case 'function_call':
        return 'tool_calls';
      case 'length':
        return 'truncated';
      case 'content_filter':
        return 'filtered';
      default:
        return 'other';
    }
  })();
  return { finishReason, rawFinishReason: raw };
}

export function parseUsage(usage: RawUsage | null | undefined): Partial<TokenUsage> | undefined {
  if (usage === null || usage === undefined) {
    return undefined;
  }
  const promptTokens = usage.prompt_tokens ?? 0;
  const cached = usage.cached_tokens ?? usage.prompt_tokens_details?.cached_tokens;
  return {
    inputOther: promptTokens - (cached ?? 0),
    output: usage.completion_tokens ?? 0,
    inputCacheRead: cached,
    inputCacheCreation: 0,
    raw: usage as Record<string, unknown>,
  };
}

export function replay(response: RawResponse): RawChunk[] {
  const { choices, ...envelope } = response;
  return [
    {
      ...envelope,
      choices: choices?.map(({ message, ...choice }) => ({
        ...choice,
        delta:
          message === undefined || message === null
            ? {}
            : {
                ...message,
                tool_calls: message.tool_calls?.flatMap((toolCall, index) =>
                  toolCall.type !== undefined && toolCall.type !== 'function'
                    ? []
                    : [{
                        index,
                        id: toolCall.id,
                        function: toolCall.function,
                        extras: toolCall.extras,
                        extra_content: toolCall.extra_content,
                      }],
                ),
              },
      })),
    },
  ];
}

export function createDecoder(
  sink: DecodeSink,
  reasoningKey?: string,
  onReasoningKey?: (reasoningKey: string) => void,
): Decoder<RawChunk> {
  const bufferedToolCalls = new Map<number | string, BufferedStreamToolCall>();
  const pendingIndexlessToolCalls: (Omit<BufferedStreamToolCall, 'emitted'> & { position: number })[] = [];
  const openIndexlessPositions = new Set<number>();
  const seenIndexes = new Set<number | string>();
  let lastActiveIndex: number | string | undefined;
  let seenReasoningContent = false;

  const closeActiveToolCall = (): void => {
    openIndexlessPositions.clear();
    if (lastActiveIndex === undefined) return;
    if (bufferedToolCalls.get(lastActiveIndex)?.emitted === true) {
      sink.onToolCallEnd(lastActiveIndex);
    }
    lastActiveIndex = undefined;
  };

  function convertStreamToolCall(
    toolCall: RawStreamToolCallDelta,
    position: number,
  ): StreamedMessagePart[] {
    const streamIndex = toolCall.index;
    const functionName = toolCall.function?.name;
    const functionArguments = toolCall.function?.arguments;
    const rawExtras = toolCall.extras ?? undefined;
    const extraContent = toolCall.extra_content ?? undefined;
    const extras = extraContent === undefined
      ? rawExtras
      : { ...rawExtras, extra_content: extraContent };
    const hasConcreteName = typeof functionName === 'string' && functionName.length > 0;
    const hasArguments = typeof functionArguments === 'string' && functionArguments.length > 0;

    if (streamIndex === undefined) {
      if (!hasConcreteName) {
        if (openIndexlessPositions.has(position)) {
          if (hasArguments || extras !== undefined) {
            return [{
              type: 'tool_call_part',
              argumentsPart: hasArguments ? functionArguments : null,
              ...(extras === undefined ? {} : { extras }),
            }];
          }
          return [];
        }
        if (toolCall.id !== undefined || hasArguments || extras !== undefined) {
          const existing = pendingIndexlessToolCalls.find((entry) => entry.position === position);
          const pending = existing ?? { position, arguments: '' };
          if (existing === undefined) pendingIndexlessToolCalls.push(pending);
          if (toolCall.id !== undefined) pending.id = toolCall.id;
          if (hasArguments) pending.arguments += functionArguments;
          if (extras !== undefined) pending.extras = { ...pending.extras, ...extras };
        }
        return [];
      }
      openIndexlessPositions.add(position);
      const pendingIndex = pendingIndexlessToolCalls.findIndex((entry) => entry.position === position);
      const [pending] = pendingIndexlessToolCalls.splice(pendingIndex >= 0 ? pendingIndex : 0, 1);
      return [
        {
          type: 'function',
          id: toolCall.id ?? pending?.id ?? randomUUID(),
          name: functionName,
          arguments:
            pending !== undefined && pending.arguments.length > 0
              ? pending.arguments + (functionArguments ?? '')
              : (functionArguments ?? null),
          extras:
            extras === undefined
              ? pending?.extras
              : { ...pending?.extras, ...extras },
        },
      ];
    }

    const buffered = bufferedToolCalls.get(streamIndex) ?? { arguments: '', emitted: false };
    if (toolCall.id !== undefined) {
      buffered.id = toolCall.id;
    }
    if (extras !== undefined) {
      buffered.extras = { ...buffered.extras, ...extras };
    }
    if (!buffered.emitted) {
      if (!hasConcreteName) {
        if (hasArguments) {
          buffered.arguments += functionArguments;
        }
        bufferedToolCalls.set(streamIndex, buffered);
        return [];
      }
      buffered.emitted = true;
      const initialArguments =
        buffered.arguments.length > 0
          ? buffered.arguments + (functionArguments ?? '')
          : (functionArguments ?? null);
      buffered.arguments = '';
      bufferedToolCalls.set(streamIndex, buffered);
      return [
        {
          type: 'function',
          id: buffered.id ?? toolCall.id ?? randomUUID(),
          name: functionName,
          arguments: initialArguments,
          extras: buffered.extras,
          _streamIndex: streamIndex,
        },
      ];
    }
    if (!hasArguments && extras === undefined) {
      return [];
    }
    return [{
      type: 'tool_call_part',
      argumentsPart: hasArguments ? functionArguments : null,
      index: streamIndex,
      ...(extras === undefined ? {} : { extras }),
    }];
  }

  return {
    push(chunk) {
      if (typeof chunk.id === 'string' && chunk.id.length > 0) {
        sink.onMessageId(chunk.id);
      }
      const usage = parseUsage(chunk.usage ?? chunk.choices?.[0]?.usage);
      if (usage !== undefined) {
        sink.onUsage(usage);
      }
      const delta = chunk.choices?.[0]?.delta;
      if (delta) {
        const reasoningDetails =
          reasoningKey === undefined ? extractReasoningDetails(delta) : undefined;
        const reasoningStrings = extractReasoningStrings(delta);
        const detected = reasoningStrings[0];
        if (reasoningKey === undefined && detected !== undefined) {
          onReasoningKey?.(detected.key);
        }
        for (const reasoning of reasoningStrings) {
          if (reasoning.key === 'reasoning_content') {
            seenReasoningContent = true;
          }
          sink.onDelta({
            type: 'think',
            think: reasoning.value,
            reasoningKey: reasoning.key,
          });
        }
        if (reasoningDetails !== undefined) {
          for (const part of convertReasoningDetails(reasoningDetails, seenReasoningContent)) {
            sink.onDelta(part);
          }
        }
        if (typeof delta.content === 'string' && delta.content.length > 0) {
          sink.onDelta({ type: 'text', text: delta.content });
        }
        for (const [position, toolCall] of (delta.tool_calls ?? []).entries()) {
          const streamIndex = toolCall.index;
          if (
            streamIndex !== undefined &&
            streamIndex !== lastActiveIndex &&
            !seenIndexes.has(streamIndex)
          ) {
            closeActiveToolCall();
            seenIndexes.add(streamIndex);
            lastActiveIndex = streamIndex;
          }
          for (const part of convertStreamToolCall(toolCall, position)) {
            sink.onDelta(part);
          }
        }
      }
      const finishReason = chunk.choices?.[0]?.finish_reason;
      if (finishReason !== undefined && finishReason !== null) {
        closeActiveToolCall();
        sink.onFinish(normalizeFinishReason(finishReason));
      }
    },
    end: closeActiveToolCall,
  };
}

export function isOpenAIInsufficientQuotaCode(code: string | null | undefined): boolean {
  return code === 'insufficient_quota' || code === 'exceeded_current_quota_error';
}

export function isContextOverflowErrorCode(code: string | null | undefined): boolean {
  return code === 'context_length_exceeded';
}

export function isOpenAIRateLimitErrorCode(code: string | null | undefined): boolean {
  return (
    code === 'rate_limit_exceeded' ||
    code === 'rate_limit_reached_error' ||
    code === 'rate_limit_error'
  );
}

export function isOpenAIOverloadedErrorCode(code: string | null | undefined): boolean {
  return code === 'overloaded_error' || code === 'engine_overloaded_error';
}

function isOpenAIInsufficientQuotaError(error: RawOpenAISDKAPIError): boolean {
  if (error.status !== 429 && error.status !== undefined) return false;
  const body = error.error as { code?: unknown; type?: unknown } | undefined;
  return [error.code, error.type, body?.code, body?.type].some(
    (code) => typeof code === 'string' && isOpenAIInsufficientQuotaCode(code),
  );
}

export function decodeError(error: unknown, source?: 'stream'): LlmRemoteErrorMessage {
  if (error instanceof RawOpenAISDKConnectionTimeoutError) {
    return { kind: 'timeout', message: error.message, retryable: true };
  }
  if (error instanceof RawOpenAISDKConnectionError) {
    const cause = error.cause;
    return {
      kind: 'connection',
      message: cause instanceof Error ? cause.message : error.message,
      retryable: !isUnreachableConnection(error),
      code:
        typeof cause === 'object' && cause !== null && typeof (cause as { code?: unknown }).code === 'string'
          ? (cause as { code: string }).code
          : undefined,
      name: cause instanceof Error ? cause.name : undefined,
    };
  }
  if (error instanceof RawOpenAISDKAPIError) {
    const body = error.error as
      | { code?: unknown; message?: unknown; type?: unknown }
      | undefined;
    const message = typeof body?.message === 'string' ? body.message : '';
    const code =
      error.code ?? (typeof body?.code === 'string' ? body.code : undefined);
    const type =
      error.type ?? (typeof body?.type === 'string' ? body.type : undefined);
    const statusCode = source === 'stream' ? undefined : error.status;
    const statusInfo = {
      requestId: error.requestID ?? null,
      retryAfterMs: parseRetryAfterMs(error.headers),
      headers: headersToRecord(error.headers),
    };
    if (isOpenAIInsufficientQuotaError(error)) {
      return { kind: 'quota_exhausted', message, statusCode, retryable: false, ...statusInfo };
    }
    if (isOpenAIOverloadedErrorCode(code) || isOpenAIOverloadedErrorCode(type)) {
      return { kind: 'overloaded', message, statusCode, retryable: true, ...statusInfo };
    }
    if (isContextOverflowErrorCode(code) || isContextOverflowErrorCode(type)) {
      return { kind: 'context_overflow', message, statusCode, retryable: false, ...statusInfo };
    }
    if (statusCode !== undefined) {
      return toLlmStatusErrorMessage({
        statusCode,
        message,
        retryable: isTransientHttpStatus(statusCode),
        code,
        ...statusInfo,
      });
    }
    if (error.error !== undefined) {
      if (isOpenAIRateLimitErrorCode(code) || isOpenAIRateLimitErrorCode(type)) {
        return { kind: 'rate_limit', message, retryable: true, ...statusInfo };
      }
      return toLlmStreamErrorMessage({
        businessCode: error.status,
        message,
        retryable: error.status === undefined || isTransientHttpStatus(error.status),
        code,
        ...statusInfo,
      });
    }
    if (source === 'stream') {
      return toLlmStreamErrorMessage({
        businessCode: error.status,
        message: '',
        retryable: error.status === undefined || isTransientHttpStatus(error.status),
        ...statusInfo,
      });
    }
  }
  if (
    error instanceof RawOpenAISDKAPIError &&
    error.constructor === RawOpenAISDKAPIError &&
    error.error === undefined
  ) {
    return toLlmTransportErrorMessage(error.message);
  }
  if (error instanceof RawOpenAISDKError) {
    return { kind: 'provider', message: `Error: ${error.message}`, retryable: true };
  }
  if (error instanceof Error) {
    return toLlmTransportErrorMessage(error.message);
  }
  return { kind: 'unknown', message: String(error), retryable: false };
}
