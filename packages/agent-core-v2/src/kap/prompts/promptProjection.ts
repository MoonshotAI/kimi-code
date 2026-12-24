import type { ContextMessage, PromptOrigin } from '#/agent/contextMemory/types';
import type { IAgentLoopService, PromptState } from '#/agent/loop/loop';
import type { IEventBus } from '#/app/event/eventBus';

import { projectPromptContentParts, projectUserContent } from '../events/messageProjection';
import type {
  PromptItem,
  PromptListResponse,
  PromptStatus,
  PromptSubmission,
  PromptSubmitResult,
  SteerSubmission,
} from '../protocol/rest-prompt';
import { contentToCoreParts } from './promptMedia';

export function projectPromptList(loop: IAgentLoopService): PromptListResponse {
  const snapshot = loop.snapshot();
  const active =
    snapshot.activePromptId === undefined
      ? undefined
      : loop.promptSnapshot(snapshot.activePromptId);
  return {
    active: active === undefined ? null : projectPromptSnapshot(active),
    queued: snapshot.queue
      .map((item) => {
        const { attributes: _attributes, ...coreMessage } = item;
        return projectPromptSnapshot({
          id: item.attributes?.promptId ?? '',
          userMessageId: item.attributes?.userMessageId ?? '',
          createdAt: item.attributes?.createdAt ?? '',
          state: 'pending',
          message: { ...coreMessage, origin: item.attributes?.origin as PromptOrigin | undefined },
        });
      }),
  };
}

export function projectPromptSnapshot(prompt: {
  readonly id: string;
  readonly userMessageId: string;
  readonly createdAt: string;
  readonly state: PromptState;
  readonly message: ContextMessage;
}): PromptItem {
  const status = prompt.state === 'running' || prompt.state === 'steered'
    ? 'running'
    : prompt.state === 'blocked' || prompt.state === 'failed' ? prompt.state : 'queued';
  const origin = prompt.message.origin;
  return {
    prompt_id: prompt.id,
    user_message_id: prompt.userMessageId,
    status,
    content: projectUserContent(prompt.message),
    created_at: prompt.createdAt,
    metadata: origin?.kind === 'user' || origin?.kind === 'skill_activation' ? origin.clientMetadata?.[0] : undefined,
  };
}

export interface SubmissionOutcome {
  readonly promptId: string;
  readonly userMessageId: string;
  readonly content: PromptItem['content'];
  readonly createdAt: string;
  readonly metadata?: Record<string, unknown>;
  readonly acceptedAs: 'turn' | 'steer' | 'queue';
  readonly prompt: IAgentLoopService;
  readonly events: IEventBus;
}

export function projectSubmissionAck(outcome: SubmissionOutcome): PromptSubmitResult {
  return {
    prompt_id: outcome.promptId,
    user_message_id: outcome.userMessageId,
    content: outcome.content,
    created_at: outcome.createdAt,
    ...(outcome.metadata !== undefined ? { metadata: outcome.metadata } : {}),
    ...(outcome.acceptedAs === 'queue' ? { status: 'queued' as const } : {}),
    accepted_as: outcome.acceptedAs,
    submitted: true,
  };
}

export function projectAbortedSubmission(
  promptId: string,
  body: PromptSubmission | SteerSubmission,
  legacy: boolean,
): PromptItem | PromptSubmitResult {
  const item = {
    prompt_id: promptId,
    user_message_id: promptId,
    content: projectPromptContentParts(contentToCoreParts(body.content)),
    created_at: new Date().toISOString(),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  };
  if (legacy) return { ...item, status: 'queued' };
  return { ...item, submitted: false, aborted: true };
}

export function projectLegacyPromptItem(outcome: SubmissionOutcome, status: PromptStatus): PromptItem {
  return {
    prompt_id: outcome.promptId,
    user_message_id: outcome.userMessageId,
    status,
    content: outcome.content,
    created_at: outcome.createdAt,
    ...(outcome.metadata !== undefined ? { metadata: outcome.metadata } : {}),
  };
}
