import type { ContentPart, Message, ToolCall } from '#/llm/message';
import type { QueuedItem, TurnTrigger } from './inbox';
import type { Cause, LoopLlmSettlement, RawToolOutcome, StepOutcome, TurnOutcome } from './outcome';
import type { LoopProfile } from './profile';

export interface HookToolResult {
  content: ContentPart[];
  isError?: boolean;
  durationMs?: number;
  blocked?: Cause;
}

export interface TurnStartingEvent {
  readonly turnId: number;
  readonly trigger: TurnTrigger;
  readonly pending: readonly QueuedItem[];
}

export interface MessageAppendingEvent {
  readonly turnId: number;
  readonly step?: number;
  readonly item: QueuedItem;
}

export interface StepStartingEvent {
  readonly turnId: number;
  readonly step: number;
  readonly messages: readonly Message[];
  readonly profile: LoopProfile;
  append(message: Message): void;
}

export interface ToolBatchStartingEvent {
  readonly turnId: number;
  readonly step: number;
  readonly toolCalls: readonly ToolCall[];
}

export interface StepFactFields {
  readonly turnId: number;
  readonly step: number;
  readonly messages: readonly Message[];
  readonly llm?: LoopLlmSettlement;
  readonly tools: readonly { readonly toolCall: ToolCall; readonly outcome: RawToolOutcome }[];
}

export interface StepStoppingEvent extends StepFactFields {
  readonly draft: Extract<StepOutcome, { type: 'continue' | 'done' | 'failed' | 'aborted' }>;
}

export interface StepContinuingEvent extends StepFactFields {
  readonly cause?: Cause;
}

export interface TurnEndingEvent {
  readonly turnId: number;
  readonly draft: TurnOutcome;
  readonly messages: readonly Message[];
  append(message: Message): void;
}

export type TurnStartingVerdict = { readonly type: 'blocked'; readonly cause: Cause };

export type MessageAppendingDecision = { readonly message?: Message; readonly blocked?: Cause };

export type StepStartingDecision = { readonly blocked?: Cause };

export type ToolBatchStartingDecision = { readonly blocked: Cause; readonly result?: HookToolResult };

export type StepStoppingVerdict = {
  readonly type: 'continue' | 'done';
  readonly cause: Cause;
};

export type StepContinuingVerdict = { readonly type: 'done' | 'blocked'; readonly cause: Cause };

type Hook<E, D> = (event: Readonly<E>, signal: AbortSignal) => Promise<void | D> | void | D;

export interface LoopHooks {
  readonly 'turn.starting': Hook<TurnStartingEvent, TurnStartingVerdict>;
  readonly 'turn.ending': Hook<TurnEndingEvent, void>;
  readonly 'message.appending': Hook<MessageAppendingEvent, MessageAppendingDecision>;
  readonly 'step.starting': Hook<StepStartingEvent, StepStartingDecision>;
  readonly 'tool.batch-starting': Hook<ToolBatchStartingEvent, ToolBatchStartingDecision>;
  readonly 'step.stopping': Hook<StepStoppingEvent, StepStoppingVerdict>;
  readonly 'step.continuing': Hook<StepContinuingEvent, StepContinuingVerdict>;
}

export type StepRecoveryHook = LoopHooks['step.stopping'];

export type HookPoint = keyof LoopHooks;
