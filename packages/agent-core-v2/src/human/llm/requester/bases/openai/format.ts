import { randomUUID } from 'node:crypto';

import OpenAI, {
  APIConnectionError as RawOpenAISDKConnectionError,
  APIConnectionTimeoutError as RawOpenAISDKConnectionTimeoutError,
  APIError as RawOpenAISDKAPIError,
  OpenAIError as RawOpenAISDKError,
} from 'openai';

import {
  headersToRecord,
  isAbortError,
  parseRetryAfterMs,
  sanitizeStatusErrorMessage,
  toLlmErrorMessage,
  isTransientHttpStatus,
  toLlmStatusErrorMessage,
  toLlmStreamErrorMessage,
  toLlmTransportErrorMessage,
  type LlmRemoteErrorMessage,
} from '#/llm/errors';
import { NO_FINISH, type FinishInfo, type FinishReason } from '#/llm/finish-reason';
import { type Message, type StreamedMessagePart, type ToolDescription } from '#/llm/message';
import { reasoningEffortForModel } from '#/llm/modelFamily';
import type {
  FormatRequestInput,
  ProtocolFormat,
  StreamParser,
  StreamParserOptions,
} from '#/llm/protocol/format';
import { toolResultToPlainText } from '#/llm/protocol/patterns';
import { applyPatterns } from '#/llm/protocol/rewrite';
import type { ToolMessageConversion } from '#/llm/requester/requester';
import type { ResponseFormat } from '#/llm/response-format';
import type { LlmLogger } from '#/log/log';

import type { OpenAIRawChunk, OpenAIRawStreamToolCallDelta, OpenAIWireMessage } from './contract';
import { lowerMessage } from './lower';
import { extractToolMedia } from './patterns';
import {
  convertReasoningDetails,
  extractReasoningDetails,
  extractReasoningStrings,
} from './reasoning-key';
import { parseOpenAIUsage } from './usage';

export function responseFormatToOpenAI(format: ResponseFormat): Record<string, unknown> {
  if (format.type === 'json_object') {
    return { type: 'json_object' };
  }
  return {
    type: 'json_schema',
    json_schema: {
      name: format.jsonSchema.name,
      schema: format.jsonSchema.schema,
      strict: format.jsonSchema.strict,
      description: format.jsonSchema.description,
    },
  };
}

export function encodeOpenAICacheKey(cacheKey: string): Record<string, unknown> {
  return { prompt_cache_key: cacheKey };
}

export function encodeOpenAIThinkHistoryKwargs(model: string): Record<string, unknown> {
  return { reasoning_effort: reasoningEffortForModel(model)?.historyDefault ?? 'high' };
}

const CHAT_COMPLETIONS_MAX_OUTPUT_TOKENS_CEILING = 128 * 1024;

function usesMaxCompletionTokens(model: string): boolean {
  const normalized = model.toLowerCase();
  return /^o\d+(?:$|[-.])/.test(normalized) || /^gpt-(?:[5-9]|\d{2,})(?:$|[-.])/.test(normalized);
}

export function encodeOpenAIMaxCompletionTokens(
  model: string,
  cap: number,
): Record<string, unknown> {
  const capped = Math.max(1, Math.min(cap, CHAT_COMPLETIONS_MAX_OUTPUT_TOKENS_CEILING));
  return usesMaxCompletionTokens(model)
    ? { max_completion_tokens: capped }
    : { max_tokens: capped };
}

export function defaultOpenAITool(tool: ToolDescription): Record<string, unknown> {
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  };
}

interface BufferedStreamToolCall {
  id?: string;
  arguments: string;
  emitted: boolean;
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

export { parseOpenAIUsage };

export interface OpenAIRequestParams {
  readonly params: OpenAI.Chat.ChatCompletionCreateParamsStreaming;
  readonly headers?: Record<string, string>;
}

export interface OpenAILowerOptions {
  readonly reasoningKey: string;
  readonly preserveThinking: boolean;
  readonly echoFullReasoning: boolean;
  readonly toolMessageConversion: ToolMessageConversion | undefined;
}

export interface OpenAILoweredMessage {
  readonly source: Message;
  readonly message: OpenAIWireMessage;
}

export function lowerOpenAIMessages(
  input: FormatRequestInput,
  options: OpenAILowerOptions,
): OpenAILoweredMessage[] {
  const conversion = options.toolMessageConversion;
  const mediaPattern =
    conversion === 'extract_text'
      ? toolResultToPlainText
      : conversion === 'keep_parts'
        ? undefined
        : extractToolMedia;
  const normalized =
    mediaPattern === undefined ? input.messages : applyPatterns(input.messages, [mediaPattern]);
  return normalized.flatMap((message) =>
    lowerMessage(message, {
      reasoningKey: options.reasoningKey,
      preserveThinking: options.preserveThinking,
      echoFullReasoning: options.echoFullReasoning,
      toolMessageConversion: conversion,
    }).map((wire) => ({ source: message, message: wire })),
  );
}

export interface OpenAIRequestParts {
  readonly messages: readonly OpenAIWireMessage[];
  readonly tools: readonly Record<string, unknown>[];
  readonly kwargs: Readonly<Record<string, unknown>>;
}

export function stripIgnoredSamplingParams(
  kwargs: Record<string, unknown>,
  ignored: readonly string[],
): Record<string, unknown> {
  if (ignored.length === 0) return kwargs;
  const absent = ignored.every((name) => !(name in kwargs));
  if (absent) return kwargs;
  const filtered: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(kwargs)) {
    if (ignored.includes(key)) continue;
    filtered[key] = value;
  }
  return filtered;
}

export function assembleOpenAIRequest(
  input: FormatRequestInput,
  parts: OpenAIRequestParts,
): Record<string, unknown> {
  return {
    model: input.model.model,
    messages: parts.messages,
    tools: parts.tools.length === 0 ? undefined : parts.tools,
    stream: true,
    stream_options: { include_usage: true },
    ...parts.kwargs,
  };
}

export function encodeOpenAIRequest(params: Record<string, unknown>): OpenAIRequestParams {
  return { params: params as unknown as OpenAI.Chat.ChatCompletionCreateParamsStreaming };
}

export interface OpenAIStreamParserOptions extends StreamParserOptions<OpenAIRawChunk> {
  readonly reasoningKey?: string;
}

export interface OpenAIProtocolFormat extends ProtocolFormat<OpenAIRawChunk> {
  createStreamParser(options?: OpenAIStreamParserOptions): StreamParser<OpenAIRawChunk>;
}

export function createOpenAIFormat(log?: LlmLogger): OpenAIProtocolFormat {
  return {
    createStreamParser(options?: OpenAIStreamParserOptions) {
      const bufferedToolCalls = new Map<number | string, BufferedStreamToolCall>();
      let seenReasoningContent = false;

      function convertStreamToolCall(
        toolCall: OpenAIRawStreamToolCallDelta,
      ): StreamedMessagePart[] {
        if (toolCall.function === undefined || toolCall.function === null) {
          return [];
        }
        const streamIndex = toolCall.index;
        const functionName = toolCall.function.name;
        const functionArguments = toolCall.function.arguments;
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
              _streamIndex: streamIndex,
            },
          ];
        }
        if (!hasArguments) {
          return [];
        }
        return [{ type: 'tool_call_part', argumentsPart: functionArguments, index: streamIndex }];
      }

      return (chunk, sink) => {
        if (typeof chunk.id === 'string' && chunk.id.length > 0) {
          sink.onMessageId?.(chunk.id);
        }
        const defaultUsage = parseOpenAIUsage(chunk.usage ?? chunk.choices?.[0]?.usage, log);
        const usage =
          options?.resolveUsage === undefined
            ? defaultUsage
            : options.resolveUsage(chunk, defaultUsage);
        if (usage !== undefined) {
          sink.onUsage?.(usage);
        }
        const choice = chunk.choices?.[0];
        if (choice?.finish_reason !== undefined && choice.finish_reason !== null) {
          sink.onFinish(normalizeFinishReason(choice.finish_reason));
        }
        const delta = choice?.delta;
        if (!delta) {
          return;
        }
        const reasoningDetails =
          options?.reasoningKey === undefined ? extractReasoningDetails(delta) : undefined;
        for (const reasoning of extractReasoningStrings(delta, options?.reasoningKey)) {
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
        for (const toolCall of delta.tool_calls ?? []) {
          for (const part of convertStreamToolCall(toolCall)) {
            sink.onDelta(part);
          }
        }
      };
    },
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

interface OpenAIErrorBody {
  readonly code?: unknown;
  readonly message?: unknown;
  readonly type?: unknown;
}

function openAIErrorBody(error: RawOpenAISDKAPIError): OpenAIErrorBody | undefined {
  const body = (error as { error?: unknown }).error;
  return typeof body === 'object' && body !== null ? (body as OpenAIErrorBody) : undefined;
}

function openAIErrorMessage(body: OpenAIErrorBody | undefined): string {
  return typeof body?.message === 'string' ? body.message : '';
}

function openAIErrorCode(error: RawOpenAISDKAPIError, body: OpenAIErrorBody | undefined): string | undefined {
  const own = typeof error.code === 'string' ? error.code : undefined;
  if (own !== undefined) return own;
  return typeof body?.code === 'string' ? body.code : undefined;
}

function openAIErrorType(error: RawOpenAISDKAPIError, body: OpenAIErrorBody | undefined): string | undefined {
  const own = typeof error.type === 'string' ? error.type : undefined;
  if (own !== undefined) return own;
  return typeof body?.type === 'string' ? body.type : undefined;
}

function isOpenAIInsufficientQuotaError(
  error: RawOpenAISDKAPIError,
  body: OpenAIErrorBody | undefined,
): boolean {
  if (error.status !== 429 && error.status !== undefined) return false;
  return [error.code, error.type, body?.code, body?.type].some(
    (code) => typeof code === 'string' && isOpenAIInsufficientQuotaCode(code),
  );
}

export function convertOpenAIError(
  error: unknown,
  classifyErrorHook?: (error: unknown) => LlmRemoteErrorMessage | undefined,
  source?: 'stream',
): LlmRemoteErrorMessage {
  if (isAbortError(error)) {
    return toLlmErrorMessage(error);
  }
  const hooked = classifyErrorHook?.(error);
  if (hooked !== undefined) {
    return hooked;
  }
  if (error instanceof RawOpenAISDKConnectionTimeoutError) {
    return { kind: 'timeout', message: error.message, retryable: true };
  }
  if (error instanceof RawOpenAISDKConnectionError) {
    return { kind: 'connection', message: error.message, retryable: true };
  }
  if (error instanceof RawOpenAISDKAPIError) {
    const body = openAIErrorBody(error);
    const message = openAIErrorMessage(body);
    const code = openAIErrorCode(error, body);
    const type = openAIErrorType(error, body);
    const statusCode = source === 'stream' ? undefined : error.status;
    const statusInfo = {
      requestId: error.requestID ?? null,
      retryAfterMs: parseRetryAfterMs(error.headers),
      headers: headersToRecord(error.headers),
    };
    if (isOpenAIInsufficientQuotaError(error, body)) {
      return {
        kind: 'quota_exhausted',
        message: message.length > 0 ? message : sanitizeStatusErrorMessage(error.message),
        statusCode,
        retryable: false,
        ...statusInfo,
      };
    }
    if (isOpenAIOverloadedErrorCode(code) || isOpenAIOverloadedErrorCode(type)) {
      return {
        kind: 'overloaded',
        message: message.length > 0 ? message : error.message,
        statusCode,
        retryable: true,
        ...statusInfo,
      };
    }
    if (isContextOverflowErrorCode(code) || isContextOverflowErrorCode(type)) {
      return {
        kind: 'context_overflow',
        message: message.length > 0 ? message : error.message,
        statusCode,
        retryable: false,
        ...statusInfo,
      };
    }
    if (statusCode !== undefined) {
      return toLlmStatusErrorMessage({
        statusCode,
        message: message.length > 0 ? message : error.message,
        retryable: isTransientHttpStatus(statusCode),
        ...statusInfo,
      });
    }
    if (error.error !== undefined) {
      if (isOpenAIRateLimitErrorCode(code) || isOpenAIRateLimitErrorCode(type)) {
        return {
          kind: 'rate_limit',
          message,
          retryable: true,
          ...statusInfo,
        };
      }
      return toLlmStreamErrorMessage({
        businessCode: error.status,
        message,
        retryable: error.status === undefined || isTransientHttpStatus(error.status),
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
