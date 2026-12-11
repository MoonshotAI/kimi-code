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
  NO_FINISH,
  type FinishInfo,
  type LlmRemoteErrorMessage,
  type FinishReason,
  type TokenUsage,
} from '#/llm/response';
import {
  isVacuousContentPart,
  mergePassthrough,
  type PassthroughFields,
  type StreamedMessagePart,
  type ThinkPart,
} from '#/llm/message';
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
  type?: string;
  function?: { name?: string; arguments?: string } | null;
  extras?: Record<string, unknown> | null;
  [extension: string]: unknown;
};

type RawContentPart = {
  type?: string;
  text?: string;
  [extension: string]: unknown;
};

export type RawChunk = {
  id?: string;
  choices?: {
    delta?: {
      role?: string;
      content?: string | (RawContentPart | null)[] | null;
      reasoning_content?: string | null;
      tool_calls?: RawStreamToolCallDelta[];
      [extension: string]: unknown;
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
  [extension: string]: unknown;
};

export type RawResponse = {
  id?: string;
  choices?: {
    message?: {
      role?: string;
      content?: string | (RawContentPart | null)[] | null;
      reasoning_content?: string | null;
      tool_calls?: RawToolCall[];
      [extension: string]: unknown;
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

const CONTENT_PART_FIELDS = new Set(['type', 'text']);
const TOOL_CALL_FIELDS = new Set(['index', 'id', 'type', 'function', 'extras']);

function collectPassthrough(
  source: Record<string, unknown>,
  knownFields: ReadonlySet<string>,
  modelKey: string | undefined,
): PassthroughFields | undefined {
  if (modelKey === undefined) return undefined;
  const entries = Object.entries(source).filter(([key]) => !knownFields.has(key));
  if (entries.length === 0) return undefined;
  return {
    [modelKey]: Object.fromEntries(entries.map(([key, value]) => [key, structuredClone(value)])),
  };
}

function decodeContent(
  content: string | (RawContentPart | null)[] | null | undefined,
  modelKey: string | undefined,
): StreamedMessagePart[] {
  if (typeof content === 'string') {
    return content.length === 0 ? [] : [{ type: 'text', text: content }];
  }
  if (!Array.isArray(content)) return [];
  const parts: StreamedMessagePart[] = [];
  for (const part of content) {
    if (part === null || typeof part !== 'object' || part.type !== 'text' || typeof part.text !== 'string') continue;
    const passthrough = collectPassthrough(part, CONTENT_PART_FIELDS, modelKey);
    if (part.text.length === 0 && passthrough === undefined) continue;
    parts.push({
      type: 'text',
      text: part.text,
      ...(passthrough === undefined ? {} : { passthrough }),
    });
  }
  return parts;
}

interface BufferedStreamToolCall {
  id?: string;
  arguments: string;
  emitted: boolean;
  extras?: Record<string, unknown>;
  passthrough?: PassthroughFields;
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
                    : [{ ...toolCall, index }],
                ),
              },
      })),
    },
  ];
}

export function createDecoder(
  sink: DecodeSink,
  passthroughKey?: string,
  reasoningKey?: string,
  onReasoningKey?: (reasoningKey: string) => void,
): Decoder<RawChunk> {
  const bufferedToolCalls = new Map<number | string, BufferedStreamToolCall>();
  const seenIndexes = new Set<number | string>();
  let lastActiveIndex: number | string | undefined;
  let seenReasoningContent = false;
  const emittedThinkKeys = new Set<string>();
  let textPending = false;
  const deferredEmptyKeys = new Set<string>();

  const notePending = (part: StreamedMessagePart): void => {
    if (part.type === 'text') {
      textPending = true;
      return;
    }
    if (part.type === 'think' && textPending && isVacuousContentPart(part)) {
      return;
    }
    if (part.type === 'tool_call_part' && part.index !== undefined && textPending) {
      return;
    }
    textPending = false;
  };

  const emit = (part: StreamedMessagePart): void => {
    const wasTextPending = textPending;
    const defersEmpty = part.type === 'think' && wasTextPending && isVacuousContentPart(part);
    const flushesDeferred =
      wasTextPending &&
      !defersEmpty &&
      part.type !== 'text' &&
      !(part.type === 'tool_call_part' && part.index !== undefined);
    notePending(part);
    sink.onDelta(part);
    if (part.type === 'text') {
      deferredEmptyKeys.clear();
    } else if (defersEmpty && part.reasoningKey !== undefined) {
      if (part.think.length === 0) {
        deferredEmptyKeys.add(part.reasoningKey);
      } else {
        deferredEmptyKeys.delete(part.reasoningKey);
      }
    } else if (flushesDeferred) {
      for (const key of deferredEmptyKeys) {
        emittedThinkKeys.add(key);
      }
      deferredEmptyKeys.clear();
    }
  };

  const closeActiveToolCall = (): void => {
    if (lastActiveIndex === undefined) return;
    if (bufferedToolCalls.get(lastActiveIndex)?.emitted === true) {
      sink.onToolCallEnd(lastActiveIndex);
    }
    lastActiveIndex = undefined;
  };

  function convertStreamToolCall(
    toolCall: RawStreamToolCallDelta,
  ): StreamedMessagePart[] {
    const passthrough = collectPassthrough(toolCall, TOOL_CALL_FIELDS, passthroughKey);
    if ((toolCall.function === undefined || toolCall.function === null) && passthrough === undefined) {
      return [];
    }
    const streamIndex = toolCall.index;
    const extras = toolCall.extras !== undefined && toolCall.extras !== null ? toolCall.extras : undefined;
    const functionName = toolCall.function?.name;
    const functionArguments = toolCall.function?.arguments;
    const hasConcreteName = typeof functionName === 'string' && functionName.length > 0;
    const hasArguments = typeof functionArguments === 'string' && functionArguments.length > 0;

    if (streamIndex === undefined) {
      if (hasConcreteName) {
        return [
          {
            type: 'function',
            id: toolCall.id ?? randomUUID(),
            name: functionName,
            arguments: functionArguments ?? null,
            extras,
            ...(passthrough === undefined ? {} : { passthrough }),
          },
        ];
      }
      if (hasArguments) {
        return [{ type: 'tool_call_part', argumentsPart: functionArguments }];
      }
      return [];
    }

    const buffered = bufferedToolCalls.get(streamIndex) ?? { arguments: '', emitted: false };
    if (toolCall.id !== undefined) {
      buffered.id = toolCall.id;
    }
    if (extras !== undefined) {
      buffered.extras = extras;
    }
    if (passthrough !== undefined) {
      buffered.passthrough = mergePassthrough(buffered.passthrough, passthrough);
    }
    bufferedToolCalls.set(streamIndex, buffered);
    if (!buffered.emitted) {
      if (!hasConcreteName) {
        if (hasArguments) {
          buffered.arguments += functionArguments;
        }
        return [];
      }
      buffered.emitted = true;
      const initialArguments =
        buffered.arguments.length > 0
          ? buffered.arguments + (functionArguments ?? '')
          : (functionArguments ?? null);
      buffered.arguments = '';
      return [
        {
          type: 'function',
          id: buffered.id ?? toolCall.id ?? randomUUID(),
          name: functionName,
          arguments: initialArguments,
          extras: buffered.extras,
          ...(buffered.passthrough === undefined ? {} : { passthrough: buffered.passthrough }),
          _streamIndex: streamIndex,
        },
      ];
    }
    if (!hasArguments) {
      return [];
    }
    return [{ type: 'tool_call_part', argumentsPart: functionArguments, index: streamIndex }];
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
        const reasoningStrings = extractReasoningStrings(delta);
        const detected = reasoningStrings[0];
        if (reasoningKey === undefined && detected !== undefined) {
          onReasoningKey?.(detected.key);
        }
        for (const reasoning of reasoningStrings) {
          if (reasoning.key === 'reasoning_content') {
            seenReasoningContent = true;
          }
        }
        const reasoningDetails =
          reasoningKey === undefined ? extractReasoningDetails(delta) : undefined;
        const detailParts =
          reasoningDetails !== undefined
            ? convertReasoningDetails(reasoningDetails, seenReasoningContent)
            : [];
        const contentParts = decodeContent(delta.content, passthroughKey);
        const discardedMarkers: ThinkPart[] = [];
        for (const [index, reasoning] of reasoningStrings.entries()) {
          const part: ThinkPart = {
            type: 'think',
            think: reasoning.value,
            reasoningKey: reasoning.key,
          };
          const vacuous = isVacuousContentPart(part);
          if (reasoning.value.length === 0 && emittedThinkKeys.has(reasoning.key)) {
            continue;
          }
          const laterRetains =
            reasoningStrings.slice(index + 1).some((item) => item.value.trim().length > 0) ||
            detailParts.length > 0;
          if (vacuous && textPending && contentParts.length > 0 && !laterRetains) {
            discardedMarkers.push(part);
            continue;
          }
          if (!(vacuous && textPending)) {
            emittedThinkKeys.add(reasoning.key);
          }
          emit(part);
        }
        for (const part of detailParts) {
          emit(part);
        }
        for (const part of contentParts) {
          emit(part);
        }
        const survivorsByKey = new Map<string, ThinkPart>();
        for (const marker of discardedMarkers) {
          const key = marker.reasoningKey;
          if (key !== undefined && !emittedThinkKeys.has(key)) {
            survivorsByKey.set(key, marker);
          }
        }
        let pendingSurvivors = [...survivorsByKey.values()];
        let survivorEmitted = false;
        let retainsReplay = false;
        for (const toolCall of delta.tool_calls ?? []) {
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
          for (const part of convertStreamToolCall(toolCall)) {
            if (pendingSurvivors.length > 0) {
              for (const survivor of pendingSurvivors) {
                emit(survivor);
              }
              pendingSurvivors = [];
              survivorEmitted = true;
            }
            if (part.type !== 'tool_call_part' || part.index === undefined) {
              retainsReplay = true;
            }
            emit(part);
          }
        }
        if (retainsReplay && survivorEmitted) {
          for (const survivorKey of survivorsByKey.keys()) {
            emittedThinkKeys.add(survivorKey);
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
