import type { Message, PromptOrigin, ToolCall, ToolDescription, UserMessage,
} from '#/llm/message';
import type { LlmRunEvent } from '#/llm/response';
import type { ToolExecutionStatus } from '#/tool/types';
import type { HookPoint } from './hook';
import type { MessageSource, RemindMessage, TurnTrigger } from './inbox';
import type { AsyncToolOutcome, LoopLlmSettlement, RawToolOutcome, StepOutcome, TurnOutcome,
} from './outcome';

export interface ToolStartDisplay {
  readonly kind: string;
}

export interface ToolStartPrepared {
  readonly display?: ToolStartDisplay;
  readonly description?: string;
}

export type TurnContinuation = 'turn' | 'background' | 'none';

export interface ContextCheckpoint {
  readonly keepFrom?: number;
  readonly fields?: Readonly<Record<string, unknown>>;
}

export type ScopedLlmRunEvent = Exclude<LlmRunEvent, { type: 'llm.ended' }> & { readonly turnId: number; readonly step: number };

export type ToolEvent =
  | { type: 'tool.started'; taskId?: string; turnId: number; step: number; toolCall: ToolCall; args?: unknown; display?: ToolStartDisplay; description?: string }
  | {
      type: 'tool.delta';
      taskId?: string;
      turnId: number;
      step: number;
      toolCallId: string;
      status: ToolExecutionStatus;
      detached: boolean;
      fields: Readonly<Record<string, unknown>>;
      output?: { offset: number; text: string };
    }
  | {
      type: 'tool.ended';
      taskId?: string;
      turnId: number;
      step: number;
      toolCallId: string;
      outcome: RawToolOutcome;
      detached: boolean;
    }
  | {
      type: 'tool.async_ended';
      taskId?: string;
      turnId: number;
      step: number;
      toolCallId: string;
      outcome: AsyncToolOutcome;
      message: UserMessage;
    };

export type HookFailedEvent = {
  type: 'hook.failed';
  point: HookPoint;
  hookId?: string;
  turnId: number;
  step: number;
  error: unknown;
  paused: boolean;
};

export type LoopEmitted =
  /** A user message was accepted into the normal inbox (`Loop.submit`). */
  | { type: 'prompt.submitted'; message: UserMessage }
  /** A user message entered the notify inbox (`Loop.notify`, `Loop.recordNotification`, `Loop.sendNow`), or a notification was synthesized (hook failure, detached tool completion). */
  | { type: 'prompt.notified'; message: UserMessage }
  /** A message was queued in the remind inbox (`Loop.remind`). */
  | { type: 'prompt.reminded'; message: RemindMessage }
  /** Messages moved from the normal inbox to the notify inbox (`Loop.steer`, `Loop.sendNowQueued`); `messages` lists the moved ones, absent when nothing moved. */
  | { type: 'prompt.steered'; promptIds: string[]; messages?: readonly UserMessage[]; activeTurnId?: number }
  /** A queued or starting message was removed (`Loop.cancel`, `Loop.cancelStarting`, `Loop.abort`); `canceled` is false when nothing matched. */
  | { type: 'prompt.canceled'; promptId: string; canceled: boolean }
  | {
      type: 'turn.starting';
      turnId: number;
      trigger: TurnTrigger;
      origin?: PromptOrigin;
      promptIds: readonly string[];
    }
  | {
      type: 'turn.started';
      turnId: number;
      trigger: TurnTrigger;
      promptOnly?: true;
      startBlocked?: true;
      origin?: PromptOrigin;
      promptIds: readonly string[];
    }
  | {
      type: 'turn.resumed';
      turnId: number;
      step: number;
      trigger: TurnTrigger;
      origin?: PromptOrigin;
      promptIds: readonly string[];
    }
  | {
      type: 'message.appended';
      turnId: number;
      step?: number;
      source: MessageSource;
      promptId?: string;
      blocked?: true;
      message: Message;
    }
  | { type: 'step.starting'; turnId: number; step: number; stepId: string }
  | { type: 'step.started'; turnId: number; step: number; stepId: string; startBlocked?: true }
  | { type: 'llm.ended'; turnId: number; step: number; outcome: LoopLlmSettlement }
  | ScopedLlmRunEvent
  | ToolEvent
  | HookFailedEvent
  | {
      type: 'step.ended';
      turnId: number;
      step: number;
      outcome: StepOutcome;
    }
  | {
      type: 'turn.ended';
      turnId: number;
      outcome: TurnOutcome;
      promptIds?: readonly string[];
      durationMs?: number;
      continuation?: TurnContinuation;
    }
  | ({ type: 'context.settled'; messages: Message[]; reason?: string } & ContextCheckpoint)
  | ({ type: 'context.rejected'; messages: Message[]; reason?: string } & ContextCheckpoint)
  | { type: 'system_prompt.settled'; systemPrompt: string }
  | { type: 'tools.settled'; tools: ToolDescription[] };

export type LoopAck<T extends LoopEmitted['type']> = Extract<LoopEmitted, { type: T }>;

export const LOOP_EMITTED_TYPES = [
  'prompt.submitted',
  'prompt.notified',
  'prompt.reminded',
  'prompt.steered',
  'prompt.canceled',
  'turn.starting',
  'turn.started',
  'turn.resumed',
  'message.appended',
  'step.starting',
  'step.started',
  'llm.ended',
  'llm.started',
  'llm.requested',
  'llm.notice',
  'llm.delta.response_header',
  'llm.delta.request_id',
  'llm.delta.timing',
  'llm.delta.part',
  'llm.delta.usage',
  'llm.delta.finish',
  'llm.delta.tool_call_end',
  'llm.delta.message_id',
  'llm.retry',
  'tool.started',
  'tool.delta',
  'tool.ended',
  'tool.async_ended',
  'hook.failed',
  'step.ended',
  'turn.ended',
  'context.settled',
  'context.rejected',
  'system_prompt.settled',
  'tools.settled',
] as const satisfies readonly LoopEmitted['type'][];

type AssertExhaustive<T extends never> = T;
type _AssertExhaustiveLoopEmittedTypes = AssertExhaustive<
  Exclude<LoopEmitted['type'], (typeof LOOP_EMITTED_TYPES)[number]>
>;

const LOOP_EMITTED_TYPE_SET: ReadonlySet<string> = new Set(LOOP_EMITTED_TYPES);

export function isLoopEmittedType(type: string): type is LoopEmitted['type'] {
  return LOOP_EMITTED_TYPE_SET.has(type);
}
