import type { ContentPart, Message } from '@moonshot-ai/core/llm/message';
import type { TokenUsage } from '@moonshot-ai/core/llm/usage';
import type { ToolInputDisplay } from '#/tool/toolInputDisplay';

import type { ProjectMessageRecord } from '#/features/project/projectTypes';
import type { AgentTaskStatus } from '#/features/task/agent/task';

export type SkillSource = 'project' | 'user' | 'extra' | 'builtin';

export interface PromptFileAttachment {
  readonly name: string;
  readonly mediaType: string;
  readonly size: number;
  readonly path: string;
}

export interface UserPromptOrigin {
  readonly kind: 'user';
  readonly clientMetadata?: readonly Readonly<Record<string, unknown>>[];
  readonly skillActivations?: readonly BundledSkillActivation[];
  readonly attachments?: readonly PromptFileAttachment[];
  readonly inTurn?: boolean;
}

export const USER_PROMPT_ORIGIN: UserPromptOrigin = { kind: 'user' };

export interface BundledSkillActivation {
  readonly activationId: string;
  readonly skillName: string;
  readonly skillArgs?: string;
  readonly skillType?: string;
  readonly skillPath?: string;
  readonly skillSource?: SkillSource;
}

export interface SkillActivationOrigin {
  readonly kind: 'skill_activation';
  readonly clientMetadata?: readonly Readonly<Record<string, unknown>>[];
  readonly activationId: string;
  readonly skillName: string;
  readonly skillArgs?: string | undefined;
  readonly trigger: 'user-slash' | 'model-tool';
  readonly skillType?: string | undefined;
  readonly skillPath?: string | undefined;
  readonly skillSource?: SkillSource | undefined;
  readonly attachments?: readonly PromptFileAttachment[];
  readonly inTurn?: boolean;
}

export interface PluginCommandOrigin {
  readonly kind: 'plugin_command';
  readonly activationId: string;
  readonly pluginId: string;
  readonly commandName: string;
  readonly commandArgs?: string | undefined;
  readonly trigger: 'user-slash';
  readonly inTurn?: boolean;
}

export interface InjectionOrigin {
  readonly kind: 'injection';
  readonly variant: string;
  readonly ownerPromptId?: string;
  readonly disclosure?: unknown;
}

export interface ShellCommandOrigin {
  readonly kind: 'shell_command';
  readonly phase: 'input' | 'output';
  readonly isError?: boolean;
}

export interface CompactionSummaryOrigin {
  readonly kind: 'compaction_summary';
}

export interface SystemTriggerOrigin {
  readonly kind: 'system_trigger';
  readonly name: string;
}

export interface TaskOrigin {
  readonly kind: 'task';
  readonly taskId: string;
  readonly status: AgentTaskStatus;
  readonly notificationId: string;
}

export interface CronJobOrigin {
  readonly kind: 'cron_job';
  readonly jobId: string;
  readonly cron: string;
  readonly recurring: boolean;
  readonly coalescedCount: number;
  readonly stale: boolean;
}

export interface CronMissedOrigin {
  readonly kind: 'cron_missed';
  readonly count: number;
}

export interface HookResultOrigin {
  readonly kind: 'hook_result';
  readonly event: string;
  readonly blocked?: boolean;
}

export interface RetryOrigin {
  readonly kind: 'retry';
  readonly trigger?: string;
}

export interface ProjectMessageOrigin {
  readonly kind: 'project_message';
  readonly messageId: string;
  readonly fromAgentId: string;
  readonly fromLabel: string;
  readonly summary: string;
  readonly delivery: 'turn' | 'steer';
  readonly forwarded?: boolean;
  readonly note?: string;
  /** For a forwarded message: the end of what the coordinator had said before the user wrote it. The coordinator's words, not the user's. */
  readonly replyTo?: string;
  readonly inTurn?: boolean;
  readonly report?: ProjectMessageRecord['report'];
  readonly recipients?: readonly string[];
}

export type PromptOrigin =
  | UserPromptOrigin
  | SkillActivationOrigin
  | PluginCommandOrigin
  | InjectionOrigin
  | ShellCommandOrigin
  | CompactionSummaryOrigin
  | SystemTriggerOrigin
  | TaskOrigin
  | CronJobOrigin
  | CronMissedOrigin
  | HookResultOrigin
  | RetryOrigin
  | ProjectMessageOrigin;

export interface ContextMessageTiming {
  readonly llmFirstTokenLatencyMs?: number;
  readonly llmStreamDurationMs?: number;
}

export type ContextMessage = Message & {
  readonly id?: string;
  readonly providerMessageId?: string;
  readonly name?: string;
  readonly origin?: PromptOrigin | undefined;
  readonly isError?: boolean;
  readonly partial?: boolean;
  toolCallDisplays?: Record<string, ToolInputDisplay>;
  readonly note?: string;
  readonly usage?: TokenUsage;
  readonly llmTiming?: ContextMessageTiming;
  readonly durationMs?: number;
};

export interface UserMessageRecord {
  content: readonly ContentPart[];
  origin: PromptOrigin;
}

export interface SystemReminderRecord {
  content: string;
  origin: PromptOrigin;
}

export interface AgentContextData {
  history: readonly ContextMessage[];
  tokenCount: number;
}
