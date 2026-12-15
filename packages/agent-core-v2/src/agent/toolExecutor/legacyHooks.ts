import { AsyncEmitter } from '#/_base/event';
import type { ContentPart, ToolCall } from '@moonshot-ai/core/llm/message';
import type { ToolCallRejection } from '@moonshot-ai/core/tool/types';
import type {
  AfterExecuteHookContext,
  ToolDecisionContext,
  ToolExecutionSnapshot,
  ToolResult,
  LegacyToolAgentContext,
  LegacyToolFields,
  LegacyToolPreparation,
} from '#/tool/executor';
import { textToolContent, toLegacyToolReturn } from '#/tool/executor';
import type { ExecutableToolResult } from '#/tool/toolContract';

import type {
  ResolvedToolExecutionHookContext,
  ToolDidExecuteContext,
  WillExecuteToolEvent,
} from './toolHooks';

export type LegacyDecisionContext = ToolDecisionContext<unknown, LegacyToolAgentContext, LegacyToolPreparation>;
export type LegacyAfterContext = AfterExecuteHookContext<unknown, LegacyToolAgentContext, LegacyToolPreparation>;

const TOOL_OUTPUT_EMPTY = 'Tool output is empty.';
const TOOL_OUTPUT_NON_TEXT = 'Tool returned non-text content.';

function legacyExecutionContext(
  context: LegacyDecisionContext,
): ResolvedToolExecutionHookContext {
  if (context.prepared.kind !== 'execute') throw new Error('Legacy tool is not executable');
  return {
    turnId: context.context.turnId,
    signal: context.signal,
    trace: context.context.trace,
    toolCall: { ...context.call, arguments: JSON.stringify(context.args) },
    toolCalls: [context.call],
    args: context.args,
    execution: context.prepared.execution,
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
  const output = parts.every((part) => part.type === 'text')
    ? parts.map((part) => part.type === 'text' ? part.text : '').join('')
    : parts;
  return { output, note: hasNote ? note : undefined };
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
): ToolDidExecuteContext {
  const prepared = context.prepared;
  const failure = context.result.outcome.type === 'failed' ? context.result.outcome.error : undefined;
  const outcome = prepared?.kind === 'synthetic'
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
    accesses: prepared?.kind === 'execute' ? prepared.accesses : undefined,
    result,
  };
}

export function legacySettledDidExecuteContext(
  call: ToolCall,
  agentContext: LegacyToolAgentContext,
  snapshot: ToolExecutionSnapshot<LegacyToolFields, LegacyToolPreparation>,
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
    prepared: snapshot.prepared as LegacyToolPreparation,
    fields: snapshot.fields,
    result,
    set: () => {},
    defer: () => {},
  };
  return legacyDidExecuteContext(context);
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

export function legacyResultOf(context: LegacyAfterContext): ExecutableToolResult {
  const prepared = context.prepared;
  const note = typeof prepared?.note === 'string' ? prepared.note : undefined;
  const { output } = splitSettledToolContent(context.result, note);
  const base = {
    output,
    ...(context.result.stopTurn === true ? { stopTurn: true as const } : {}),
    ...(context.result.stopTurnReason === undefined ? {} : { stopTurnReason: context.result.stopTurnReason }),
  };
  if (prepared?.hasResult !== true) {
    return context.result.outcome.type === 'success'
      ? base
      : { ...base, isError: true };
  }
  const withMetadata = {
    ...base,
    ...(note === undefined ? {} : { note }),
    ...(prepared.spill === undefined ? {} : { spill: prepared.spill }),
    ...(prepared.spillExempt === true ? { spillExempt: true as const } : {}),
    ...(prepared.truncated === undefined ? {} : { truncated: prepared.truncated }),
  };
  if (prepared.isError === true) return { ...withMetadata, isError: true };
  return prepared.isError === false ? { ...withMetadata, isError: false } : withMetadata;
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
