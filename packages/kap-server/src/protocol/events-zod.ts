import type {
  BundledSkillActivation,
  CompactionSummaryOrigin,
  CronJobOrigin,
  CronMissedOrigin,
  HookResultOrigin,
  InjectionOrigin,
  PluginCommandOrigin,
  RetryOrigin,
  ShellCommandOrigin,
  SkillActivationOrigin,
  SkillSource,
  SystemTriggerOrigin,
  TaskOrigin,
  UserPromptOrigin,
} from '@moonshot-ai/agent-core-v2';
import type { HookResultPayload } from '@moonshot-ai/agent-core-v2';
import type {
  CompactionBlockedPayload,
  CompactionCompletedPayload,
  CompactionStartedPayload,
} from '@moonshot-ai/agent-core-v2';
import type {
  GoalActor,
  GoalBudgetLimits,
  GoalBudgetReport,
  GoalChange,
  GoalChangeKind,
  GoalChangeStats,
  GoalSnapshot,
  GoalStatus,
  GoalToolResult,
} from '@moonshot-ai/agent-core-v2';
import { type WarningEvent } from '@moonshot-ai/agent-core-v2';
import type { PluginCommandActivatedPayload } from '@moonshot-ai/agent-core-v2';
import type {
  ShellCompletedPayload,
  ShellOutputPayload,
  ShellStartedPayload,
} from '@moonshot-ai/agent-core-v2';
import type { UsageStatus } from '@moonshot-ai/agent-core-v2';
import type {
  SubagentCancelledPayload,
  SubagentCompletedPayload,
  SubagentFailedPayload,
  SubagentSpawnedPayload,
  SubagentStartedPayload,
} from '@moonshot-ai/agent-core-v2';
import type { SubagentSuspendedPayload } from '@moonshot-ai/agent-core-v2';
import type { ToolUpdate } from '@moonshot-ai/agent-core-v2';
import { isoDateTimeSchema } from '@moonshot-ai/agent-core-v2/_base/utils/isoDateTime';
import type { McpOAuthAuthorizationUrlUpdateData } from '@moonshot-ai/agent-core-v2/agent/mcp/tools/auth';
import type {
  ToolCallStartedPayload,
  ToolProgressPayload,
  ToolResultEventPayload,
  ToolUpdatedPayload,
} from '@moonshot-ai/agent-core-v2/agent/toolExecutor/toolExecutorEvents';
import type { TurnEndReason } from '@moonshot-ai/agent-core-v2/contract';
import type { CompactionResult } from '@moonshot-ai/agent-core-v2/contract';
import type {
  AssistantDeltaPayload,
  ThinkingDeltaPayload,
  ToolCallDeltaPayload,
  TurnStepCompletedPayload,
  TurnStepInterruptedPayload,
  TurnStepStartedPayload,
} from '@moonshot-ai/agent-core-v2/contract';
import type {
  McpServerStatusEventPayload,
  McpServerStatusPayload,
  ToolListUpdatedPayload,
  ToolListUpdatedReason,
} from '@moonshot-ai/agent-core-v2/contract';
import type { PermissionMode } from '@moonshot-ai/agent-core-v2/contract';
import type { TurnStepRetryingPayload } from '@moonshot-ai/agent-core-v2/contract';
import type { AgentTaskStatus } from '@moonshot-ai/agent-core-v2/contract';
import type { FinishReason } from '@moonshot-ai/agent-core-v2/contract';
import type { TokenUsage } from '@moonshot-ai/agent-core-v2/contract';
import { z } from 'zod';

import { ToolInputDisplaySchema } from './display';
import { messageContentSchema } from './message';
import { configResponseSchema } from './rest-config';
import { uiPreferencesChangedSchema } from './rest-ui-preferences';
import { sessionPendingInteractionSchema, sessionSchema } from './session';
import { workspaceSchema } from './workspace';

export const tokenUsageSchema = z.object({
  inputOther: z.number(),
  output: z.number(),
  inputCacheRead: z.number(),
  inputCacheCreation: z.number(),
}) satisfies z.ZodType<TokenUsage>;

export const finishReasonSchema = z.enum([
  'completed',
  'tool_calls',
  'truncated',
  'filtered',
  'paused',
  'error',
  'other',
]) satisfies z.ZodType<FinishReason>;

export const usageStatusSchema = z.object({
  byModel: z.record(z.string(), tokenUsageSchema).optional(),
  currentTurn: tokenUsageSchema.optional(),
  total: tokenUsageSchema.optional(),
}) satisfies z.ZodType<UsageStatus>;

export const permissionModeSchema = z.enum([
  'manual',
  'yolo',
  'auto',
]) satisfies z.ZodType<PermissionMode>;

export const skillSourceSchema = z.enum([
  'project',
  'user',
  'extra',
  'builtin',
]) satisfies z.ZodType<SkillSource>;

export const bundledSkillActivationSchema = z.object({
  activationId: z.string(),
  skillName: z.string(),
  skillArgs: z.string().optional(),
  skillType: z.string().optional(),
  skillPath: z.string().optional(),
  skillSource: skillSourceSchema.optional(),
}) satisfies z.ZodType<BundledSkillActivation>;

export const userPromptOriginSchema = z.object({
  kind: z.literal('user'),
  skillActivations: z.array(bundledSkillActivationSchema).optional(),
}) satisfies z.ZodType<UserPromptOrigin>;

export const skillActivationOriginSchema = z.object({
  kind: z.literal('skill_activation'),
  activationId: z.string(),
  skillName: z.string(),
  skillArgs: z.string().optional(),
  trigger: z.enum(['user-slash', 'model-tool', 'nested-skill']),
  skillType: z.string().optional(),
  skillPath: z.string().optional(),
  skillSource: skillSourceSchema.optional(),
}) satisfies z.ZodType<SkillActivationOrigin>;

export const pluginCommandOriginSchema = z.object({
  kind: z.literal('plugin_command'),
  activationId: z.string(),
  pluginId: z.string(),
  commandName: z.string(),
  commandArgs: z.string().optional(),
  trigger: z.literal('user-slash'),
}) satisfies z.ZodType<PluginCommandOrigin>;

export const injectionOriginSchema = z.object({
  kind: z.literal('injection'),
  variant: z.string(),
}) satisfies z.ZodType<InjectionOrigin>;

export const shellCommandOriginSchema = z.object({
  kind: z.literal('shell_command'),
  phase: z.enum(['input', 'output']),
  isError: z.boolean().optional(),
}) satisfies z.ZodType<ShellCommandOrigin>;

export const compactionSummaryOriginSchema = z.object({
  kind: z.literal('compaction_summary'),
}) satisfies z.ZodType<CompactionSummaryOrigin>;

export const systemTriggerOriginSchema = z.object({
  kind: z.literal('system_trigger'),
  name: z.string(),
  backgroundHelper: z.string().optional(),
}) satisfies z.ZodType<SystemTriggerOrigin>;

export const taskLifecycleStatusSchema = z.enum([
  'running',
  'completed',
  'failed',
  'timed_out',
  'killed',
  'lost',
]) satisfies z.ZodType<AgentTaskStatus>;

export const taskOriginSchema = z.object({
  kind: z.literal('task'),
  taskId: z.string(),
  status: taskLifecycleStatusSchema,
  notificationId: z.string(),
}) satisfies z.ZodType<TaskOrigin>;

export const backgroundTaskOriginSchema = z.object({
  kind: z.literal('background_task'),
  taskId: z.string(),
  status: taskLifecycleStatusSchema,
  notificationId: z.string(),
});

export const cronJobOriginSchema = z.object({
  kind: z.literal('cron_job'),
  jobId: z.string(),
  cron: z.string(),
  recurring: z.boolean(),
  coalescedCount: z.number(),
  stale: z.boolean(),
}) satisfies z.ZodType<CronJobOrigin>;

export const cronMissedOriginSchema = z.object({
  kind: z.literal('cron_missed'),
  count: z.number(),
}) satisfies z.ZodType<CronMissedOrigin>;

export const hookResultOriginSchema = z.object({
  kind: z.literal('hook_result'),
  event: z.string(),
  blocked: z.boolean().optional(),
}) satisfies z.ZodType<HookResultOrigin>;

export const retryOriginSchema = z.object({
  kind: z.literal('retry'),
  trigger: z.string().optional(),
}) satisfies z.ZodType<RetryOrigin>;

export const promptOriginSchema = z.discriminatedUnion('kind', [
  userPromptOriginSchema,
  skillActivationOriginSchema,
  pluginCommandOriginSchema,
  injectionOriginSchema,
  shellCommandOriginSchema,
  compactionSummaryOriginSchema,
  systemTriggerOriginSchema,
  taskOriginSchema,
  backgroundTaskOriginSchema,
  cronJobOriginSchema,
  cronMissedOriginSchema,
  hookResultOriginSchema,
  retryOriginSchema,
]);

export const goalStatusSchema = z.enum([
  'active',
  'paused',
  'blocked',
  'complete',
  'budget_limited',
  'usage_limited',
]) satisfies z.ZodType<GoalStatus>;

export const goalActorSchema = z.enum([
  'user',
  'model',
  'runtime',
  'system',
]) satisfies z.ZodType<GoalActor>;

export const goalBudgetLimitsSchema = z.object({
  tokenBudget: z.number().optional(),
  turnBudget: z.number().optional(),
  wallClockBudgetMs: z.number().optional(),
}) satisfies z.ZodType<GoalBudgetLimits>;

export const goalBudgetReportSchema = z.object({
  tokenBudget: z.number().nullable(),
  turnBudget: z.number().nullable(),
  wallClockBudgetMs: z.number().nullable(),
  remainingTokens: z.number().nullable(),
  remainingTurns: z.number().nullable(),
  remainingWallClockMs: z.number().nullable(),
  tokenBudgetReached: z.boolean(),
  turnBudgetReached: z.boolean(),
  wallClockBudgetReached: z.boolean(),
  overBudget: z.boolean(),
  inputTokensUsed: z.number(),
  outputTokensUsed: z.number(),
}) satisfies z.ZodType<GoalBudgetReport>;

export const goalSnapshotSchema = z.object({
  goalId: z.string(),
  objective: z.string(),
  completionCriterion: z.string().optional(),
  status: goalStatusSchema,
  turnsUsed: z.number(),
  tokensUsed: z.number(),
  inputTokensUsed: z.number(),
  outputTokensUsed: z.number(),
  wallClockMs: z.number(),
  budget: goalBudgetReportSchema,
  terminalReason: z.string().optional(),
  blockedStreak: z.number().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
}) satisfies z.ZodType<GoalSnapshot>;

export const goalToolResultSchema = z.object({
  goal: goalSnapshotSchema.nullable(),
}) satisfies z.ZodType<GoalToolResult>;

export const goalChangeStatsSchema = z.object({
  turnsUsed: z.number(),
  tokensUsed: z.number(),
  wallClockMs: z.number(),
}) satisfies z.ZodType<GoalChangeStats>;

export const goalChangeKindSchema = z.enum([
  'lifecycle',
  'completion',
]) satisfies z.ZodType<GoalChangeKind>;

export const goalChangeSchema = z.object({
  kind: goalChangeKindSchema,
  status: goalStatusSchema.optional(),
  reason: z.string().optional(),
  stats: goalChangeStatsSchema.optional(),
  actor: goalActorSchema.optional(),
}) satisfies z.ZodType<GoalChange>;

export const kimiErrorCodeSchema = z.enum([
  'config.invalid',
  'session.not_found',
  'session.already_exists',
  'session.id_invalid',
  'session.id_required',
  'session.id_empty',
  'session.title_empty',
  'session.state_not_found',
  'session.state_invalid',
  'session.fork_active_turn',
  'session.occupied',
  'session.stale',
  'session.undo_unavailable',
  'session.export_not_found',
  'session.export_missing_version',
  'session.export_output_conflict',
  'session.export_too_large',
  'session.closed',
  'session.permission_mode_invalid',
  'session.thinking_empty',
  'session.model_empty',
  'session.plan_mode_invalid',
  'session.approval_handler_error',
  'session.question_handler_error',
  'session.init_failed',
  'agent.not_found',
  'agent.already_exists',
  'agent.already_running',
  'agent.not_a_subagent',
  'agent.not_owned',
  'agent.type_not_allowed',
  'agent.max_tokens_exceeded',
  'turn.agent_busy',
  'goal.already_exists',
  'goal.not_found',
  'goal.objective_empty',
  'goal.objective_too_long',
  'goal.status_invalid',
  'goal.metadata_reserved',
  'goal.not_resumable',
  'goal.unsupported_agent',
  'model.not_configured',
  'model.config_invalid',
  'profile.thinking_alias_conflict',
  'model.not_found',
  'auth.login_required',
  'auth.provisioning_required',
  'auth.token_missing',
  'auth.token_unauthorized',
  'auth.model_not_resolved',
  'context.overflow',
  'loop.max_steps_exceeded',
  'provider.api_error',
  'provider.filtered',
  'provider.rate_limit',
  'provider.auth_error',
  'provider.connection_error',
  'provider.overloaded',
  'provider.not_found',
  'skill.not_found',
  'skill.type_unsupported',
  'skill.name_empty',
  'skill.parse_failed',
  'skill.nested_too_deep',
  'records.write_failed',
  'compaction.failed',
  'compaction.unable',
  'task.task_id_empty',
  'task.limit_exceeded',
  'usage.turn_id_conflict',
  'mcp.server_not_found',
  'mcp.server_disabled',
  'mcp.startup_failed',
  'mcp.tool_name_collision',
  'mcp.oauth_failed',
  'message.not_found',
  'plugin.not_found',
  'plugin.load_failed',
  'request.invalid',
  'request.work_dir_required',
  'request.prompt_input_empty',
  'prompt.id_conflict',
  'prompt.not_found',
  'session.busy',
  'shell.git_bash_not_found',
  'workspace.not_found',
  'file.not_found',
  'file.too_large',
  'fs.path_not_found',
  'fs.permission_denied',
  'fs.path_escapes',
  'fs.is_directory',
  'fs.is_binary',
  'fs.too_large',
  'fs.already_exists',
  'fs.too_many_results',
  'fs.grep_timeout',
  'fs.git_unavailable',
  'wire.migration_missing',
  'storage.permission_denied',
  'storage.disk_full',
  'cron.expression_invalid',
  'web.invalid_url',
  'web.private_address',
  'web.fetch_failed',
  'validation.failed',
  'not_implemented',
  'internal',
  'agent.no_final_message',
  'agent.subagent_depth_exceeded',
  'attachment.image_too_large',
  'attachment.image_too_many_pixels',
  'attachment.image_type_mismatch',
  'attachment.invalid_image',
  'attachment.invalid_ref',
  'capability.install_in_progress',
  'capability.not_found',
  'capability.unsupported',
  'config.persist_blocked',
  'debug.scope_not_found',
  'debug.token_not_found',
  'event.duplicate_event',
  'event.schema_missing',
  'lsp.conflict',
  'lsp.malformed_response',
  'lsp.server_failed',
  'lsp.unavailable',
  'lsp.unsupported_operation',
  'lsp.workspace_required',
  'modelsDev.catalog_entry_not_found',
  'modelsDev.catalog_unavailable',
  'modelsDev.import_invalid',
  'modelsDev.registry_import_invalid',
  'os.fs.already_exists',
  'os.fs.is_directory',
  'os.fs.not_directory',
  'os.fs.not_empty',
  'os.fs.not_found',
  'os.fs.permission_denied',
  'os.fs.unavailable',
  'os.fs.unknown',
  'os.process.kill_failed',
  'os.process.spawn_failed',
  'profile.already_bound',
  'profile.not_bound',
  'profile.unknown',
  'prompt_optimizer.busy',
  'prompt_optimizer.disabled',
  'prompt_optimizer.empty_draft',
  'prompt_optimizer.input_too_long',
  'prompt_optimizer.no_output',
  'prompt_optimizer.output_too_long',
  'prompt_optimizer.timeout',
  'provider.oauth_managed',
  'session.tower_mode_invalid',
  'session_query.index_unavailable',
  'session_query.invalid_filter',
  'session_query.session_not_found',
  'spec.incomplete',
  'spec.mode_invalid',
  'spec.write_denied',
  'state.cycle',
  'state.duplicate_fold',
  'state.durability_mismatch',
  'storage.corrupted',
  'storage.decode_failed',
  'storage.io_failed',
  'storage.locked',
  'storage.not_found',
  'wire.cycle',
  'wire.duplicate_op',
  'wire.unknown_record',
]);

export const kimiErrorPayloadSchema: z.ZodType<unknown> = z.lazy(
  () => kimiErrorPayloadObjectSchema,
);

const kimiErrorPayloadObjectSchema = z.object({
  code: kimiErrorCodeSchema,
  message: z.string(),
  name: z.string().optional(),
  details: z.record(z.string(), z.unknown()).optional(),
  retryable: z.boolean(),
  cause: kimiErrorPayloadSchema.optional(),
});

export const taskInfoBaseSchema = z.object({
  taskId: z.string(),
  description: z.string(),
  status: taskLifecycleStatusSchema,
  detached: z.boolean().optional(),
  startedAt: z.number(),
  endedAt: z.number().nullable(),
  stopReason: z.string().optional(),
  terminalNotificationSuppressed: z.boolean().optional(),
  timeoutMs: z.number().optional(),
  outputPath: z.string().optional(),
});

export const processTaskInfoSchema = taskInfoBaseSchema.extend({
  kind: z.literal('process'),
  command: z.string(),
  pid: z.number(),
  exitCode: z.number().nullable(),
});

export const agentTaskInfoSchema = taskInfoBaseSchema.extend({
  kind: z.literal('agent'),
  agentId: z.string().optional(),
  subagentType: z.string().optional(),
  model: z.string().optional(),
  thinkingEffort: z.string().optional(),
});

export const questionTaskInfoSchema = taskInfoBaseSchema.extend({
  kind: z.literal('question'),
  questionCount: z.number(),
  toolCallId: z.string().optional(),
});

export const taskInfoSchema = z.discriminatedUnion('kind', [
  processTaskInfoSchema,
  agentTaskInfoSchema,
  questionTaskInfoSchema,
]);

export const compactionResultSchema = z.object({
  summary: z.string(),
  compactedCount: z.number(),
  tokensBefore: z.number(),
  tokensAfter: z.number(),
  keptUserMessageCount: z.number().optional(),
  keptHeadUserMessageCount: z.number().optional(),
  droppedCount: z.number().optional(),
}) satisfies z.ZodType<CompactionResult>;

export const toolUpdateSchema = z.object({
  kind: z.enum(['stdout', 'stderr', 'progress', 'status', 'custom']),
  text: z.string().optional(),
  percent: z.number().optional(),
  customKind: z.string().optional(),
  customData: z.unknown().optional(),
  replace: z.boolean().optional(),
}) satisfies z.ZodType<ToolUpdate>;

export const mcpOAuthAuthorizationUrlUpdateDataSchema = z.object({
  waitId: z.string(),
  serverName: z.string(),
  authorizationUrl: z.string(),
  expiresAt: z.number().optional(),
}) satisfies z.ZodType<McpOAuthAuthorizationUrlUpdateData>;

export const turnEndReasonSchema = z.enum([
  'completed',
  'cancelled',
  'failed',
  'blocked',
]) satisfies z.ZodType<TurnEndReason>;

export const agentStatusUpdatedEventSchema = z.object({
  type: z.literal('agent.status.updated'),
  agentId: z.string(),
  model: z.string().optional(),
  thinkingEffort: z.string().optional(),
  contextTokens: z.number().optional(),
  maxContextTokens: z.number().optional(),
  contextUsage: z.number().optional(),
  planMode: z.boolean().optional(),
  specMode: z.boolean().optional(),
  specGoal: z
    .object({
      phase: z.enum(['implementing', 'verifying', 'blocked', 'complete']),
      round: z.number(),
    })
    .optional(),
  swarmMode: z.boolean().optional(),
  helloWorldMode: z.boolean().optional(),
  helloWorldStage: z.string().optional(),
  towerMode: z.boolean().optional(),
  permission: permissionModeSchema.optional(),
  usage: usageStatusSchema.optional(),
});

export const sessionMetaUpdatedEventSchema = z.object({
  type: z.literal('session.meta.updated'),
  title: z.string().optional(),
  patch: z.record(z.string(), z.unknown()).optional(),
});

export const agentCreatedEventSchema = z.object({
  type: z.literal('agent.created'),
});

export const agentDisposedEventSchema = z.object({
  type: z.literal('agent.disposed'),
});

export const sessionCreatedEventSchema = z.object({
  type: z.literal('event.session.created'),
  session: sessionSchema,
});

export const sessionArchivedEventSchema = z.object({
  type: z.literal('event.session.archived'),
  workspace_id: z.string().min(1),
});

export const sessionRestoredEventSchema = z.object({
  type: z.literal('event.session.restored'),
  workspace_id: z.string().min(1),
});

export const sessionDeletedEventSchema = z.object({
  type: z.literal('event.session.deleted'),
  workspace_id: z.string().min(1),
});

export const workspaceCreatedEventSchema = z.object({
  type: z.literal('event.workspace.created'),
  workspace: workspaceSchema,
});

export const workspaceUpdatedEventSchema = z.object({
  type: z.literal('event.workspace.updated'),
  workspace: workspaceSchema,
});

export const workspaceDeletedEventSchema = z.object({
  type: z.literal('event.workspace.deleted'),
  workspace_id: z.string().min(1),
  root: z.string().min(1),
});

const legacySessionStatusSchema = z.enum([
  'idle',
  'running',
  'awaiting_approval',
  'awaiting_question',
  'aborted',
]);

export const sessionStatusChangedEventSchema = z.object({
  type: z.literal('event.session.status_changed'),
  status: legacySessionStatusSchema,
  previous_status: legacySessionStatusSchema,
  current_prompt_id: z.string().min(1).optional(),
});

export const sessionWorkChangedEventSchema = z.object({
  type: z.literal('event.session.work_changed'),
  busy: z.boolean(),
  main_turn_active: z.boolean().optional(),
  pending_interaction: sessionPendingInteractionSchema.optional(),
  last_turn_reason: z.enum(['completed', 'cancelled', 'failed']).optional(),
  external_owner: z
    .object({
      client_identity: z.string(),
      client_display_name: z.string().optional(),
      pid: z.number(),
    })
    .nullable()
    .optional(),
});

export const environmentStatusSchema = z.enum([
  'pending',
  'connecting',
  'ready',
  'disconnected',
  'disposed',
]);

export const configChangedEventSchema = z.object({
  type: z.literal('event.config.changed'),
  changedFields: z.array(z.string().min(1)),
  changed_fields: z.array(z.string().min(1)).optional(),
  config: configResponseSchema,
});

export const configWarningEventSchema = z.object({
  type: z.literal('event.config.warning'),
  warnings: z.array(
    z.object({
      domain: z.string().optional(),
      message: z.string(),
    }),
  ),
});

export const modelCatalogChangedEventSchema = z.object({
  type: z.literal('event.model_catalog.changed'),
  changed: z.array(
    z.object({
      provider_id: z.string().min(1),
      provider_name: z.string().min(1),
      added: z.number().int().min(0),
      removed: z.number().int().min(0),
    }),
  ),
  unchanged: z.array(z.string().min(1)),
  failed: z.array(
    z.object({
      provider: z.string().min(1),
      reason: z.string().min(1),
    }),
  ),
  retired_default: z
    .object({
      from: z.string().min(1),
      to: z.string().min(1),
      from_display_name: z.string().min(1),
    })
    .optional(),
});

export const pluginChangedEventSchema = z.object({
  type: z.literal('event.plugin.changed'),
});

export const capabilityChangedEventSchema = z.object({
  type: z.literal('event.capability.changed'),
  capability_id: z.string(),
  install: z.object({
    running: z.boolean(),
    step: z.string().optional(),
    percent: z.number().optional(),
    error: z.string().optional(),
    note: z.string().optional(),
    confirmationRequired: z.literal('stop-processes').optional(),
  }),
});

export const goalUpdatedEventSchema = z.object({
  type: z.literal('goal.updated'),
  agentId: z.string(),
  snapshot: goalSnapshotSchema.nullable(),
  change: goalChangeSchema.optional(),
});

export const skillActivatedEventSchema = z.object({
  type: z.literal('skill.activated'),
  agentId: z.string(),
  activationId: z.string(),
  skillName: z.string(),
  skillArgs: z.string().optional(),
  trigger: z.enum(['user-slash', 'model-tool', 'nested-skill']),
  skillPath: z.string().optional(),
  skillSource: skillSourceSchema.optional(),
});

export const pluginCommandActivatedEventSchema = z.object({
  type: z.literal('plugin_command.activated'),
  agentId: z.string(),
  activationId: z.string(),
  pluginId: z.string(),
  commandName: z.string(),
  commandArgs: z.string().optional(),
  trigger: z.literal('user-slash'),
}) satisfies z.ZodType<PluginCommandActivatedPayload>;

export const errorEventSchema = kimiErrorPayloadObjectSchema.extend({
  type: z.literal('error'),
  agentId: z.string(),
});

export const warningEventSchema = z.object({
  type: z.literal('warning'),
  agentId: z.string(),
  message: z.string(),
  code: z.string().optional(),
}) satisfies z.ZodType<WarningEvent>;

export const turnStartedEventSchema = z.object({
  type: z.literal('turn.started'),
  agentId: z.string(),
  turnId: z.number(),
  origin: promptOriginSchema,
  prompt: z.string().optional(),
  promptId: z.string().optional(),
  promptAttachments: z
    .array(
      z.union([
        z.object({ kind: z.enum(['image', 'video', 'audio']), fileId: z.string() }),
        z.object({
          kind: z.literal('file'),
          name: z.string(),
          mediaType: z.string(),
          size: z.number(),
          path: z.string(),
        }),
      ]),
    )
    .optional(),
});

export const turnEndedEventSchema = z.object({
  type: z.literal('turn.ended'),
  agentId: z.string(),
  time: z.number().optional(),
  turnId: z.number(),
  reason: turnEndReasonSchema,
  error: kimiErrorPayloadSchema.optional(),
  durationMs: z.number().optional(),
  interruptReason: z
    .enum(['user_cancelled', 'aborted', 'max_steps', 'error', 'filtered', 'blocked'])
    .optional(),
  traceId: z.string().optional(),
});

export const turnStepStartedEventSchema = z.object({
  type: z.literal('turn.step.started'),
  agentId: z.string(),
  turnId: z.number(),
  step: z.number(),
  stepId: z.string().optional(),
}) satisfies z.ZodType<TurnStepStartedPayload>;

export const requestProjectionSchema = z.enum([
  'strict',
  'media-degraded',
  'media-stripped',
  'strict-media-degraded',
  'strict-media-stripped',
]);

export const cacheObservationSchema = z.object({
  modelAlias: z.string(),
  protocol: z.string().optional(),
  providerType: z.string().optional(),
  messageCount: z.number(),
  historyHash: z.string(),
  projection: requestProjectionSchema.optional(),
  thinkingEffort: z.string().optional(),
  inputTokens: z.number().optional(),
  cacheRead: z.number(),
  cacheCreation: z.number(),
  outputTokens: z.number(),
});

export const cacheBreakSnapshotSchema = z.object({
  model: z.string(),
  effort: z.string(),
  projection: requestProjectionSchema.optional(),
  messageCount: z.number().optional(),
  usage: tokenUsageSchema,
  at: z.number(),
});

export const cacheBreakObservationSchema = z.object({
  cause: z.enum([
    'model_switch',
    'effort_switch',
    'projection_change',
    'prefix_reset',
    'unexplained',
  ]),
  previous: cacheBreakSnapshotSchema,
  current: cacheBreakSnapshotSchema,
  cacheReadDropRatio: z.number(),
  intervalMs: z.number(),
});

export const turnStepCompletedEventSchema = z.object({
  type: z.literal('turn.step.completed'),
  agentId: z.string(),
  turnId: z.number(),
  step: z.number(),
  stepId: z.string().optional(),
  usage: tokenUsageSchema.optional(),
  cache: cacheObservationSchema.optional(),
  cacheBreak: cacheBreakObservationSchema.optional(),
  finishReason: z.string().optional(),
  llmFirstTokenLatencyMs: z.number().optional(),
  llmStreamDurationMs: z.number().optional(),
  llmRequestBuildMs: z.number().optional(),
  llmServerFirstTokenMs: z.number().optional(),
  llmServerDecodeMs: z.number().optional(),
  llmClientConsumeMs: z.number().optional(),
  llmClientBlockedMs: z.number().optional(),
  llmFirstTokenOffsetMs: z.number().optional(),
  llmLastTokenOffsetMs: z.number().optional(),
  llmWindowOnFrameClock: z.boolean().optional(),
  providerFinishReason: finishReasonSchema.optional(),
  rawFinishReason: z.string().optional(),
}) satisfies z.ZodType<TurnStepCompletedPayload>;

export const turnStepRetryingEventSchema = z.object({
  type: z.literal('turn.step.retrying'),
  agentId: z.string(),
  turnId: z.number(),
  step: z.number(),
  stepId: z.string().optional(),
  failedAttempt: z.number(),
  nextAttempt: z.number(),
  maxAttempts: z.number(),
  delayMs: z.number(),
  errorName: z.string(),
  errorMessage: z.string(),
  statusCode: z.number().optional(),
}) satisfies z.ZodType<TurnStepRetryingPayload>;

export const turnStepInterruptedEventSchema = z.object({
  type: z.literal('turn.step.interrupted'),
  agentId: z.string(),
  turnId: z.number(),
  step: z.number(),
  stepId: z.string().optional(),
  reason: z.string(),
  message: z.string().optional(),
}) satisfies z.ZodType<TurnStepInterruptedPayload>;

export const assistantDeltaEventSchema = z.object({
  type: z.literal('assistant.delta'),
  agentId: z.string(),
  turnId: z.number(),
  delta: z.string(),
}) satisfies z.ZodType<AssistantDeltaPayload>;

export const hookResultEventSchema = z.object({
  type: z.literal('hook.result'),
  agentId: z.string(),
  turnId: z.number().optional(),
  hookEvent: z.string(),
  content: z.string(),
  blocked: z.boolean().optional(),
}) satisfies z.ZodType<HookResultPayload>;

export const thinkingDeltaEventSchema = z.object({
  type: z.literal('thinking.delta'),
  agentId: z.string(),
  turnId: z.number(),
  delta: z.string(),
}) satisfies z.ZodType<ThinkingDeltaPayload>;

export const toolCallDeltaEventSchema = z.object({
  type: z.literal('tool.call.delta'),
  agentId: z.string(),
  turnId: z.number(),
  toolCallId: z.string(),
  name: z.string().optional(),
  argumentsPart: z.string().optional(),
}) satisfies z.ZodType<ToolCallDeltaPayload>;

export const toolCallStartedEventSchema = z.object({
  type: z.literal('tool.call.started'),
  agentId: z.string(),
  turnId: z.number(),
  toolCallId: z.string(),
  name: z.string(),
  args: z.unknown(),
  description: z.string().optional(),
  display: ToolInputDisplaySchema.optional(),
}) satisfies z.ZodType<ToolCallStartedPayload>;

export const toolProgressEventSchema = z.object({
  type: z.literal('tool.progress'),
  agentId: z.string(),
  turnId: z.number(),
  toolCallId: z.string(),
  update: toolUpdateSchema,
}) satisfies z.ZodType<ToolProgressPayload>;

export const toolUpdatedEventSchema = z.object({
  type: z.literal('tool.updated'),
  agentId: z.string(),
  turnId: z.number(),
  toolCallId: z.string(),
  taskId: z.string(),
  status: z.enum(['running', 'stopping', 'success', 'failed', 'aborted']),
  detached: z.boolean(),
  fields: z.record(z.string(), z.unknown()),
  output: z
    .object({
      offset: z.number(),
      text: z.string(),
    })
    .optional(),
}) satisfies z.ZodType<ToolUpdatedPayload>;

export const shellOutputEventSchema = z.object({
  type: z.literal('shell.output'),
  agentId: z.string(),
  commandId: z.string(),
  update: toolUpdateSchema,
  taskId: z.string().optional(),
}) satisfies z.ZodType<ShellOutputPayload>;

export const shellStartedEventSchema = z.object({
  type: z.literal('shell.started'),
  agentId: z.string(),
  commandId: z.string(),
  taskId: z.string(),
}) satisfies z.ZodType<ShellStartedPayload>;

export const shellCompletedEventSchema = z.object({
  type: z.literal('shell.completed'),
  agentId: z.string(),
  commandId: z.string(),
  isError: z.boolean(),
  taskId: z.string().optional(),
}) satisfies z.ZodType<ShellCompletedPayload>;

export const toolResultEventSchema = z.object({
  type: z.literal('tool.result'),
  agentId: z.string(),
  turnId: z.number(),
  toolCallId: z.string(),
  output: z.unknown(),
  isError: z.boolean().optional(),
  synthetic: z.boolean().optional(),
}) satisfies z.ZodType<ToolResultEventPayload>;

export const subagentSpawnedEventSchema = z.object({
  type: z.literal('subagent.spawned'),
  subagentId: z.string(),
  subagentName: z.string(),
  parentToolCallId: z.string(),
  parentToolCallUuid: z.string().optional(),
  parentAgentId: z.string().optional(),
  callerAgentId: z.string().optional(),
  description: z.string().optional(),
  swarmIndex: z.number().optional(),
  runInBackground: z.boolean(),
  model: z.string().optional(),
  thinkingEffort: z.string().optional(),
  taskId: z.string().optional(),
}) satisfies z.ZodType<SubagentSpawnedPayload>;

export const subagentStartedEventSchema = z.object({
  type: z.literal('subagent.started'),
  subagentId: z.string(),
}) satisfies z.ZodType<SubagentStartedPayload>;

export const subagentSuspendedEventSchema = z.object({
  type: z.literal('subagent.suspended'),
  subagentId: z.string(),
  reason: z.string(),
}) satisfies z.ZodType<SubagentSuspendedPayload>;

export const subagentCompletedEventSchema = z.object({
  type: z.literal('subagent.completed'),
  subagentId: z.string(),
  resultSummary: z.string(),
  usage: tokenUsageSchema.optional(),
  contextTokens: z.number().optional(),
}) satisfies z.ZodType<SubagentCompletedPayload>;

export const subagentFailedEventSchema = z.object({
  type: z.literal('subagent.failed'),
  subagentId: z.string(),
  error: z.string(),
}) satisfies z.ZodType<SubagentFailedPayload>;

export const subagentCancelledEventSchema = z.object({
  type: z.literal('subagent.cancelled'),
  subagentId: z.string(),
}) satisfies z.ZodType<SubagentCancelledPayload>;

export const compactionStartedEventSchema = z.object({
  type: z.literal('compaction.started'),
  agentId: z.string(),
  trigger: z.enum(['manual', 'auto']),
  instruction: z.string().optional(),
}) satisfies z.ZodType<CompactionStartedPayload>;

export const compactionBlockedEventSchema = z.object({
  type: z.literal('compaction.blocked'),
  agentId: z.string(),
  turnId: z.number().optional(),
}) satisfies z.ZodType<CompactionBlockedPayload>;

export const compactionCancelledEventSchema = z.object({
  type: z.literal('compaction.cancelled'),
  agentId: z.string(),
});

export const compactionCompletedEventSchema = z.object({
  type: z.literal('compaction.completed'),
  agentId: z.string(),
  result: compactionResultSchema,
}) satisfies z.ZodType<CompactionCompletedPayload>;

export const taskStartedEventSchema = z.object({
  type: z.literal('task.started'),
  agentId: z.string(),
  info: taskInfoSchema,
});

export const taskTerminatedEventSchema = z.object({
  type: z.literal('task.terminated'),
  agentId: z.string(),
  info: taskInfoSchema,
});

export const backgroundTaskStartedEventSchema = z.object({
  type: z.literal('background.task.started'),
  info: taskInfoSchema,
});

export const backgroundTaskTerminatedEventSchema = z.object({
  type: z.literal('background.task.terminated'),
  info: taskInfoSchema,
});

export const backgroundTaskOutputEventSchema = z.object({
  type: z.literal('background.task.output'),
  agentId: z.string(),
  taskId: z.string(),
  chunk: z.string(),
  outputSizeBytes: z.number(),
});

export const cronFiredEventSchema = z.object({
  type: z.literal('cron.fired'),
  origin: cronJobOriginSchema,
  prompt: z.string(),
});

export const promptSubmittedEventSchema = z.object({
  type: z.literal('prompt.submitted'),
  promptId: z.string(),
  userMessageId: z.string(),
  status: z.enum(['running', 'queued', 'blocked']),
  content: z.array(messageContentSchema),
  createdAt: isoDateTimeSchema,
});

export const promptCompletedEventSchema = z.object({
  type: z.literal('prompt.completed'),
  agentId: z.string(),
  promptId: z.string(),
  finishedAt: isoDateTimeSchema,
  reason: z.enum(['completed', 'failed', 'blocked']).optional(),
});

export const promptAbortedEventSchema = z.object({
  type: z.literal('prompt.aborted'),
  agentId: z.string(),
  promptId: z.string(),
  abortedAt: isoDateTimeSchema,
});

export const promptSteeredEventSchema = z.object({
  type: z.literal('prompt.steered'),
  agentId: z.string(),
  activePromptId: z.string(),
  promptIds: z.array(z.string()),
  content: z.array(messageContentSchema),
  steeredAt: isoDateTimeSchema,
});

export const toolListUpdatedReasonSchema = z.enum([
  'mcp.connected',
  'mcp.disconnected',
  'mcp.failed',
]) satisfies z.ZodType<ToolListUpdatedReason>;

export const toolListUpdatedEventSchema = z.object({
  type: z.literal('tool.list.updated'),
  agentId: z.string(),
  reason: toolListUpdatedReasonSchema,
  serverName: z.string(),
}) satisfies z.ZodType<ToolListUpdatedPayload>;

export const mcpServerStatusPayloadSchema = z.object({
  name: z.string(),
  transport: z.enum(['stdio', 'http']),
  status: z.enum(['pending', 'connected', 'failed', 'disabled', 'needs-auth', 'removed']),
  toolCount: z.number(),
  error: z.string().optional(),
  nextRetryAt: z.number().optional(),
}) satisfies z.ZodType<McpServerStatusPayload>;

export const mcpServerStatusEventSchema = z.object({
  type: z.literal('mcp.server.status'),
  agentId: z.string(),
  server: mcpServerStatusPayloadSchema,
}) satisfies z.ZodType<McpServerStatusEventPayload>;

export const agentEventSchema = z.discriminatedUnion('type', [
  errorEventSchema,
  warningEventSchema,
  agentStatusUpdatedEventSchema,
  agentCreatedEventSchema,
  agentDisposedEventSchema,
  sessionStatusChangedEventSchema,
  goalUpdatedEventSchema,
  skillActivatedEventSchema,
  pluginCommandActivatedEventSchema,
  turnStartedEventSchema,
  turnEndedEventSchema,
  turnStepStartedEventSchema,
  turnStepCompletedEventSchema,
  turnStepRetryingEventSchema,
  turnStepInterruptedEventSchema,
  assistantDeltaEventSchema,
  hookResultEventSchema,
  thinkingDeltaEventSchema,
  toolCallDeltaEventSchema,
  toolCallStartedEventSchema,
  toolProgressEventSchema,
  toolUpdatedEventSchema,
  shellOutputEventSchema,
  shellStartedEventSchema,
  shellCompletedEventSchema,
  toolResultEventSchema,
  toolListUpdatedEventSchema,
  mcpServerStatusEventSchema,
  subagentSpawnedEventSchema,
  subagentStartedEventSchema,
  subagentSuspendedEventSchema,
  subagentCompletedEventSchema,
  subagentFailedEventSchema,
  subagentCancelledEventSchema,
  compactionStartedEventSchema,
  compactionBlockedEventSchema,
  compactionCancelledEventSchema,
  compactionCompletedEventSchema,
  taskStartedEventSchema,
  taskTerminatedEventSchema,
  backgroundTaskStartedEventSchema,
  backgroundTaskTerminatedEventSchema,
  backgroundTaskOutputEventSchema,
  cronFiredEventSchema,
  promptSubmittedEventSchema,
  promptCompletedEventSchema,
  promptAbortedEventSchema,
  promptSteeredEventSchema,
]);

export const hostSnapshotSchema = z.object({
  id: z.string(),
  host: z.string(),
  identity_file: z.string().optional(),
  remote_bin: z.string().optional(),
  name: z.string().optional(),
  enabled: z.boolean().optional(),
  status: z.enum(['pending', 'connecting', 'ready', 'disconnected']),
  remote_version: z.string().optional(),
  connect_error: z.string().optional(),
  connect_failure: z.string().optional(),
});
export type HostSnapshot = z.infer<typeof hostSnapshotSchema>;

export const hostChangedEventSchema = z.object({
  type: z.literal('event.host.changed'),
  hosts: z.array(hostSnapshotSchema),
});

export const uiPreferencesGlobalEventSchema = z.object({
  type: z.literal('ui_preferences'),
  revision: z.number().int().min(0),
  changed: uiPreferencesChangedSchema,
  client_id: z.string().optional(),
});

export const pushEventSchema = z.discriminatedUnion('type', [
  sessionMetaUpdatedEventSchema,
  sessionCreatedEventSchema,
  sessionArchivedEventSchema,
  sessionRestoredEventSchema,
  sessionDeletedEventSchema,
  workspaceCreatedEventSchema,
  workspaceUpdatedEventSchema,
  workspaceDeletedEventSchema,
  sessionWorkChangedEventSchema,
  configChangedEventSchema,
  configWarningEventSchema,
  modelCatalogChangedEventSchema,
  pluginChangedEventSchema,
  capabilityChangedEventSchema,
  hostChangedEventSchema,
  uiPreferencesGlobalEventSchema,
]);

