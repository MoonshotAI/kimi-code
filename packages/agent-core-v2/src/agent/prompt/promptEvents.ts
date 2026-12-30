import type { PromptOrigin, UserPromptOrigin } from '#/agent/contextMemory/types';
import type { MessageContent } from '#/agent/prompt/messageContent';

export interface PromptCompletedEvent {
  readonly type: 'prompt.completed';
  readonly promptId: string;
  readonly finishedAt: string;
  readonly reason?: 'completed' | 'failed' | 'blocked';
}

export interface PromptAbortedEvent {
  readonly type: 'prompt.aborted';
  readonly promptId: string;
  readonly abortedAt: string;
}

export interface PromptSubmittedEvent {
  readonly type: 'prompt.submitted';
  readonly promptId: string;
  readonly userMessageId: string;
  readonly status: 'running' | 'queued' | 'blocked';
  readonly content: readonly MessageContent[];
  readonly origin: PromptOrigin;
  readonly createdAt: string;
}

export interface PromptSteeredEvent {
  readonly type: 'prompt.steered';
  readonly activePromptId?: string;
  readonly promptIds: readonly string[];
  readonly content: readonly MessageContent[];
  readonly steeredAt: string;
  readonly messageId?: string;
}

export interface PromptQueuedEvent {
  readonly type: 'prompt.queued';
  readonly promptId: string;
  readonly content: readonly MessageContent[];
  readonly queueLength: number;
  readonly clientMetadata?: UserPromptOrigin['clientMetadata'];
}
