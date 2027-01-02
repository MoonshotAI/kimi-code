import {
  createToolMessage,
  createUserMessage,
  type ContentPart,
  type ToolCall,
  type ToolMessage,
  type UserMessage,
} from '#/llm/message';
import { abortedToolOutput } from '#/utils/abort';
import { errorText } from '#/llm/protocol/errors';
import type { ToolDetachAck, ToolExecutionSnapshot, ToolResult } from '#/tool/types';
import type { AsyncToolOutcome, Cause, RawToolOutcome, ToolCallOutcome } from '../contract/outcome';

export type ToolOutputContent = string | ContentPart[];

export interface ToolResultFields {
  readonly note?: string;
  readonly isError?: boolean;
}

export function hasSettledToolResult(result: ToolResult): boolean {
  if (result.outcome.type === 'success') return true;
  return result.outcome.type === 'failed' &&
    result.outcome.error.phase === 'execute' &&
    result.outcome.error.type !== 'unknown';
}

export function settledToolNote(
  snapshot: ToolExecutionSnapshot<ToolResultFields> | undefined,
): string | undefined {
  if (snapshot === undefined) return undefined;
  const note = snapshot.fields['note'];
  return typeof note === 'string' ? note : undefined;
}

export function settledToolIsError(
  snapshot: ToolExecutionSnapshot<ToolResultFields> | undefined,
): boolean | undefined {
  if (snapshot === undefined) return undefined;
  const isError = snapshot.fields['isError'];
  return typeof isError === 'boolean' ? isError : undefined;
}

export function toolOutputContent(parts: readonly ContentPart[]): ToolOutputContent {
  return parts.every((part) => part.type === 'text')
    ? parts.map((part) => part.type === 'text' ? part.text : '').join('')
    : [...parts];
}

export function rawToolOutcome(
  outcome: ToolCallOutcome,
  snapshot?: ToolExecutionSnapshot<ToolResultFields>,
  options: { readonly detachAck?: boolean } = {},
): RawToolOutcome {
  const settled = snapshot?.result;
  const toolMessage = outcome.message;
  const synthetic = options.detachAck !== true &&
    settled !== undefined &&
    snapshot?.timing.execute === null &&
    hasSettledToolResult(settled);
  const fields = {
    output: toolOutputContent(settled === undefined ? toolMessage.content : settled.content),
    isError: outcome.type !== 'succeeded'
      ? true
      : settled === undefined ? undefined : settledToolIsError(snapshot),
    note: settled?.note ?? toolMessage.attributes?.note,
    durationMs: toolMessage.attributes?.durationMs,
    stopTurn: outcome.stopTurn,
    stopTurnReason: outcome.stopTurnReason,
    synthetic,
  };
  switch (outcome.type) {
    case 'succeeded': return { type: 'succeeded', ...fields };
    case 'failed': return { type: 'failed', error: outcome.error, ...fields };
    case 'aborted': return { type: 'aborted', reason: outcome.reason, ...fields };
    case 'blocked': return { type: 'blocked', cause: outcome.cause, ...fields };
  }
}

export function toolOutcomeMessage(
  toolCall: ToolCall,
  result: ToolResult | ToolDetachAck,
  options: { readonly detached?: true; readonly isError?: boolean } = {},
): ToolMessage {
  const failed = 'outcome' in result && result.outcome.type !== 'success';
  const note = 'note' in result ? result.note : undefined;
  const stopTurn = 'stopTurn' in result && result.stopTurn === true ? true : undefined;
  return createToolMessage(toolCall.id, [...result.content], {
    source: 'tool',
    isError: failed || options.isError === true ? true : undefined,
    stopTurn,
    detached: options.detached,
    durationMs: 'durationMs' in result ? result.durationMs : undefined,
    note,
  });
}

export function abortedToolOutcome(toolCall: ToolCall, reason?: unknown): ToolCallOutcome {
  const text = abortedToolOutput(toolCall.name, reason);
  const error = {
    outcome: 'aborted' as const,
    type: 'stopped' as const,
    phase: 'execute' as const,
    reason: text,
    data: reason,
  };
  const result: ToolResult = {
    toolCallId: toolCall.id,
    content: [{ type: 'text', text }],
    outcome: { type: 'aborted', error },
  };
  return { type: 'aborted', message: toolOutcomeMessage(toolCall, result), reason };
}

export function blockedToolOutcome(
  toolCall: ToolCall,
  cause: Cause,
  result?: { readonly content: ContentPart[] },
): ToolCallOutcome {
  const content = result?.content ?? [{ type: 'text', text: cause.message ?? cause.reason }];
  return {
    type: 'blocked',
    message: createToolMessage(toolCall.id, content, { source: 'tool', isError: true }),
    cause,
  };
}

export function failedToolOutcome(toolCall: ToolCall, error: unknown): ToolCallOutcome {
  const failure = {
    outcome: 'failed' as const,
    type: 'unknown' as const,
    phase: 'execute' as const,
    reason: errorText(error),
    data: error,
  };
  const result: ToolResult = {
    toolCallId: toolCall.id,
    content: [{ type: 'text', text: errorText(error) }],
    outcome: { type: 'failed', error: failure },
  };
  return { type: 'failed', message: toolOutcomeMessage(toolCall, result), error };
}

export interface ToolCompletionInput {
  readonly toolCall: ToolCall;
  readonly outcome: AsyncToolOutcome;
  readonly result?: ToolResult;
}

export interface ToolCompletionFactory {
  (input: ToolCompletionInput): UserMessage | Promise<UserMessage>;
  onRejected?(error: unknown, input: ToolCompletionInput): UserMessage | Promise<UserMessage>;
}

export function completionMessage(
  toolCall: ToolCall,
  outcome: AsyncToolOutcome,
  result?: ToolResult,
): UserMessage {
  const label = `${toolCall.name} (tool_call_id=${toolCall.id})`;
  const content: ContentPart[] =
    outcome.type === 'succeeded'
      ? [{ type: 'text', text: `[async tool completed] ${label}` }, ...(result?.content ?? [])]
      : outcome.type === 'aborted'
        ? [{ type: 'text', text: `[async tool aborted] ${label}` }]
        : [{ type: 'text', text: `[async tool failed] ${label}\n${errorText(outcome.error)}` }];
  return createUserMessage(content, { source: 'async-tool', toolCallId: toolCall.id });
}

export async function resolveCompletionMessage(
  input: ToolCompletionInput,
  factory?: ToolCompletionFactory,
): Promise<UserMessage> {
  if (factory !== undefined) return factory(input);
  return completionMessage(input.toolCall, input.outcome, input.result);
}
