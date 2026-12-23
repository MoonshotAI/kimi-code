import type { ContentPart, ToolCall } from '@moonshot-ai/core/llm/message';
import { textToolContent } from '@moonshot-ai/core/tool/tool-executor';
import type {
  ToolCallRejection,
  ToolExecutionSnapshot,
  ToolResult,
  ToolReturn,
} from '@moonshot-ai/core/tool/types';
import type { LLMRequestTrace } from '#/agent/loop/requestObservation';
import type { AnyNativeExecutableTool, ToolAccesses, ToolResultSpill } from '#/tool/toolContract';

import type { AgentToolAfterContext, AgentToolContext, AgentToolDecisionContext, AgentToolFields } from './toolExecutor';
import {
  hasSettledToolResult,
  isSyntheticToolResult,
  toolExecutionMetadata,
  type AgentToolPreparation,
  type AgentToolResultFields,
} from './toolPrepared';

export type ToolOutputContent = string | ContentPart[];

export interface AgentToolResultData {
  readonly output: ToolOutputContent;
  readonly isError?: boolean | undefined;
  readonly truncated?: boolean | undefined;
  readonly note?: string | undefined;
  readonly brief?: string | undefined;
  readonly spill?: ToolResultSpill | undefined;
  readonly spillExempt?: true | undefined;
  readonly stopTurn?: boolean | undefined;
  readonly stopTurnReason?: string | undefined;
}

export type ToolExecutionOutcome =
  | 'executed'
  | 'preflight-rejected'
  | 'resolution-failed'
  | 'vetoed'
  | 'aborted'
  | 'synthetic'
  | 'skipped';

export interface ToolDidExecuteContext {
  readonly turnId: number;
  readonly signal: AbortSignal;
  readonly trace?: LLMRequestTrace | undefined;
  readonly toolCall: ToolCall;
  readonly toolCalls: readonly ToolCall[];
  readonly tool?: AnyNativeExecutableTool | undefined;
  readonly args: unknown;
  readonly outcome: ToolExecutionOutcome;
  readonly accesses?: ToolAccesses | undefined;
  result: AgentToolResultData;
}

const TOOL_OUTPUT_EMPTY = 'Tool output is empty.';
const TOOL_OUTPUT_NON_TEXT = 'Tool returned non-text content.';

export function toolResultDataToReturn(data: AgentToolResultData, toolName: string): ToolReturn {
  const output: ContentPart[] = typeof data.output === 'string'
    ? textToolContent(data.output)
    : data.output;
  const content: ContentPart[] = typeof data.note === 'string'
    ? [...output, { type: 'text', text: data.note }]
    : output;
  const stop = {
    ...(data.stopTurn === true ? { stopTurn: true as const } : {}),
    ...(data.stopTurnReason === undefined ? {} : { stopTurnReason: data.stopTurnReason }),
  };
  if (data.isError === true) {
    return {
      content,
      outcome: 'failed',
      reason: contentText(content) || `Tool "${toolName}" returned an error.`,
      ...stop,
    };
  }
  return { content, outcome: 'success', ...stop };
}

export function rejectToolCall(
  context: AgentToolDecisionContext,
  data: AgentToolResultData,
): ToolCallRejection {
  return {
    reject: outputText(data.output),
    result: toolResultDataToReturn(data, context.call.name),
  };
}

export function rejectedToolResult(context: AgentToolAfterContext, text: string): ToolResult {
  return {
    toolCallId: context.call.id,
    content: textToolContent(text),
    outcome: {
      type: 'failed',
      error: {
        outcome: 'failed',
        type: 'rejected',
        phase: 'starting',
        reason: text,
      },
    },
  };
}

export function splitSettledToolContent(
  result: ToolResult,
  note: string | undefined,
): { readonly output: ToolOutputContent; readonly note: string | undefined } {
  const content = result.content;
  const last = content.at(-1);
  const hasNote = note !== undefined && last?.type === 'text' && last.text === note;
  const parts = hasNote ? content.slice(0, -1) : content;
  return { output: joinedTextOrParts(parts), note: hasNote ? note : undefined };
}

export function normalizeToolResultData(data: AgentToolResultData): AgentToolResultData {
  let output: ToolOutputContent;
  if (typeof data.output === 'string') {
    output = data.output.length > 0 ? data.output : TOOL_OUTPUT_EMPTY;
  } else if (data.output.length === 0) {
    output = TOOL_OUTPUT_EMPTY;
  } else {
    const hasMedia = data.output.some((part) =>
      part.type === 'image_url' || part.type === 'audio_url' || part.type === 'video_url'
    );
    if (hasMedia) {
      const hasText = data.output.some((part) => part.type === 'text' && part.text.length > 0);
      output = hasText ? data.output : [{ type: 'text', text: TOOL_OUTPUT_NON_TEXT }, ...data.output];
    } else {
      const text = outputText(data.output, '');
      output = text.length > 0 ? text : TOOL_OUTPUT_EMPTY;
    }
  }
  const normalized: {
    -readonly [K in keyof AgentToolResultData]: AgentToolResultData[K];
  } = { ...data, output };
  if (typeof normalized.note !== 'string') delete normalized.note;
  if (normalized.truncated !== true) delete normalized.truncated;
  return normalized;
}

export function didExecuteContextOf(
  context: AgentToolAfterContext,
  data: AgentToolResultData = toolResultDataOf(context),
  synthetic = false,
): ToolDidExecuteContext {
  const failure = context.result.outcome.type === 'failed' ? context.result.outcome.error : undefined;
  const outcome: ToolExecutionOutcome = synthetic
    ? 'synthetic'
    : failure?.type === 'invalid'
      ? 'preflight-rejected'
      : failure?.phase === 'resolve'
        ? 'resolution-failed'
        : failure?.phase === 'starting' || failure?.phase === 'permitting'
          ? 'vetoed'
          : context.result.outcome.type === 'aborted' ? 'aborted' : 'executed';
  return {
    turnId: context.context.turnId,
    signal: context.signal,
    trace: context.context.trace,
    toolCall: context.call,
    toolCalls: [context.call],
    args: context.args,
    outcome,
    accesses: toolExecutionMetadata(context.prepared, context.call.name)?.accesses,
    result: data,
  };
}

export function settledDidExecuteContextOf(
  call: ToolCall,
  agentContext: AgentToolContext,
  snapshot: ToolExecutionSnapshot<AgentToolFields, AgentToolPreparation>,
  signal: AbortSignal,
): ToolDidExecuteContext | undefined {
  const result = snapshot.result;
  if (result === undefined) return undefined;
  const context: AgentToolAfterContext = {
    call,
    taskId: snapshot.taskId,
    args: snapshot.args,
    context: agentContext,
    signal,
    prepared: snapshot.prepared,
    fields: snapshot.fields,
    result,
    set: () => {},
    defer: () => {},
  };
  return didExecuteContextOf(
    context,
    toolResultDataOf(context, hasSettledToolResult(result)),
    isSyntheticToolResult(snapshot, result),
  );
}

export function toolResultDataToToolResult(
  context: AgentToolAfterContext,
  data: AgentToolResultData,
): ToolResult {
  const converted = toolResultDataToReturn(data, context.call.name);
  const stop = {
    ...(data.stopTurn === undefined ? {} : { stopTurn: data.stopTurn }),
    ...(data.stopTurnReason === undefined ? {} : { stopTurnReason: data.stopTurnReason }),
  };
  if (converted.outcome === 'failed') {
    return {
      ...context.result,
      content: converted.content,
      outcome: context.result.outcome.type === 'failed'
        ? context.result.outcome
        : {
            type: 'failed',
            error: {
              outcome: 'failed',
              type: 'error',
              phase: 'after-execute',
              reason: converted.reason,
              data: converted.data,
            },
          },
      ...stop,
    };
  }
  return { ...context.result, content: converted.content, outcome: { type: 'success' }, ...stop };
}

export function toolResultDataOf(
  context: AgentToolAfterContext,
  hasResult?: boolean,
): AgentToolResultData {
  const fields = context.fields;
  const note = typeof fields['note'] === 'string' ? fields['note'] : undefined;
  const base = {
    output: joinedTextOrParts(context.result.content),
    ...(context.result.stopTurn === true ? { stopTurn: true as const } : {}),
    ...(context.result.stopTurnReason === undefined ? {} : { stopTurnReason: context.result.stopTurnReason }),
  };
  const produced = hasResult ?? false;
  if (!produced) {
    return context.result.outcome.type === 'success'
      ? base
      : { ...base, isError: true };
  }
  const brief = fields['brief'];
  const explicitIsError = fields['isError'];
  const spill = fields['spill'];
  const truncated = fields['truncated'];
  const withMetadata: AgentToolResultData = {
    ...base,
    ...(note === undefined ? {} : { note }),
    ...(typeof brief === 'string' ? { brief } : {}),
    ...(typeof spill === 'object' && spill !== null ? { spill: spill as ToolResultSpill } : {}),
    ...(fields['spillExempt'] === true ? { spillExempt: true as const } : {}),
    ...(typeof truncated === 'boolean' ? { truncated } : {}),
  };
  if (context.result.outcome.type !== 'success' || explicitIsError === true) {
    return { ...withMetadata, isError: true };
  }
  return explicitIsError === false ? { ...withMetadata, isError: false } : withMetadata;
}

export function openFieldsFromResultData(data: AgentToolResultData): AgentToolResultFields {
  return {
    ...(data.note === undefined ? {} : { note: data.note }),
    ...(typeof data.brief === 'string' ? { brief: data.brief } : {}),
    ...(data.isError === undefined ? {} : { isError: data.isError }),
    ...(data.spill === undefined ? {} : { spill: data.spill }),
    ...(data.spillExempt === true ? { spillExempt: true as const } : {}),
    ...(data.truncated === undefined ? {} : { truncated: data.truncated }),
  };
}

function joinedTextOrParts(parts: readonly ContentPart[]): ToolOutputContent {
  return parts.every((part) => part.type === 'text')
    ? parts.map((part) => part.type === 'text' ? part.text : '').join('')
    : [...parts];
}

function outputText(output: ToolOutputContent, separator = '\n'): string {
  if (typeof output === 'string') return output;
  return output.map((part) => part.type === 'text' ? part.text : '').join(separator);
}

function contentText(content: readonly ContentPart[]): string {
  return content
    .filter((part): part is Extract<ContentPart, { type: 'text' }> => part.type === 'text')
    .map((part) => part.text)
    .join('\n');
}
