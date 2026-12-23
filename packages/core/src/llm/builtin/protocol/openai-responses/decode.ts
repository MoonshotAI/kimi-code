import { v4 as randomUUID } from 'uuid';
import {
  NO_FINISH,
  type FinishInfo,
  type LlmRemoteErrorMessage,
  type TokenUsage,
} from '#/llm/response';
import type { StreamedMessagePart } from '#/llm/message';
import type { DecodeSink, Decoder } from '#/llm/protocol/protocol';
import { toLlmStreamErrorMessage } from '#/llm/protocol/rules/status';

import {
  isContextOverflowErrorCode,
  isOpenAIInsufficientQuotaCode,
  isOpenAIOverloadedErrorCode,
  isOpenAIRateLimitErrorCode,
} from '../openai/decode';
import { RESPONSES_REASONING_TEXT_KEY } from './contract';

export type RawChunk = Record<string, unknown>;

export type RawResponse = Record<string, unknown>;

export type { OpenAIResponsesRawUsage as RawUsage } from './contract';

type RawObject = Record<string, unknown>;

type ResponseOutputItemView =
  | {
      type: 'message';
      content: RawObject[];
    }
  | {
      type: 'function_call';
      itemId?: string;
      callId?: string;
      name?: string;
      arguments?: string | null;
    }
  | {
      type: 'reasoning';
      itemId?: string;
      encryptedContent?: string;
      content: RawObject[];
      summary: RawObject[];
    }
  | {
      type: 'other';
    };

export function asRawObject(value: unknown): RawObject | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as RawObject;
}

function readStringField(object: RawObject, key: string): string | undefined {
  const value = object[key];
  return typeof value === 'string' ? value : undefined;
}

function hasOwn(object: RawObject, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function readNullableStringField(object: RawObject, key: string): string | null | undefined {
  const value = object[key];
  if (value === null) return null;
  return typeof value === 'string' ? value : undefined;
}

function readNumberField(object: RawObject, key: string): number | undefined {
  const value = object[key];
  return typeof value === 'number' ? value : undefined;
}

function readObjectField(object: RawObject, key: string): RawObject | undefined {
  return asRawObject(object[key]) ?? undefined;
}

function readObjectArrayField(object: RawObject, key: string): RawObject[] | undefined {
  const value = object[key];
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((item) => {
    const objectItem = asRawObject(item);
    return objectItem === null ? [] : [objectItem];
  });
}

function failResponsesDecode(context: string, detail: string): never {
  throw new Error(`OpenAI Responses decode error: ${context} ${detail}`);
}

function requireStringField(object: RawObject, key: string, context: string): string {
  const value = readStringField(object, key);
  if (value === undefined) {
    failResponsesDecode(`${context}.${key}`, 'must be a string.');
  }
  return value;
}

function requireObjectField(object: RawObject, key: string, context: string): RawObject {
  const value = readObjectField(object, key);
  if (value === undefined) {
    failResponsesDecode(`${context}.${key}`, 'must be an object.');
  }
  return value;
}

function readResponseOutputItem(value: unknown, context: string): ResponseOutputItemView {
  const item = asRawObject(value);
  if (item === null) {
    failResponsesDecode(context, 'must be an object.');
  }

  const type = requireStringField(item, 'type', context);

  if (type === 'message') {
    return {
      type,
      content: readObjectArrayField(item, 'content') ?? [],
    };
  }

  if (type === 'function_call') {
    return {
      type,
      itemId: readStringField(item, 'id'),
      callId: readStringField(item, 'call_id'),
      name: readStringField(item, 'name'),
      arguments: readNullableStringField(item, 'arguments'),
    };
  }

  if (type === 'reasoning') {
    return {
      type,
      itemId: readStringField(item, 'id'),
      encryptedContent: readStringField(item, 'encrypted_content'),
      content: readObjectArrayField(item, 'content') ?? [],
      summary: readObjectArrayField(item, 'summary') ?? [],
    };
  }

  return { type: 'other' };
}

function responseStreamIndex(
  itemId: string | undefined,
  outputIndex: number | undefined,
): string | number | undefined {
  return itemId ?? outputIndex;
}

function reasoningIndexKeys(itemId: string | undefined, outputIndex: number | undefined): string[] {
  return [
    ...(itemId === undefined ? [] : [`id:${itemId}`]),
    ...(outputIndex === undefined ? [] : [`index:${outputIndex}`]),
  ];
}

function formatResponseStreamIndex(streamIndex: string | number | undefined): string {
  return streamIndex === undefined ? '<unindexed>' : String(streamIndex);
}

function requireFunctionCallName(item: { name?: string }): string {
  if (item.name === undefined) {
    throw new Error('OpenAI Responses function_call item is missing a name.');
  }
  return item.name;
}

function functionCallId(callId: string | undefined): string {
  return callId === undefined || callId.length === 0 ? randomUUID() : callId;
}

function errorFromOpenAIResponsesEvent(
  code: string | null,
  message: string,
): LlmRemoteErrorMessage {
  const statusInfo = {
    requestId: null,
    retryAfterMs: null,
    headers: null,
  };
  if (isContextOverflowErrorCode(code)) {
    return { kind: 'context_overflow', message, retryable: false, ...statusInfo };
  }
  if (isOpenAIInsufficientQuotaCode(code)) {
    return { kind: 'quota_exhausted', message, retryable: false, ...statusInfo };
  }
  if (isOpenAIRateLimitErrorCode(code)) {
    return { kind: 'rate_limit', message, retryable: true, ...statusInfo };
  }
  if (isOpenAIOverloadedErrorCode(code)) {
    return { kind: 'overloaded', message, retryable: true, ...statusInfo };
  }
  return toLlmStreamErrorMessage({ message, retryable: true, ...statusInfo });
}

function parseNestedGatewayStreamError(message: string):
  | {
      code: string | null;
      message: string;
    }
  | undefined {
  const marker = 'received error while streaming:';
  const markerIndex = message.indexOf(marker);
  const jsonText = markerIndex === -1 ? message.trim() : message.slice(markerIndex + marker.length).trim();
  if (!jsonText.startsWith('{') || !jsonText.endsWith('}')) return undefined;

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return undefined;
  }

  const error = asRawObject(parsed);
  if (error === null) return undefined;

  const nestedMessage = readStringField(error, 'message');
  if (nestedMessage === undefined) return undefined;

  return {
    code: readNullableStringField(error, 'code') ?? null,
    message: nestedMessage,
  };
}

function malformedStreamErrorEvent(message: string): LlmRemoteErrorMessage {
  const nested = parseNestedGatewayStreamError(message);
  if (nested !== undefined) {
    return errorFromOpenAIResponsesEvent(nested.code, nested.message);
  }

  return errorFromOpenAIResponsesEvent(null, message);
}

function readResponsesFailedResponseError(response: RawObject):
  | {
      code: string | null;
      message: string;
    }
  | undefined {
  const error = readObjectField(response, 'error');
  if (error !== undefined) {
    const code = readNullableStringField(error, 'code') ?? null;
    const message = readStringField(error, 'message') ?? '';
    return { code, message };
  }
  return undefined;
}

function normalizeResponsesFinish(
  status: string | undefined,
  incompleteReason: string | undefined,
): FinishInfo {
  if (status === 'completed') {
    return { finishReason: 'completed', rawFinishReason: 'completed' };
  }
  if (status === 'incomplete') {
    if (incompleteReason === 'max_output_tokens') {
      return { finishReason: 'truncated', rawFinishReason: 'max_output_tokens' };
    }
    if (incompleteReason === 'content_filter') {
      return { finishReason: 'filtered', rawFinishReason: 'content_filter' };
    }
    return { finishReason: 'other', rawFinishReason: incompleteReason ?? 'incomplete' };
  }
  if (status === 'failed') {
    return { finishReason: 'other', rawFinishReason: 'failed' };
  }
  return NO_FINISH;
}

function parseUsage(usage: RawObject | null | undefined): Partial<TokenUsage> | undefined {
  if (usage === null || usage === undefined) {
    return undefined;
  }
  const inputTokens = readNumberField(usage, 'input_tokens') ?? 0;
  const outputTokens = readNumberField(usage, 'output_tokens') ?? 0;
  const details = readObjectField(usage, 'input_tokens_details') ?? {};
  const inputCacheRead = readNumberField(details, 'cached_tokens');
  const inputCacheCreation = readNumberField(details, 'cache_write_tokens') ?? 0;
  return {
    inputOther: inputTokens - (inputCacheRead ?? 0) - inputCacheCreation,
    output: outputTokens,
    inputCacheRead,
    inputCacheCreation,
    raw: usage,
  };
}

function failedResponseError(response: RawObject): LlmRemoteErrorMessage {
  const error = readResponsesFailedResponseError(response);
  if (error !== undefined) {
    return errorFromOpenAIResponsesEvent(error.code, error.message);
  }
  return { kind: 'provider', message: '', retryable: true };
}

function reasoningItemTexts(item: { summary: RawObject[]; content: RawObject[] }): {
  kind: 'summary' | 'text';
  texts: string[];
} {
  const summaries = item.summary.flatMap((summary) => {
    const text = readStringField(summary, 'text');
    return text === undefined ? [] : [text];
  });
  if (summaries.some((text) => text.length > 0)) {
    return { kind: 'summary', texts: summaries };
  }
  const texts = item.content.flatMap((part) => {
    const text = readStringField(part, 'text');
    return readStringField(part, 'type') === RESPONSES_REASONING_TEXT_KEY && text !== undefined
      ? [text]
      : [];
  });
  return { kind: 'text', texts };
}

function replayOutputItem(value: RawObject, outputIndex: number): RawChunk[] {
  const item = readResponseOutputItem(value, `response.output[${outputIndex}]`);
  switch (item.type) {
    case 'message':
      return item.content.flatMap((content) => {
        const text = readStringField(content, 'text');
        return readStringField(content, 'type') === 'output_text' && text !== undefined
          ? [{ type: 'response.output_text.delta', delta: text }]
          : [];
      });
    case 'function_call':
      return [
        { type: 'response.output_item.added', output_index: outputIndex, item: value },
        { type: 'response.output_item.done', output_index: outputIndex, item: value },
      ];
    case 'reasoning': {
      const reasoning = reasoningItemTexts(item);
      const eventType =
        reasoning.kind === 'summary'
          ? 'response.reasoning_summary_text.delta'
          : 'response.reasoning_text.delta';
      return [
        ...reasoning.texts.map((delta) => ({
          type: eventType,
          delta,
          item_id: item.itemId,
          output_index: outputIndex,
        })),
        { type: 'response.output_item.done', output_index: outputIndex, item: value },
      ];
    }
    case 'other':
      return [];
  }
}

function terminalEventType(status: string | undefined): string {
  if (status === 'failed') return 'response.failed';
  if (status === 'incomplete') return 'response.incomplete';
  return 'response.completed';
}

export function replay(response: RawResponse): RawChunk[] {
  const status = readStringField(response, 'status');
  const output =
    status === 'failed'
      ? []
      : (readObjectArrayField(response, 'output') ?? []).flatMap((value, index) => replayOutputItem(value, index));
  return [...output, { type: terminalEventType(status), response }];
}

export function createDecoder(sink: DecodeSink): Decoder<RawChunk> {
  const functionCallArgumentsByIndex = new Map<number | string, string>();
  let unindexedFunctionCallArguments: string | undefined;
  const streamedReasoningKeys = new Map<string, string | undefined>();
  let unindexedReasoningStreamed = false;
  let unindexedReasoningKey: string | undefined;

  const streamedReasoningKey = (
    keys: readonly string[],
    fallback: 'summary' | 'text',
    hasTexts: boolean,
  ): string | undefined => {
    for (const key of keys) {
      if (streamedReasoningKeys.has(key)) return streamedReasoningKeys.get(key);
    }
    if (unindexedReasoningStreamed) return unindexedReasoningKey;
    return fallback === 'text' && hasTexts ? RESPONSES_REASONING_TEXT_KEY : undefined;
  };

  const hasFunctionCallArguments = (streamIndex: number | string | undefined): boolean =>
    streamIndex === undefined
      ? unindexedFunctionCallArguments !== undefined
      : functionCallArgumentsByIndex.has(streamIndex);

  const getFunctionCallArguments = (streamIndex: number | string | undefined): string =>
    streamIndex === undefined
      ? (unindexedFunctionCallArguments as string)
      : functionCallArgumentsByIndex.get(streamIndex)!;

  const setFunctionCallArguments = (
    streamIndex: number | string | undefined,
    argumentsValue: string,
  ): void => {
    if (streamIndex === undefined) {
      unindexedFunctionCallArguments = argumentsValue;
    } else {
      functionCallArgumentsByIndex.set(streamIndex, argumentsValue);
    }
  };

  const appendFunctionCallArguments = (
    streamIndex: number | string | undefined,
    argumentsPart: string,
    context: string,
  ): void => {
    if (!hasFunctionCallArguments(streamIndex)) {
      failResponsesDecode(
        context,
        `received function-call arguments for unknown stream index ${formatResponseStreamIndex(streamIndex)}.`,
      );
    }
    setFunctionCallArguments(streamIndex, getFunctionCallArguments(streamIndex) + argumentsPart);
  };

  const finalArgumentsSuffix = (
    streamIndex: number | string | undefined,
    finalArguments: string,
    context: string,
  ): StreamedMessagePart[] => {
    if (!hasFunctionCallArguments(streamIndex)) {
      failResponsesDecode(
        context,
        `received final function-call arguments for unknown stream index ${formatResponseStreamIndex(streamIndex)}.`,
      );
    }

    const accumulatedArguments = getFunctionCallArguments(streamIndex);
    if (finalArguments === accumulatedArguments) {
      return [];
    }

    if (!finalArguments.startsWith(accumulatedArguments)) {
      throw new Error(
        `OpenAI Responses final function-call arguments for stream index ${formatResponseStreamIndex(
          streamIndex,
        )} do not match the streamed argument deltas.`,
      );
    }

    const suffix = finalArguments.slice(accumulatedArguments.length);
    setFunctionCallArguments(streamIndex, finalArguments);
    if (suffix.length === 0) {
      return [];
    }

    return [{ type: 'tool_call_part', argumentsPart: suffix, index: streamIndex }];
  };

  const push = (chunk: RawChunk): void => {
    const event = asRawObject(chunk);
    if (event === null) {
      return;
    }
    const eventResponse = readObjectField(event, 'response');
    const messageId = eventResponse === undefined ? undefined : readStringField(eventResponse, 'id');
    if (messageId !== undefined) {
      sink.onMessageId(messageId);
    }
    const type = readStringField(event, 'type');
    const responseUsage =
      eventResponse === undefined ? undefined : readObjectField(eventResponse, 'usage');
    const usage = parseUsage(
      type === 'response.completed' || type === 'response.incomplete'
        ? responseUsage
        : (responseUsage ?? readObjectField(event, 'usage')),
    );
    if (usage !== undefined) {
      sink.onUsage(usage);
    }
    if (type === undefined) {
      if (!hasOwn(event, 'type')) {
        const message = readStringField(event, 'message');
        if (message !== undefined) {
          sink.onError(malformedStreamErrorEvent(message));
          return;
        }
      }
      failResponsesDecode('stream event.type', 'must be a string.');
    }

    switch (type) {
      case 'response.output_text.delta':
        sink.onDelta({ type: 'text', text: requireStringField(event, 'delta', type) });
        return;
      case 'response.output_item.added': {
        const item = readResponseOutputItem(event['item'], `${type}.item`);
        const outputIndex = readNumberField(event, 'output_index');
        if (item.type !== 'function_call') {
          return;
        }
        const streamIndex = responseStreamIndex(item.itemId, outputIndex);
        setFunctionCallArguments(streamIndex, item.arguments ?? '');
        sink.onDelta({
          type: 'function',
          id: functionCallId(item.callId),
          name: requireFunctionCallName(item),
          arguments: item.arguments ?? null,
          _streamIndex: streamIndex,
        });
        return;
      }
      case 'response.content_part.added': {
        const part = readObjectField(event, 'part');
        if (part !== undefined && readStringField(part, 'type') === RESPONSES_REASONING_TEXT_KEY) {
          sink.onDelta({ type: 'think', think: '', reasoningKey: RESPONSES_REASONING_TEXT_KEY });
        }
        return;
      }
      case 'response.output_item.done': {
        const item = readResponseOutputItem(event['item'], `${type}.item`);
        const outputIndex = readNumberField(event, 'output_index');
        if (item.type === 'reasoning') {
          const keys = reasoningIndexKeys(item.itemId, outputIndex);
          const alreadyStreamed =
            unindexedReasoningStreamed || keys.some((key) => streamedReasoningKeys.has(key));
          const reasoning = reasoningItemTexts(item);
          const reasoningKey = streamedReasoningKey(
            keys,
            reasoning.kind,
            reasoning.texts.length > 0,
          );
          const provenance = reasoningKey === undefined ? {} : { reasoningKey };
          if (!alreadyStreamed) {
            for (const text of reasoning.texts) {
              sink.onDelta({ type: 'think', think: text, ...provenance });
            }
          }
          sink.onDelta({ type: 'think', think: '', encrypted: item.encryptedContent, ...provenance });
          return;
        }
        if (item.type === 'function_call') {
          const streamIndex = responseStreamIndex(item.itemId, outputIndex);
          if (typeof item.arguments === 'string') {
            for (const part of finalArgumentsSuffix(streamIndex, item.arguments, type)) {
              sink.onDelta(part);
            }
          }
          sink.onToolCallEnd(streamIndex);
        }
        return;
      }
      case 'response.function_call_arguments.delta': {
        const streamIndex = responseStreamIndex(
          readStringField(event, 'item_id'),
          readNumberField(event, 'output_index'),
        );
        const argumentsPart = requireStringField(event, 'delta', type);
        appendFunctionCallArguments(streamIndex, argumentsPart, type);
        sink.onDelta({ type: 'tool_call_part', argumentsPart, index: streamIndex });
        return;
      }
      case 'response.function_call_arguments.done': {
        const functionArguments = requireStringField(event, 'arguments', type);
        const streamIndex = responseStreamIndex(
          readStringField(event, 'item_id'),
          readNumberField(event, 'output_index'),
        );
        for (const part of finalArgumentsSuffix(streamIndex, functionArguments, type)) {
          sink.onDelta(part);
        }
        return;
      }
      case 'response.reasoning_summary_part.added':
        sink.onDelta({ type: 'think', think: '' });
        return;
      case 'response.reasoning_summary_text.delta':
      case 'response.reasoning_text.delta': {
        const reasoningKey =
          type === 'response.reasoning_text.delta' ? RESPONSES_REASONING_TEXT_KEY : undefined;
        const keys = reasoningIndexKeys(
          readStringField(event, 'item_id'),
          readNumberField(event, 'output_index'),
        );
        if (keys.length === 0) {
          unindexedReasoningStreamed = true;
          unindexedReasoningKey = reasoningKey;
        } else {
          for (const key of keys) {
            streamedReasoningKeys.set(key, reasoningKey);
          }
        }
        sink.onDelta({
          type: 'think',
          think: requireStringField(event, 'delta', type),
          ...(reasoningKey === undefined ? {} : { reasoningKey }),
        });
        return;
      }
      case 'response.completed':
      case 'response.incomplete': {
        const status = eventResponse === undefined ? undefined : readStringField(eventResponse, 'status');
        const incompleteDetails =
          eventResponse === undefined ? undefined : readObjectField(eventResponse, 'incomplete_details');
        const reason =
          incompleteDetails === undefined
            ? undefined
            : readStringField(incompleteDetails, 'reason');
        sink.onFinish(
          normalizeResponsesFinish(status ?? type.slice('response.'.length), reason),
        );
        return;
      }
      case 'error': {
        const message = requireStringField(event, 'message', type);
        sink.onError(
          errorFromOpenAIResponsesEvent(readNullableStringField(event, 'code') ?? null, message),
        );
        return;
      }
      case 'response.failed':
        sink.onError(failedResponseError(requireObjectField(event, 'response', type)));
        return;
      default:
        return;
    }
  };
  return { push, end: () => {} };
}
