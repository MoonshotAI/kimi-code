import type { MissingDirectoryDetails } from '#/session/additionalDirs/sessionWarnings';
import type { SessionPendingInteraction, SessionTurnOutcome } from '#/session/sessionActivity/sessionActivity';

export interface SessionWarning {
  code: string;
  message: string;
  severity: 'info' | 'warning' | 'error';
  details?: MissingDirectoryDetails;
}

export interface SessionWarningsResponse {
  warnings: SessionWarning[];
}

export type PromptThinking = string;

export type PromptPermissionMode = 'manual' | 'yolo' | 'auto';

export type SessionMetadata = {
  cwd: string;
} & {
  [key: string]: unknown;
};

export interface SessionAgentConfig {
  model: string;
  thinking?: PromptThinking;
  permission_mode?: PromptPermissionMode;
  plan_mode?: boolean;
  swarm_mode?: boolean;
  tower_mode?: boolean;
  tower_base?: string;
  plugin_dev_mode?: boolean;
  goal_objective?: string;
  goal_control?: 'pause' | 'resume' | 'cancel' | 'edit';
}

export type SessionAgentConfigPartial = Partial<SessionAgentConfig>;

export interface PermissionRuleMatcher {
  kind: 'command_prefix' | 'path_glob' | 'exact_input' | 'always';
  value?: string;
}

export interface PermissionRule {
  id: string;
  tool_name: string;
  matcher?: PermissionRuleMatcher;
  decision: 'approved';
  created_at: string;
  created_by: 'user' | 'agent';
}

export interface UpdateSessionProfileRequest {
  title?: string;
  metadata?: Partial<SessionMetadata>;
  agent_config?: SessionAgentConfigPartial;
}

export interface SessionUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_creation_tokens: number;
  total_cost_usd?: number;
  context_tokens: number;
  context_limit?: number;
  turn_count?: number;
}

export interface Session {
  id: string;
  workspace_id: string;
  title: string;
  created_at: string;
  updated_at: string;
  busy: boolean;
  main_turn_active?: boolean;
  pending_interaction?: SessionPendingInteraction;
  last_turn_reason?: SessionTurnOutcome;
  archived?: boolean;
  archived_at?: string;
  current_prompt_id?: string;
  last_prompt?: string;
  metadata: SessionMetadata;
  agent_config: SessionAgentConfig;
  usage: SessionUsage;
  permission_rules: PermissionRule[];
  message_count: number;
  last_seq: number;
}

export interface SessionCreatedEvent {
  readonly type: 'event.session.created';
  readonly session: Session;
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
  readonly pending_interaction?: SessionPendingInteraction;
  readonly last_turn_reason?: SessionTurnOutcome;
}
