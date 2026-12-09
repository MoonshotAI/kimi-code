import { v4 as randomUUID } from 'uuid';

import type { StreamedMessagePart, ToolCall } from '@moonshot-ai/core/llm/message';
import type {
  FinishInfo,
  FinishReason,
  LlmRemoteErrorMessage,
  TokenUsage,
} from '@moonshot-ai/core/llm/response';
import type { GoogleAIPlanStreamEvent } from './contract';
import { isTransientHttpStatus, toLlmStatusErrorMessage, toLlmStreamErrorMessage } from '#/llm/protocol/rules/status';
import type { DecodeSink, Decoder } from '#/llm/protocol/protocol';

interface StepState {
  readonly type: string;
  readonly id?: string;
  readonly name: string;
  arguments: string;
  signature?: string;
}

export class GoogleAIPlanHttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
    readonly headers: Readonly<Record<string, string>> | null = null,
    readonly retryAfterMs: number | null = null,
  ) {
    super(`Google AI plan request failed (HTTP ${status}): ${body}`);
    this.name = 'GoogleAIPlanHttpError';
  }
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function numberField(record: Record<string, unknown> | undefined, key: string): number | undefined {
  const value = record?.[key];
  return typeof value === 'number' ? value : undefined;
}

function usageOf(raw: Record<string, unknown> | undefined): Partial<TokenUsage> | undefined {
  if (raw === undefined) return undefined;
  const input = numberField(raw, 'total_input_tokens') ?? numberField(raw, 'raw_prompt_token') ?? 0;
  const cached = numberField(raw, 'total_cached_tokens') ?? 0;
  const output =
    (numberField(raw, 'total_output_tokens') ?? 0) + (numberField(raw, 'total_thought_tokens') ?? 0);
  return {
    inputOther: Math.max(input - cached, 0),
    output,
    inputCacheRead: cached,
    inputCacheCreation: 0,
    raw,
  };
}

function textParts(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const record = recordOf(item);
    return typeof record?.['text'] === 'string' ? [record['text']] : [];
  });
}

function finishFor(status: string, hasToolCalls: boolean): FinishInfo {
  const finishReason: FinishReason = (() => {
    if (hasToolCalls || status === 'requires_action') return 'tool_calls';
    switch (status) {
      case 'completed':
        return 'completed';
      case 'incomplete':
        return 'truncated';
      case 'failed':
      case 'cancelled':
        return 'error';
      default:
        return 'other';
    }
  })();
  return { finishReason, rawFinishReason: status };
}

function toolCallOf(index: number, step: StepState): ToolCall {
  const rawId = step.id;
  const id = step.id ?? randomUUID();
  const toolCallId = `${step.name}_${id}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
  return {
    type: 'function',
    id: toolCallId,
    ...(rawId === undefined ? {} : { rawId }),
    name: step.name,
    arguments: step.arguments.length > 0 ? step.arguments : '{}',
    ...(step.signature === undefined
      ? {}
      : { extras: { thought_signature_b64: step.signature } }),
    _streamIndex: index,
  };
}

export function createDecoder(sink: DecodeSink, modelName: string): Decoder {
  const steps = new Map<number, StepState>();
  let hasToolCalls = false;
  let messageId: string | undefined;

  const emit = (part: StreamedMessagePart): void => {
    sink.onDelta(part);
  };

  const onStart = (event: Record<string, unknown>): void => {
    const index = numberField(event, 'index');
    const step = recordOf(event['step']);
    if (index === undefined || step === undefined) return;
    const type = typeof step['type'] === 'string' ? step['type'] : '';
    if (type === 'model_output') {
      for (const text of textParts(step['content'])) {
        if (text.length > 0) emit({ type: 'text', text });
      }
      steps.set(index, { type, name: '', arguments: '' });
      return;
    }
    if (type === 'thought') {
      for (const text of textParts(step['summary'])) {
        if (text.length > 0) emit({ type: 'think', think: text });
      }
      const signature = typeof step['signature'] === 'string' ? step['signature'] : undefined;
      steps.set(index, { type, name: '', arguments: '', ...(signature === undefined ? {} : { signature }) });
      return;
    }
    if (type === 'function_call') {
      const name = typeof step['name'] === 'string' ? step['name'] : '';
      const rawId = typeof step['id'] === 'string' ? step['id'] : undefined;
      const args = step['arguments'];
      const argumentsText =
        recordOf(args) !== undefined && Object.keys(recordOf(args) ?? {}).length > 0
          ? JSON.stringify(args)
          : typeof args === 'string'
            ? args
            : '';
      const signature = typeof step['signature'] === 'string' ? step['signature'] : undefined;
      steps.set(index, {
        type,
        ...(rawId === undefined ? {} : { id: rawId }),
        name,
        arguments: argumentsText,
        ...(signature === undefined ? {} : { signature }),
      });
      hasToolCalls = true;
    }
  };

  const onDelta = (event: Record<string, unknown>): void => {
    const index = numberField(event, 'index');
    const delta = recordOf(event['delta']);
    if (index === undefined || delta === undefined) return;
    const step = steps.get(index);
    if (step === undefined) return;
    const type = delta['type'];
    if (type === 'text' && typeof delta['text'] === 'string') {
      emit({ type: 'text', text: delta['text'] });
      return;
    }
    if (type === 'thought_summary') {
      const content = recordOf(delta['content']);
      if (typeof content?.['text'] === 'string' && content['text'].length > 0) {
        emit({ type: 'think', think: content['text'] });
      }
      return;
    }
    if (type === 'arguments_delta' && typeof delta['arguments'] === 'string') {
      step.arguments += delta['arguments'];
      return;
    }
    if (type === 'thought_signature' && typeof delta['signature'] === 'string') {
      step.signature = delta['signature'];
    }
  };

  const onStop = (event: Record<string, unknown>): void => {
    const index = numberField(event, 'index');
    if (index === undefined) return;
    const step = steps.get(index);
    if (step === undefined) return;
    if (step.type === 'function_call') {
      emit(toolCallOf(index, step));
      sink.onToolCallEnd(index);
    } else if (step.type === 'thought' && step.signature !== undefined) {
      emit({ type: 'think', think: '', encrypted: step.signature });
    }
    steps.delete(index);
  };

  const push = (chunk: unknown): void => {
    const event = recordOf(chunk);
    if (event === undefined) return;
    const type = event['event_type'];
    if (type === 'interaction.created') {
      const interaction = recordOf(event['interaction']);
      if (typeof interaction?.['id'] === 'string' && interaction['id'].length > 0) {
        messageId = interaction['id'];
        sink.onMessageId(messageId);
      }
      return;
    }
    if (type === 'step.start') {
      onStart(event);
      return;
    }
    if (type === 'step.delta') {
      onDelta(event);
      return;
    }
    if (type === 'step.stop') {
      onStop(event);
      return;
    }
    if (type === 'interaction.status_update') {
      const usage = usageOf(recordOf(event['usage']));
      if (usage !== undefined) sink.onUsage(usage);
      return;
    }
    if (type === 'interaction.completed') {
      const interaction = recordOf(event['interaction']);
      if (interaction === undefined) return;
      if (typeof interaction['id'] === 'string' && interaction['id'].length > 0) {
        messageId = interaction['id'];
        sink.onMessageId(messageId);
      }
      const usage = usageOf(recordOf(interaction['usage']));
      if (usage !== undefined) sink.onUsage(usage);
      const status = typeof interaction['status'] === 'string' ? interaction['status'] : 'completed';
      if (status === 'requires_continuation') return;
      if (status === 'failed' || status === 'cancelled') {
        const errors = Array.isArray(interaction['errors']) ? interaction['errors'] : [];
        const message = errors
          .map((error) => recordOf(error)?.['message'])
          .filter((value): value is string => typeof value === 'string' && value.length > 0)
          .join('\n');
        sink.onError({
          kind: 'provider',
          message: message.length > 0 ? message : `Google AI plan ${status}`,
          retryable: false,
        });
        return;
      }
      sink.onFinish(finishFor(status, hasToolCalls));
      return;
    }
    if (type === 'error') {
      const error = recordOf(event['error']);
      const message =
        typeof error?.['message'] === 'string' && error['message'].length > 0
          ? error['message']
          : `Google AI plan stream error (${modelName})`;
      sink.onError({ kind: 'provider', message, retryable: false });
    }
  };

  const end = (): void => {
    for (const [index, step] of steps) {
      if (step.type === 'function_call') {
        emit(toolCallOf(index, step));
        sink.onToolCallEnd(index);
      } else if (step.type === 'thought' && step.signature !== undefined) {
        emit({ type: 'think', think: '', encrypted: step.signature });
      }
    }
    steps.clear();
  };

  return { push, end };
}

export function replay(response: unknown): GoogleAIPlanStreamEvent[] {
  if (!Array.isArray(response)) {
    throw new TypeError('Google AI plan replay expects an array of stream events.');
  }
  return response as GoogleAIPlanStreamEvent[];
}

export function decodeError(error: unknown, source?: 'stream'): LlmRemoteErrorMessage {
  if (error instanceof GoogleAIPlanHttpError) {
    const requestId =
      error.headers?.['x-request-id'] ??
      error.headers?.['x-cloudaicompanion-trace-id'] ??
      null;
    if (error.status === 401) {
      return {
        kind: 'auth',
        message: error.message,
        statusCode: error.status,
        requestId,
        retryAfterMs: error.retryAfterMs,
        headers: error.headers,
        retryable: false,
      };
    }
    if (error.status === 402) {
      return {
        kind: 'quota_exhausted',
        message: error.message,
        statusCode: error.status,
        requestId,
        retryAfterMs: error.retryAfterMs,
        headers: error.headers,
        retryable: false,
      };
    }
    if (error.status === 429) {
      return {
        kind: 'rate_limit',
        message: error.message,
        statusCode: error.status,
        requestId,
        retryAfterMs: error.retryAfterMs,
        headers: error.headers,
        retryable: true,
      };
    }
    if (error.status === 503) {
      return {
        kind: 'overloaded',
        message: error.message,
        statusCode: error.status,
        requestId,
        retryAfterMs: error.retryAfterMs,
        headers: error.headers,
        retryable: true,
      };
    }
    if (error.status === 504) {
      return { kind: 'timeout', message: error.message, retryable: true };
    }
    if (error.status === 403) {
      return {
        kind: 'auth',
        message: error.message,
        statusCode: error.status,
        requestId,
        retryAfterMs: error.retryAfterMs,
        headers: error.headers,
        retryable: false,
      };
    }
    if (source === 'stream') {
      return toLlmStreamErrorMessage({
        businessCode: error.status,
        message: error.message,
        retryable: isTransientHttpStatus(error.status),
        retryAfterMs: error.retryAfterMs,
        requestId,
        headers: error.headers,
      });
    }
    return toLlmStatusErrorMessage({
      statusCode: error.status,
      message: error.message,
      retryable: isTransientHttpStatus(error.status),
      retryAfterMs: error.retryAfterMs,
      requestId,
      headers: error.headers,
    });
  }
  if (error instanceof Error) {
    const message = error.message;
    if (/timed?\s*out|timeout|deadline/i.test(message)) {
      return { kind: 'timeout', message, retryable: true };
    }
    if (/network|connection|connect|disconnect|fetch failed/i.test(message)) {
      return { kind: 'connection', message, retryable: true };
    }
    const status = (error as { status?: unknown }).status;
    if (typeof status === 'number') {
      return decodeError(new GoogleAIPlanHttpError(status, message), source);
    }
    return { kind: 'provider', message, retryable: true };
  }
  return { kind: 'unknown', message: String(error), retryable: false };
}
