import { annotateBundledSkillParts, type UserPromptOrigin } from '@moonshot-ai/core/llm/origin';
import type { AssistantMessage, ContentPart, Message, ToolCall, ToolMessage, UserMessage } from '@moonshot-ai/core/llm/message';
import type { LlmOutcome } from '@moonshot-ai/core/llm/response';
import type { ToolExecutionHandler, ToolResult } from '#/tool/types';
import { withAbort, type AbortScope } from '#/utils/abort';
import type { Inbox, MessageSource, QueuedItem, TurnTrigger } from './contract/inbox';
import type { AsyncToolOutcome, Cause, StepOutcome, ToolCallOutcome, TurnOutcome } from './contract/outcome';
import type { LoopProfile } from './contract/profile';
import type { HookFailure } from '#/hook/loop/failure';
import type { LoopRecordState } from './record';
import type { ToolCompletionFactory } from './tool/outcome';

export interface LoopTurn {
  readonly id: number;
  readonly trigger: TurnTrigger;
  readonly step: number;
  bypassMaxSteps?: boolean;
  bypassStep?: number;
}

export interface LoopToolCall {
  readonly toolCall: ToolCall;
  readonly turnId: number;
  readonly detached: boolean;
}

export interface LoopState {
  readonly status: 'idle' | 'running' | 'interrupted';
  readonly held: boolean;
  readonly resetting: boolean;
  readonly inbox: Readonly<Inbox>;
  readonly profile: LoopProfile;
  readonly messages: readonly Message[];
  readonly nextTurnId: number;
  readonly turn?: LoopTurn;
  readonly calls: readonly LoopToolCall[];
  readonly completionPending: boolean;
  readonly danglingToolCallIds: ReadonlySet<string>;
}

export interface TurnCompletion {
  readonly promise: Promise<TurnOutcome>;
  resolve(outcome: TurnOutcome): void;
}

export type TurnPhase =
  | 'starting'
  | 'appending'
  | 'stepStarting'
  | 'requesting'
  | 'batching'
  | 'acting'
  | 'ending'
  | 'finished';

export interface LiveTurn extends LoopTurn {
  step: number;
  phase: TurnPhase;
  pending: QueuedItem[];
  readonly scope: AbortScope;
  outcome?: TurnOutcome;
  readonly promptOnly?: true;
  readonly resumed?: true;
  announced: boolean;
  cancelledBeforeStart?: boolean;
  readonly completion?: TurnCompletion;
  readonly signal?: AbortSignal;
  onAbort?: () => void;
  abortGrace?: ReturnType<typeof setTimeout>;
  continueAfterAbort?: boolean;
}

export interface StepCall {
  readonly key: string;
  readonly toolCall: ToolCall;
}

export interface StepState {
  readonly id: string;
  readonly scope: AbortScope;
  steerRequested: boolean;
  toolCallStreaming: boolean;
  llm?: LlmOutcome;
  partialMessage?: AssistantMessage | null;
  partialContent?: ContentPart[];
  readonly calls: StepCall[];
  readonly settled: Record<string, ToolMessage | null>;
  outcome?: StepOutcome;
  stopTurn?: boolean;
  skipBatch?: boolean;
  nextCallIndex?: number;
}

export interface LiveTool {
  readonly key: string;
  toolCall: ToolCall;
  readonly turnId: number;
  readonly step: number;
  readonly handler: ToolExecutionHandler;
  detached: boolean;
  announced: boolean;
  advanced?: boolean;
  responded: boolean;
  done: boolean;
  result?: ToolResult;
  completion?: ToolCompletionFactory;
  completionMessage?: Promise<UserMessage>;
  completionMessageValue?: UserMessage;
  completionOutcome?: AsyncToolOutcome;
  completionPending?: boolean;
  readonly waiters: Set<() => void>;
}

export type AppendedItem =
  | { source: MessageSource; message: Message; blocked?: Cause }
  | { source: 'notify'; message: UserMessage; failure: HookFailure };

export function canContinue(messages: readonly Message[]): boolean {
  const role = messages.at(-1)?.role;
  return role === 'user' || role === 'tool';
}

export function trailingCalls(messages: readonly Message[]): { unresolved: ToolCall[]; stopped: boolean } {
  const index = messages.findLastIndex((message) => message.role === 'assistant');
  const assistant = messages[index];
  if (assistant?.role !== 'assistant') return { unresolved: [], stopped: false };
  const after = messages.slice(index + 1);
  const results = after.filter((message): message is ToolMessage => message.role === 'tool');
  const answered = new Set(results.map((message) => message.toolCallId));
  return {
    unresolved: assistant.toolCalls.filter((toolCall) => !answered.has(toolCall.id)),
    stopped: results.length === after.length && results.some((message) => message.attributes?.stopTurn === true),
  };
}

export function isResumable(durable: LoopRecordState): boolean {
  if (durable.unfinished?.appended !== true) return false;
  const { unresolved, stopped } = trailingCalls(durable.messages);
  return !stopped && (unresolved.length > 0 || canContinue(durable.messages));
}

interface CreateTurnInput {
  readonly id: number;
  readonly trigger: TurnTrigger;
  readonly step: number;
  readonly pending: readonly QueuedItem[];
  readonly promptOnly?: true;
  readonly resumed?: true;
  readonly completion?: TurnCompletion;
  readonly signal?: AbortSignal;
  readonly bypassMaxSteps?: boolean;
}

export function createTurn(root: AbortScope, input: CreateTurnInput): LiveTurn {
  return {
    id: input.id,
    trigger: input.trigger,
    step: input.step,
    pending: [...input.pending],
    scope: withAbort(root.signal),
    phase: 'starting',
    announced: false,
    bypassMaxSteps: input.bypassMaxSteps === true,
    ...(input.promptOnly === true ? { promptOnly: true as const } : {}),
    ...(input.resumed === true ? { resumed: true as const } : {}),
    ...(input.completion === undefined ? {} : { completion: input.completion }),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  };
}

export function normalizeUserMessage(message: UserMessage): UserMessage {
  const origin = message.attributes?.origin;
  return {
    ...message,
    content: origin?.kind === 'user'
      ? annotateBundledSkillParts(message.content, (origin as UserPromptOrigin).skillActivations ?? [])
      : [...message.content],
  };
}

export function draftOutcome(step: StepState): StepOutcome {
  if (step.stopTurn === true) return { type: 'done', cause: { by: 'loop', reason: 'stop_turn' } };
  if (step.outcome !== undefined) return step.outcome;
  const llm = step.llm;
  if (llm === undefined) return { type: 'failed' };
  if (llm.type === 'aborted') return { type: 'aborted', reason: llm.reason };
  if (llm.type === 'failed') {
    return { type: 'failed', error: llm.error };
  }
  if (llm.message.toolCalls.length === 0) return { type: 'done' };
  return { type: 'continue' };
}

export function allSettled(step: StepState | undefined): boolean {
  return step !== undefined && step.calls.every((call) => step.settled[call.key] !== undefined);
}

export function settle(step: StepState, key: string, outcome: ToolCallOutcome): void {
  const call = step.calls.find((item) => item.key === key);
  if (call === undefined || step.settled[key] !== undefined) return;
  step.settled[key] = outcome.message;
}
