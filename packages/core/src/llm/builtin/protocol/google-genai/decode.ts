import { ApiError as RawGoogleGenAISDKApiError } from '@google/genai';
import { v4 as randomUUID } from 'uuid';

import { headerValue } from '#/llm/endpoint';
import { isMarkup, summarizeErrorBody } from '#/llm/protocol/errors';
import { parseRetryAfterMs, requestIdFromHeader } from '#/llm/protocol/kit/http';
import {
  isTransientHttpStatus,
  isUnreachableConnection,
  toLlmStatusErrorMessage,
  toLlmStreamErrorMessage,
} from '#/llm/protocol/rules/status';
import {
  NO_FINISH,
  type FinishInfo,
  type FinishReason,
  type LlmRemoteErrorMessage,
  type TokenUsage,
} from '#/llm/response';
import type { StreamedMessagePart, ToolCall } from '#/llm/message';
import type { DecodeSink, Decoder } from '#/llm/protocol/protocol';

function extractChunkFinishReason(response: Record<string, unknown>): unknown {
  const candidates = response['candidates'] as unknown[] | undefined;
  const first = candidates?.[0] as Record<string, unknown> | undefined;
  return first?.['finishReason'] ?? first?.['finish_reason'];
}

export function hasFinishReason(response: unknown): boolean {
  const reason = extractChunkFinishReason(response as Record<string, unknown>);
  return reason !== null && reason !== undefined;
}

function normalizeFinishReason(raw: unknown): FinishInfo {
  if (raw === null || raw === undefined) {
    return NO_FINISH;
  }
  let rawString: string;
  if (typeof raw === 'string') {
    rawString = raw.toUpperCase();
  } else if (typeof raw === 'number' || typeof raw === 'bigint' || typeof raw === 'boolean') {
    rawString = String(raw).toUpperCase();
  } else {
    return NO_FINISH;
  }
  if (rawString === 'FINISH_REASON_UNSPECIFIED' || rawString === '') {
    return NO_FINISH;
  }
  const finishReason: FinishReason = (() => {
    switch (rawString) {
      case 'STOP':
        return 'completed';
      case 'MAX_TOKENS':
        return 'truncated';
      case 'SAFETY':
      case 'RECITATION':
      case 'BLOCKLIST':
      case 'PROHIBITED_CONTENT':
      case 'SPII':
      case 'IMAGE_SAFETY':
        return 'filtered';
      default:
        return 'other';
    }
  })();
  return { finishReason, rawFinishReason: rawString };
}

interface PendingFunctionCall {
  readonly id: string;
  rawId: string | undefined;
  readonly name: string;
  readonly partIndex: number;
  args: Record<string, unknown>;
  rawArgs: unknown;
  hasRawArgs: boolean;
  extras: { thought_signature_b64: string } | undefined;
}

type ExtractedChunkItem =
  | { readonly kind: 'delta'; readonly delta: StreamedMessagePart }
  | { readonly kind: 'function_call'; readonly call: PendingFunctionCall }
  | {
      readonly kind: 'function_call_continuation';
      readonly partIndex: number;
      readonly rawId: string | undefined;
      readonly args: Record<string, unknown> | undefined;
      readonly rawArgs: unknown;
      readonly hasRawArgs: boolean;
      readonly extras: { thought_signature_b64: string } | undefined;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toToolCall(pending: PendingFunctionCall): ToolCall {
  return {
    type: 'function',
    id: pending.id,
    rawId: pending.rawId,
    name: pending.name,
    arguments: pending.hasRawArgs ? JSON.stringify(pending.rawArgs) : JSON.stringify(pending.args),
    extras: pending.extras,
  };
}

function extractChunkItems(response: Record<string, unknown>): ExtractedChunkItem[] {
  const items: ExtractedChunkItem[] = [];

  const candidates = response['candidates'] as unknown[] | undefined;
  for (const candidate of candidates ?? []) {
    const cand = candidate as Record<string, unknown>;
    const content = cand['content'] as Record<string, unknown> | undefined;
    const contentParts = content?.['parts'] as unknown[] | undefined;
    if (!contentParts) continue;

    for (let partIndex = 0; partIndex < contentParts.length; partIndex += 1) {
      const p = contentParts[partIndex] as Record<string, unknown>;
      const thoughtSignature = p['thoughtSignature'] ?? p['thought_signature'];
      const signature =
        typeof thoughtSignature === 'string' && thoughtSignature.length > 0
          ? { thought_signature_b64: thoughtSignature }
          : undefined;
      if (p['thought'] === true && typeof p['text'] === 'string') {
        items.push({
          kind: 'delta',
          delta: { type: 'think', think: p['text'], encrypted: signature?.thought_signature_b64 },
        });
      } else if (typeof p['text'] === 'string') {
        items.push({ kind: 'delta', delta: { type: 'text', text: p['text'], meta: signature } });
      } else if (p['functionCall'] || p['function_call']) {
        const fc = (p['functionCall'] ?? p['function_call']) as Record<string, unknown>;
        const name = typeof fc['name'] === 'string' ? fc['name'] : '';
        const rawId = typeof fc['id'] === 'string' && fc['id'].length > 0 ? fc['id'] : undefined;
        const rawArgsValue = fc['args'];
        const hasObjectArgs = isRecord(rawArgsValue);
        const hasNonObjectArgs = rawArgsValue !== undefined && !hasObjectArgs;
        if (!name) {
          if (hasObjectArgs || hasNonObjectArgs || rawId !== undefined || signature !== undefined) {
            items.push({
              kind: 'function_call_continuation',
              partIndex,
              rawId,
              args: hasObjectArgs ? rawArgsValue : undefined,
              rawArgs: hasNonObjectArgs ? rawArgsValue : undefined,
              hasRawArgs: hasNonObjectArgs,
              extras: signature,
            });
          }
          continue;
        }
        const id_ = rawId ?? randomUUID();
        const toolCallId = `${name}_${id_}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
        items.push({
          kind: 'function_call',
          call: {
            id: toolCallId,
            rawId,
            name,
            partIndex,
            args: hasObjectArgs ? { ...rawArgsValue } : {},
            rawArgs: hasNonObjectArgs ? rawArgsValue : undefined,
            hasRawArgs: hasNonObjectArgs,
            extras: signature,
          },
        });
      }
    }
  }

  return items;
}

const readRequestIdHeader = requestIdFromHeader('x-request-id');
const errorHeaders = new WeakMap<object, Record<string, string>>();

export function attachResponseHeaders(error: unknown, headers: Record<string, string>): void {
  if (typeof error !== 'object' || error === null) return;
  errorHeaders.set(error, headers);
}

export function replay(response: unknown): unknown[] {
  return [response];
}

export function createDecoder(sink: DecodeSink): Decoder {
  let pendingToolCalls: PendingFunctionCall[] = [];

  const flushPendingToolCalls = (): void => {
    if (pendingToolCalls.length === 0) return;
    const toFlush = pendingToolCalls;
    pendingToolCalls = [];
    for (const pending of toFlush) {
      sink.onDelta(toToolCall(pending));
      sink.onToolCallEnd();
    }
  };

  const findPendingForContinuation = (
    rawId: string | undefined,
    partIndex: number,
  ): PendingFunctionCall | undefined => {
    if (pendingToolCalls.length === 0) return undefined;
    if (rawId !== undefined) {
      const byId = pendingToolCalls.find((call) => call.rawId === rawId);
      if (byId !== undefined) return byId;
      const byIndexWithoutId = pendingToolCalls.find(
        (call) => call.partIndex === partIndex && call.rawId === undefined,
      );
      if (byIndexWithoutId !== undefined) return byIndexWithoutId;
      return pendingToolCalls.find((call) => call.rawId === undefined);
    }
    const byIndex = pendingToolCalls.find((call) => call.partIndex === partIndex);
    return byIndex ?? pendingToolCalls.at(-1);
  };

  const push = (chunk: unknown): void => {
    const response = chunk as Record<string, unknown>;
    if (response === null || typeof response !== 'object') {
      return;
    }
    const rawFinish = extractChunkFinishReason(response);
    const responseId = response['responseId'];
    if (typeof responseId === 'string' && responseId.length > 0) {
      sink.onMessageId(responseId);
    }
    const usage = parseUsage(response);
    if (usage !== undefined) {
      sink.onUsage(usage);
    }
    for (const item of extractChunkItems(response)) {
      if (item.kind === 'function_call_continuation') {
        const target = findPendingForContinuation(item.rawId, item.partIndex);
        if (target !== undefined) {
          if (item.rawId !== undefined && target.rawId === undefined) {
            target.rawId = item.rawId;
          }
          if (item.hasRawArgs) {
            target.rawArgs = item.rawArgs;
            target.hasRawArgs = true;
          } else if (item.args !== undefined) {
            target.args = { ...target.args, ...item.args };
          }
          if (item.extras !== undefined && target.extras === undefined) {
            target.extras = item.extras;
          }
        }
        continue;
      }
      if (item.kind === 'function_call') {
        pendingToolCalls.push(item.call);
      } else {
        flushPendingToolCalls();
        sink.onDelta(item.delta);
      }
    }
    if (rawFinish !== undefined && rawFinish !== null) {
      const finish = normalizeFinishReason(rawFinish);
      if (finish !== NO_FINISH) {
        flushPendingToolCalls();
      }
      sink.onFinish(finish);
    }
  };
  return { push, end: flushPendingToolCalls };
}

function parseUsage(response: Record<string, unknown>): Partial<TokenUsage> | undefined {
  const usageMetadata = response['usageMetadata'] as Record<string, unknown> | undefined;
  if (usageMetadata === undefined || usageMetadata === null) {
    return undefined;
  }
  const promptTokenCount =
    typeof usageMetadata['promptTokenCount'] === 'number'
      ? usageMetadata['promptTokenCount']
      : 0;
  const cachedContentTokenCount =
    typeof usageMetadata['cachedContentTokenCount'] === 'number'
      ? usageMetadata['cachedContentTokenCount']
      : undefined;
  const candidatesTokenCount =
    typeof usageMetadata['candidatesTokenCount'] === 'number'
      ? usageMetadata['candidatesTokenCount']
      : 0;
  const thoughtsTokenCount =
    typeof usageMetadata['thoughtsTokenCount'] === 'number'
      ? usageMetadata['thoughtsTokenCount']
      : 0;
  return {
    inputOther: Math.max(promptTokenCount - (cachedContentTokenCount ?? 0), 0),
    output: candidatesTokenCount + thoughtsTokenCount,
    inputCacheRead: cachedContentTokenCount,
    inputCacheCreation: 0,
    raw: usageMetadata,
  };
}

const NETWORK_RE = /network|connection|connect|disconnect|fetch failed/i;
const TIMEOUT_RE = /timed?\s*out|timeout|deadline/i;

interface GoogleGenAIErrorBody {
  readonly error?: {
    readonly code?: unknown;
    readonly message?: unknown;
    readonly status?: unknown;
    readonly details?: unknown;
    readonly requestId?: unknown;
    readonly request_id?: unknown;
  };
}

export function decodeError(error: unknown, source?: 'stream'): LlmRemoteErrorMessage {
  if (error instanceof RawGoogleGenAISDKApiError) {
    const body = parseGoogleGenAIErrorBody(error.message);
    const message = typeof body?.error?.message === 'string' ? body.error.message : '';
    const code = body?.error?.code;
    const status = body?.error?.status;
    const statusCode = source === 'stream' ? undefined : error.status;
    const capturedHeaders = errorHeaders.get(error);
    const displayMessage =
      source !== 'stream' && isMarkup(message) && isUnparsedResponse(capturedHeaders)
        ? summarizeErrorBody(message)
        : message;
    const bodyRequestId =
      typeof body?.error?.requestId === 'string' && body.error.requestId.length > 0
        ? body.error.requestId
        : typeof body?.error?.request_id === 'string' && body.error.request_id.length > 0
          ? body.error.request_id
          : null;
    const requestId =
      (capturedHeaders === undefined ? undefined : readRequestIdHeader(capturedHeaders)) ??
      bodyRequestId;
    const retryAfterMs = parseRetryInfoDelayMs(body) ?? parseRetryAfterMs(capturedHeaders);
    const headers =
      capturedHeaders ?? (bodyRequestId === null ? null : { 'x-request-id': bodyRequestId });
    if (code === 429 || status === 'RESOURCE_EXHAUSTED') {
      return {
        kind: 'rate_limit',
        message: displayMessage,
        statusCode,
        requestId,
        retryAfterMs,
        headers,
        retryable: true,
      };
    }
    if (code === 529 || status === 'OVERLOADED') {
      return {
        kind: 'overloaded',
        message: displayMessage,
        statusCode,
        requestId,
        retryAfterMs,
        headers,
        retryable: true,
      };
    }
    if (source === 'stream') {
      const businessCode = typeof code === 'number' ? code : error.status;
      return toLlmStreamErrorMessage({
        businessCode,
        message,
        retryable: businessCode === undefined || isTransientHttpStatus(businessCode),
        retryAfterMs,
        requestId,
        headers,
      });
    }
    const decoded = toLlmStatusErrorMessage({
      statusCode: error.status,
      message,
      retryable: isTransientHttpStatus(error.status),
      retryAfterMs,
      requestId,
      headers,
    });
    return { ...decoded, message: displayMessage };
  }
  if (error instanceof Error) {
    const msg = error.message;
    if (TIMEOUT_RE.test(msg)) {
      return { kind: 'timeout', message: msg, retryable: true };
    }
    if (NETWORK_RE.test(msg) || (error instanceof TypeError && msg.includes('fetch'))) {
      return { kind: 'connection', message: msg, retryable: !isUnreachableConnection(error) };
    }
    const code = (error as { code?: number }).code;
    if (typeof code === 'number') {
      if (source === 'stream') {
        return toLlmStreamErrorMessage({
          businessCode: code,
          message: msg,
          retryable: isTransientHttpStatus(code),
        });
      }
      return toLlmStatusErrorMessage({
        statusCode: code,
        message: msg,
        retryable: isTransientHttpStatus(code),
      });
    }
    return { kind: 'provider', message: `GoogleGenAI error: ${msg}`, retryable: true };
  }
  return { kind: 'unknown', message: `GoogleGenAI error: ${String(error)}`, retryable: false };
}

function isUnparsedResponse(headers: Record<string, string> | undefined): boolean {
  return (
    headers !== undefined &&
    headerValue(headers, 'content-type')?.includes('application/json') !== true
  );
}

function parseGoogleGenAIErrorBody(message: string): GoogleGenAIErrorBody | undefined {
  const jsonStart = message.indexOf('{');
  if (jsonStart < 0) return undefined;
  try {
    const body: unknown = JSON.parse(message.slice(jsonStart));
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined;
    return body as GoogleGenAIErrorBody;
  } catch {
    return undefined;
  }
}

function parseRetryInfoDelayMs(body: GoogleGenAIErrorBody | undefined): number | null {
  const details = body?.error?.details;
  if (!Array.isArray(details)) return null;
  for (const detail of details) {
    if (typeof detail !== 'object' || detail === null) continue;
    const type = (detail as { '@type'?: unknown })['@type'];
    if (typeof type !== 'string' || !type.endsWith('google.rpc.RetryInfo')) continue;
    const retryDelay = (detail as { retryDelay?: unknown }).retryDelay;
    if (typeof retryDelay !== 'string') continue;
    const match = /^(\d+(?:\.\d+)?)s$/.exec(retryDelay.trim());
    if (match?.[1] === undefined) continue;
    const seconds = Number.parseFloat(match[1]);
    if (!Number.isFinite(seconds) || seconds < 0) continue;
    return Math.round(seconds * 1000);
  }
  return null;
}
