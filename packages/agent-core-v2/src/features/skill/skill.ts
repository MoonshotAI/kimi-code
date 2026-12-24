import type { ContentPart } from '@moonshot-ai/core/llm/message';
import type { PromptFileAttachment } from '#/agent/contextMemory/types';

export interface SkillActivationInput {
  readonly name: string;
  readonly path?: string;
  readonly args?: string;
  readonly promptId?: string;
  readonly clientMetadata?: readonly Readonly<Record<string, unknown>>[];
  readonly content?: readonly ContentPart[];
  readonly attachments?: readonly PromptFileAttachment[];
  /** Wait for the running turn to end instead of going into it. */
  readonly delivery?: 'queue';
}

export interface PromptSkillActivation {
  readonly name: string;
  readonly path?: string;
  readonly args?: string;
}

export interface PromptWithSkillsInput {
  readonly input: readonly ContentPart[];
  readonly promptId?: string;
  readonly clientMetadata?: readonly Readonly<Record<string, unknown>>[];
  readonly skills: readonly PromptSkillActivation[];
  readonly attachments?: readonly PromptFileAttachment[];
  readonly steerIfActive?: boolean;
}

export interface PromptWithSkillsResult {
  readonly prompt_id: string;
  readonly created_at: string;
  readonly state: 'running' | 'queued';
  readonly steered: boolean;
}
