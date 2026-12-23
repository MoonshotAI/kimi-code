import type { CompactionBlockedEvent, CompactionCancelledEvent, CompactionCompletedEvent, CompactionScheduleChangedEvent, CompactionStartedEvent } from '#/features/compaction/compactionOps';
import type { TurnStartedEvent, TurnStepCompletedEvent, TurnStepInterruptedEvent, TurnStepRetryingEvent, TurnStepStartedEvent, TurnStepStreamResetEvent, AssistantDeltaEvent, ThinkingDeltaEvent } from '#/agent/loop/turnEvents';
import type { TurnEndedEvent } from '#/agent/loop/turnOps';
import type { PluginCommandActivatedEvent } from '#/features/plugin/agent/pluginCommand/pluginCommand';
import type { PromptAbortedEvent, PromptCompletedEvent, PromptQueuedEvent, PromptSteeredEvent, PromptSubmittedEvent } from '#/agent/prompt/promptEvents';
import type { EnvironmentStatusChangedEvent } from '#/agent/environmentBinding/environmentEvents';
import type { BackgroundTaskStartedEvent, BackgroundTaskTerminatedEvent, TaskStartedEvent, TaskTerminatedEvent } from '#/features/task/agent/types';
import type {
  McpServerStatusEvent,
  ShellCompletedEvent,
  ShellOutputEvent,
  ShellStartedEvent,
  ToolCallDeltaEvent,
  ToolCallStartedEvent,
  ToolListUpdatedEvent,
  ToolUpdatedEvent,
  ToolResultEventPayload,
} from '#/agent/toolExecutor/toolExecutorEvents';
import type { AgentStatusUpdatedEvent } from '#/features/usage/agent/usageEvents';
import type { CapabilityChangedEvent } from '#/app/capability/capabilityEvents';
import type { ConfigChangedEvent, ConfigWarningEvent } from '#/app/config/configEvents';
import type { ModelCatalogChangedEvent } from '#/features/providerCatalog/config/discovery';
import type { PluginChangedEvent } from '#/features/plugin/app/pluginEvents';
import type { SessionCreatedEvent, SessionStatusChangedEvent, SessionWorkChangedEvent } from '#/app/sessionLegacy/sessionProtocol';
import type { ProjectCreatedEvent, ProjectDeletedEvent, ProjectUpdatedEvent } from '#/app/project/projectProtocol';
import type { AutoReviewCompletedEvent } from '#/features/autoReview/autoReviewEvents';
import type { CronFiredEvent } from '#/features/cron/cronOps';
import type { HookResultEvent } from '#/features/externalHooks/agent/agentExternalHooksService';
import type { GoalUpdatedEvent } from '#/features/goal/goalOps';
import type { SkillActivatedEvent } from '#/features/skill/skillOps';
import type { SubagentSuspendedEvent } from '#/features/swarm/session/sessionSwarmService';
import type { SessionMetaUpdatedEvent } from '#/session/sessionMetadata/sessionMetaEvents';
import type { SubagentCancelledEvent, SubagentCompletedEvent, SubagentFailedEvent, SubagentSpawnedEvent, SubagentStartedEvent } from '#/features/subagent/session/mirrorAgentRun';

import type { ErrorEvent, WarningEvent } from './errors';

export interface ToolResultEvent extends Omit<ToolResultEventPayload, 'agentId'> {
  readonly type: 'tool.result';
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
