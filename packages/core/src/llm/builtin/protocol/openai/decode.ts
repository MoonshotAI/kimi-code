import {
  APIConnectionError as RawOpenAISDKConnectionError,
  APIConnectionTimeoutError as RawOpenAISDKConnectionTimeoutError,
  APIError as RawOpenAISDKAPIError,
  OpenAIError as RawOpenAISDKError,
} from 'openai';
import { v4 as randomUUID } from 'uuid';

import { headersToRecord, parseRetryAfterMs } from '#/llm/protocol/kit/http';
import { isAbortError, toLlmErrorMessage } from '#/llm/protocol/errors';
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
import {
  mergeWireExtensions,
  type StreamedMessagePart,
  type ThinkPart,
  type WireExtensions,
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
  extras?: Record<string, unknown>;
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
  extras?: Record<string, unknown>;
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

const MESSAGE_FIELDS = new Set([
  'role',
  'content',
  'reasoning_content',
  'reasoning_details',
  'reasoning',
  'tool_calls',
]);
const CONTENT_PART_FIELDS = new Set(['type', 'text']);
const TOOL_CALL_FIELDS = new Set(['index', 'id', 'type', 'function', 'extras']);

function opaqueFields(
  source: Record<string, unknown>,
  knownFields: ReadonlySet<string>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(source)
      .filter(([key]) => !knownFields.has(key))
      .map(([key, value]) => [key, structuredClone(value)]),
  );
}

function openAIExtensions(fields: Record<string, unknown>): WireExtensions | undefined {
  return Object.keys(fields).length === 0 ? undefined : { openai: fields };
}

function decodeContent(
  content: string | (RawContentPart | null)[] | null | undefined,
): StreamedMessagePart[] {
  if (typeof content === 'string') {
    return content.length === 0 ? [] : [{ type: 'text', text: content }];
  }
  if (!Array.isArray(content)) return [];
  const parts: StreamedMessagePart[] = [];
  for (const part of content) {
    if (part === null || typeof part !== 'object' || part.type !== 'text' || typeof part.text !== 'string') continue;
    const wireExtensions = openAIExtensions(opaqueFields(part, CONTENT_PART_FIELDS));
    if (part.text.length === 0 && wireExtensions === undefined) continue;
    parts.push({
      type: 'text',
      text: part.text,
      ...(wireExtensions === undefined ? {} : { wireExtensions }),
    });
  }
  return parts;
}

const UNINDEXED_TOOL_CALL = Symbol('unindexed');
type ToolCallBufferKey = number | string | typeof UNINDEXED_TOOL_CALL;

interface BufferedStreamToolCall {
  index?: number | string;
  id?: string;
  arguments: string;
  emitted: boolean;
  extensionsDirty: boolean;
  extras?: Record<string, unknown>;
  wireExtensions?: WireExtensions;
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
  reasoningKey?: string,
  onReasoningKey?: (reasoningKey: string) => void,
): Decoder<RawChunk> {
  const bufferedToolCalls = new Map<ToolCallBufferKey, BufferedStreamToolCall>();
  const seenIndexes = new Set<number | string>();
  let activeKey: ToolCallBufferKey | undefined;
  let seenReasoningContent = false;

  const closeActiveToolCall = (): void => {
    if (activeKey === undefined) return;
    const buffered = bufferedToolCalls.get(activeKey);
    if (buffered?.emitted === true) {
      sink.onToolCallEnd(buffered.index, buffered.wireExtensions);
      buffered.extensionsDirty = false;
    }
    activeKey = undefined;
  };

  const flushRemainingToolCalls = (): void => {
    closeActiveToolCall();
    for (const buffered of bufferedToolCalls.values()) {
      if (!buffered.emitted || !buffered.extensionsDirty) continue;
      sink.onToolCallEnd(buffered.index, buffered.wireExtensions);
      buffered.extensionsDirty = false;
    }
  };

  function resolveBufferKey(toolCall: RawStreamToolCallDelta): ToolCallBufferKey {
    if (toolCall.index !== undefined) return toolCall.index;
    const hasConcreteName = typeof toolCall.function?.name === 'string' && toolCall.function.name.length > 0;
    if (activeKey !== UNINDEXED_TOOL_CALL || !hasConcreteName || bufferedToolCalls.get(UNINDEXED_TOOL_CALL)?.emitted !== true) {
      return activeKey ?? UNINDEXED_TOOL_CALL;
    }
    closeActiveToolCall();
    bufferedToolCalls.delete(UNINDEXED_TOOL_CALL);
    activeKey = UNINDEXED_TOOL_CALL;
    return UNINDEXED_TOOL_CALL;
  }

  function convertStreamToolCall(
    toolCall: RawStreamToolCallDelta,
  ): StreamedMessagePart[] {
    const bufferKey = resolveBufferKey(toolCall);
    if (activeKey === undefined) activeKey = bufferKey;
    const buffered = bufferedToolCalls.get(bufferKey) ?? {
      index: typeof bufferKey === 'symbol' ? undefined : bufferKey,
      arguments: '',
      emitted: false,
      extensionsDirty: false,
    };
    const fields = opaqueFields(toolCall, TOOL_CALL_FIELDS);
    if (Object.keys(fields).length > 0) {
      buffered.wireExtensions = mergeWireExtensions(buffered.wireExtensions, { openai: fields });
      buffered.extensionsDirty = true;
    }
    if (toolCall.id !== undefined) {
      buffered.id = toolCall.id;
    }
    if (toolCall.extras !== undefined) {
      buffered.extras = toolCall.extras;
    }
    bufferedToolCalls.set(bufferKey, buffered);
    if (toolCall.function === undefined || toolCall.function === null) return [];
    const functionName = toolCall.function.name;
    const functionArguments = toolCall.function.arguments;
    const hasConcreteName = typeof functionName === 'string' && functionName.length > 0;
    const hasArguments = typeof functionArguments === 'string' && functionArguments.length > 0;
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
          ...(buffered.wireExtensions === undefined ? {} : { wireExtensions: buffered.wireExtensions }),
          ...(buffered.index === undefined ? {} : { _streamIndex: buffered.index }),
        },
      ];
    }
    if (!hasArguments) {
      return [];
    }
    return [
      {
        type: 'tool_call_part',
        argumentsPart: functionArguments,
        ...(buffered.index === undefined ? {} : { index: buffered.index }),
      },
    ];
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
        const wireExtensions = openAIExtensions(opaqueFields(delta, MESSAGE_FIELDS));
        if (wireExtensions !== undefined) sink.onWireExtensions?.(wireExtensions);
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
        for (const part of decodeContent(delta.content)) {
          sink.onDelta(part);
        }
        for (const toolCall of delta.tool_calls ?? []) {
          const streamIndex = toolCall.index;
          if (
            streamIndex !== undefined &&
            streamIndex !== activeKey &&
            !seenIndexes.has(streamIndex)
          ) {
            closeActiveToolCall();
            seenIndexes.add(streamIndex);
            activeKey = streamIndex;
          }
          for (const part of convertStreamToolCall(toolCall)) {
            sink.onDelta(part);
          }
        }
      }
      const finishReason = chunk.choices?.[0]?.finish_reason;
      if (finishReason !== undefined && finishReason !== null) {
        flushRemainingToolCalls();
        sink.onFinish(normalizeFinishReason(finishReason));
      }
    },
    end: flushRemainingToolCalls,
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

export function convertOpenAIError(
  error: unknown,
  classifyErrorHook?: (error: unknown) => LlmRemoteErrorMessage | undefined,
): LlmRemoteErrorMessage {
  if (isAbortError(error)) {
    return toLlmErrorMessage(error);
  }
  const hooked = classifyErrorHook?.(error);
  if (hooked !== undefined) {
    return hooked;
  }
  return decodeError(error);
}
