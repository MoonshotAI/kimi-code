import type { DegradedLocation } from '#/app/git/workTree';
import type { AutoReviewFailureReason } from '#/features/autoReview/review';
import type { CoreWorktreeErrorCode, UnpushedCommitsBucket, WorktreeOrigin } from '#/features/worktree/app/worktreeTelemetry';
import type { PromptPredictionCancelReason } from '#/features/promptPrediction/promptPrediction';
import type { TowerExitReason } from '#/features/tower/tower';
import type {
  SessionCloseReason,
  SessionCreateSource,
} from '#/project/sessionLifecycle/sessionLifecycle';

import type { TelemetryPrimitive } from './telemetry';

export interface TelemetryEventMeta {
  readonly owner: string;
  readonly comment: string;
  readonly properties: Readonly<Record<string, string>>;
}

export interface AgentTelemetryEventContext {
  agent_id: string;
}

export interface WirePlanRevisionMigratedEvent {
  record_type: 'plan.revision';
  legacy_field: 'path';
  migration_outcome: 'migrated' | 'skipped';
}

export const agentTelemetryContextProperties: {
  readonly [K in keyof AgentTelemetryEventContext]-?: string;
} = {
  agent_id: 'Agent id (main or subagent scope id)',
};

export type TelemetryEventContext = 'none' | 'agent';

export interface TelemetryEventDefinition<P, C extends TelemetryEventContext = 'none'> {
  readonly context: C;
  readonly meta: TelemetryEventMeta;
  readonly _properties?: P;
}

export function defineTelemetryEvent<P>(
  meta: TelemetryEventMeta & { readonly properties: { [K in keyof P]-?: string } },
): TelemetryEventDefinition<P> {
  return { context: 'none', meta };
}

export function defineAgentTelemetryEvent<P>(
  meta: TelemetryEventMeta & { readonly properties: { [K in keyof P]-?: string } },
): TelemetryEventDefinition<P, 'agent'> {
  return { context: 'agent', meta };
}

export type StrictPropertyCheck<T, E> = string extends keyof T
  ? E extends T
    ? E
    : never
  : T extends E
    ? E extends T
      ? E
      : never
    : never;

export interface TurnStartedEvent {
  turn_id: number;
  mode: 'agent' | 'plan';
  provider_type?: string;
  protocol?: string;
  thinking_effort?: string;
  enabled_plugins?: string;
}

export interface TurnInterruptedEvent {
  turn_id: number;
  at_step: number;
  mode: 'agent' | 'plan';
  interrupt_reason: 'user_cancelled' | 'aborted' | 'max_steps' | 'error' | 'filtered' | 'blocked';
  provider_type?: string;
  protocol?: string;
  thinking_effort?: string;
  request_id?: string;
}

export interface TurnEndedEvent {
  turn_id: number;
  reason: 'completed' | 'cancelled' | 'failed';
  duration_ms: number;
  mode: 'agent' | 'plan';
  error_type?: string;
  provider_type?: string;
  protocol?: string;
  thinking_effort?: string;
  request_id?: string;
  enabled_plugins?: string;
}

export interface PromptCacheProbeEvent {
  source: 'fork' | 'compaction' | 'resume';
  turn_id?: number;
  gap_ms?: number;
  provider_type?: string;
  protocol?: string;
  input_tokens?: number;
  input_cache_read?: number;
  input_cache_creation?: number;
  output_tokens?: number;
  cache_hit_rate?: number;
}

export interface CacheBreakDetectedEvent {
  request_kind?: string;
  turn_id?: number;
  step_no?: number;
  trace_id?: string;
  prev_request_kind?: string;
  prev_turn_id?: number;
  prev_step_no?: number;
  prev_trace_id?: string;
  prev_model: string;
  curr_model: string;
  prev_effort: string;
  curr_effort: string;
  prev_input_cache_read: number;
  curr_input_cache_read: number;
  prev_input_other: number;
  curr_input_other: number;
  prev_output: number;
  curr_output: number;
  prev_input_cache_creation: number;
  curr_input_cache_creation: number;
  prev_total_tokens: number;
  cache_reuse_ratio: number;
  cache_read_drop_ratio?: number;
  tools_match: boolean;
  system_prompt_match: boolean;
  history_prefix_match: boolean;
  gap_ms: number;
  interval_ms: number;
}

export type ToolCallOutcome = 'success' | 'error' | 'cancelled';

export interface ToolCallEvent {
  turn_id: number;
  tool_call_id: string;
  tool_name: string;
  outcome: ToolCallOutcome;
  duration_ms: number;
  dup_type: 'normal' | 'same_step' | 'cross_step';
  error_type?: 'cancelled' | 'error';
  request_id?: string;
  mcp_name?: string;
  plugin_id?: string;
  origin?: 'marketplace' | 'custom';
  error_code?: number;
}

export interface ApiErrorEvent {
  error_type: string;
  model: string;
  alias?: string;
  retryable: boolean;
  duration_ms: number;
  status_code?: number;
  provider_type?: string;
  protocol?: string;
  input_tokens?: number;
  turn_id?: number;
  request_kind?: string;
  step_no?: number;
  request_id?: string;
}

export interface SkillInvokedEvent {
  skill_name: string;
  trigger: 'user-slash' | 'model-tool';
  plugin_id?: string;
  origin?: 'marketplace' | 'custom' | 'builtin';
  outcome?: 'ok' | 'error';
}

export interface FlowInvokedEvent {
  flow_name: string;
}

export interface InputSteerEvent {
  parts: number;
}

export interface CancelEvent {
  from: 'streaming' | 'compacting';
  request_id?: string;
}

export interface ConversationUndoEvent {
  count: number;
}

export interface YoloToggleEvent {
  enabled: boolean;
}

export interface AfkToggleEvent {
  enabled: boolean;
}

export type TelemetryPermissionMode = 'manual' | 'yolo' | 'auto';

export interface PermissionPolicyDecisionEvent {
  turn_id: number;
  tool_call_id: string;
  policy_name: string;
  tool_name: string;
  permission_mode: TelemetryPermissionMode;
  decision: 'approve' | 'deny' | 'ask';
  command_family?: string;
  command_count?: number;
  read_only_rejection?:
    | 'parse_failed'
    | 'unsupported_structure'
    | 'unsupported_command'
    | 'unsafe_arguments'
    | 'path_check_failed';
  [key: string]: TelemetryPrimitive;
}

export interface AutoReviewDecisionEvent {
  turn_id: number;
  tool_call_id: string;
  tool_name: string;
  trigger_policy: string;
  model: string;
  decision: 'allow' | 'deny' | 'escalate' | 'failed';
  risk?: 'low' | 'medium' | 'high';
  failure_kind?: 'unavailable' | 'config';
  failure_reason?: AutoReviewFailureReason;
  duration_ms: number;
  input_tokens?: number;
  output_tokens?: number;
  input_cache_read?: number;
  input_cache_creation?: number;
  request_id?: string;
}

export interface PermissionApprovalResultEvent {
  turn_id: number;
  tool_call_id: string;
  policy_name: string | null;
  tool_name: string;
  permission_mode: TelemetryPermissionMode;
  result: 'error' | 'approved_for_session' | 'approved' | 'rejected' | 'cancelled';
  approval_surface: string;
  duration_ms: number;
  session_cache_written: boolean;
  has_feedback: boolean;
  request_id?: string;
}

export interface PlanSubmittedEvent {
  has_options: boolean;
}

export interface PlanResolvedEvent {
  outcome:
    | 'error'
    | 'approved'
    | 'dismissed'
    | 'rejected_and_exited'
    | 'revise'
    | 'rejected';
  chosen_option?: string;
  has_feedback?: boolean;
}

export interface TowerModeEnterEvent {
  outcome: 'entered' | 'rejected';
  reason?: 'not-main-agent' | 'experiment-off' | 'feature-not-assembled' | 'owned-by-live-session' | 'tool-unavailable';
}

export interface TowerModeExitEvent {
  reason: TowerExitReason;
}

export interface SwarmModeTransitionEvent {
  trigger: 'manual' | 'task' | 'tool';
}

export interface ExternalHookResolvedEvent {
  event: string;
  action: 'allow' | 'block';
  matched_count: number;
  failed_count: number;
}

export interface RemoteControlToggleEvent {
  enabled: boolean;
  outcome: 'ok' | 'already_running' | 'rejected' | 'error';
}

export interface FeedbackAttachmentUploadEvent {
  emitter: 'client' | 'server';
  attachment_kind: 'session' | 'diagnostics' | 'media';
  stage: 'validation' | 'authorize' | 'collect' | 'export' | 'presign' | 'upload' | 'complete';
  outcome: 'succeeded' | 'failed' | 'aborted' | 'skipped' | 'validation_rejected';
  duration_ms: number;
  feedback_id?: number;
  upload_id?: number;
  attempt?: 'initial' | 'retry';
  host_kind?: 'local' | 'ssh';
  media_kind?: 'image' | 'video';
  size_bytes?: number;
  size_bucket?: '<1mb' | '1-10mb' | '10-50mb' | '50-100mb' | '100-500mb' | '500mb+';
  part_count?: number;
  proxy_used?: boolean;
  part_retries?: number;
  skipped_files?: number;
  lock_retries?: number;
  error_class?: string;
  error_code?: string;
  http_status?: number;
}

export interface PluginToggleEvent {
  plugin_id: string;
  enabled: boolean;
  enabled_plugins?: string;
  origin?: 'marketplace' | 'custom';
}

export interface PredictionRequestedEvent {
  prediction_id: string;
  turn_id: number;
}

export interface PredictionGeneratedEvent {
  prediction_id: string;
  turn_id: number;
  status: 'generated' | 'empty' | 'invalid' | 'tool_call' | 'timeout' | 'cancelled' | 'stale' | 'error';
  reason?: PromptPredictionCancelReason;
  duration_ms: number;
  prediction_chars?: number;
  input_tokens?: number;
  input_other?: number;
  output_tokens?: number;
  input_cache_read?: number;
  input_cache_creation?: number;
  cache_read_pct?: number;
  ttft_ms?: number;
  stream_duration_ms?: number;
  request_build_ms?: number;
  server_first_token_ms?: number;
  server_decode_ms?: number;
  client_consume_ms?: number;
  client_blocked_ms?: number;
  request_id?: string;
}

export type CompactionPrecomputeDiscardReason =
  | 'context_clear'
  | 'context_undo'
  | 'context_spliced'
  | 'history_replaced'
  | 'manual_instruction'
  | 'tail_too_long'
  | 'model_switched'
  | 'flag_disabled'
  | 'disposed'
  | 'failed';

export interface CompactionPrecomputeDiscardedEvent {
  reason: CompactionPrecomputeDiscardReason;
  status: 'pending' | 'ready';
  duration_ms: number;
  tokens_before: number;
}

export interface CompactionFinishedEvent {
  turn_id?: number;
  source: 'manual' | 'auto';
  tokens_before: number;
  tokens_after: number;
  summary_chars: number;
  duration_ms: number;
  compacted_count: number;
  dropped_count?: number;
  retry_count: number;
  round: number;
  thinking_effort: string;
  input_tokens?: number;
  output_tokens?: number;
  input_cache_read?: number;
  input_cache_creation?: number;
  request_id?: string;
  precomputed?: boolean;
  precompute_wait_ms?: number;
  live_suffix_tokens?: number;
}

export interface CompactionFailedEvent {
  turn_id?: number;
  source: 'manual' | 'auto';
  tokens_before: number;
  duration_ms: number;
  round: number;
  retry_count: number;
  thinking_effort: string;
  error_type: string;
  request_id?: string;
}

export interface ContextProjectionRepairedEvent {
  reordered: number;
  synthesized: number;
  dropped_orphan: number;
  duplicate_calls_dropped: number;
  duplicate_results_dropped: number;
  leading_dropped: number;
  assistants_merged: number;
  whitespace_dropped: number;
  vacuous_dropped: number;
}

export interface BackgroundTaskCreatedEvent {
  task_id: string;
  kind: 'bash' | 'agent' | 'question';
}

export interface BackgroundTaskCompletedEvent {
  task_id: string;
  kind: 'agent' | 'process' | 'question';
  duration_ms: number | null;
  status: 'running' | 'completed' | 'failed' | 'timed_out' | 'killed' | 'lost';
}

export interface TaskOutputCompletedEvent {
  outcome: 'completed' | 'snapshot' | 'timed_out' | 'task_not_found' | 'aborted' | 'interrupted';
  timeout_ms: number;
  waited_ms: number;
  has_task_id: boolean;
  extra_completed_count: number;
}

export interface WaitForCompletedEvent {
  outcome: 'completed' | 'timed_out' | 'task_not_found' | 'aborted' | 'interrupted';
  timeout_ms: number;
  waited_ms: number;
  has_task_id: boolean;
  extra_completed_count: number;
}

export interface DeprecatedToolCalledEvent {
  turn_id?: number;
  tool_call_id: string;
  tool_name: string;
  request_id?: string;
}

export interface BashCommandExecutedEvent {
  turn_id?: number;
  tool_call_id: string;
  request_id?: string;
  run_in_background: boolean;
  nonsense_kind: 'raw_sleep' | 'no_output' | 'noop_only' | 'sleep_with_output';
  sleep_seconds?: number;
  output_length: number;
}

export interface ModelSwitchEvent {
  model: string;
}

export interface ModelSystemPromptAppliedEvent {
  model: string;
  config_version?: number;
}

export interface ClientConfigRefreshEvent {
  name: string;
  outcome: 'success' | 'http_error' | 'timeout' | 'network_error' | 'invalid_schema';
  duration_ms: number;
}

export interface ThinkingToggleEvent {
  enabled: boolean;
  effort: string;
  from: string;
}

export interface QuestionDismissedEvent {
  request_id?: string;
}

export interface QuestionAnsweredEvent {
  answered: number;
  method?: 'enter' | 'space' | 'number_key';
  request_id?: string;
}

export type TelemetryGoalActor = 'user' | 'model' | 'runtime' | 'system';

export interface GoalBudgetProperties {
  has_token_budget: boolean;
  has_turn_budget: boolean;
  has_wall_clock_budget: boolean;
}

export interface GoalCreatedEvent {
  actor: TelemetryGoalActor;
  replace: boolean;
}

export interface GoalBudgetSetEvent extends GoalBudgetProperties {
  actor: TelemetryGoalActor;
}

export interface GoalContinuedEvent {
  turns_used: number;
}

export interface GoalClearedEvent {
  actor: TelemetryGoalActor;
}

export interface GoalStatusChangedEvent extends GoalBudgetProperties {
  actor: TelemetryGoalActor;
  status: 'active' | 'paused' | 'blocked' | 'complete';
  turns_used: number;
  tokens_used: number;
  wall_clock_ms: number;
}

export interface ToolCallDedupDetectedEvent {
  turn_id?: number;
  step_no: number;
  tool_call_id: string;
  tool_name: string;
  dup_type: 'same_step' | 'cross_step';
  args_hash: string;
  request_id?: string;
}

export interface ToolCallRepeatEvent {
  turn_id?: number;
  tool_name: string;
  repeat_count: number;
  action: 'none' | 'r1' | 'r2' | 'r3' | 'stop';
  request_id?: string;
}

export interface ToolCallTurnRepeatEvent {
  turn_id?: number;
  step_no: number;
  tool_call_id: string;
  tool_name: string;
  turn_repeat_count: number;
  args_hash: string;
  request_id?: string;
}

export interface AgentsMdReminderShownEvent {
  turn_id: number;
  tool_name: string;
  reminded_count: number;
  request_id?: string;
}

export interface NotifyUserNudgeShownEvent {
  turn_id?: number;
  rounds_since_notify: number;
  nudge_index: number;
}

export interface NotifyUserSentEvent {
  turn_id: number;
  rounds_since_notify: number;
  after_nudge: boolean;
  title_chars: number;
  message_chars: number;
  displayed: boolean;
}

export interface TodoListWrittenEvent {
  turn_id: number;
  item_count: number;
  open_count: number;
  steps_since_write?: number;
  after_reminder: boolean;
}

export interface TodoReminderShownEvent {
  turn_id?: number;
  steps_since_write: number;
  item_count: number;
  open_count: number;
}

export interface TodoTurnEndedEvent {
  turn_id: number;
  reason: 'completed' | 'cancelled' | 'failed' | 'blocked';
  item_count: number;
  open_count: number;
  updated_in_turn: boolean;
}

export interface GrepToolRgFallbackEvent {
  source?: 'share-bin-cached' | 'vendor' | 'share-bin-downloaded';
  outcome: 'resolved' | 'failed';
}

export interface GlobToolRgFallbackEvent {
  source?: 'share-bin-cached' | 'vendor' | 'share-bin-downloaded';
  outcome: 'resolved' | 'failed';
}

export interface FsGrepNodeFallbackEvent {
  reason: 'rg_missing';
}

export interface FsSuggestNodeFallbackEvent {
  reason: 'rg_missing' | 'rg_error';
}

export interface SubagentCreatedEvent {
  subagent_name: string;
  run_in_background: boolean;
  agent_id: string;
  parent_agent_id: string;
  parent_tool_call_id: string;
  model?: string;
  model_source?: 'inherited' | 'secondary_pool';
  caller_model?: string;
  pool_models?: string;
  pool_size?: number;
  follow_main?: boolean;
  in_pool?: boolean;
}

export type SubagentSpawnFailureReason =
  | 'out_of_pool'
  | 'model_required'
  | 'model_invalid'
  | 'empty_pool'
  | 'spawn_failed';

export interface SubagentSpawnFailedEvent {
  subagent_name: string;
  parent_agent_id: string;
  caller_model?: string;
  requested_model?: string;
  bound_model?: string;
  pool_models: string;
  pool_size: number;
  follow_main: boolean;
  reason: SubagentSpawnFailureReason;
  error_code?: string;
}

export interface SubagentFinishedEvent {
  subagent_name: string;
  agent_id: string;
  parent_agent_id: string;
  model?: string;
  thinking_effort?: string;
  outcome: 'completed' | 'failed' | 'cancelled';
  duration_ms: number;
  error_code?: string;
  input_tokens?: number;
  input_cache_read?: number;
  input_cache_creation?: number;
  output_tokens?: number;
}

export interface SecondaryModelConfigSavedEvent {
  follow_main: boolean;
  models: string;
  providers: string;
  candidate_count: number;
  described_model_count: number;
  has_rule: boolean;
  mode: 'follow' | 'single' | 'multi' | 'empty';
  outcome: 'ok' | 'error';
  error_code?: string;
}

export interface McpConnectedEvent {
  server_count: number;
  total_count: number;
}

export interface McpFailedEvent {
  failed_count: number;
  total_count: number;
}

export interface CronMissedEvent {
  count: number;
}

export interface CronScheduledEvent {
  recurring: boolean;
  agent_id?: string;
}

export interface CronDeletedEvent {
  task_id: string;
  agent_id?: string;
}

export interface CronFiredEvent {
  recurring: boolean;
  coalesced_count: number;
  stale: boolean;
  buffered: boolean;
}

export interface ImageCompressEvent {
  source: string;
  outcome:
    | 'compressed'
    | 'passthrough_fast'
    | 'passthrough_guard'
    | 'passthrough_unsupported'
    | 'passthrough_unhelpful'
    | 'passthrough_error';
  input_mime: string;
  output_mime: string;
  original_bytes: number;
  final_bytes: number;
  original_width: number;
  original_height: number;
  final_width: number;
  final_height: number;
  exif_transposed: boolean;
  jpeg_quality?: number;
  duration_ms: number;
}

export interface ImageCropEvent {
  source: string;
  ok: boolean;
  error_kind?:
    | 'empty'
    | 'unsupported_format'
    | 'region_invalid'
    | 'too_large'
    | 'out_of_bounds'
    | 'budget'
    | 'decode_failed';
  resized?: boolean;
  original_width?: number;
  original_height?: number;
  region_area_ratio?: number;
  final_bytes?: number;
  duration_ms: number;
}

export interface VideoUploadEvent {
  model?: string;
  provider_type?: string;
  protocol?: string;
  mime_type: string;
  size_bytes: number;
  outcome: 'success' | 'error';
  duration_ms: number;
  error_type?: string;
}

export interface FileUploadedEvent {
  file_id: string;
  file_name_hash: string;
  media_kind: 'image' | 'video';
  mime_type: string;
  size_bytes: number;
}

export interface SessionStartedEvent {
  resumed: boolean;
  source: SessionCreateSource;
  experimental_flags: string;
  experimental_beta: boolean;
  is_worktree?: boolean;
  worktree_origin?: WorktreeOrigin;
}

export interface SessionRenamedEvent {}

export interface SessionDeletedEvent {}

export interface SessionTitleGenerationFinishedEvent {
  trigger: 'auto' | 'manual';
  source: 'user_prompts' | 'first_turn' | 'digest';
  outcome: 'success' | 'unavailable' | 'error';
  duration_ms: number;
  reason?:
    | 'custom_title'
    | 'no_agent'
    | 'no_input'
    | 'provider_unavailable'
    | 'token_unavailable'
    | 'oauth_unavailable'
    | 'request_failed'
    | 'unexpected';
  error_type?: string;
  title_chars?: number;
  title_outcome?: 'ok' | 'truncated';
}

export interface SessionLoadFailedEvent {
  reason: string;
}

export interface WireRepairEvent {
  kind: 'corrupted' | 'truncated';
  outcome: 'repaired' | 'failed';
  dropped_count: number;
  backup_created: boolean;
}

export interface FirstLaunchEvent {}

export interface ExitEvent {
  duration_ms: number;
}

export interface OauthLoginFinishedEvent {
  provider: string;
  status: 'authenticated' | 'cancelled' | 'expired' | 'denied';
  duration_ms: number;
  already_logged_in?: boolean;
  error_type?: string;
}

export interface LogoutEvent {
  provider: string;
  trigger: 'user' | 'revoked';
}

export interface OauthWorkspaceSwitchFinishedEvent {
  provider: string;
  target_type: 'personal' | 'business';
  business_id: string;
  outcome: 'ok' | 'error';
  duration_ms: number;
  error_type?: string;
}

export interface OauthModelsRefreshFinishedEvent {
  changed_count: number;
  unchanged_count: number;
  failed_count: number;
}

export interface AuthEnsureReadyFailedEvent {
  reason: 'provisioning_required' | 'model_not_resolved' | 'token_missing' | 'unexpected';
  has_model_override: boolean;
}

export interface ShellCommandFinishedEvent {
  duration_ms: number;
  is_error: boolean;
  backgrounded: boolean;
}

export interface AgentCreateFailedEvent {
  agent_id: string;
  stage: string;
  error_type: string;
}

export interface SessionEndedEvent {
  reason: SessionCloseReason;
}

export interface WebFetchFallbackEvent {
  error_type: string;
  used_api_key: boolean;
}

export interface MediaResolveFallbackEvent {
  kind: 'image' | 'video';
  reason: 'unsupported' | 'read_failed' | 'upload_failed' | 'invalid' | 'over_budget';
  model?: string;
}

export interface LlmRequestProjectionFallbackEvent {
  projection: 'media-degraded' | 'media-stripped' | 'strict';
  error_type: string;
  model?: string;
  turn_id?: number;
}

export interface SessionIndexDegradedEvent {
  reason: string;
  degraded_count: number;
  error_type?: string;
}

export interface SessionIndexProjectedEvent {
  duration_ms: number;
  session_count: number;
  generation: number;
}

export interface SessionIndexMirrorGiveUpEvent {
  pending_count: number;
  consecutive_failures: number;
}

export interface SessionIndexPrepareFinishedEvent {
  outcome: 'ready_fresh' | 'ready_reconciled' | 'ready_projected' | 'degraded' | 'timeout';
  duration_ms: number;
  deadline_ms?: number;
}

export interface SessionIndexReadFallbackEvent {
  operation: 'get' | 'list' | 'list_directory' | 'count';
  fallback_reason:
    | 'uninitialized'
    | 'preparing'
    | 'degraded'
    | 'schema_mismatch'
    | 'checkpoint_missing'
    | 'checkpoint_timeout'
    | 'read_error';
  duration_ms: number;
}

export interface SessionIndexReconciledEvent {
  trigger: 'startup' | 'interval' | 'manual' | 'remove';
  duration_ms: number;
  scanned_sessions: number;
  upserted: number;
  removed: number;
}

export interface SessionIndexSqliteBusyEvent {
  operation: string;
  retries: number;
  duration_ms: number;
  exhausted: boolean;
}

export interface SessionIndexSqliteQuarantinedEvent {
  operation: string;
  duration_ms: number;
}

export interface SessionIndexSqliteSlowEvent {
  operation: string;
  duration_ms: number;
}

export interface SessionIndexMirrorOverflowEvent {
  pending_count: number;
}

export interface ProjectLocateDegradedEvent {
  reason: DegradedLocation['reason'];
}

export interface ProjectTrustChangedEvent {
  trusted: boolean;
}

export interface ProjectTrustReadFailedEvent {
  error_type: string;
}

export interface WorktreeSetupFinishedEvent {
  purpose: 'create' | 'recreate';
  outcome: 'ready' | 'failed' | 'stopped' | 'local';
  duration_ms: number;
  use_remote?: boolean;
  include_local_changes?: boolean;
  has_include_file?: boolean;
  included_files_count?: number;
  failed_step?: 'fetch' | 'prune' | 'create' | 'changes' | 'include';
  failure_kind?: 'fetch_failed' | 'fetch_timeout' | 'conflict' | 'disk_full' | 'create_failed';
  conflict_count?: number;
  error_code?: number;
  head_mode?: 'branch' | 'detached';
  core_error_code?: CoreWorktreeErrorCode;
}

export interface WorktreeActionInvokedEvent {
  action: 'retry' | 'use_local' | 'recreate' | 'cancel';
  source: 'decision_card' | 'invalid_card' | 'cli_prompt';
  use_remote?: boolean;
  include_local_changes?: boolean;
}

export interface WorktreeRemoveFinishedEvent {
  trigger: 'manage_panel' | 'delete_session' | 'cli_exit' | 'cli_panel';
  outcome: 'removed' | 'kept' | 'kept_in_use' | 'failed' | 'cancelled';
  batch_count: number;
  delete_branch: boolean;
  duration_ms: number;
  worktree_origin?: WorktreeOrigin;
  has_uncommitted?: boolean;
  unpushed_commits_bucket?: UnpushedCommitsBucket;
  failure_reason?: 'in_use' | 'session_busy' | 'unknown';
  error_code?: number;
}

export interface WorktreeEntrySelectedEvent {
  source: 'new_session_picker' | 'cli_flag' | 'slash_command';
  available: boolean;
}

export interface WorktreeResumeRelocatedEvent {
  outcome: 'switched_to_worktree' | 'switched_to_project' | 'missing_fallback' | 'rejected_cross_project';
}

export const telemetryEventDefinitions = {
  environment_connected: defineTelemetryEvent<{
    environment_type: 'ssh' | 'docker' | 'command';
    duration_ms: number;
    outcome: 'ok' | 'error' | 'cancelled';
    error_type?: 'missing' | 'timeout' | 'incompatible' | 'other';
    is_reconnect: boolean;
  }>({
    owner: 'kimi-code',
    comment: 'A physical remote environment connection attempt settles.',
    properties: {
      environment_type: 'Launcher type',
      duration_ms: 'Connection attempt duration in milliseconds',
      outcome: 'Connection attempt outcome',
      error_type: 'Bounded handshake failure category',
      is_reconnect: 'Whether this launcher previously connected successfully',
    },
  }),
  environment_disconnected: defineTelemetryEvent<{
    environment_type: 'ssh' | 'docker' | 'command';
    uptime_ms: number;
    reason: 'eof' | 'pipe_error' | 'protocol_error' | 'client_closed' | 'liveness' | 'other';
  }>({
    owner: 'kimi-code',
    comment: 'An established remote environment connection unexpectedly closes.',
    properties: {
      environment_type: 'Launcher type',
      uptime_ms: 'Established connection duration in milliseconds',
      reason: 'Bounded connection close category',
    },
  }),
  wire_plan_revision_migrated: defineAgentTelemetryEvent<WirePlanRevisionMigratedEvent>({
    owner: 'kimi-code',
    comment: 'A legacy plan revision wire record is normalized during restore.',
    properties: {
      record_type: 'Wire record type',
      legacy_field: 'Legacy field name',
      migration_outcome: 'Migration outcome',
    },
  }),
  turn_started: defineAgentTelemetryEvent<TurnStartedEvent>({
    owner: 'kimi-code',
    comment: 'A turn starts running.',
    properties: {
      turn_id: 'Per-agent turn index (main or subagent); pair with agent_id to locate a turn within a session',
      mode: 'Agent mode the turn runs in',
      provider_type: 'Provider protocol type',
      protocol: 'Request protocol',
      thinking_effort: 'Effective thinking effort the turn runs with',
      enabled_plugins:
        'Comma-separated sorted ids of enabled, loaded plugins when the turn starts; empty string for a known empty set, absent when no plugin snapshot is available',
    },
  }),
  turn_interrupted: defineAgentTelemetryEvent<TurnInterruptedEvent>({
    owner: 'kimi-code',
    comment: 'A running turn is interrupted.',
    properties: {
      turn_id: 'Per-agent turn index (main or subagent); pair with agent_id to locate a turn within a session',
      at_step: 'Step index the turn reached before interruption',
      mode: 'Agent mode the turn ran in',
      interrupt_reason: 'Why the turn was interrupted',
      provider_type: 'Provider protocol type',
      protocol: 'Request protocol',
      thinking_effort: 'Effective thinking effort the turn ran with',
      request_id:
        'Trace id of the most recent LLM request in this turn (the failed request when the turn errored); absent for non-Kimi protocols',
    },
  }),
  turn_ended: defineAgentTelemetryEvent<TurnEndedEvent>({
    owner: 'kimi-code',
    comment: 'A turn ends, unconditionally.',
    properties: {
      turn_id: 'Per-agent turn index (main or subagent); pair with agent_id to locate a turn within a session',
      reason: 'How the turn ended',
      duration_ms: 'Turn wall-clock time in milliseconds',
      mode: 'Agent mode the turn ran in',
      error_type: 'Classified error category when reason is failed',
      provider_type: 'Provider protocol type',
      protocol: 'Request protocol',
      thinking_effort: 'Effective thinking effort the turn ran with',
      request_id:
        'Trace id of the most recent LLM request in this turn; absent for non-Kimi protocols',
      enabled_plugins:
        'Comma-separated sorted ids of enabled, loaded plugins when the turn ends; empty string for a known empty set, absent when no plugin snapshot is available',
    },
  }),
  prompt_cache_probe: defineAgentTelemetryEvent<PromptCacheProbeEvent>({
    owner: 'kimi-code',
    comment: 'A fork, compaction or resume request reports the cache usage of its own response.',
    properties: {
      source: 'Why a cache hit was expected for this request',
      turn_id: 'Per-agent turn index of the probed request; absent for manual compaction between turns',
      gap_ms:
        "Resume only: milliseconds from the end of the agent's last request before the session was loaded to the start of the probed request; absent when that earlier request has no recorded time",
      provider_type: 'Provider protocol type',
      protocol: 'Request protocol',
      input_tokens:
        'Total input tokens of the probed request (other + cache read + cache creation); absent without response usage',
      input_cache_read: 'Cache-read input tokens of the probed request; absent without response usage',
      input_cache_creation:
        'Cache-creation input tokens of the probed request; absent without response usage',
      output_tokens: 'Output tokens of the probed request; absent without response usage',
      cache_hit_rate:
        'Cache-read tokens divided by total input tokens; absent without response usage or when total input is zero',
    },
  }),
  cache_break_detected: defineAgentTelemetryEvent<CacheBreakDetectedEvent>({
    owner: 'kimi-code',
    comment: "A completed request's cache read drops sharply or reuses too little of the previous request's full token history.",
    properties: {
      request_kind: "Request source vocabulary: 'turn' for turn requests, the operation's requestKind otherwise",
      turn_id: 'Per-agent turn index of the current request when available',
      step_no: 'Step index of the current request when available',
      trace_id: 'Trace id of the current request; absent for non-Kimi protocols',
      prev_request_kind: 'Request source vocabulary of the actual baseline request',
      prev_turn_id: 'Per-agent turn index of the actual baseline request when available',
      prev_step_no: 'Step index of the actual baseline request when available',
      prev_trace_id: 'Trace id of the actual baseline request; absent for non-Kimi protocols',
      prev_model: 'Model alias of the baseline request',
      curr_model: 'Model alias of the current request',
      prev_effort: 'Thinking effort of the baseline request',
      curr_effort: 'Thinking effort of the current request',
      prev_input_cache_read: 'Cache-read input tokens of the baseline request',
      curr_input_cache_read: 'Cache-read input tokens of the current request',
      prev_input_other: 'Other input tokens of the baseline request',
      curr_input_other: 'Other input tokens of the current request',
      prev_output: 'Output tokens of the baseline request',
      curr_output: 'Output tokens of the current request',
      prev_input_cache_creation: 'Cache-creation input tokens of the baseline request',
      curr_input_cache_creation: 'Cache-creation input tokens of the current request',
      prev_total_tokens: 'All input and output tokens of the baseline request',
      cache_reuse_ratio: 'Current cache-read tokens divided by all baseline input and output tokens',
      cache_read_drop_ratio:
        'Cache-read token drop from baseline to current request, divided by baseline cache-read tokens; absent when baseline cache read is zero',
      tools_match: 'Whether the current request sent the same tool definitions as the baseline request',
      system_prompt_match: 'Whether the current request sent the same system prompt as the baseline request',
      history_prefix_match: "Whether the current request's history starts with the baseline request's full history",
      gap_ms: 'Milliseconds from the baseline request finishing to the current request starting',
      interval_ms: 'Milliseconds from the baseline request finishing to the current request finishing',
    },
  }),
  tool_call: defineAgentTelemetryEvent<ToolCallEvent>({
    owner: 'kimi-code',
    comment: 'A tool call finishes execution.',
    properties: {
      turn_id: 'Per-agent turn index (main or subagent); pair with agent_id to locate a turn within a session',
      tool_call_id: 'Provider-assigned tool call id',
      tool_name: 'Registered tool name',
      outcome: 'Execution outcome',
      duration_ms: 'Wall-clock execution time in milliseconds',
      dup_type: 'Whether the call was a duplicate within the same step or across steps',
      error_type: 'Error category when the call failed',
      request_id:
        'Trace id of the LLM request that produced this tool call; absent for non-Kimi protocols',
      mcp_name: 'MCP server name; only set for MCP tool calls',
      plugin_id: 'Id or name of the plugin providing the MCP server; only set for plugin MCP tool calls',
      origin: 'marketplace for plugin-bundled MCP servers, custom for custom-plugin or user-configured MCP servers; only set for MCP tool calls',
      error_code: 'Numeric backend error code when the call failed with one',
    },
  }),
  api_error: defineAgentTelemetryEvent<ApiErrorEvent>({
    owner: 'kimi-code',
    comment: 'An LLM API request fails.',
    properties: {
      error_type: 'Classified error category',
      model: 'Model id the request targeted',
      alias: 'Model alias the request targeted',
      retryable: 'Whether the error is retryable',
      duration_ms: 'Request wall-clock time in milliseconds',
      status_code: 'HTTP status code when available',
      provider_type: 'Provider protocol type',
      protocol: 'Request protocol',
      input_tokens: "Current turn's accumulated total input tokens",
      turn_id: 'Per-agent turn index when the request belongs to a turn; omitted for out-of-turn operations',
      request_kind: "Request source vocabulary: 'turn' for turn requests, the operation's requestKind (e.g. 'full_compaction') otherwise",
      step_no: 'Step index within the turn, when the request belongs to a turn step',
      request_id:
        'Trace id of the failed request, from its response headers or its error response; absent when the failure happened before any response headers arrived (network errors, local aborts), and for non-Kimi protocols',
    },
  }),
  skill_invoked: defineAgentTelemetryEvent<SkillInvokedEvent>({
    owner: 'kimi-code',
    comment: 'A skill is invoked.',
    properties: {
      skill_name: 'Skill name',
      trigger: 'How the skill was triggered',
      plugin_id: 'Id or name of the plugin providing the skill; absent for standalone skills',
      origin: 'marketplace for marketplace plugin skills, custom for custom plugin or standalone custom skills, builtin for built-in skills',
      outcome: 'Whether the skill activation succeeded',
    },
  }),
  flow_invoked: defineAgentTelemetryEvent<FlowInvokedEvent>({
    owner: 'kimi-code',
    comment: 'A flow-type skill is invoked.',
    properties: { flow_name: 'Flow name' },
  }),
  input_steer: defineAgentTelemetryEvent<InputSteerEvent>({
    owner: 'kimi-code',
    comment: 'The user steers input while a turn is running.',
    properties: {
      parts: 'Number of input parts',
    },
  }),
  cancel: defineAgentTelemetryEvent<CancelEvent>({
    owner: 'kimi-code',
    comment: 'The user cancels ongoing work.',
    properties: {
      from: 'What was running when cancelled',
      request_id:
        'Trace id of the in-flight request, or of the most recent request between steps; absent for non-Kimi protocols',
    },
  }),
  conversation_undo: defineAgentTelemetryEvent<ConversationUndoEvent>({
    owner: 'kimi-code',
    comment: 'The user undoes conversation entries.',
    properties: {
      count: 'Number of entries undone',
    },
  }),
  yolo_toggle: defineAgentTelemetryEvent<YoloToggleEvent>({
    owner: 'kimi-code',
    comment: 'Yolo permission mode is toggled.',
    properties: { enabled: 'Whether yolo mode is now enabled' },
  }),
  afk_toggle: defineAgentTelemetryEvent<AfkToggleEvent>({
    owner: 'kimi-code',
    comment: 'AFK (auto) permission mode is toggled.',
    properties: { enabled: 'Whether auto mode is now enabled' },
  }),
  permission_policy_decision: defineAgentTelemetryEvent<PermissionPolicyDecisionEvent>({
    owner: 'kimi-code',
    comment: 'A permission policy evaluates a tool call.',
    properties: {
      turn_id: 'Per-agent turn index (main or subagent); pair with agent_id to locate a turn within a session',
      tool_call_id: 'Provider-assigned tool call id',
      policy_name: 'Name of the deciding policy',
      tool_name: 'Tool being gated',
      permission_mode: 'Active permission mode',
      decision: 'Policy decision',
      command_family: 'Approved read-only command family, with a supported subcommand when available; multiple for compound commands',
      command_count: 'Number of commands in an approved compound read-only invocation',
      read_only_rejection: 'Coarse reason static read-only analysis did not approve the command',
    },
  }),
  auto_review_decision: defineAgentTelemetryEvent<AutoReviewDecisionEvent>({
    owner: 'kimi-code',
    comment: 'An LLM auto review of a pending tool call finishes.',
    properties: {
      turn_id: 'Per-agent turn index; pair with agent_id to locate a turn within a session',
      tool_call_id: 'Provider-assigned tool call id',
      tool_name: 'Tool being reviewed',
      trigger_policy: 'Policy that would have asked the user without the mode-level approval',
      model: 'Reviewer model alias',
      decision: 'Whether the reviewer allowed, denied, escalated, or failed to decide',
      risk: 'Reviewer risk classification; absent when review failed',
      failure_kind: 'Whether a failed review was unavailable (fell back to native policy) or a config/auth error',
      failure_reason:
        "Bounded cause of a failed review: an api_error error_type for reviewer request failures ('other' also covers failures before the request, such as a missing main model), 'deadline' when the review timeout fired, 'config' for invalid review configuration, 'invalid_response' when every attempt returned an unparseable decision, or 'tool_call' when the reviewer attempted a tool call",
      duration_ms: 'Total review time in milliseconds',
      input_tokens:
        'Provider-reported reviewer input tokens summed over all attempts (other + cache read + cache creation); absent when no attempt reported usage',
      output_tokens: 'Provider-reported reviewer output tokens summed over all attempts; absent when no attempt reported usage',
      input_cache_read: 'Provider-reported reviewer cache-read input tokens summed over all attempts; absent when not reported',
      input_cache_creation:
        'Provider-reported reviewer cache-creation input tokens summed over all attempts; absent when no attempt reported usage',
      request_id: 'Provider request id of the last reviewer attempt that returned one; absent when no attempt returned a request id',
    },
  }),
  permission_approval_result: defineAgentTelemetryEvent<PermissionApprovalResultEvent>({
    owner: 'kimi-code',
    comment: 'A permission approval prompt resolves.',
    properties: {
      turn_id: 'Per-agent turn index (main or subagent); pair with agent_id to locate a turn within a session',
      tool_call_id: 'Provider-assigned tool call id',
      policy_name: 'Name of the asking policy, null when unknown',
      tool_name: 'Tool being approved',
      permission_mode: 'Active permission mode',
      result: 'How the approval resolved',
      approval_surface: 'UI surface that presented the approval',
      duration_ms: 'Time the approval took in milliseconds',
      session_cache_written: 'Whether a session approval rule was cached',
      has_feedback: 'Whether the user attached feedback',
      request_id:
        'Trace id of the LLM request that produced the gated tool call; absent for non-Kimi protocols',
    },
  }),
  plan_submitted: defineAgentTelemetryEvent<PlanSubmittedEvent>({
    owner: 'kimi-code',
    comment: 'A plan is submitted for review.',
    properties: {
      has_options: 'Whether the plan offered selectable options',
    },
  }),
  plan_resolved: defineAgentTelemetryEvent<PlanResolvedEvent>({
    owner: 'kimi-code',
    comment: 'A submitted plan is resolved.',
    properties: {
      outcome: 'How the plan was resolved',
      chosen_option: 'Label of the option the user chose',
      has_feedback: 'Whether the user attached revision feedback',
    },
  }),
  tower_mode_enter: defineAgentTelemetryEvent<TowerModeEnterEvent>({
    owner: 'kimi-code',
    comment: 'A request to enter tower mode resolves.',
    properties: {
      outcome: 'Whether tower mode was entered or the request was rejected',
      reason: 'Why the request was rejected; omitted when tower mode was entered',
    },
  }),
  tower_mode_exit: defineAgentTelemetryEvent<TowerModeExitEvent>({
    owner: 'kimi-code',
    comment: 'Tower mode is exited.',
    properties: {
      reason:
        'Why tower mode was exited: the user turned it off, another session took the tower over, or a foreign tower was reconciled away',
    },
  }),
  swarm_mode_entered: defineAgentTelemetryEvent<SwarmModeTransitionEvent>({
    owner: 'kimi-code',
    comment: 'Swarm mode is entered.',
    properties: {
      trigger: 'What triggered swarm mode',
    },
  }),
  swarm_mode_exited: defineAgentTelemetryEvent<SwarmModeTransitionEvent>({
    owner: 'kimi-code',
    comment: 'Swarm mode is exited.',
    properties: {
      trigger: 'What originally triggered the swarm mode being exited',
    },
  }),
  external_hook_resolved: defineTelemetryEvent<ExternalHookResolvedEvent>({
    owner: 'kimi-code',
    comment: 'An external hook trigger finishes running its matched hooks.',
    properties: {
      event: 'Hook event type (e.g. PreToolUse, UserPromptSubmit, Stop)',
      action: 'Whether the trigger resolved to allow or block',
      matched_count: 'Number of hooks that ran for the trigger',
      failed_count: 'Number of hooks that failed (timeout, spawn error, or a non-zero exit code other than 2)',
    },
  }),
  remote_control_toggle: defineTelemetryEvent<RemoteControlToggleEvent>({
    owner: 'kimi-code',
    comment: 'A request to toggle the Remote Control tunnel resolves.',
    properties: {
      enabled: 'Whether the request was to enable or disable the tunnel',
      outcome: 'How the request resolved',
    },
  }),
  feedback_attachment_upload: defineTelemetryEvent<FeedbackAttachmentUploadEvent>({
    owner: 'kimi-code',
    comment: 'A feedback attachment validation, session archive export, or upload attempt settles.',
    properties: {
      emitter: 'Side that observed the outcome: renderer client or kap-server',
      attachment_kind: 'Kind of feedback attachment',
      stage: 'Furthest pipeline stage reached when the attempt settled',
      outcome: 'How the attachment attempt resolved',
      duration_ms: 'Attempt wall-clock time in milliseconds',
      feedback_id: 'Feedback record id the attachment belongs to',
      upload_id: 'Upload id returned by the feedback service when available',
      attempt: 'Whether the client attempt was the initial upload or a manual retry',
      host_kind: 'Whether the session archive came from the local host or an SSH host',
      media_kind: 'Media type for image or video attachments',
      size_bytes: 'Attachment byte size when known',
      size_bucket: 'Bucketed attachment byte size reported by kap-server',
      part_count: 'Number of multipart upload parts returned by the feedback service',
      proxy_used: 'Whether the upload used an environment or system proxy',
      part_retries: 'Number of storage part retries attempted before the upload settled',
      skipped_files: 'Number of locked or vanished non-core files omitted from the session archive',
      lock_retries: 'Number of transient file-lock retries attempted while exporting the session archive',
      error_class: 'Bounded failure category; never contains message text or paths',
      error_code: 'Protocol or OS/network error code such as 41301 or ECONNRESET',
      http_status: 'Upstream feedback or storage HTTP status code when available',
    },
  }),
  plugin_toggle: defineTelemetryEvent<PluginToggleEvent>({
    owner: 'kimi-code',
    comment: 'An installed plugin is enabled or disabled.',
    properties: {
      plugin_id: 'Id of the toggled plugin',
      enabled: 'Whether the plugin is enabled after the toggle',
      enabled_plugins:
        'Comma-separated sorted ids of enabled, loaded plugins after the toggle commits; empty string for a known empty set',
      origin: 'marketplace for marketplace plugins, custom for custom plugins',
    },
  }),
  prediction_requested: defineAgentTelemetryEvent<PredictionRequestedEvent>({
    owner: 'kimi-code',
    comment: 'A side-channel next-prompt prediction request starts.',
    properties: {
      prediction_id: 'Caller-generated prediction identifier; contains no prompt content',
      turn_id: 'Completed main-agent turn used as the prediction source',
    },
  }),
  prediction_generated: defineAgentTelemetryEvent<PredictionGeneratedEvent>({
    owner: 'kimi-code',
    comment: 'A side-channel next-prompt prediction request settles.',
    properties: {
      prediction_id: 'Caller-generated prediction identifier; contains no prompt content',
      turn_id: 'Completed main-agent turn used as the prediction source',
      status: 'Bounded prediction outcome; stale covers lifecycle, context, and handle changes',
      reason: 'Cancellation source when status is cancelled; never contains prompt text',
      duration_ms: 'Prediction wall-clock time in milliseconds',
      prediction_chars: 'Length of the accepted prediction in UTF-16 code units, never its text',
      input_tokens: 'Total prediction input tokens including cache usage',
      input_other: 'Uncached prediction input tokens excluding cache creation',
      output_tokens: 'Prediction output tokens',
      input_cache_read: 'Prediction cache-read input tokens',
      input_cache_creation: 'Prediction cache-creation input tokens',
      cache_read_pct: 'Cache-read input tokens as a percentage of total input tokens, from 0 to 100',
      ttft_ms: 'Client-observed time to the first response token in milliseconds',
      stream_duration_ms: 'Response streaming duration in milliseconds',
      request_build_ms: 'Provider request construction time in milliseconds when available',
      server_first_token_ms: 'Server-reported time to the first response token in milliseconds when available',
      server_decode_ms: 'Server-reported decode time in milliseconds when available',
      client_consume_ms: 'Client stream consumption time in milliseconds when available',
      client_blocked_ms: 'Client time blocked by downstream rendering in milliseconds when available',
      request_id: 'Provider request trace identifier when available',
    },
  }),
  compaction_finished: defineAgentTelemetryEvent<CompactionFinishedEvent>({
    owner: 'kimi-code',
    comment: 'Context compaction completes.',
    properties: {
      turn_id: 'Per-agent turn index when compaction ran inside a turn; omitted for manual compaction between turns',
      source: 'Whether compaction was triggered manually or automatically',
      tokens_before: 'Token count before compaction',
      tokens_after: 'Token count after compaction',
      summary_chars: 'Length of the accepted handoff summary in UTF-16 code units, never its text',
      duration_ms: 'Compaction wall-clock time in milliseconds',
      compacted_count: 'Number of entries compacted',
      dropped_count: 'Number of entries dropped',
      retry_count: 'Number of retries attempted',
      round: 'Compaction round index',
      thinking_effort: 'Thinking effort level in effect',
      input_tokens: 'Total input tokens (other + cache read + cache creation)',
      output_tokens: 'Output tokens',
      input_cache_read: 'Cache-read input tokens',
      input_cache_creation: 'Cache-creation input tokens',
      request_id:
        'Trace id of the final compaction request round; absent for non-Kimi protocols',
      precomputed:
        'Whether the handoff summary was precomputed in the background before compaction applied',
      precompute_wait_ms:
        'Foreground wait time in milliseconds when joining an in-flight background precompute, or 0 when already ready',
      live_suffix_tokens:
        'Estimated tokens in post-snapshot live suffix messages retained after a precomputed summary',
    },
  }),
  compaction_precompute_discarded: defineAgentTelemetryEvent<CompactionPrecomputeDiscardedEvent>({
    owner: 'kimi-code',
    comment: 'A background precomputed compaction summary is discarded before applying.',
    properties: {
      reason: 'Bounded discard cause',
      status: 'Whether the background precompute was still pending or already ready when discarded',
      duration_ms: 'Elapsed wall-clock time since precompute started in milliseconds',
      tokens_before: 'Token count at the precompute snapshot boundary',
    },
  }),
  compaction_failed: defineAgentTelemetryEvent<CompactionFailedEvent>({
    owner: 'kimi-code',
    comment: 'Context compaction fails.',
    properties: {
      turn_id: 'Per-agent turn index when compaction ran inside a turn; omitted for manual compaction between turns',
      source: 'Whether compaction was triggered manually or automatically',
      tokens_before: 'Token count before compaction',
      duration_ms: 'Wall-clock time until failure in milliseconds',
      round: 'Compaction round index',
      retry_count: 'Number of retries attempted',
      thinking_effort: 'Thinking effort level in effect',
      error_type: 'Error class name',
      request_id:
        'Trace id of the failed compaction request, from its response headers or its error response; absent when the failure happened before any request or before response headers arrived (network errors), and for non-Kimi protocols',
    },
  }),
  context_projection_repaired: defineAgentTelemetryEvent<ContextProjectionRepairedEvent>({
    owner: 'kimi-code',
    comment: 'The context projector repairs the outgoing request to keep it wire-valid.',
    properties: {
      reordered: 'Tool results moved back next to their call',
      synthesized: 'Placeholder results invented for lost ones',
      dropped_orphan: 'Results with no matching call dropped',
      duplicate_calls_dropped: 'Tool calls with an already-seen id dropped',
      duplicate_results_dropped: 'Second results for an already-answered id dropped',
      leading_dropped: 'Leading non-user messages dropped',
      assistants_merged: 'Consecutive assistant messages merged',
      whitespace_dropped: 'Whitespace-only text blocks dropped',
      vacuous_dropped: 'Messages dropped because every recorded part serialized to nothing',
    },
  }),
  bash_command_executed: defineAgentTelemetryEvent<BashCommandExecutedEvent>({
    owner: 'kimi-code',
    comment: 'A Bash tool call with a sleep command or a no-op-only command such as true settles execution.',
    properties: {
      turn_id: 'Per-agent turn index (main or subagent); pair with agent_id to locate a turn within a session',
      tool_call_id: 'Provider-assigned tool call id',
      request_id: 'Trace id of the LLM request that produced this tool call; absent for non-Kimi protocols',
      run_in_background: 'Whether the command was launched with run_in_background=true',
      nonsense_kind:
        'raw_sleep for sleep-only commands, no_output for sleep plus no-op commands (true, :, exit 0), noop_only for no-op-only commands without sleep (such as bare true), and sleep_with_output for other sleep-containing commands',
      sleep_seconds: 'Parsed total duration in seconds of sleep segment duration arguments when present',
      output_length:
        'Length in UTF-16 code units of the settled text output after joining text parts with newline; 0 when output is empty; raw output text is not reported',
    },
  }),
  background_task_created: defineAgentTelemetryEvent<BackgroundTaskCreatedEvent>({
    owner: 'kimi-code',
    comment: 'A background task is created.',
    properties: {
      task_id: 'Background task id; joins background_task_created with background_task_completed',
      kind: 'Task kind; process tasks retain the legacy bash value',
    },
  }),
  background_task_completed: defineAgentTelemetryEvent<BackgroundTaskCompletedEvent>({
    owner: 'kimi-code',
    comment: 'A background task reaches a terminal state.',
    properties: {
      task_id: 'Background task id; joins background_task_created with background_task_completed',
      kind: 'Task kind',
      duration_ms: 'Task wall-clock time in milliseconds, null when unknown',
      status: 'Terminal task status',
    },
  }),
  task_output_completed: defineAgentTelemetryEvent<TaskOutputCompletedEvent>({
    owner: 'kimi-code',
    comment: 'A TaskOutput tool call returns.',
    properties: {
      outcome:
        'How the call ended: non-blocking snapshot, the task finished, the wait timed out, the task id was unknown, or the wait was aborted',
      timeout_ms: 'Timeout argument in milliseconds',
      waited_ms: 'Actual wall-clock wait time in milliseconds',
      has_task_id: 'Whether a specific task id was given',
      extra_completed_count: 'Number of additional tasks that finished within the wait window',
    },
  }),
  wait_for_completed: defineAgentTelemetryEvent<WaitForCompletedEvent>({
    owner: 'kimi-code',
    comment: 'A legacy WaitFor tool call returns in a session created before WaitFor was retired.',
    properties: {
      outcome:
        'How the wait ended: the waited task finished, the wait timed out, the task id was unknown, or the wait was aborted',
      timeout_ms: 'Timeout argument in milliseconds',
      waited_ms: 'Actual wall-clock wait time in milliseconds',
      has_task_id: 'Whether a specific task id was given',
      extra_completed_count: 'Number of additional tasks that finished within the wait window',
    },
  }),
  deprecated_tool_called: defineAgentTelemetryEvent<DeprecatedToolCalledEvent>({
    owner: 'kimi-code',
    comment: 'A retired built-in tool starts executing in a restored legacy session.',
    properties: {
      turn_id: 'Per-agent turn index (main or subagent); pair with agent_id to locate a turn within a session',
      tool_call_id: 'Provider-assigned tool call id',
      tool_name: 'Retired tool name',
      request_id: 'Trace id of the LLM request that produced the tool call; absent for non-Kimi protocols',
    },
  }),
  model_switch: defineAgentTelemetryEvent<ModelSwitchEvent>({
    owner: 'kimi-code',
    comment: 'The active model is bound or switched.',
    properties: { model: 'Model alias' },
  }),
  model_system_prompt_applied: defineAgentTelemetryEvent<ModelSystemPromptAppliedEvent>({
    owner: 'kimi-code',
    comment:
      'The main agent system prompt uses cloud built-in instructions from the model_system_prompt client config at session bind.',
    properties: {
      model: 'Model alias',
      config_version: 'version field of the model_system_prompt config; absent when the config omits it',
    },
  }),
  client_config_refresh: defineTelemetryEvent<ClientConfigRefreshEvent>({
    owner: 'kimi-code',
    comment: 'A network fetch of a client config with the Kimi Code OAuth identity finished.',
    properties: {
      name: 'Client config name, such as business_system_prompt or model_system_prompt',
      outcome:
        'How the fetch ended: success, http_error for a non-OK status, timeout, network_error for other transport failures, or invalid_schema for an unusable payload',
      duration_ms: 'Fetch duration in milliseconds',
    },
  }),
  thinking_toggle: defineAgentTelemetryEvent<ThinkingToggleEvent>({
    owner: 'kimi-code',
    comment: 'Thinking effort is toggled.',
    properties: {
      enabled: 'Whether thinking is now enabled',
      effort: 'New thinking effort level',
      from: 'Previous thinking effort level',
    },
  }),
  question_dismissed: defineAgentTelemetryEvent<QuestionDismissedEvent>({
    owner: 'kimi-code',
    comment: 'A user question prompt is dismissed.',
    properties: {
      request_id:
        'Trace id of the LLM request that produced the questioning tool call; absent for non-Kimi protocols',
    },
  }),
  question_answered: defineAgentTelemetryEvent<QuestionAnsweredEvent>({
    owner: 'kimi-code',
    comment: 'A user question prompt is answered.',
    properties: {
      answered: 'Number of questions answered',
      method: 'Input method used to answer',
      request_id:
        'Trace id of the LLM request that produced the questioning tool call; absent for non-Kimi protocols',
    },
  }),
  goal_created: defineAgentTelemetryEvent<GoalCreatedEvent>({
    owner: 'kimi-code',
    comment: 'A goal is created.',
    properties: {
      actor: 'Who created the goal',
      replace: 'Whether the goal replaces an existing one',
    },
  }),
  goal_budget_set: defineAgentTelemetryEvent<GoalBudgetSetEvent>({
    owner: 'kimi-code',
    comment: 'A goal budget is set.',
    properties: {
      actor: 'Who set the budget',
      has_token_budget: 'Whether a token budget was set',
      has_turn_budget: 'Whether a turn budget was set',
      has_wall_clock_budget: 'Whether a wall-clock budget was set',
    },
  }),
  goal_continued: defineAgentTelemetryEvent<GoalContinuedEvent>({
    owner: 'kimi-code',
    comment: 'A goal continues into another turn.',
    properties: { turns_used: 'Turns consumed so far' },
  }),
  goal_cleared: defineAgentTelemetryEvent<GoalClearedEvent>({
    owner: 'kimi-code',
    comment: 'A goal is cleared.',
    properties: { actor: 'Who cleared the goal' },
  }),
  goal_status_changed: defineAgentTelemetryEvent<GoalStatusChangedEvent>({
    owner: 'kimi-code',
    comment: 'A goal changes status.',
    properties: {
      actor: 'Who changed the status',
      status: 'New goal status',
      turns_used: 'Turns consumed so far',
      tokens_used: 'Tokens consumed so far',
      wall_clock_ms: 'Wall-clock time consumed so far in milliseconds',
      has_token_budget: 'Whether a token budget was set',
      has_turn_budget: 'Whether a turn budget was set',
      has_wall_clock_budget: 'Whether a wall-clock budget was set',
    },
  }),
  tool_call_dedup_detected: defineAgentTelemetryEvent<ToolCallDedupDetectedEvent>({
    owner: 'kimi-code',
    comment: 'A duplicate tool call is detected.',
    properties: {
      turn_id: 'Per-agent turn index (main or subagent); pair with agent_id to locate a turn within a session; omitted when no turn is active',
      step_no: 'Step index within the turn',
      tool_call_id: 'Provider-assigned tool call id',
      tool_name: 'Registered tool name',
      dup_type: 'Whether the duplicate is within the same step or across steps',
      args_hash: 'Hash of the tool call arguments',
      request_id:
        'Trace id of the LLM request that produced the duplicate tool call; absent for non-Kimi protocols',
    },
  }),
  tool_call_repeat: defineAgentTelemetryEvent<ToolCallRepeatEvent>({
    owner: 'kimi-code',
    comment: 'A repeated tool call streak is detected.',
    properties: {
      turn_id: 'Per-agent turn index (main or subagent); pair with agent_id to locate a turn within a session; omitted when no turn is active',
      tool_name: 'Registered tool name',
      repeat_count: 'Length of the repeat streak',
      action: 'Intervention action taken',
      request_id:
        'Trace id of the LLM request that produced the repeated tool call; absent for non-Kimi protocols',
    },
  }),
  tool_call_turn_repeat: defineAgentTelemetryEvent<ToolCallTurnRepeatEvent>({
    owner: 'kimi-code',
    comment: 'A tool call reappears within the same turn.',
    properties: {
      turn_id: 'Per-agent turn index (main or subagent); pair with agent_id to locate a turn within a session; omitted when no turn is active',
      step_no: 'Step index within the turn',
      tool_call_id: 'Provider-assigned tool call id',
      tool_name: 'Registered tool name',
      turn_repeat_count: 'Number of prior-step tool-call reappearances counted in the turn',
      args_hash: 'Hash of the tool call arguments',
      request_id:
        'Trace id of the LLM request that produced the repeated tool call; absent for non-Kimi protocols',
    },
  }),
  agents_md_reminder_shown: defineAgentTelemetryEvent<AgentsMdReminderShownEvent>({
    owner: 'kimi-code',
    comment: 'An AGENTS.md discovery reminder is queued for context injection after a tool call.',
    properties: {
      turn_id: 'Per-agent turn index (main or subagent); pair with agent_id to locate a turn within a session',
      tool_name: 'Registered tool name whose execution discovered the file',
      reminded_count: 'Number of AGENTS.md paths listed in the reminder',
      request_id:
        'Trace id of the LLM request that produced the tool call; absent for non-Kimi protocols',
    },
  }),
  notify_user_nudge_shown: defineAgentTelemetryEvent<NotifyUserNudgeShownEvent>({
    owner: 'kimi-code',
    comment: 'A reminder asking the agent to post a NotifyUser update is queued for context injection.',
    properties: {
      turn_id: 'Per-agent turn index (main or subagent); pair with agent_id to locate a turn within a session; omitted when no turn is active',
      rounds_since_notify: 'Tool-call rounds (assistant steps with tool calls) since the turn started or the last NotifyUser call',
      nudge_index: 'Position of this reminder within the current silent stretch; 1 for the first, higher when earlier reminders went unanswered',
    },
  }),
  notify_user_sent: defineAgentTelemetryEvent<NotifyUserSentEvent>({
    owner: 'kimi-code',
    comment: 'The agent posted a NotifyUser progress update.',
    properties: {
      turn_id: 'Per-agent turn index (main or subagent); pair with agent_id to locate a turn within a session',
      rounds_since_notify: 'Tool-call rounds (assistant steps with tool calls) before this update since the turn started or the previous NotifyUser call',
      after_nudge: 'Whether a NotifyUser reminder was injected since the turn started or the previous NotifyUser call',
      title_chars: 'Length of the update title in UTF-16 code units; the title text itself is not recorded',
      message_chars: 'Length of the update message in UTF-16 code units; the message text itself is not recorded',
      displayed: 'Whether the update was shown to the user; false when the feature was turned off mid-session or the host cannot display updates',
    },
  }),
  todo_list_written: defineAgentTelemetryEvent<TodoListWrittenEvent>({
    owner: 'kimi-code',
    comment: 'The agent replaced or cleared its todo list through the TodoList tool.',
    properties: {
      turn_id: 'Per-agent turn index (main or subagent); pair with agent_id to locate a turn within a session',
      item_count: 'Number of items in the list after the write; 0 when the list was cleared',
      open_count: 'Number of items still pending or in_progress after the write',
      steps_since_write: 'Assistant steps between the previous TodoList write in context and this one; omitted when no earlier write is in context',
      after_reminder: 'Whether a stale todo list reminder was injected since the previous TodoList write',
    },
  }),
  todo_reminder_shown: defineAgentTelemetryEvent<TodoReminderShownEvent>({
    owner: 'kimi-code',
    comment: 'A reminder that the todo list still has open items and has not been updated recently is queued for context injection.',
    properties: {
      turn_id: 'Per-agent turn index (main or subagent); pair with agent_id to locate a turn within a session; omitted when no turn is active',
      steps_since_write: 'Assistant steps since the last TodoList write in context',
      item_count: 'Number of items in the list',
      open_count: 'Number of items still pending or in_progress',
    },
  }),
  todo_turn_ended: defineAgentTelemetryEvent<TodoTurnEndedEvent>({
    owner: 'kimi-code',
    comment: 'A main-agent turn ended while the todo list was non-empty or had changed during the turn.',
    properties: {
      turn_id: 'Per-agent turn index (main or subagent); pair with agent_id to locate a turn within a session',
      reason: 'How the turn ended',
      item_count: 'Number of items in the list when the turn ended; 0 when the list was cleared during the turn',
      open_count: 'Number of items still pending or in_progress when the turn ended',
      updated_in_turn: 'Whether the list changed during this turn',
    },
  }),
  grep_tool_rg_fallback: defineAgentTelemetryEvent<GrepToolRgFallbackEvent>({
    owner: 'kimi-code',
    comment: 'The grep tool falls back when resolving ripgrep.',
    properties: {
      source: 'Where ripgrep was resolved from',
      outcome: 'Whether the fallback resolved or failed',
    },
  }),
  glob_tool_rg_fallback: defineAgentTelemetryEvent<GlobToolRgFallbackEvent>({
    owner: 'kimi-code',
    comment: 'The glob tool falls back when resolving ripgrep.',
    properties: {
      source: 'Where ripgrep was resolved from',
      outcome: 'Whether the fallback resolved or failed',
    },
  }),
  fs_grep_node_fallback: defineTelemetryEvent<FsGrepNodeFallbackEvent>({
    owner: 'kimi-code',
    comment: 'The fs grep path falls back to the node implementation.',
    properties: { reason: 'Why the fallback was taken' },
  }),
  fs_suggest_node_fallback: defineTelemetryEvent<FsSuggestNodeFallbackEvent>({
    owner: 'kimi-code',
    comment: 'The fs suggest path falls back to the node implementation.',
    properties: { reason: 'Why the fallback was taken' },
  }),
  subagent_created: defineTelemetryEvent<SubagentCreatedEvent>({
    owner: 'kimi-code',
    comment: 'A subagent run is created.',
    properties: {
      subagent_name: 'Profile name of the subagent',
      run_in_background: 'Whether the subagent runs in the background',
      agent_id: 'Child agent id',
      parent_agent_id: 'Parent (caller) agent id',
      parent_tool_call_id: "Tool call id of the launching call in the parent agent; '' when not launched from a tool call",
      model: 'Model alias the subagent binds to (secondary-model choice or inherited caller model); omitted when no binding was resolved',
      model_source:
        "How the bound model was chosen: 'inherited' = caller's own model (no pool, or follow_main via inherit), 'secondary_pool' = [secondary_model] pool pick; omitted when no binding resolution happened (e.g. resume)",
      caller_model: "Caller agent's current model alias when the subagent was spawned",
      pool_models:
        "Comma-separated candidate aliases from [secondary_model] including 'inherit' when follow_main is enabled; empty string when no pool is configured",
      pool_size: 'Number of resolved candidates in [secondary_model]; 0 when no pool is configured',
      follow_main: 'Whether [secondary_model].follow_main is enabled on the configured pool',
      in_pool:
        'Whether the bound model is an allowed candidate (true for pool picks, follow_main inherit, and unconfigured pools)',
    },
  }),
  subagent_spawn_failed: defineTelemetryEvent<SubagentSpawnFailedEvent>({
    owner: 'kimi-code',
    comment: 'Subagent model binding or scope creation fails before the subagent run starts.',
    properties: {
      subagent_name: 'Profile name requested for the subagent',
      parent_agent_id: 'Parent (caller) agent id',
      caller_model: "Caller agent's current model alias",
      requested_model: 'Model alias explicitly passed by the caller, if any',
      bound_model: 'Model alias resolved before a later spawn step failed, if any',
      pool_models:
        "Comma-separated candidate aliases from [secondary_model] including 'inherit' when follow_main is enabled; empty string when no pool is configured",
      pool_size: 'Number of resolved candidates in [secondary_model]; 0 when no pool is configured',
      follow_main: 'Whether [secondary_model].follow_main is enabled on the configured pool',
      reason:
        "Bounded failure category: 'out_of_pool', 'model_required', 'model_invalid', 'empty_pool', or 'spawn_failed'",
      error_code: 'Bounded engine error code when available; never contains error message text',
    },
  }),
  subagent_finished: defineTelemetryEvent<SubagentFinishedEvent>({
    owner: 'kimi-code',
    comment: 'A mirrored subagent run reaches a terminal state.',
    properties: {
      subagent_name: 'Profile name of the subagent',
      agent_id: 'Child agent id; joins with subagent_created',
      parent_agent_id: 'Parent (caller) agent id',
      model: 'Model alias bound to the subagent',
      thinking_effort: 'Effective thinking effort of the subagent',
      outcome: 'Terminal run outcome: completed, failed, or cancelled',
      duration_ms: 'Subagent run wall-clock time in milliseconds',
      error_code: 'Bounded engine error code when outcome is failed; never contains error message text',
      input_tokens: 'Total input tokens consumed by the subagent (other + cache read + cache creation)',
      input_cache_read: 'Cache-read input tokens consumed by the subagent',
      input_cache_creation: 'Cache-creation input tokens consumed by the subagent',
      output_tokens: 'Output tokens generated by the subagent',
    },
  }),
  secondary_model_config_saved: defineTelemetryEvent<SecondaryModelConfigSavedEvent>({
    owner: 'kimi-code',
    comment: 'A [secondary_model] configuration save attempt settles.',
    properties: {
      follow_main: 'Whether following the caller model is enabled (including the default empty configuration)',
      models: 'Comma-separated sorted model aliases explicitly listed under [secondary_model.models]; empty string when none',
      providers: 'Comma-separated sorted provider ids listed under [secondary_model.providers]; empty string when none',
      candidate_count: 'Expanded candidate pool size including inherit when applicable; 0 when no pool is configured',
      described_model_count: 'Number of candidate entries with a non-empty description; description text is never recorded',
      has_rule: 'Whether a non-empty selection rule is configured; rule text is never recorded',
      mode: "Configuration shape: 'follow' (no pool), 'single' (1 candidate without follow_main), 'multi' (>=2 candidates), or 'empty' (pool with 0 candidates)",
      outcome: 'Save result: ok or error',
      error_code: 'Bounded error code when outcome is error; never contains error message text',
    },
  }),
  mcp_connected: defineTelemetryEvent<McpConnectedEvent>({
    owner: 'kimi-code',
    comment: 'MCP servers connect at session start.',
    properties: {
      server_count: 'Number of servers connected',
      total_count: 'Total number of configured servers',
    },
  }),
  mcp_failed: defineTelemetryEvent<McpFailedEvent>({
    owner: 'kimi-code',
    comment: 'MCP servers fail to connect at session start.',
    properties: {
      failed_count: 'Number of servers that failed',
      total_count: 'Total number of configured servers',
    },
  }),
  cron_missed: defineTelemetryEvent<CronMissedEvent>({
    owner: 'kimi-code',
    comment: 'Cron tasks fire late after being slept through.',
    properties: { count: 'Number of tasks that missed their fire time' },
  }),
  cron_scheduled: defineTelemetryEvent<CronScheduledEvent>({
    owner: 'kimi-code',
    comment: 'A cron task is scheduled.',
    properties: {
      recurring: 'Whether the task repeats',
      agent_id: 'Agent that scheduled the task; omitted for session-level scheduling',
    },
  }),
  cron_deleted: defineTelemetryEvent<CronDeletedEvent>({
    owner: 'kimi-code',
    comment: 'A cron task is deleted.',
    properties: {
      task_id: 'Cron task id',
      agent_id: 'Agent that deleted the task; omitted for session-level deletion (e.g. stale auto-removal)',
    },
  }),
  cron_fired: defineTelemetryEvent<CronFiredEvent>({
    owner: 'kimi-code',
    comment: 'A cron task fires.',
    properties: {
      recurring: 'Whether the task repeats',
      coalesced_count: 'How many ideal fires collapsed into this delivery',
      stale: 'Whether the task fired past its staleness threshold',
      buffered: 'Whether the fire was buffered while a turn was running',
    },
  }),
  image_compress: defineTelemetryEvent<ImageCompressEvent>({
    owner: 'kimi-code',
    comment: 'An image is compressed before being sent to the model.',
    properties: {
      source: 'Where the image came from',
      outcome: 'Compression outcome',
      input_mime: 'Input MIME type',
      output_mime: 'Output MIME type',
      original_bytes: 'Input size in bytes',
      final_bytes: 'Output size in bytes',
      original_width: 'Input width in pixels',
      original_height: 'Input height in pixels',
      final_width: 'Output width in pixels',
      final_height: 'Output height in pixels',
      exif_transposed: 'Whether EXIF orientation was applied',
      jpeg_quality: 'JPEG quality of the sent image; absent unless the output was re-encoded as JPEG',
      duration_ms: 'Compression wall-clock time in milliseconds',
    },
  }),
  image_crop: defineTelemetryEvent<ImageCropEvent>({
    owner: 'kimi-code',
    comment: 'An image is cropped to a region before being sent to the model.',
    properties: {
      source: 'Where the image came from',
      ok: 'Whether the crop succeeded',
      error_kind: 'Failure category when the crop failed',
      resized: 'Whether the crop was resized',
      original_width: 'Input width in pixels',
      original_height: 'Input height in pixels',
      region_area_ratio: 'Cropped region area relative to the original',
      final_bytes: 'Output size in bytes',
      duration_ms: 'Crop wall-clock time in milliseconds',
    },
  }),
  video_upload: defineAgentTelemetryEvent<VideoUploadEvent>({
    owner: 'kimi-code',
    comment: 'A video is uploaded for the model.',
    properties: {
      model: 'Model the video is uploaded for',
      provider_type: 'Provider protocol type',
      protocol: 'Upload protocol',
      mime_type: 'Video MIME type',
      size_bytes: 'Video size in bytes',
      outcome: 'Upload outcome',
      duration_ms: 'Upload wall-clock time in milliseconds',
      error_type: 'Error class name when the upload failed',
    },
  }),
  file_uploaded: defineAgentTelemetryEvent<FileUploadedEvent>({
    owner: 'kimi-code',
    comment: 'An image or video is uploaded to the provider file API for the model.',
    properties: {
      file_id: 'Provider file id returned by the upload',
      file_name_hash: 'SHA-256 hex digest of the upload basename',
      media_kind: 'Uploaded media kind',
      mime_type: 'Uploaded file MIME type',
      size_bytes: 'Uploaded file size in bytes',
    },
  }),
  session_started: defineTelemetryEvent<SessionStartedEvent>({
    owner: 'kimi-code',
    comment: 'A session becomes active (created, forked, or resumed).',
    properties: {
      resumed: 'Whether the session was resumed from disk',
      source:
        'How the session became active: startup for a new session, fork for a copied session, resume or reclaimed for an existing session',
      experimental_flags:
        'Sorted comma-separated ids of enabled experimental flags, empty when none are enabled',
      experimental_beta:
        'Whether the active host profile enable-all Beta master switch is enabled',
      is_worktree: 'Whether the session runs inside a linked git worktree checkout',
      worktree_origin: 'Whether the worktree is managed by Kimi (product) or created externally; omitted when not a worktree',
    },
  }),
  session_renamed: defineTelemetryEvent<SessionRenamedEvent>({
    owner: 'kimi-code',
    comment: 'The user changes a session title to a different non-empty custom title.',
    properties: {},
  }),
  session_deleted: defineTelemetryEvent<SessionDeletedEvent>({
    owner: 'kimi-code',
    comment: 'A session is permanently deleted from disk.',
    properties: {},
  }),
  session_title_generation_finished: defineTelemetryEvent<SessionTitleGenerationFinishedEvent>({
    owner: 'kimi-code',
    comment: 'An actual session title generation attempt reaches a terminal result.',
    properties: {
      trigger: 'Automatic or explicitly forced manual generation',
      source: 'Conversation excerpt used for generation',
      outcome: 'Generation result; skipped calls for existing titles are not recorded',
      duration_ms: 'Wall-clock time from the generation attempt to its terminal result',
      reason: 'Bounded unavailable or error category',
      error_type: 'Error class name for an unexpected failure',
      title_chars: 'Applied title length in UTF-16 code units; the title text is not recorded',
      title_outcome: 'Whether the generated title was truncated before being applied',
    },
  }),
  session_load_failed: defineTelemetryEvent<SessionLoadFailedEvent>({
    owner: 'kimi-code',
    comment: 'A session resume fails.',
    properties: { reason: 'Error code, error name, or unknown' },
  }),
  wire_repair: defineTelemetryEvent<WireRepairEvent>({
    owner: 'kimi-code',
    comment: 'A corrupted wire journal is truncated to its valid prefix and healed on disk.',
    properties: {
      kind: 'Corruption kind: unparseable middle line or torn final line',
      outcome: 'Whether the on-disk repair succeeded',
      dropped_count: 'Journal lines dropped from the corrupted tail',
      backup_created: 'Whether a first-time .bak backup of the corrupted file was created',
    },
  }),
  first_launch: defineTelemetryEvent<FirstLaunchEvent>({
    owner: 'kimi-code',
    comment: 'The CLI runs for the first time on this device.',
    properties: {},
  }),
  exit: defineTelemetryEvent<ExitEvent>({
    owner: 'kimi-code',
    comment: 'A CLI run exits.',
    properties: { duration_ms: 'Run wall-clock time in milliseconds' },
  }),
  oauth_login_finished: defineTelemetryEvent<OauthLoginFinishedEvent>({
    owner: 'kimi-code',
    comment: 'An OAuth login flow reaches a terminal status.',
    properties: {
      provider: 'OAuth provider name',
      status: 'Terminal status of the login flow',
      duration_ms: 'Login flow wall-clock time in milliseconds',
      already_logged_in:
        'Whether an authenticated result reused cached credentials without a device authorization flow',
      error_type:
        'OAuth error code or error class name when the flow failed; absent on success and user cancellation',
    },
  }),
  logout: defineTelemetryEvent<LogoutEvent>({
    owner: 'kimi-code',
    comment: 'Managed credentials are logged out, reported and flushed before local token removal.',
    properties: {
      provider: 'OAuth provider name',
      trigger:
        'Why the logout happened: user for an explicit logout, revoked for automatic cleanup after business membership revocation',
    },
  }),
  oauth_workspace_switch_finished: defineTelemetryEvent<OauthWorkspaceSwitchFinishedEvent>({
    owner: 'kimi-code',
    comment: 'A managed workspace switch attempt settles.',
    properties: {
      provider: 'OAuth provider name',
      target_type: 'Target workspace kind: personal or business',
      business_id: 'Target business workspace id; empty string when switching to the personal workspace',
      outcome: 'Whether the workspace switch succeeded',
      duration_ms: 'Workspace switch wall-clock time in milliseconds',
      error_type: 'OAuth error code or error class name when the switch failed',
    },
  }),
  oauth_models_refresh_finished: defineTelemetryEvent<OauthModelsRefreshFinishedEvent>({
    owner: 'kimi-code',
    comment: 'A refresh of the managed OAuth provider model catalog finishes.',
    properties: {
      changed_count: 'Number of models added or updated by the refresh',
      unchanged_count: 'Number of models left unchanged',
      failed_count: 'Number of models that failed to refresh',
    },
  }),
  auth_ensure_ready_failed: defineTelemetryEvent<AuthEnsureReadyFailedEvent>({
    owner: 'kimi-code',
    comment: 'Auth readiness check fails before a turn can start.',
    properties: {
      reason: 'Why auth is not ready',
      has_model_override: 'Whether a model override is configured',
    },
  }),
  shell_command_finished: defineAgentTelemetryEvent<ShellCommandFinishedEvent>({
    owner: 'kimi-code',
    comment: 'A shell command execution finishes; this path bypasses the tool executor.',
    properties: {
      duration_ms: 'Execution wall-clock time in milliseconds',
      is_error: 'Whether the execution ended with an error',
      backgrounded: 'Whether the command was sent to the background',
    },
  }),
  agent_create_failed: defineTelemetryEvent<AgentCreateFailedEvent>({
    owner: 'kimi-code',
    comment: 'Agent scope creation fails partway through.',
    properties: {
      agent_id: 'Id of the agent whose creation failed',
      stage: 'Creation stage the failure occurred in',
      error_type: 'Classified error category',
    },
  }),
  session_ended: defineTelemetryEvent<SessionEndedEvent>({
    owner: 'kimi-code',
    comment: 'A session is closed or archived.',
    properties: { reason: 'How the session ended' },
  }),
  web_fetch_fallback: defineTelemetryEvent<WebFetchFallbackEvent>({
    owner: 'kimi-code',
    comment: 'The managed fetch-url provider fails and the call silently falls back to the local fetcher.',
    properties: {
      error_type: 'Classified error category of the managed fetch failure',
      used_api_key: 'Whether a managed access token was obtained before the failure',
    },
  }),
  media_resolve_fallback: defineAgentTelemetryEvent<MediaResolveFallbackEvent>({
    owner: 'kimi-code',
    comment: 'A media part is silently degraded or replaced while resolving model input.',
    properties: {
      kind: 'Media kind being resolved',
      reason: 'Why the media could not be resolved as-is',
      model: 'Model the media was resolved for',
    },
  }),
  llm_request_projection_fallback: defineAgentTelemetryEvent<LlmRequestProjectionFallbackEvent>({
    owner: 'kimi-code',
    comment: 'A rejected LLM request is retried with a degraded context projection.',
    properties: {
      projection: 'Projection policy the request is degraded to',
      error_type: 'Classified error category of the rejection',
      model: 'Model that rejected the request',
      turn_id: 'Per-agent turn index; pair with agent_id to locate a turn within a session',
    },
  }),
  session_index_degraded: defineTelemetryEvent<SessionIndexDegradedEvent>({
    owner: 'kimi-code',
    comment: 'The session index read model degrades to the authoritative directory scan.',
    properties: {
      reason: 'Why the read model degraded',
      degraded_count: 'How many times the read model has degraded so far',
      error_type: 'Classified error category when degradation was caused by an error',
    },
  }),
  session_index_projected: defineTelemetryEvent<SessionIndexProjectedEvent>({
    owner: 'kimi-code',
    comment: 'The session index finishes projecting the sessions directory into the read model.',
    properties: {
      duration_ms: 'Projection wall-clock time in milliseconds',
      session_count: 'Number of sessions projected',
      generation: 'Read model generation after this projection',
    },
  }),
  session_index_mirror_give_up: defineTelemetryEvent<SessionIndexMirrorGiveUpEvent>({
    owner: 'kimi-code',
    comment: 'The session index mirror stops retrying after consecutive write failures.',
    properties: {
      pending_count: 'Number of queued mirror writes left pending',
      consecutive_failures: 'Number of consecutive write failures that triggered the give-up',
    },
  }),
  session_index_prepare_finished: defineTelemetryEvent<SessionIndexPrepareFinishedEvent>({
    owner: 'kimi-code',
    comment: 'A session index prepare run settles or exceeds the caller deadline.',
    properties: {
      outcome: 'How prepare settled: reused a fresh generation, reconciled, projected from scratch, degraded, or exceeded the deadline',
      duration_ms: 'Wall-clock time spent in prepare in milliseconds',
      deadline_ms: 'Caller deadline in milliseconds when one was supplied',
    },
  }),
  session_index_read_fallback: defineTelemetryEvent<SessionIndexReadFallbackEvent>({
    owner: 'kimi-code',
    comment: 'A session index read falls back to scanning authoritative session files, reported once per fallback episode and at most once per minute per reason.',
    properties: {
      operation: 'Read operation that fell back: get, list, list_directory, or count',
      fallback_reason: 'Why the read model could not serve this read',
      duration_ms: 'Wall-clock time spent serving this fallback read in milliseconds',
    },
  }),
  session_index_reconciled: defineTelemetryEvent<SessionIndexReconciledEvent>({
    owner: 'kimi-code',
    comment: 'The session index finishes an incremental reconciliation against authoritative session files.',
    properties: {
      trigger: 'What scheduled the reconciliation: startup, interval, manual, or remove',
      duration_ms: 'Reconciliation wall-clock time in milliseconds',
      scanned_sessions: 'Number of authoritative sessions discovered during reconciliation',
      upserted: 'Number of session rows inserted or updated',
      removed: 'Number of stale session rows deleted',
    },
  }),
  session_index_sqlite_busy: defineTelemetryEvent<SessionIndexSqliteBusyEvent>({
    owner: 'kimi-code',
    comment: 'A SQLite operation hits repeated lock contention (at least 3 retries) or exhausts its busy retry budget.',
    properties: {
      operation: 'SQLite operation that contended on a lock',
      retries: 'Number of busy retries performed',
      duration_ms: 'Wall-clock time including retry backoff in milliseconds',
      exhausted: 'Whether the operation still failed with SQLITE_BUSY after all retries',
    },
  }),
  session_index_sqlite_quarantined: defineTelemetryEvent<SessionIndexSqliteQuarantinedEvent>({
    owner: 'kimi-code',
    comment: 'A confirmed corrupt SQLite session index is quarantined and reopened fresh for rebuild.',
    properties: {
      operation: 'SQLite operation that encountered the corruption',
      duration_ms: 'Wall-clock time to confirm corruption, quarantine, and reopen in milliseconds',
    },
  }),
  session_index_sqlite_slow: defineTelemetryEvent<SessionIndexSqliteSlowEvent>({
    owner: 'kimi-code',
    comment: 'A synchronous SQLite call on the event-loop thread takes at least 200ms to return, reported at most once per minute per operation.',
    properties: {
      operation: 'SQLite operation that ran slowly',
      duration_ms: 'Synchronous call wall-clock duration in milliseconds',
    },
  }),
  session_index_mirror_overflow: defineTelemetryEvent<SessionIndexMirrorOverflowEvent>({
    owner: 'kimi-code',
    comment: 'The session index mirror queue reaches capacity and drops summaries until it drains.',
    properties: {
      pending_count: 'Number of queued mirror summaries at capacity',
    },
  }),
  project_locate_degraded: defineTelemetryEvent<ProjectLocateDegradedEvent>({
    owner: 'kimi-code',
    comment: 'Resolving the implicit project for a directory found a .git entry it could not verify, so the directory stays its own project.',
    properties: { reason: 'Why the checkout was not grouped: unreadable git metadata or a pointer that fails verification' },
  }),
  workspace_trust_changed: defineTelemetryEvent<ProjectTrustChangedEvent>({
    owner: 'kimi-code',
    comment: 'A workspace is trusted or untrusted.',
    properties: { trusted: 'Whether the workspace is now trusted' },
  }),
  workspace_trust_read_failed: defineTelemetryEvent<ProjectTrustReadFailedEvent>({
    owner: 'kimi-code',
    comment: 'Reading the workspace trust record fails and the error is propagated to the caller.',
    properties: { error_type: 'Classified error category' },
  }),
  worktree_setup_finished: defineTelemetryEvent<WorktreeSetupFinishedEvent>({
    owner: 'kimi-code',
    comment:
      'A worktree create or recreate run reaches a terminal state. kap-server SessionWorktreeService covers Desktop and Web (including use_remote, include_local_changes, conflict_count and numeric protocol error_code); Core WorktreeService.create covers CLI -w, /worktree and print mode (detached or branch head_mode and bounded core_error_code). The two paths never run for the same setup.',
    properties: {
      purpose: 'Whether this run created a new worktree or recreated a missing one',
      outcome: 'Terminal setup state: ready, failed, stopped, or local when the session stayed on the project checkout',
      duration_ms: 'Wall-clock time from setup start to its terminal state in milliseconds',
      use_remote: 'Whether the latest remote branch was requested as the base (kap-server)',
      include_local_changes: 'Whether uncommitted local changes were requested to carry over (kap-server)',
      has_include_file: 'Whether the source checkout has a .worktreeinclude file',
      included_files_count: 'Number of ignored files copied from .worktreeinclude; file names are never recorded',
      failed_step: 'Setup step that failed or was stopped',
      failure_kind: 'Classified setup failure kind',
      conflict_count: 'Number of conflicting files when applying local changes failed with a conflict; names are never recorded',
      error_code: 'Numeric KAP protocol error code for kap-server preflight or setup errors',
      head_mode: 'Whether the created worktree checked out a new branch or a detached HEAD (Core/CLI)',
      core_error_code: 'Bounded engine worktree error code for Core/CLI setup failures; raw stderr is never recorded',
    },
  }),
  worktree_action_invoked: defineTelemetryEvent<WorktreeActionInvokedEvent>({
    owner: 'kimi-code',
    comment:
      'A user invokes a recovery or fallback action on a worktree decision card, invalid-worktree card, or CLI failure prompt.',
    properties: {
      action: 'Recovery or fallback action chosen by the user',
      source: 'Surface where the action was invoked: creation decision card, missing/recreate invalid card, or CLI prompt',
      use_remote: 'Effective use_remote option applied to a retry action',
      include_local_changes: 'Effective include_local_changes option applied to a retry action',
    },
  }),
  worktree_remove_finished: defineTelemetryEvent<WorktreeRemoveFinishedEvent>({
    owner: 'kimi-code',
    comment:
      'A worktree removal or keep decision settles from the manage panel, session deletion, CLI exit prompt, or CLI /worktree panel.',
    properties: {
      trigger: 'Surface that initiated the removal flow',
      outcome: 'Settlement result: removed, kept, kept_in_use, failed, or cancelled before removal',
      batch_count: 'Number of worktrees in the user batch action; 1 for single removals',
      delete_branch: 'Whether deleting the associated local branch was requested',
      duration_ms: 'Wall-clock time of the removal attempt in milliseconds; 0 for keep or cancelled decisions',
      worktree_origin: 'Whether the target worktree is managed by Kimi (product) or external',
      has_uncommitted: 'Whether the worktree had uncommitted changes before removal',
      unpushed_commits_bucket: 'Bucketed count of commits unique to the worktree or branch before removal',
      failure_reason: 'Classified removal failure reason',
      error_code: 'Numeric KAP protocol error code when removal failed in kap-server',
    },
  }),
  worktree_entry_selected: defineTelemetryEvent<WorktreeEntrySelectedEvent>({
    owner: 'kimi-code',
    comment: 'A user selects the worktree entry from the new-session environment picker, CLI -w flag, or /worktree command.',
    properties: {
      source: 'Entry surface where worktree mode was selected',
      available: 'Whether the current environment supports worktrees (local git repository)',
    },
  }),
  worktree_resume_relocated: defineTelemetryEvent<WorktreeResumeRelocatedEvent>({
    owner: 'kimi-code',
    comment:
      'Moving or resuming a session switches it between a project checkout and a worktree, falls back from a missing worktree directory, or is rejected for crossing project boundaries.',
    properties: {
      outcome: 'Relocation settlement result',
    },
  }),
} as const;

export type TelemetryEventRegistry = typeof telemetryEventDefinitions;

export type TelemetryEventName = keyof TelemetryEventRegistry;

export type TelemetryEventPayload<K extends TelemetryEventName> =
  TelemetryEventRegistry[K] extends TelemetryEventDefinition<infer P, TelemetryEventContext>
    ? P
    : never;

export type TelemetryEventProperties<K extends TelemetryEventName> =
  TelemetryEventRegistry[K] extends TelemetryEventDefinition<infer P, infer C>
    ? P & (C extends 'agent' ? AgentTelemetryEventContext : object)
    : never;
