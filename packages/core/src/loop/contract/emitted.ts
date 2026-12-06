import type { ContentPart, Message, ToolCall, ToolDescription, UserMessage } from '@moonshot-ai/core/llm/message';
import type { LlmRunEvent, LlmTiming } from '@moonshot-ai/core/llm/response';
import type { HookPoint, ToolHookPoint } from './hook';
import type { MessageSource, RemindMessage, TurnTrigger } from './inbox';
import type { AsyncToolOutcome, Cause, StepOutcome, ToolCallOutcome, TurnOutcome } from './outcome';

export interface ToolStartDisplay {
  readonly kind: string;
}

export interface ToolUpdate {
  key: string;
  text: string;
  percent?: number;
}

export interface LlmMessageTiming {
  readonly llmFirstTokenLatencyMs?: number;
  readonly llmStreamDurationMs?: number;
}

export function llmMessageTiming(timing: LlmTiming | undefined): LlmMessageTiming | undefined {
  if (timing === undefined) return undefined;
  return {
    llmFirstTokenLatencyMs: timing.firstTokenLatencyMs,
    llmStreamDurationMs: timing.streamDurationMs,
  };
}
export type TurnContinuation = 'turn' | 'background' | 'none';

export type ScopedLlmRunEvent = LlmRunEvent & { readonly turnId: number; readonly step: number };

export type ToolEvent =
  | { type: 'tool.started'; taskId?: string; turnId: number; step: number; toolCall: ToolCall; args?: unknown; display?: ToolStartDisplay }
  | { type: 'tool.delta'; turnId: number; step: number; toolCallId: string; update: ToolUpdate }
  | {
      type: 'tool.ended';
      taskId?: string;
      turnId: number;
      step: number;
      toolCallId: string;
      outcome: ToolCallOutcome;
      detached: boolean;
      result?: {
        output: string | readonly ContentPart[];
        isError?: boolean;
        note?: string;
        durationMs?: number;
        stopTurn?: boolean;
        stopTurnReason?: string;
      };
    }
  | { type: 'tool.async_ended'; taskId?: string; turnId: number; step: number; toolCallId: string; outcome: AsyncToolOutcome; message: UserMessage };

export type HookFailedEvent = {
  type: 'hook.failed';
  point: HookPoint | ToolHookPoint;
  hookId?: string;
  turnId: number;
  step: number;
  error: unknown;
  paused: boolean;
};

export type LoopEmitted =
  | { type: 'prompt.submitted'; message: UserMessage }
  | { type: 'prompt.notified'; message: UserMessage }
  | { type: 'prompt.reminded'; message: RemindMessage }
  | { type: 'prompt.steered'; promptIds: string[]; messages?: readonly UserMessage[] }
  | { type: 'prompt.canceled'; promptId: string; canceled: boolean; startingTurnId?: number }
  | { type: 'turn.started'; turnId: number; trigger: TurnTrigger; promptOnly?: true; message?: UserMessage }
  | { type: 'turn.resumed'; turnId: number; step: number }
  | {
      type: 'message.appended';
      turnId: number;
      step: number;
      source: MessageSource;
      message: Message;
      blocked?: Cause;
    }
  | { type: 'step.started'; turnId: number; step: number; stepId: string }
  | ScopedLlmRunEvent
  | ToolEvent
  | HookFailedEvent
  | {
      type: 'step.ended';
      turnId: number;
      step: number;
      outcome: StepOutcome;
      timing?: LlmTiming;
      llmTiming?: LlmMessageTiming;
    }
  | { type: 'turn.ended'; turnId: number; outcome: TurnOutcome; durationMs?: number; stopReason?: string; requestId?: string; continuation?: TurnContinuation }
  | { type: 'context.settled'; messages: Message[]; reason?: string }
  | { type: 'context.rejected'; messages: Message[]; reason?: string }
  | { type: 'system_prompt.settled'; systemPrompt: string }
  | { type: 'tools.settled'; tools: ToolDescription[] };

export type LoopAck<T extends LoopEmitted['type']> = Extract<LoopEmitted, { type: T }>;
