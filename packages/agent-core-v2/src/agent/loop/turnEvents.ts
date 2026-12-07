import type { PromptOrigin } from '#/agent/contextMemory/types';
import { annotateBundledSkillParts, isSkillActivationPart } from '@moonshot-ai/core/llm/origin';
import { parseDaemonFileUrl } from '#/agent/media/mediaRef';
import type { FinishReason } from '@moonshot-ai/core/llm/response';
import type { ContentPart, MediaPart, TextPart } from '@moonshot-ai/core/llm/message';
import { mediaFileIdOf, mediaUrlOf } from '@moonshot-ai/core/llm/protocol/kit/media';
import type { TokenUsage } from '@moonshot-ai/core/llm/usage';

export type TurnEndReason = 'completed' | 'cancelled' | 'failed' | 'blocked';

export type TurnInterruptReason =
  | 'user_cancelled'
  | 'aborted'
  | 'max_steps'
  | 'error'
  | 'filtered'
  | 'blocked';

export interface TurnPromptAttachmentFile {
  readonly kind: 'file';
  readonly name: string;
  readonly mediaType: string;
  readonly size: number;
  readonly path: string;
}

export type TurnPromptAttachment =
  | { readonly kind: 'image' | 'video' | 'audio'; readonly fileId: string; readonly name?: string }
  | TurnPromptAttachmentFile;

export interface TurnStartedPayload {
  readonly agentId: string;
  readonly turnId: number;
  readonly promptId?: string;
  readonly origin: PromptOrigin;
  readonly prompt?: string;
  readonly promptAttachments?: readonly TurnPromptAttachment[];
}

export function turnPromptText(
  input: readonly ContentPart[],
  origin?: PromptOrigin,
): string | undefined {
  const bundledActivations =
    origin?.kind === 'user' ? (origin.skillActivations ?? []) : [];
  const text = annotateBundledSkillParts(input, bundledActivations)
    .filter((part): part is TextPart => part.type === 'text' && !isSkillActivationPart(part))
    .map((part) => part.text)
    .join('');
  return text.length > 0 ? text : undefined;
}

export function turnPromptAttachments(
  input: readonly ContentPart[],
  origin?: PromptOrigin,
): TurnStartedPayload['promptAttachments'] {
  const attachments: TurnPromptAttachment[] = [];
  const promptMediaFileId = (part: MediaPart): string | undefined => {
    const fileId = parseDaemonFileUrl(mediaUrlOf(part))?.fileId;
    const id = mediaFileIdOf(part);
    if (id === undefined) return fileId;
    return fileId === id ? id : undefined;
  };
  for (const part of input) {
    if (part.type === 'image_url') {
      const fileId = promptMediaFileId(part);
      if (fileId !== undefined) {
        attachments.push({ kind: 'image', fileId, name: part.imageUrl.name });
      }
    } else if (part.type === 'video_url') {
      const fileId = promptMediaFileId(part);
      if (fileId !== undefined) {
        attachments.push({ kind: 'video', fileId, name: part.videoUrl.name });
      }
    } else if (part.type === 'audio_url') {
      const fileId = promptMediaFileId(part);
      if (fileId !== undefined) attachments.push({ kind: 'audio', fileId });
    }
  }
  if (origin?.kind === 'user' || origin?.kind === 'skill_activation') {
    for (const attachment of origin.attachments ?? []) {
      attachments.push({ kind: 'file', ...attachment });
    }
  }
  return attachments.length > 0 ? attachments : undefined;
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
