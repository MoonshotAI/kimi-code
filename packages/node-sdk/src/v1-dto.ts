// jscpd:ignore-start
import type {
  PassthroughFields,
  ToolCall,
  ToolDescription,
} from '@moonshot-ai/core/llm/message';
import type { ThinkingEffort } from '@moonshot-ai/core/llm/request';
import type { FinishReason } from '@moonshot-ai/core/llm/response';
import type { TokenUsage } from '@moonshot-ai/core/llm/usage';
import type { ToolExecutionStatus } from '@moonshot-ai/core/tool/types';
import type { ErrorCode, KimiErrorCode as EngineKimiErrorCode } from '@moonshot-ai/agent-core-v2/errors';
import type { CompactionResult } from '@moonshot-ai/agent-core-v2/features/compaction/types';
import type { GoalChange, GoalSnapshot } from '@moonshot-ai/agent-core-v2/features/goal/types';
import type {
  BackgroundTaskStartedEvent,
  BackgroundTaskTerminatedEvent,
  TaskStartedEvent,
  TaskTerminatedEvent,
} from '@moonshot-ai/agent-core-v2/features/task/agent/types';

export type { CompactionResult, GoalChange, GoalSnapshot };
export type {
  BackgroundTaskStartedEvent,
  BackgroundTaskTerminatedEvent,
  TaskStartedEvent,
  TaskTerminatedEvent,
};
export type { ThinkingEffort, ToolCall };

export type Role = 'system' | 'user' | 'assistant' | 'tool';

export type TextPartMeta = {
  source?: string;
  contentType?: string;
  activationId?: string;
  [key: string]: unknown;
};

export interface TextPart {
  type: 'text';
  text: string;
  meta?: TextPartMeta;
  passthrough?: PassthroughFields;
}

export interface ThinkPart {
  type: 'think';
  think: string;
  encrypted?: string;
  redacted?: boolean;
  detailsIndex?: number;
  hidden?: boolean;
  reasoningKey?: string;
  passthrough?: PassthroughFields;
}

export interface ImageURLPart {
  type: 'image_url';
  imageUrl: { url: string; id?: string; name?: string };
}

export interface AudioURLPart {
  type: 'audio_url';
  audioUrl: { url: string; id?: string };
}

export interface VideoURLPart {
  type: 'video_url';
  videoUrl: { url: string; id?: string; name?: string };
}

export type ContentPart = TextPart | ThinkPart | ImageURLPart | AudioURLPart | VideoURLPart;

export interface SdkMessage {
  readonly role: Role;
  readonly name?: string;
  readonly content: ContentPart[];
  readonly toolCalls: ToolCall[];
  readonly toolCallId?: string;
  readonly partial?: boolean;
  readonly tools?: readonly ToolDescription[];
}

export type ToolInputDisplay =
  | {
      kind: 'command';
      command: string;
      cwd?: string | undefined;
      description?: string | undefined;
      language?: 'bash' | undefined;
    }
  | {
      kind: 'file_io';
      operation: 'read' | 'write' | 'edit' | 'glob' | 'grep';
      path: string;
      detail?: string | undefined;
      content?: string | undefined;
      before?: string | undefined;
      after?: string | undefined;
    }
  | {
      kind: 'diff';
      path: string;
      before: string;
      after: string;
      hunks?: number | undefined;
    }
  | {
      kind: 'search';
      query: string;
      scope?: string | undefined;
    }
  | {
      kind: 'url_fetch';
      url: string;
      method?: string | undefined;
    }
  | {
      kind: 'agent_call';
      agent_name: string;
      prompt: string;
      background?: boolean | undefined;
    }
  | {
      kind: 'skill_call';
      skill_name: string;
      args?: string | undefined;
    }
  | {
      kind: 'todo_list';
      items: { title: string; status: string }[];
    }
  | {
      kind: 'task';
      task_id: string;
      status: string;
      description: string;
      task_kind?: string | undefined;
    }
  | {
      kind: 'task_stop';
      task_id: string;
      task_description: string;
    }
  | {
      kind: 'plan_review';
      plan: string;
      path?: string | undefined;
      options?: readonly { label: string; description: string }[] | undefined;
    }
  | {
      kind: 'goal_start';
      objective: string;
      completionCriterion?: string | undefined;
      mode: 'manual' | 'yolo';
    }
  | {
      kind: 'generic';
      summary: string;
      detail?: unknown;
    };

export interface TurnErrorPayload {
  readonly code: ErrorCode;
  readonly message: string;
  readonly name?: string;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly retryable: boolean;
  readonly cause?: TurnErrorPayload;
}

export interface UsageStatus {
  readonly byModel?: Record<string, TokenUsage>;
  readonly total?: TokenUsage;
  readonly currentTurn?: TokenUsage;
}

export type PermissionMode = 'manual' | 'yolo' | 'auto';
export type TurnEndReason = 'completed' | 'cancelled' | 'failed' | 'blocked';
export type TurnInterruptReason = 'user_cancelled' | 'aborted' | 'max_steps' | 'error' | 'filtered' | 'blocked';
export type TurnContinuation = 'turn' | 'background' | 'none';
export type ToolExecutionOrigin = 'loop' | 'shellCommand';

export interface EnginePromptFileAttachment {
  readonly name: string;
  readonly mediaType: string;
  readonly size: number;
  readonly path: string;
}

export interface BundledSkillActivation {
  readonly activationId: string;
  readonly skillName: string;
  readonly skillArgs?: string;
  readonly skillType?: string;
  readonly skillPath?: string;
  readonly skillSource?: SkillSource;
}

export type SkillSource = 'project' | 'user' | 'extra' | 'builtin';
export type BackgroundTaskStatus = 'running' | 'completed' | 'failed' | 'timed_out' | 'killed' | 'lost';

export interface EngineUserPromptOrigin {
  readonly kind: 'user';
  readonly clientMetadata?: readonly Readonly<Record<string, unknown>>[];
  readonly skillActivations?: readonly BundledSkillActivation[];
  readonly attachments?: readonly EnginePromptFileAttachment[];
}

export interface EngineSkillActivationOrigin {
  readonly kind: 'skill_activation';
  readonly clientMetadata?: readonly Readonly<Record<string, unknown>>[];
  readonly activationId: string;
  readonly skillName: string;
  readonly skillArgs?: string | undefined;
  readonly trigger: 'user-slash' | 'model-tool';
  readonly skillType?: string | undefined;
  readonly skillPath?: string | undefined;
  readonly skillSource?: SkillSource | undefined;
  readonly attachments?: readonly EnginePromptFileAttachment[];
}

export interface EnginePluginCommandOrigin {
  readonly kind: 'plugin_command';
  readonly activationId: string;
  readonly pluginId: string;
  readonly commandName: string;
  readonly commandArgs?: string | undefined;
  readonly trigger: 'user-slash';
}

export interface EngineInjectionOrigin {
  readonly kind: 'injection';
  readonly variant: string;
  readonly ownerPromptId?: string;
  readonly disclosure?: unknown;
}

export interface EngineShellCommandOrigin {
  readonly kind: 'shell_command';
  readonly phase: 'input' | 'output';
  readonly isError?: boolean;
}

export interface EngineCompactionSummaryOrigin {
  readonly kind: 'compaction_summary';
}

export interface EngineSystemTriggerOrigin {
  readonly kind: 'system_trigger';
  readonly name: string;
}

export interface EngineTaskOrigin {
  readonly kind: 'task';
  readonly taskId: string;
  readonly status: BackgroundTaskStatus;
  readonly notificationId: string;
}

export interface EngineCronJobOrigin {
  readonly kind: 'cron_job';
  readonly jobId: string;
  readonly cron: string;
  readonly recurring: boolean;
  readonly coalescedCount: number;
  readonly stale: boolean;
}

export interface EngineCronMissedOrigin {
  readonly kind: 'cron_missed';
  readonly count: number;
}

export interface EngineHookResultOrigin {
  readonly kind: 'hook_result';
  readonly event: string;
  readonly blocked?: boolean;
}

export interface EngineRetryOrigin {
  readonly kind: 'retry';
  readonly trigger?: string;
}

export type EnginePromptOrigin =
  | EngineUserPromptOrigin
  | EngineSkillActivationOrigin
  | EnginePluginCommandOrigin
  | EngineInjectionOrigin
  | EngineShellCommandOrigin
  | EngineCompactionSummaryOrigin
  | EngineSystemTriggerOrigin
  | EngineTaskOrigin
  | EngineCronJobOrigin
  | EngineCronMissedOrigin
  | EngineHookResultOrigin
  | EngineRetryOrigin;

type MediaContentSource =
  | { kind: 'url'; url: string; id?: string }
  | { kind: 'base64'; media_type: string; data: string }
  | { kind: 'file'; file_id: string }
  | { kind: 'session_media'; file_id: string }
  | { kind: 'path'; path: string };

export type MessageContent =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; tool_call_id: string; tool_name: string; input: unknown }
  | { type: 'tool_result'; tool_call_id: string; output: unknown; is_error?: boolean }
  | { type: 'image'; source: MediaContentSource; name?: string }
  | { type: 'video'; source: MediaContentSource; name?: string }
  | { type: 'file'; file_id?: string; path?: string; name?: string; media_type?: string; size?: number }
  | { type: 'thinking'; thinking: string; signature?: string };

export interface ErrorEvent {
  readonly type: 'error';
  readonly code: EngineKimiErrorCode;
  readonly message: string;
  readonly name?: string;
  readonly details?: Record<string, unknown>;
  readonly retryable: boolean;
  readonly cause?: TurnErrorPayload;
}

export interface WarningEvent {
  readonly type: 'warning';
  readonly message: string;
  readonly code?: string;
}

export type TowerExitReason = 'user' | 'takeover' | 'foreign-reconcile' | 'mode-mutex' | 'tool-unavailable';
export type AgentPhase =
  | { readonly kind: 'idle' }
  | { readonly kind: 'running'; readonly turnId: number; readonly step: number; readonly stepId: string; readonly since: number }
  | { readonly kind: 'tool_call'; readonly turnId: number; readonly step: number; readonly toolCallId: string; readonly name: string; readonly since: number }
  | { readonly kind: 'retrying'; readonly turnId: number; readonly step: number; readonly stepId: string; readonly failedAttempt: number; readonly nextAttempt: number; readonly maxAttempts: number; readonly delayMs: number; readonly errorName?: string; readonly statusCode?: number; readonly since: number }
  | { readonly kind: 'awaiting_approval'; readonly turnId: number; readonly step?: number; readonly approval?: unknown; readonly since: number }
  | { readonly kind: 'interrupted'; readonly turnId: number; readonly step?: number; readonly reason: 'aborted' | 'max_steps' | 'error'; readonly message?: string; readonly at: number }
  | { readonly kind: 'ended'; readonly turnId: number; readonly reason: TurnEndReason; readonly durationMs?: number; readonly at: number };

export interface AgentStatusUpdatedEvent {
  readonly type: 'agent.status.updated';
  readonly model?: string;
  readonly thinkingEffort?: string;
  readonly contextTokens?: number;
  readonly maxContextTokens?: number;
  readonly contextUsage?: number;
  readonly planMode?: boolean;
  readonly swarmMode?: boolean;
  readonly towerMode?: boolean;
  readonly towerExitReason?: TowerExitReason;
  readonly pluginDevMode?: boolean;
  readonly permission?: PermissionMode;
  readonly usage?: UsageStatus;
  readonly phase?: AgentPhase;
}

export interface SessionMetaUpdatedEvent {
  readonly type: 'session.meta.updated';
  readonly title?: string;
  readonly patch?: Record<string, unknown>;
}

export interface SessionSummaryPayload {
  id: string;
  workspace_id: string;
  title: string;
  created_at: string;
  updated_at: string;
  busy: boolean;
  main_turn_active?: boolean;
  pending_interaction?: 'none' | 'approval' | 'question';
  last_turn_reason?: 'completed' | 'cancelled' | 'failed';
  archived?: boolean;
  archived_at?: string;
  current_prompt_id?: string;
  last_prompt?: string;
  metadata: { cwd: string } & { [key: string]: unknown };
  agent_config: {
    model: string;
    thinking?: string;
    permission_mode?: PermissionMode;
    plan_mode?: boolean;
    swarm_mode?: boolean;
    tower_mode?: boolean;
    tower_base?: string;
    plugin_dev_mode?: boolean;
    goal_objective?: string;
    goal_control?: 'pause' | 'resume' | 'cancel' | 'edit';
  };
  usage: {
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens: number;
    cache_creation_tokens: number;
    total_cost_usd?: number;
    context_tokens: number;
    context_limit?: number;
    turn_count?: number;
  };
  permission_rules: {
    id: string;
    tool_name: string;
    matcher?: { kind: 'command_prefix' | 'path_glob' | 'exact_input' | 'always'; value?: string };
    decision: 'approved';
    created_at: string;
    created_by: 'user' | 'agent';
  }[];
  message_count: number;
  last_seq: number;
}

export interface SessionCreatedEvent {
  readonly type: 'event.session.created';
  readonly session: SessionSummaryPayload;
}

export interface SessionStatusChangedEvent {
  readonly type: 'event.session.status_changed';
  readonly status: 'idle' | 'running' | 'awaiting_approval' | 'awaiting_question' | 'aborted';
  readonly previous_status: 'idle' | 'running' | 'awaiting_approval' | 'awaiting_question' | 'aborted';
  readonly current_prompt_id?: string;
}

export interface SessionWorkChangedEvent {
  readonly type: 'event.session.work_changed';
  readonly busy: boolean;
  readonly main_turn_active?: boolean;
  readonly pending_interaction?: 'none' | 'approval' | 'question';
  readonly last_turn_reason?: 'completed' | 'cancelled' | 'failed';
}

export interface WorkspaceSummaryPayload {
  id: string;
  root: string;
  name: string;
  created_at: string;
  last_opened_at: string;
  session_count: number;
}

export interface ProjectCreatedEvent {
  readonly type: 'event.workspace.created';
  readonly workspace: WorkspaceSummaryPayload;
}

export interface ProjectUpdatedEvent {
  readonly type: 'event.workspace.updated';
  readonly workspace: WorkspaceSummaryPayload;
}

export interface ProjectDeletedEvent {
  readonly type: 'event.workspace.deleted';
  readonly workspace_id: string;
  readonly root: string;
}

export interface ConfigChangedEvent {
  readonly type: 'event.config.changed';
  readonly changedFields: string[];
  readonly config: {
    providers: Record<string, { type: string; base_url?: string; default_model?: string; has_api_key: boolean }>;
    default_provider?: string;
    default_model?: string;
    models?: Record<string, unknown>;
    thinking?: unknown;
    plan_mode?: boolean;
    yolo?: boolean;
    default_permission_mode?: string;
    default_plan_mode?: boolean;
    permission?: unknown;
    hooks?: unknown[];
    services?: unknown;
    merge_all_available_skills?: boolean;
    extra_skill_dirs?: string[];
    loop_control?: unknown;
    background?: unknown;
    experimental?: { cli?: Record<string, boolean>; desktop?: Record<string, boolean> };
    telemetry?: boolean;
    raw?: Record<string, unknown>;
    [key: string]: unknown;
  };
}

export interface ConfigWarningEvent {
  readonly type: 'event.config.warning';
  readonly warnings: readonly { readonly domain?: string; readonly message: string }[];
}

export interface ModelCatalogChangedEvent {
  readonly type: 'event.model_catalog.changed';
  readonly changed: readonly { provider_id: string; provider_name: string; added: number; removed: number }[];
  readonly unchanged: readonly string[];
  readonly failed: readonly { provider: string; reason: string }[];
  readonly retired_default?: { from: string; to: string; from_display_name: string };
}

export interface PluginChangedEvent {
  readonly type: 'event.plugin.changed';
}

export interface CapabilityChangedEvent {
  readonly type: 'event.capability.changed';
  readonly capability_id: string;
  readonly install: {
    readonly running: boolean;
    readonly step?: string;
    readonly percent?: number;
    readonly error?: string;
    readonly note?: string;
    readonly confirmationRequired?: 'stop-processes';
  };
}

export interface GoalUpdatedEvent {
  readonly type: 'goal.updated';
  readonly snapshot: GoalSnapshot | null;
  readonly change?: GoalChange;
}

export interface SkillActivatedEvent {
  readonly type: 'skill.activated';
  readonly activationId: string;
  readonly skillName: string;
  readonly skillArgs?: string;
  readonly trigger: 'user-slash' | 'model-tool';
  readonly skillPath?: string;
  readonly skillSource?: SkillSource;
}

export interface PluginCommandActivatedEvent {
  readonly type: 'plugin_command.activated';
  readonly activationId: string;
  readonly pluginId: string;
  readonly commandName: string;
  readonly commandArgs?: string;
  readonly trigger: 'user-slash';
}

export interface EnvironmentStatusChangedEvent {
  readonly type: 'environment.status.changed';
  readonly environmentId: string;
  readonly status?: 'pending' | 'connecting' | 'ready' | 'disconnected' | 'disposed';
}

export interface TurnStartedEvent {
  readonly type: 'turn.started';
  readonly turnId: number;
  readonly promptId?: string;
  readonly origin: EnginePromptOrigin;
  readonly prompt?: string;
  readonly promptAttachments?: readonly (
    | { readonly kind: 'image' | 'video' | 'audio'; readonly fileId: string; readonly name?: string }
    | { readonly kind: 'file'; readonly name: string; readonly mediaType: string; readonly size: number; readonly path: string }
  )[];
}

export interface TurnEndedEvent {
  readonly type: 'turn.ended';
  readonly time?: number;
  readonly turnId: number;
  readonly reason: TurnEndReason;
  readonly error?: TurnErrorPayload;
  readonly durationMs?: number;
  readonly interruptReason?: TurnInterruptReason;
  readonly requestId?: string;
  readonly continuation?: TurnContinuation;
  readonly promptIds?: readonly string[];
}

export interface TurnStepStartedEvent {
  readonly type: 'turn.step.started';
  readonly turnId: number;
  readonly step: number;
  readonly stepId?: string;
}

export interface TurnStepCompletedEvent {
  readonly type: 'turn.step.completed';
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

export interface TurnStepRetryingEvent {
  readonly type: 'turn.step.retrying';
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

export interface TurnStepInterruptedEvent {
  readonly type: 'turn.step.interrupted';
  readonly turnId: number;
  readonly step: number;
  readonly stepId?: string;
  readonly reason: string;
  readonly message?: string;
}

export interface TurnStepStreamResetEvent {
  readonly type: 'turn.step.stream_reset';
  readonly turnId: number;
  readonly step: number;
  readonly stepId: string;
}

export interface AssistantDeltaEvent {
  readonly type: 'assistant.delta';
  readonly turnId: number;
  readonly delta: string;
  readonly block?: number;
}

export interface ThinkingDeltaEvent {
  readonly type: 'thinking.delta';
  readonly turnId: number;
  readonly delta: string;
  readonly block?: number;
}

export interface HookResultEvent {
  readonly type: 'hook.result';
  readonly turnId?: number;
  readonly hookEvent: string;
  readonly content: string;
  readonly blocked?: boolean;
  readonly failed?: boolean;
}

export interface ToolCallStartedEvent {
  readonly type: 'tool.call.started';
  readonly origin: ToolExecutionOrigin;
  readonly turnId: number;
  readonly toolCallId: string;
  readonly name: string;
  readonly args: unknown;
  readonly description?: string;
  readonly display?: ToolInputDisplay;
}

export interface ToolCallDeltaEvent {
  readonly type: 'tool.call.delta';
  readonly turnId: number;
  readonly toolCallId: string;
  readonly name?: string;
  readonly argumentsPart?: string;
}

export interface ToolUpdatedEvent {
  readonly type: 'tool.updated';
  readonly origin: ToolExecutionOrigin;
  readonly turnId: number;
  readonly toolCallId: string;
  readonly taskId: string;
  readonly status: ToolExecutionStatus;
  readonly detached: boolean;
  readonly fields: Readonly<Record<string, unknown>>;
  readonly output?: { readonly offset: number; readonly text: string };
}

export interface ToolResultEvent {
  readonly type: 'tool.result';
  readonly origin: ToolExecutionOrigin;
  readonly turnId: number;
  readonly toolCallId: string;
  readonly output: unknown;
  readonly isError?: boolean;
  readonly synthetic?: boolean;
}

export interface AutoReviewCompletedEvent {
  readonly type: 'auto_review.decision';
  turnId: number;
  toolCallId: string;
  toolName: string;
  triggerPolicy: string;
  model: string;
  decision: 'allow' | 'deny' | 'escalate' | 'failed';
  risk?: 'low' | 'medium' | 'high';
  failureKind?: 'unavailable' | 'config';
  reason?: string;
  durationMs: number;
}

export interface ShellOutputEvent {
  readonly type: 'shell.output';
  readonly commandId: string;
  readonly update: { readonly kind: 'stdout' | 'stderr'; readonly text: string };
  readonly taskId?: string;
}

export interface ShellStartedEvent {
  readonly type: 'shell.started';
  readonly commandId: string;
  readonly taskId: string;
}

export interface ShellCompletedEvent {
  readonly type: 'shell.completed';
  readonly commandId: string;
  readonly isError: boolean;
  readonly taskId?: string;
}

export type ToolListUpdatedReason = 'mcp.connected' | 'mcp.disconnected' | 'mcp.failed';

export interface ToolListUpdatedEvent {
  readonly type: 'tool.list.updated';
  readonly reason: ToolListUpdatedReason;
  readonly serverName: string;
}

export interface McpServerStatusPayload {
  readonly name: string;
  readonly transport: 'stdio' | 'http' | 'sse';
  readonly status: 'pending' | 'connected' | 'failed' | 'disabled' | 'needs-auth' | 'removed';
  readonly toolCount: number;
  readonly error?: string;
  readonly nextRetryAt?: number;
}

export interface McpServerStatusEvent {
  readonly type: 'mcp.server.status';
  readonly server: McpServerStatusPayload;
}

export interface McpOAuthAuthorizationUrlUpdateData {
  readonly waitId: string;
  readonly serverName: string;
  readonly authorizationUrl: string;
  readonly expiresAt?: number;
}

export interface SubagentSpawnedEvent {
  readonly type: 'subagent.spawned';
  readonly subagentId: string;
  readonly subagentName: string;
  readonly parentToolCallId: string;
  readonly parentToolCallUuid?: string;
  readonly parentAgentId?: string;
  readonly callerAgentId?: string;
  readonly description?: string;
  readonly swarmIndex?: number;
  readonly runInBackground: boolean;
  readonly model?: string;
  readonly thinkingEffort?: string;
  readonly taskId?: string;
}

export interface SubagentStartedEvent {
  readonly type: 'subagent.started';
  readonly subagentId: string;
}

export interface SubagentCompletedEvent {
  readonly type: 'subagent.completed';
  readonly subagentId: string;
  readonly resultSummary: string;
  readonly usage?: TokenUsage;
  readonly contextTokens?: number;
}

export interface SubagentFailedEvent {
  readonly type: 'subagent.failed';
  readonly subagentId: string;
  readonly error: string;
}

export interface SubagentCancelledEvent {
  readonly type: 'subagent.cancelled';
  readonly subagentId: string;
}

export interface SubagentSuspendedEvent {
  readonly type: 'subagent.suspended';
  readonly subagentId: string;
  readonly reason: string;
}

export interface CompactionStartedEvent {
  readonly type: 'compaction.started';
  readonly trigger: 'manual' | 'auto';
  readonly instruction?: string;
}

export interface CompactionBlockedEvent {
  readonly type: 'compaction.blocked';
  readonly turnId?: number;
}

export interface CompactionScheduleChangedEvent {
  readonly type: 'compaction.schedule_changed';
  readonly promptId?: string;
  readonly instruction?: string;
}

export interface CompactionCancelledEvent {
  readonly type: 'compaction.cancelled';
}

export interface CompactionCompletedEvent {
  readonly type: 'compaction.completed';
  readonly result: CompactionResult;
}

export interface CronFiredEvent {
  readonly type: 'cron.fired';
  readonly origin: EngineCronJobOrigin;
  readonly prompt: string;
}

export interface PromptSubmittedEvent {
  readonly type: 'prompt.submitted';
  readonly promptId: string;
  readonly userMessageId: string;
  readonly status: 'running' | 'queued' | 'blocked';
  readonly content: readonly MessageContent[];
  readonly origin: EnginePromptOrigin;
  readonly createdAt: string;
}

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
  readonly clientMetadata?: readonly Readonly<Record<string, unknown>>[];
}

export type AgentEvent =
  | ErrorEvent
  | WarningEvent
  | AgentStatusUpdatedEvent
  | SessionMetaUpdatedEvent
  | SessionCreatedEvent
  | ProjectCreatedEvent
  | ProjectUpdatedEvent
  | ProjectDeletedEvent
  | SessionWorkChangedEvent
  | SessionStatusChangedEvent
  | ConfigChangedEvent
  | ConfigWarningEvent
  | ModelCatalogChangedEvent
  | PluginChangedEvent
  | CapabilityChangedEvent
  | GoalUpdatedEvent
  | SkillActivatedEvent
  | PluginCommandActivatedEvent
  | EnvironmentStatusChangedEvent
  | TurnStartedEvent
  | TurnEndedEvent
  | TurnStepStartedEvent
  | TurnStepCompletedEvent
  | TurnStepRetryingEvent
  | TurnStepInterruptedEvent
  | TurnStepStreamResetEvent
  | AssistantDeltaEvent
  | HookResultEvent
  | ThinkingDeltaEvent
  | ToolCallDeltaEvent
  | ToolCallStartedEvent
  | ToolUpdatedEvent
  | AutoReviewCompletedEvent
  | ShellOutputEvent
  | ShellStartedEvent
  | ShellCompletedEvent
  | ToolResultEvent
  | ToolListUpdatedEvent
  | McpServerStatusEvent
  | SubagentSpawnedEvent
  | SubagentStartedEvent
  | SubagentSuspendedEvent
  | SubagentCompletedEvent
  | SubagentFailedEvent
  | SubagentCancelledEvent
  | CompactionStartedEvent
  | CompactionBlockedEvent
  | CompactionScheduleChangedEvent
  | CompactionCancelledEvent
  | CompactionCompletedEvent
  | TaskStartedEvent
  | TaskTerminatedEvent
  | BackgroundTaskStartedEvent
  | BackgroundTaskTerminatedEvent
  | CronFiredEvent
  | PromptSubmittedEvent
  | PromptCompletedEvent
  | PromptAbortedEvent
  | PromptSteeredEvent
  | PromptQueuedEvent;

export type Event = AgentEvent & { agentId: string; sessionId: string };

export interface ReplayApprovalResponse {
  readonly decision: 'approved' | 'rejected' | 'cancelled';
  readonly scope?: 'session';
  readonly feedback?: string;
  readonly selectedLabel?: string;
}

export interface ReplayApprovalResultRecord {
  readonly turnId: number;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly action: string;
  readonly sessionApprovalRule?: string;
  readonly result: ReplayApprovalResponse;
}

export type NonMessageReplayRecordPayload =
  | { type: 'compaction'; result?: CompactionResult | 'cancelled'; instruction?: string }
  | { type: 'goal_updated'; snapshot: GoalSnapshot; change: GoalChange | { readonly kind: 'created' } }
  | { type: 'plan_updated'; enabled: boolean }
  | { type: 'permission_updated'; mode: PermissionMode }
  | { type: 'approval_result'; record: ReplayApprovalResultRecord }
  | { type: 'turn_ended'; turnId: number; reason: TurnEndReason; error?: TurnErrorPayload };
// jscpd:ignore-end
