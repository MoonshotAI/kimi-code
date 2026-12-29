import type { PromptOrigin } from '#/agent/contextMemory/types';
import type { FinishReason } from '@moonshot-ai/core/llm/response';
import type { TokenUsage } from '@moonshot-ai/core/llm/usage';

import type { TurnPromptAttachment } from './turnPromptSummary';

export {
  turnPromptAttachments,
  turnPromptText,
  type TurnPromptAttachment,
  type TurnPromptAttachmentFile,
} from './turnPromptSummary';

export interface TurnStartedPayload {
  readonly agentId: string;
  readonly turnId: number;
  readonly promptId?: string;
  readonly origin: PromptOrigin;
  readonly prompt?: string;
  readonly promptAttachments?: readonly TurnPromptAttachment[];
}

export interface TurnStepStartedPayload {
  readonly agentId: string;
  readonly turnId: number;
  readonly step: number;
  readonly stepId?: string;
}

export interface TurnStepCompletedPayload {
  readonly agentId: string;
  readonly turnId: number;
  readonly step: number;
  readonly stepId?: string;
  readonly usage?: TokenUsage;
  readonly finishReason?: string;
  readonly llmFirstTokenLatencyMs?: number;
  readonly llmStreamDurationMs?: number;
  readonly llmRequestBuildMs?: number;
  readonly llmServerFirstTokenMs?: number;
  readonly llmServerDecodeMs?: number;
  readonly llmClientConsumeMs?: number;
  readonly llmClientBlockedMs?: number;
  readonly providerFinishReason?: FinishReason;
  readonly rawFinishReason?: string;
}

export interface TurnStepInterruptedPayload {
  readonly agentId: string;
  readonly turnId: number;
  readonly step: number;
  readonly stepId?: string;
  readonly reason: string;
  readonly message?: string;
}

export interface TurnStepRetryingPayload {
  readonly agentId: string;
  readonly turnId: number;
  readonly step: number;
  readonly stepId?: string;
  readonly failedAttempt: number;
  readonly nextAttempt: number;
  readonly maxAttempts: number;
  readonly delayMs: number;
  readonly errorName: string;
  readonly errorMessage: string;
  readonly statusCode?: number;
}

export interface AssistantDeltaPayload {
  readonly agentId: string;
  readonly turnId: number;
  readonly delta: string;
  readonly block?: number;
}

export interface ThinkingDeltaPayload {
  readonly agentId: string;
  readonly turnId: number;
  readonly delta: string;
  readonly block?: number;
}

export interface TurnStepStreamResetPayload {
  readonly agentId: string;
  readonly turnId: number;
  readonly step: number;
  readonly stepId: string;
}

export interface ToolCallDeltaPayload {
  readonly agentId: string;
  readonly turnId: number;
  readonly toolCallId: string;
  readonly name?: string;
  readonly argumentsPart?: string;
}

export interface TurnStartedEvent extends Omit<TurnStartedPayload, 'agentId'> {
  readonly type: 'turn.started';
}

export interface TurnStepStartedEvent extends Omit<TurnStepStartedPayload, 'agentId'> {
  readonly type: 'turn.step.started';
}

export interface TurnStepCompletedEvent extends Omit<TurnStepCompletedPayload, 'agentId'> {
  readonly type: 'turn.step.completed';
}

export interface TurnStepRetryingEvent extends Omit<TurnStepRetryingPayload, 'agentId'> {
  readonly type: 'turn.step.retrying';
}

export interface TurnStepInterruptedEvent extends Omit<TurnStepInterruptedPayload, 'agentId'> {
  readonly type: 'turn.step.interrupted';
}

export interface TurnStepStreamResetEvent extends Omit<TurnStepStreamResetPayload, 'agentId'> {
  readonly type: 'turn.step.stream_reset';
}

export interface AssistantDeltaEvent extends Omit<AssistantDeltaPayload, 'agentId'> {
  readonly type: 'assistant.delta';
}

export interface ThinkingDeltaEvent extends Omit<ThinkingDeltaPayload, 'agentId'> {
  readonly type: 'thinking.delta';
}
