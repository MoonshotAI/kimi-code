import { AsyncEmitter } from '#/_base/event';
import type { ContentPart, ToolCall } from '@moonshot-ai/core/llm/message';
import type { ToolCallRejection } from '@moonshot-ai/core/tool/types';
import type {
  AfterExecuteHookContext,
  ToolDecisionContext,
  ToolExecutionSnapshot,
  ToolResult,
  LegacyToolAgentContext,
} from '#/tool/executor';
import { textToolContent, toLegacyToolReturn } from '#/tool/executor';
import type { ExecutableToolResult } from '#/tool/toolContract';

import type {
  ResolvedToolExecutionHookContext,
  ToolDidExecuteContext,
  WillExecuteToolEvent,
} from './toolHooks';
import type { AgentToolContext, AgentToolFields } from './toolExecutor';
import {
  hasSettledToolResult,
  isLegacyToolPreparation,
  isSyntheticToolResult,
  toolExecutionMetadata,
  type AgentToolPreparation,
} from './toolPrepared';

export type LegacyDecisionContext = ToolDecisionContext<unknown, LegacyToolAgentContext, AgentToolPreparation>;
export type LegacyAfterContext = AfterExecuteHookContext<unknown, LegacyToolAgentContext, AgentToolPreparation>;

const TOOL_OUTPUT_EMPTY = 'Tool output is empty.';
const TOOL_OUTPUT_NON_TEXT = 'Tool returned non-text content.';

function legacyExecutionContext(
  context: LegacyDecisionContext,
): ResolvedToolExecutionHookContext {
  const execution = toolExecutionMetadata(context.prepared, context.call.name);
  if (execution === undefined) throw new Error('Tool is not executable');
  return {
    turnId: context.context.turnId,
    signal: context.signal,
    trace: context.context.trace,
    toolCall: { ...context.call, arguments: JSON.stringify(context.args) },
    toolCalls: [context.call],
    args: context.args,
    execution,
  };
}

export function rejectToolExecution(
  context: LegacyDecisionContext,
  result: ExecutableToolResult,
): ToolCallRejection {
  return {
    reject: textOf(result),
    result: toLegacyToolReturn(result, context.call.name),
  };
}

export async function runLegacyBeforeExecute(
  context: LegacyDecisionContext,
  listener: (event: WillExecuteToolEvent) => void,
): Promise<void> {
  const emitter = new AsyncEmitter<WillExecuteToolEvent>();
  emitter.event(listener);
  await emitter.fireAsync(legacyExecutionContext(context), context.signal);
}

export function splitSettledToolContent(
  result: ToolResult,
  note: string | undefined,
): { readonly output: string | ContentPart[]; readonly note: string | undefined } {
  const content = result.content;
  const last = content.at(-1);
  const hasNote = note !== undefined && last?.type === 'text' && last.text === note;
  const parts = hasNote ? content.slice(0, -1) : content;
  return { output: joinedTextOrParts(parts), note: hasNote ? note : undefined };
}

function joinedTextOrParts(parts: readonly ContentPart[]): string | ContentPart[] {
  return parts.every((part) => part.type === 'text')
    ? parts.map((part) => part.type === 'text' ? part.text : '').join('')
    : [...parts];
}

export function normalizeLegacyResult(result: ExecutableToolResult): ExecutableToolResult {
  let output: ExecutableToolResult['output'];
  if (typeof result.output === 'string') {
    output = result.output.length > 0 ? result.output : TOOL_OUTPUT_EMPTY;
  } else if (result.output.length === 0) {
    output = TOOL_OUTPUT_EMPTY;
  } else {
    const hasMedia = result.output.some((part) =>
      part.type === 'image_url' || part.type === 'audio_url' || part.type === 'video_url'
    );
    if (hasMedia) {
      const hasText = result.output.some((part) => part.type === 'text' && part.text.length > 0);
      output = hasText ? result.output : [{ type: 'text', text: TOOL_OUTPUT_NON_TEXT }, ...result.output];
    } else {
      const text = result.output
        .filter((part): part is Extract<ContentPart, { type: 'text' }> => part.type === 'text')
        .map((part) => part.text)
        .join('');
      output = text.length > 0 ? text : TOOL_OUTPUT_EMPTY;
    }
  }
  const normalized = { ...result, output };
  if (typeof normalized.note !== 'string') delete normalized.note;
  if (normalized.truncated !== true) delete normalized.truncated;
  return normalized;
}

export function legacyDidExecuteContext(
  context: LegacyAfterContext,
  result: ExecutableToolResult = legacyResultOf(context),
  synthetic?: boolean,
): ToolDidExecuteContext {
  const prepared = context.prepared;
  const failure = context.result.outcome.type === 'failed' ? context.result.outcome.error : undefined;
  const isSynthetic = synthetic ?? (isLegacyToolPreparation(prepared) && prepared.kind === 'synthetic');
  const outcome = isSynthetic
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
    accesses: toolExecutionMetadata(prepared, context.call.name)?.accesses,
    result,
  };
}

export function legacySettledDidExecuteContext(
  call: ToolCall,
  agentContext: AgentToolContext,
  snapshot: ToolExecutionSnapshot<AgentToolFields, AgentToolPreparation>,
  signal: AbortSignal,
): ToolDidExecuteContext | undefined {
  const result = snapshot.result;
  if (result === undefined) return undefined;
  const context: LegacyAfterContext = {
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
  return legacyDidExecuteContext(
    context,
    legacyResultOf(context, hasSettledToolResult(snapshot, result)),
    isSyntheticToolResult(snapshot, result),
  );
}

export function legacyResultToToolResult(
  context: LegacyAfterContext,
  result: ExecutableToolResult,
): ToolResult {
  const converted = toLegacyToolReturn(result, context.call.name);
  const stop = {
    ...(result.stopTurn === undefined ? {} : { stopTurn: result.stopTurn }),
    ...(result.stopTurnReason === undefined ? {} : { stopTurnReason: result.stopTurnReason }),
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

export function legacyResultOf(
  context: LegacyAfterContext,
  hasResult?: boolean,
): ExecutableToolResult {
  const prepared = context.prepared;
  const legacy = isLegacyToolPreparation(prepared) ? prepared : undefined;
  const note = legacy === undefined
    ? typeof context.fields['note'] === 'string' ? context.fields['note'] : undefined
    : legacy.note;
  const output = legacy === undefined
    ? joinedTextOrParts(context.result.content)
    : splitSettledToolContent(context.result, note).output;
  const base = {
    output,
    ...(context.result.stopTurn === true ? { stopTurn: true as const } : {}),
    ...(context.result.stopTurnReason === undefined ? {} : { stopTurnReason: context.result.stopTurnReason }),
  };
  const produced = hasResult ?? (legacy?.hasResult === true);
  if (!produced) {
    return context.result.outcome.type === 'success'
      ? base
      : { ...base, isError: true };
  }
  if (legacy === undefined) {
    const fields = context.fields;
    const brief = fields['brief'];
    const explicitIsError = fields['isError'];
    const spill = fields['spill'];
    const truncated = fields['truncated'];
    const withMetadata = {
      ...base,
      ...(note === undefined ? {} : { note }),
      ...(typeof brief === 'string' ? { brief } : {}),
      ...(typeof spill === 'object' && spill !== null ? { spill: spill as ExecutableToolResult['spill'] } : {}),
      ...(fields['spillExempt'] === true ? { spillExempt: true as const } : {}),
      ...(typeof truncated === 'boolean' ? { truncated } : {}),
    };
    if (context.result.outcome.type !== 'success' || explicitIsError === true) {
      return { ...withMetadata, isError: true };
    }
    return explicitIsError === false ? { ...withMetadata, isError: false } : withMetadata;
  }
  const withMetadata = {
    ...base,
    ...(note === undefined ? {} : { note }),
    ...(legacy.spill === undefined ? {} : { spill: legacy.spill }),
    ...(legacy.spillExempt === true ? { spillExempt: true as const } : {}),
    ...(legacy.truncated === undefined ? {} : { truncated: legacy.truncated }),
  };
  if (legacy.isError === true) return { ...withMetadata, isError: true };
  return legacy.isError === false ? { ...withMetadata, isError: false } : withMetadata;
}

export function legacyRejectedResult(context: LegacyAfterContext, text: string): ToolResult {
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

function textOf(result: ExecutableToolResult): string {
  if (typeof result.output === 'string') return result.output;
  return result.output.map((part) => part.type === 'text' ? part.text : '').join('\n');
}
