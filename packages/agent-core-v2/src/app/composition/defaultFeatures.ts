import type { ServiceClassRecipe } from '#/_base/di/fiber';
import { AgentProfileFeature } from '#/features/agentProfile/agentProfileFeature';
import { AuthFeature } from '#/features/auth/authFeature';
import { AutoReviewFeature } from '#/features/autoReview/autoReviewFeature';
import { BashFeature } from '#/features/bash/bashFeature';
import { BrowserPolicyFeature } from '#/features/browserPolicy/browserPolicyFeature';
import { BtwFeature } from '#/features/btw/btwFeature';
import { CompactionFeature } from '#/features/compaction/compactionFeature';
import { CronFeature } from '#/features/cron/cronFeature';
import { DateChangeFeature } from '#/features/dateChange/dateChangeFeature';
import { DebugFeature } from '#/features/debug/debugFeature';
import { DebugEventsFeature } from '#/features/debugEvents/debugEventsFeature';
import { EditFeature } from '#/features/edit/editFeature';
import { ExternalHooksFeature } from '#/features/externalHooks/externalHooksFeature';
import { FeedbackFeature } from '#/features/feedback/feedbackFeature';
import { FileHistoryFeature } from '#/features/fileHistory/fileHistoryFeature';
import { FilesFeature } from '#/features/files/filesFeature';
import { GoalFeature } from '#/features/goal/goalFeature';
import { InteractionFeature } from '#/features/interaction/interactionFeature';
import { InterruptionReminderFeature } from '#/features/interruptionReminder/interruptionReminderFeature';
import { ManagedPolicyFeature } from '#/features/managedPolicy/managedPolicyFeature';
import { McpFeature } from '#/features/mcp/mcpFeature';
import { MediaFeature } from '#/features/media/mediaFeature';
import { NotifyFeature } from '#/features/notify/notifyFeature';
import { PermissionFeature } from '#/features/permission/permissionFeature';
import { PlanFeature } from '#/features/plan/planFeature';
import { PluginFeature } from '#/features/plugin/pluginFeature';
import { PromptPredictionFeature } from '#/features/promptPrediction/promptPredictionFeature';
import { ProviderCatalogFeature } from '#/features/providerCatalog/providerCatalogFeature';
import { ReminderFeature } from '#/features/reminder/reminderFeature';
import { SessionExportFeature } from '#/features/sessionExport/sessionExportFeature';
import { SessionInitFeature } from '#/features/sessionInit/sessionInitFeature';
import { SessionTitleFeature } from '#/features/sessionTitle/sessionTitleFeature';
import { ServiceRegionFeature } from '#/features/serviceRegion/serviceRegionFeature';
import { SkillFeature } from '#/features/skill/skillFeature';
import { SubagentFeature } from '#/features/subagent/subagentFeature';
import { SystemPromptFeature } from '#/features/systemPrompt/systemPromptFeature';
import { SwarmFeature } from '#/features/swarm/swarmFeature';
import { TaskFeature } from '#/features/task/taskFeature';
import { TodoFeature } from '#/features/todo/todoFeature';
import { TokenCountingFeature } from '#/features/tokenCounting/tokenCountingFeature';
import { ToolSelectFeature } from '#/features/toolSelect/toolSelectFeature';
import { TowerFeature } from '#/features/tower/towerFeature';
import { UsageFeature } from '#/features/usage/usageFeature';
import { WebFeature } from '#/features/web/webFeature';
import { WorktreeFeature } from '#/features/worktree/worktreeFeature';

export const defaultFeatures: readonly ServiceClassRecipe[] = [
  ManagedPolicyFeature,
  PermissionFeature,
  TowerFeature,
  SessionTitleFeature,
  ProviderCatalogFeature,
  DebugFeature,
  SkillFeature,
  BtwFeature,
  PromptPredictionFeature,
  DateChangeFeature,
  PlanFeature,
  PluginFeature,
  FileHistoryFeature,
  ExternalHooksFeature,
  DebugEventsFeature,
  SwarmFeature,
  SubagentFeature,
  GoalFeature,
  TaskFeature,
  UsageFeature,
  ToolSelectFeature,
  CronFeature,
  SessionExportFeature,
  InteractionFeature,
  WorktreeFeature,
  AuthFeature,
  FeedbackFeature,
  WebFeature,
  ReminderFeature,
  TokenCountingFeature,
  InterruptionReminderFeature,
  SessionInitFeature,
  TodoFeature,
  NotifyFeature,
  AutoReviewFeature,
  CompactionFeature,
  McpFeature,
  ServiceRegionFeature,
  MediaFeature,
  BrowserPolicyFeature,
  SystemPromptFeature,
  AgentProfileFeature,
  FilesFeature,
  EditFeature,
  BashFeature,
];
