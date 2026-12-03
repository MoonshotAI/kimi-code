import { randomUUID } from 'node:crypto';

import {
  ApiError as RawGoogleGenAISDKApiError,
  type GenerateContentParameters,
} from '@google/genai';

import {
  isAbortError,
  toLlmErrorMessage,
  isTransientHttpStatus,
  toLlmStatusErrorMessage,
  toLlmStreamErrorMessage,
  type LlmRemoteErrorMessage,
} from '#/llm/errors';
import { NO_FINISH, type FinishInfo, type FinishReason } from '#/llm/finish-reason';
import type {
  Message,
  StreamedMessagePart,
  ThinkPart,
  ToolCall,
  ToolDescription,
} from '#/llm/message';
import type { FormatRequestInput, ProtocolFormat } from '#/llm/protocol/format';
import { mergeConsecutiveUsers } from '#/llm/protocol/patterns';
import { applyPatterns } from '#/llm/protocol/rewrite';
import type { ResponseFormat } from '#/llm/response-format';
import { ThinkingConfigError, type ThinkingEffort } from '#/llm/thinking';
import type { TokenUsage } from '#/llm/usage';

import type { GoogleContent } from './contract';
import { buildRawIdById, buildToolNameById, lowerMessage } from './lower';
import { sortToolRunByCallOrder } from './patterns';

export function defaultGoogleGenAITool(tool: ToolDescription): Record<string, unknown> {
  return {
    functionDeclarations: [
      {
        name: tool.name,
        description: tool.description,
        parametersJsonSchema: tool.parameters,
      },
    ],
  };
}

export function lowerGoogleGenAIMessages(
  messages: readonly Message[],
  modelName?: string,
): GoogleContent[] {
  const normalized = applyPatterns(messages, [sortToolRunByCallOrder]);
  const toolNameById = buildToolNameById(normalized);
  const rawIdById = buildRawIdById(normalized);
  const modernFunctionResponses =
    modelName !== undefined && /^gemini-(?:[3-9]|[1-9]\d)-/.test(modelName);
  const lowered = normalized.flatMap((message) =>
    lowerMessage(message, { toolNameById, rawIdById, modernFunctionResponses }),
  );
  return applyPatterns(lowered, [
    mergeConsecutiveUsers({
      isUser: (content) => content.role === 'user',
      isToolResultOnly: (content) => content.parts[0]?.functionResponse !== undefined,
      merge: (last, next) => {
        const lastStartsWithFunctionResponse = last.parts[0]?.functionResponse !== undefined;
        const nextHasFunctionResponse = next.parts.some(
          (part) => part.functionResponse !== undefined,
        );
        if (lastStartsWithFunctionResponse && !nextHasFunctionResponse) {
          return { ...next, parts: [...next.parts, ...last.parts] };
        }
        return { ...last, parts: [...last.parts, ...next.parts] };
      },
    }),
  ]);
}

function extractChunkFinishReason(response: Record<string, unknown>): unknown {
  const candidates = response['candidates'] as unknown[] | undefined;
  const first = candidates?.[0] as Record<string, unknown> | undefined;
  return first?.['finishReason'] ?? first?.['finish_reason'];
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

function extractChunkParts(response: Record<string, unknown>): StreamedMessagePart[] {
  const parts: StreamedMessagePart[] = [];

  const candidates = response['candidates'] as unknown[] | undefined;
  for (const candidate of candidates ?? []) {
    const cand = candidate as Record<string, unknown>;
    const content = cand['content'] as Record<string, unknown> | undefined;
    const contentParts = content?.['parts'] as unknown[] | undefined;
    if (!contentParts) continue;

    for (const part of contentParts) {
      const p = part as Record<string, unknown>;
      const thoughtSignature = p['thoughtSignature'] ?? p['thought_signature'];
      const signature =
        typeof thoughtSignature === 'string' && thoughtSignature.length > 0
          ? { thought_signature_b64: thoughtSignature }
          : undefined;
      if (p['thought'] === true && typeof p['text'] === 'string') {
        const thinkPart: ThinkPart = { type: 'think', think: p['text'] };
        if (typeof thoughtSignature === 'string' && thoughtSignature.length > 0) {
          thinkPart.encrypted = thoughtSignature;
        }
        parts.push(thinkPart);
      } else if (typeof p['text'] === 'string') {
        parts.push({ type: 'text', text: p['text'], meta: signature });
      } else if (p['functionCall'] || p['function_call']) {
        const fc = (p['functionCall'] ?? p['function_call']) as Record<string, unknown>;
        const name = fc['name'] as string;
        if (!name) continue;
        const rawId = typeof fc['id'] === 'string' && fc['id'].length > 0 ? fc['id'] : undefined;
        const id_ = rawId ?? randomUUID();
        const toolCallId = `${name}_${id_}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
        const toolCall: ToolCall = {
          type: 'function',
          id: toolCallId,
          rawId,
          name,
          arguments: fc['args'] ? JSON.stringify(fc['args']) : '{}',
          ...(signature !== undefined ? { extras: signature } : {}),
        };
        parts.push(toolCall);
      }
    }
  }

  return parts;
}

export function encodeGoogleGenAIThinking(
  model: string,
  effort: ThinkingEffort,
): Record<string, unknown> {
  if (model.includes('gemini-3') || model.includes('gemini-4')) {
    if (effort === 'off' && model.includes('gemini-4')) {
      throw new ThinkingConfigError(
        'thinking-cannot-disable',
        `Model '${model}' always reasons and thinking cannot be turned off. Choose a concrete thinking effort (low, medium, high) instead of 'off'.`,
      );
    }
    switch (effort) {
      case 'off':
        return { includeThoughts: false, thinkingLevel: 'MINIMAL' };
      case 'low':
        return { includeThoughts: true, thinkingLevel: 'LOW' };
      case 'medium':
        return { includeThoughts: true, thinkingLevel: 'MEDIUM' };
      case 'high':
      case 'xhigh':
      case 'max':
        return { includeThoughts: true, thinkingLevel: 'HIGH' };
      default:
        return { includeThoughts: true };
    }
  }
  switch (effort) {
    case 'off':
      return { includeThoughts: false, thinkingBudget: 0 };
    case 'low':
      return { includeThoughts: true, thinkingBudget: 1024 };
    case 'medium':
      return { includeThoughts: true, thinkingBudget: 4096 };
    case 'high':
    case 'xhigh':
    case 'max':
      return { includeThoughts: true, thinkingBudget: 32_000 };
    default:
      return { includeThoughts: true };
  }
}

export function encodeGoogleGenAIMaxOutputTokens(cap: number): Record<string, unknown> {
  return { maxOutputTokens: cap };
}

export function applyGoogleGenAIResponseFormat(
  kwargs: Record<string, unknown>,
  format: ResponseFormat,
): Record<string, unknown> {
  const { responseSchema: _dropSchema, responseJsonSchema: _dropJsonSchema, ...rest } = kwargs;
  return {
    ...rest,
    responseMimeType: 'application/json',
    responseJsonSchema: format.type === 'json_schema' ? format.jsonSchema.schema : undefined,
  };
}

export interface GoogleGenAIRequestParams {
  readonly params: GenerateContentParameters;
  readonly headers?: Record<string, string>;
}

export interface GoogleGenAIRequestParts {
  readonly contents: readonly GoogleContent[];
  readonly tools: readonly Record<string, unknown>[];
  readonly kwargs: Readonly<Record<string, unknown>>;
}

export function assembleGoogleGenAIRequest(
  input: FormatRequestInput,
  parts: GoogleGenAIRequestParts,
): Record<string, unknown> {
  return {
    model: input.model.model,
    contents: parts.contents,
    config: {
      systemInstruction: input.systemPrompt ? input.systemPrompt : undefined,
      tools: parts.tools.length === 0 ? undefined : parts.tools,
      ...parts.kwargs,
    },
  };
}

export function encodeGoogleGenAIRequest(
  params: Record<string, unknown>,
): GoogleGenAIRequestParams {
  return { params: params as unknown as GenerateContentParameters };
}

export function createGoogleGenAIFormat(): ProtocolFormat {
  return {
    createStreamParser() {
      return (chunk, sink) => {
        const response = chunk as Record<string, unknown>;
        if (response === null || typeof response !== 'object') {
          return;
        }
        const rawFinish = extractChunkFinishReason(response);
        const responseId = response['responseId'];
        if (typeof responseId === 'string' && responseId.length > 0) {
          sink.onMessageId?.(responseId);
        }
        const usage = parseUsageMetadata(response);
        if (usage !== undefined) {
          sink.onUsage?.(usage);
        }
        if (rawFinish !== undefined && rawFinish !== null) {
          sink.onFinish(normalizeFinishReason(rawFinish));
        }
        for (const part of extractChunkParts(response)) {
          sink.onDelta(part);
        }
      };
    },
  };
}

function parseUsageMetadata(response: Record<string, unknown>): TokenUsage | undefined {
  const usageMetadata = response['usageMetadata'] as Record<string, unknown> | undefined;
  if (usageMetadata === undefined || usageMetadata === null) {
    return undefined;
  }
  const promptTokenCount =
    typeof usageMetadata['promptTokenCount'] === 'number' ? usageMetadata['promptTokenCount'] : 0;
  const cachedContentTokenCount =
    typeof usageMetadata['cachedContentTokenCount'] === 'number'
      ? usageMetadata['cachedContentTokenCount']
      : 0;
  const candidatesTokenCount =
    typeof usageMetadata['candidatesTokenCount'] === 'number'
      ? usageMetadata['candidatesTokenCount']
      : 0;
  return {
    inputOther: Math.max(promptTokenCount - cachedContentTokenCount, 0),
    output: candidatesTokenCount,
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
  };
}

export function convertGoogleGenAIError(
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
  if (error instanceof RawGoogleGenAISDKApiError) {
    const body = parseGoogleGenAIErrorBody(error.message);
    const message = typeof body?.error?.message === 'string' ? body.error.message : '';
    const code = body?.error?.code;
    const status = body?.error?.status;
    const statusCode = source === 'stream' ? undefined : error.status;
    const retryAfterMs = parseRetryInfoDelayMs(body);
    if (code === 429 || status === 'RESOURCE_EXHAUSTED') {
      return {
        kind: 'rate_limit',
        message,
        statusCode,
        requestId: null,
        retryAfterMs,
        headers: null,
        retryable: true,
      };
    }
    if (code === 529 || status === 'OVERLOADED') {
      return {
        kind: 'overloaded',
        message,
        statusCode,
        requestId: null,
        retryAfterMs,
        headers: null,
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
      });
    }
    return toLlmStatusErrorMessage({
      statusCode: error.status,
      message: message.length > 0 ? message : error.message,
      retryable: isTransientHttpStatus(error.status),
      retryAfterMs,
    });
  }
  if (error instanceof Error) {
    const msg = error.message;
    if (TIMEOUT_RE.test(msg)) {
      return { kind: 'timeout', message: msg, retryable: true };
    }
    if (NETWORK_RE.test(msg) || (error instanceof TypeError && msg.includes('fetch'))) {
      return { kind: 'connection', message: msg, retryable: true };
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
