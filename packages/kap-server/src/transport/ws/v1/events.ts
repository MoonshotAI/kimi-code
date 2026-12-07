import type { UsageStatus } from '@moonshot-ai/agent-core-v2';
import type { PermissionMode } from '@moonshot-ai/agent-core-v2/contract';
import type { z } from 'zod';

import type { agentEventSchema, HostSnapshot } from '../../../protocol/events-zod';
import type { MessageContent } from '../../../protocol/message';
import type { ConfigResponse } from '../../../protocol/rest-config';
import type { Session, SessionPendingInteraction } from '../../../protocol/session';
import type { Project } from '../../../protocol/workspace';

export interface AgentStatusUpdatedEvent {
  readonly type: 'agent.status.updated';
  readonly model?: string;
  readonly thinkingEffort?: string;
  readonly contextTokens?: number;
  readonly maxContextTokens?: number;
  readonly contextUsage?: number;
  readonly planMode?: boolean;
  readonly specMode?: boolean;
  readonly specGoal?: { readonly phase: string; readonly round: number };
  readonly swarmMode?: boolean;
  readonly helloWorldMode?: boolean;
  readonly helloWorldStage?: string;
  readonly towerMode?: boolean;
  readonly permission?: PermissionMode;
  readonly usage?: UsageStatus;
}

export interface AgentCreatedEvent {
  readonly type: 'agent.created';
}

export interface AgentDisposedEvent {
  readonly type: 'agent.disposed';
}

export interface SessionMetaUpdatedEvent {
  readonly type: 'session.meta.updated';
  readonly title?: string;
  readonly patch?: Record<string, unknown>;
}

export interface SessionCreatedEvent {
  readonly type: 'event.session.created';
  readonly session: Session;
}

export interface SessionArchivedEvent {
  readonly type: 'event.session.archived';
  readonly workspace_id: string;
}

export interface SessionRestoredEvent {
  readonly type: 'event.session.restored';
  readonly workspace_id: string;
}

export interface SessionDeletedEvent {
  readonly type: 'event.session.deleted';
  readonly workspace_id: string;
}

export interface WorkspaceCreatedEvent {
  readonly type: 'event.workspace.created';
  readonly workspace: Project;
}

export interface WorkspaceUpdatedEvent {
  readonly type: 'event.workspace.updated';
  readonly workspace: Project;
}

export interface WorkspaceDeletedEvent {
  readonly type: 'event.workspace.deleted';
  readonly workspace_id: string;
  readonly root: string;
}

export interface SessionWorkChangedEvent {
  readonly type: 'event.session.work_changed';
  readonly busy: boolean;
  readonly main_turn_active?: boolean;
  readonly pending_interaction?: SessionPendingInteraction;
  readonly last_turn_reason?: 'completed' | 'cancelled' | 'failed';
  readonly external_owner?:
    | {
        readonly client_identity: string;
        readonly client_display_name?: string;
        readonly pid: number;
      }
    | null;
}

type LegacySessionStatus =
  | 'idle'
  | 'running'
  | 'awaiting_approval'
  | 'awaiting_question'
  | 'aborted';

export interface SessionStatusChangedEvent {
  readonly type: 'event.session.status_changed';
  readonly status: LegacySessionStatus;
  readonly previous_status: LegacySessionStatus;
  readonly current_prompt_id?: string;
}

export interface ConfigChangedEvent {
  readonly type: 'event.config.changed';
  readonly changedFields: string[];
  readonly config: ConfigResponse;
}

export interface ConfigWarningItem {
  readonly domain?: string;
  readonly message: string;
}

export interface ConfigWarningEvent {
  readonly type: 'event.config.warning';
  readonly warnings: readonly ConfigWarningItem[];
}

export interface ModelCatalogRefreshChange {
  readonly provider_id: string;
  readonly provider_name: string;
  readonly added: number;
  readonly removed: number;
}

export interface ModelCatalogRefreshFailure {
  readonly provider: string;
  readonly reason: string;
}

export interface ModelCatalogRetiredDefault {
  readonly from: string;
  readonly to: string;
  readonly from_display_name: string;
}

export interface ModelCatalogChangedEvent {
  readonly type: 'event.model_catalog.changed';
  readonly changed: readonly ModelCatalogRefreshChange[];
  readonly unchanged: readonly string[];
  readonly failed: readonly ModelCatalogRefreshFailure[];
  readonly retired_default?: ModelCatalogRetiredDefault;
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
  };
}

export interface HostChangedEvent {
  readonly type: 'event.host.changed';
  readonly hosts: readonly HostSnapshot[];
}

export interface PromptSubmittedEvent {
  readonly type: 'prompt.submitted';
  readonly promptId: string;
  readonly userMessageId: string;
  readonly status: 'running' | 'queued' | 'blocked';
  readonly content: readonly MessageContent[];
  readonly createdAt: string;
}

export type TaskLifecycleStatus =
  | 'running'
  | 'completed'
  | 'failed'
  | 'timed_out'
  | 'killed'
  | 'lost';

export interface TaskInfoBase {
  readonly taskId: string;
  readonly description: string;
  readonly status: TaskLifecycleStatus;
  readonly detached?: boolean;
  readonly startedAt: number;
  readonly endedAt: number | null;
  readonly stopReason?: string;
  readonly terminalNotificationSuppressed?: boolean;
  readonly timeoutMs?: number;
  readonly outputPath?: string;
}

export interface ProcessTaskInfo extends TaskInfoBase {
  readonly kind: 'process';
  readonly command: string;
  readonly pid: number;
  readonly exitCode: number | null;
}

export interface AgentTaskInfo extends TaskInfoBase {
  readonly kind: 'agent';
  readonly agentId?: string;
  readonly subagentType?: string;
}

export interface QuestionTaskInfo extends TaskInfoBase {
  readonly kind: 'question';
  readonly questionCount: number;
  readonly toolCallId?: string;
}

export type TaskInfo = ProcessTaskInfo | AgentTaskInfo | QuestionTaskInfo;

export interface BackgroundTaskStartedEvent {
  readonly type: 'background.task.started';
  readonly info: TaskInfo;
}

export interface BackgroundTaskTerminatedEvent {
  readonly type: 'background.task.terminated';
  readonly info: TaskInfo;
}

type CoreStreamEvent = z.infer<typeof agentEventSchema>;

export interface UiPreferencesGlobalEvent {
  readonly type: 'ui_preferences';
  readonly revision: number;
  readonly changed: Readonly<Record<string, unknown>>;
  readonly client_id?: string;
}

export type AgentEvent =
  | CoreStreamEvent
  | AgentStatusUpdatedEvent
  | AgentCreatedEvent
  | AgentDisposedEvent
  | SessionMetaUpdatedEvent
  | SessionCreatedEvent
  | SessionArchivedEvent
  | SessionRestoredEvent
  | SessionDeletedEvent
  | WorkspaceCreatedEvent
  | WorkspaceUpdatedEvent
  | WorkspaceDeletedEvent
  | SessionWorkChangedEvent
  | SessionStatusChangedEvent
  | ConfigChangedEvent
  | ConfigWarningEvent
  | ModelCatalogChangedEvent
  | PluginChangedEvent
  | CapabilityChangedEvent
  | HostChangedEvent
  | PromptSubmittedEvent
  | BackgroundTaskStartedEvent
  | BackgroundTaskTerminatedEvent
  | UiPreferencesGlobalEvent;

export type Event = AgentEvent & { agentId: string; sessionId: string; readonly time?: number };

export const VOLATILE_EVENT_TYPES = [
  'assistant.delta',
  'thinking.delta',
  'tool.call.delta',
  'tool.progress',
  'shell.output',
  'shell.started',
  'shell.completed',
  'agent.status.updated',
  'event.capability.changed',
] as const;

export type VolatileEventType = (typeof VOLATILE_EVENT_TYPES)[number];

const volatileEventTypeSet: ReadonlySet<string> = new Set(VOLATILE_EVENT_TYPES);

export function isVolatileEventType(type: string): type is VolatileEventType {
  return volatileEventTypeSet.has(type);
}
