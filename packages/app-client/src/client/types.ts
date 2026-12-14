
import type { ComposerDocumentSnapshot } from '@moonshot-ai/app-composer/model';

export type { GitStatusEntry } from '@moonshot-ai/app-core/api';

export type PromptAttachment = {
  clientId?: string;
  fileId: string;
  kind: 'image' | 'video' | 'file';
  sessionId?: string;
  name?: string;
  mediaType?: string;
  size?: number;
  mediaOrdinal?: number;
};

export type PromptSkillActivation = {
  name: string;
  path?: string;
  args?: string;
};

export interface SideChatTurnError {
  code?: string;
  message?: string;
  statusCode?: number;
  requestId?: string;
  endReason?: string;
}

export interface PromptEnvelope {
  text: string;
  snapshot?: ComposerDocumentSnapshot;
  attachments: PromptAttachment[];
  skills: PromptSkillActivation[];
}

export interface PromptEnvelopeContent {
  text: string;
  snapshot?: ComposerDocumentSnapshot;
  attachments?: PromptAttachment[];
  skills?: PromptSkillActivation[];
}

export interface QueuedPrompt extends PromptEnvelope {
  id?: string;
  editText?: string;
  kind?: 'prompt' | 'compact';
  instruction?: string;
  enqueuedAt?: number;
  compactRetries?: number;
}

export type ManagedMembership = 'member' | 'free' | null;
