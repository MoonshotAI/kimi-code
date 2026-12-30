import { CoreErrors } from '#/_base/errors/codes';
import type { KimiErrorPayload } from '#/_base/errors/serialize';
import { AgentLifecycleErrors } from '#/session/agentLifecycle/errors';
import { AuthErrors } from '#/features/auth/errors';
import { TaskErrors } from '#/features/task/agent/errors';
import { ProtocolErrors } from '#/features/providerCatalog/catalog/protocol/errors';
import { ConfigErrors } from '#/app/config/errors';
import { CapabilityErrors } from '#/app/capability/errors';
import { CronErrors } from '#/features/cron/errors';
import { DebugErrors } from '#/features/debug/errors';
import { EventErrors } from '#/app/event/errors';
import { FileErrors } from '#/app/file/fileService';
import { FsErrors } from '#/project/projectFs/internal/errors';
import { FullCompactionErrors } from '#/features/compaction/errors';
import { GoalErrors } from '#/features/goal/errors';
import { LoopErrors } from '#/agent/loop/errors';
import { ManagedPolicyErrors } from '#/app/managedPolicy/errors';
import { McpErrors } from '#/mcpCore/errors';
import { ModelCatalogErrors } from '#/features/providerCatalog/catalog/model/errors';
import { OsFsErrors } from '#/os/interface/hostFsErrors';
import { OsProcessErrors } from '#/os/interface/hostProcess';
import { PluginErrors } from '#/features/plugin/app/errors';
import { ProfileErrors } from '#/agent/profile/errors';
import { PromptErrors } from '#/agent/prompt/errors';
import { ModelsDevImportErrors } from '#/features/providerCatalog/config/errors';
import { SessionExportErrors } from '#/features/sessionExport/errors';
import { SessionErrors } from '#/session/errors';
import { SkillErrors } from '#/features/skill/catalog/errors';
import { StateErrors } from '#/state/errors';
import { StorageErrors } from '#/persistence/interface/storage';
import { UsageErrors } from '#/features/usage/agent/errors';
import { WebErrors } from '#/features/web/app/errors';
import { WireErrors } from '#/wire/errors';
import { ProjectErrors } from '#/app/project/errors';
import { KimiProjectErrors } from '#/features/project/errors';
import { WorktreeErrors } from '#/features/worktree/app/errors';

export * from '#/_base/errors/codes';
export * from '#/_base/errors/errorMessage';
export * from '#/_base/errors/errors';
export * from '#/_base/errors/serialize';
export * from '#/_base/errors/unexpectedError';
export { AgentLifecycleErrors } from '#/session/agentLifecycle/errors';
export { AuthErrors } from '#/features/auth/errors';
export { TaskErrors } from '#/features/task/agent/errors';
export { ProtocolErrors } from '#/features/providerCatalog/catalog/protocol/errors';
export { ConfigErrors } from '#/app/config/errors';
export { CapabilityErrors } from '#/app/capability/errors';
export { CronErrors } from '#/features/cron/errors';
export { DebugErrors } from '#/features/debug/errors';
export { FileErrors } from '#/app/file/fileService';
export { FsErrors } from '#/project/projectFs/internal/errors';
export { FullCompactionErrors } from '#/features/compaction/errors';
export { GoalErrors } from '#/features/goal/errors';
export { LoopErrors } from '#/agent/loop/errors';
export { ManagedPolicyErrors } from '#/app/managedPolicy/errors';
export { McpErrors } from '#/mcpCore/errors';
export { ModelCatalogErrors } from '#/features/providerCatalog/catalog/model/errors';
export { OsFsErrors } from '#/os/interface/hostFsErrors';
export { OsProcessErrors } from '#/os/interface/hostProcess';
export { PluginErrors } from '#/features/plugin/app/errors';
export { ProfileErrors } from '#/agent/profile/errors';
export { PromptErrors } from '#/agent/prompt/errors';
export { ModelsDevImportErrors } from '#/features/providerCatalog/config/errors';
export { SessionExportErrors } from '#/features/sessionExport/errors';
export { SessionErrors } from '#/session/errors';
export { SkillErrors } from '#/features/skill/catalog/errors';
export { StorageErrors } from '#/persistence/interface/storage';
export { UsageErrors } from '#/features/usage/agent/errors';
export { WebErrors } from '#/features/web/app/errors';
export { WireErrors } from '#/wire/errors';
export { ProjectErrors } from '#/app/project/errors';
export { KimiProjectErrors } from '#/features/project/errors';
export { WorktreeErrors } from '#/features/worktree/app/errors';
export { EventErrors } from '#/app/event/errors';
export { StateErrors } from '#/state/errors';

export const ErrorCodes = {
  ...CoreErrors.codes,
  ...AgentLifecycleErrors.codes,
  ...AuthErrors.codes,
  ...TaskErrors.codes,
  ...ProtocolErrors.codes,
  ...ConfigErrors.codes,
  ...CapabilityErrors.codes,
  ...CronErrors.codes,
  ...DebugErrors.codes,
  ...FileErrors.codes,
  ...FsErrors.codes,
  ...FullCompactionErrors.codes,
  ...GoalErrors.codes,
  ...LoopErrors.codes,
  ...ManagedPolicyErrors.codes,
  ...McpErrors.codes,
  ...ModelCatalogErrors.codes,
  ...OsFsErrors.codes,
  ...OsProcessErrors.codes,
  ...PluginErrors.codes,
  ...ProfileErrors.codes,
  ...PromptErrors.codes,
  ...ModelsDevImportErrors.codes,
  ...SessionExportErrors.codes,
  ...SessionErrors.codes,
  ...SkillErrors.codes,
  ...StorageErrors.codes,
  ...UsageErrors.codes,
  ...WebErrors.codes,
  ...WireErrors.codes,
  ...ProjectErrors.codes,
  ...KimiProjectErrors.codes,
  ...WorktreeErrors.codes,
  ...EventErrors.codes,
  ...StateErrors.codes,
} as const;

export type ErrorCode = (typeof ErrorCodes)[keyof typeof ErrorCodes];

export type KimiErrorCode =
  | 'config.invalid'
  | 'config.persist_blocked'
  | 'session.not_found'
  | 'session.already_exists'
  | 'session.id_invalid'
  | 'session.id_required'
  | 'session.id_empty'
  | 'session.title_empty'
  | 'session.state_not_found'
  | 'session.state_invalid'
  | 'session.fork_active_turn'
  | 'session.occupied'
  | 'session.stale'
  | 'session.undo_unavailable'
  | 'session.export_not_found'
  | 'session.export_missing_version'
  | 'session.export_output_conflict'
  | 'session.export_too_large'
  | 'session.closed'
  | 'session.permission_mode_invalid'
  | 'session.thinking_empty'
  | 'session.model_empty'
  | 'session.plan_mode_invalid'
  | 'session.approval_handler_error'
  | 'session.question_handler_error'
  | 'session.init_failed'
  | 'agent.not_found'
  | 'agent.already_exists'
  | 'agent.already_running'
  | 'agent.not_a_subagent'
  | 'agent.not_owned'
  | 'agent.type_not_allowed'
  | 'agent.not_closable'
  | 'agent.max_tokens_exceeded'
  | 'turn.agent_busy'
  | 'turn.not_continuable'
  | 'goal.already_exists'
  | 'goal.not_found'
  | 'goal.objective_empty'
  | 'goal.objective_too_long'
  | 'goal.status_invalid'
  | 'goal.metadata_reserved'
  | 'goal.not_resumable'
  | 'goal.unsupported_agent'
  | 'model.not_configured'
  | 'model.config_invalid'
  | 'profile.thinking_alias_conflict'
  | 'profile.unknown'
  | 'profile.already_bound'
  | 'profile.not_bound'
  | 'model.not_found'
  | 'auth.login_required'
  | 'auth.provisioning_required'
  | 'auth.token_missing'
  | 'auth.token_unauthorized'
  | 'auth.model_not_resolved'
  | 'context.overflow'
  | 'loop.max_steps_exceeded'
  | 'managed_policy.invalid'
  | 'managed_policy.blocked'
  | 'provider.api_error'
  | 'provider.filtered'
  | 'provider.rate_limit'
  | 'provider.auth_error'
  | 'provider.connection_error'
  | 'provider.overloaded'
  | 'provider.not_found'
  | 'skill.not_found'
  | 'skill.type_unsupported'
  | 'skill.name_empty'
  | 'skill.parse_failed'
  | 'records.write_failed'
  | 'compaction.failed'
  | 'compaction.unable'
  | 'task.task_id_empty'
  | 'task.limit_exceeded'
  | 'usage.turn_id_conflict'
  | 'mcp.server_not_found'
  | 'mcp.server_disabled'
  | 'mcp.startup_failed'
  | 'mcp.tool_name_collision'
  | 'mcp.oauth_failed'
  | 'message.not_found'
  | 'plugin.not_found'
  | 'plugin.load_failed'
  | 'plugin.catalog_changed'
  | 'request.invalid'
  | 'request.work_dir_required'
  | 'request.prompt_input_empty'
  | 'prompt.id_conflict'
  | 'prompt.not_found'
  | 'session.busy'
  | 'shell.git_bash_not_found'
  | 'workspace.not_found'
  | 'project.not_found'
  | 'project.state_invalid'
  | 'project.role_not_found'
  | 'project.worktree_not_found'
  | 'project.worktree_owned'
  | 'project.merge_blocked'
  | 'project.script_changed'
  | 'project.thread_not_found'
  | 'worktree.not_git_repo'
  | 'worktree.no_commits'
  | 'worktree.base_not_found'
  | 'worktree.invalid_name'
  | 'worktree.already_exists'
  | 'worktree.git_failed'
  | 'worktree.include_failed'
  | 'worktree.cancelled'
  | 'worktree.not_found'
  | 'worktree.has_uncommitted'
  | 'worktree.has_unique_commits'
  | 'worktree.in_use'
  | 'file.not_found'
  | 'file.too_large'
  | 'fs.path_not_found'
  | 'fs.permission_denied'
  | 'fs.path_escapes'
  | 'fs.is_directory'
  | 'fs.is_binary'
  | 'fs.too_large'
  | 'fs.already_exists'
  | 'fs.too_many_results'
  | 'fs.grep_timeout'
  | 'fs.git_unavailable'
  | 'fs.directory_not_found'
  | 'os.fs.not_found'
  | 'os.fs.is_directory'
  | 'os.fs.not_directory'
  | 'os.fs.already_exists'
  | 'os.fs.permission_denied'
  | 'os.fs.not_empty'
  | 'os.fs.unavailable'
  | 'os.fs.unknown'
  | 'os.process.spawn_failed'
  | 'os.process.kill_failed'
  | 'storage.not_found'
  | 'storage.decode_failed'
  | 'storage.corrupted'
  | 'storage.io_failed'
  | 'storage.locked'
  | 'storage.permission_denied'
  | 'storage.disk_full'
  | 'wire.duplicate_op'
  | 'wire.cycle'
  | 'wire.unknown_record'
  | 'wire.migration_missing'
  | 'wire.version_too_low'
  | 'cron.expression_invalid'
  | 'web.invalid_url'
  | 'web.private_address'
  | 'web.fetch_failed'
  | 'validation.failed'
  | 'not_implemented'
  | 'internal';

export interface ErrorEvent {
  readonly type: 'error';
  readonly code: KimiErrorCode;
  readonly message: string;
  readonly name?: string;
  readonly details?: Record<string, unknown>;
  readonly retryable: boolean;
  readonly cause?: KimiErrorPayload;
}

export interface WarningEvent {
  readonly type: 'warning';
  readonly message: string;
  readonly code?: string;
}
