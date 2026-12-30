import { describe, expect, it } from 'vitest';

import type { Event as EngineEvent } from '@moonshot-ai/agent-core-v2/events';
import type { AgentReplayRecordPayload as EngineReplayPayload } from '@moonshot-ai/agent-core-v2/agent/replayBuilder/types';
import type { AgentStatusUpdatedEvent as EngineAgentStatusUpdatedEvent } from '@moonshot-ai/agent-core-v2/features/usage/agent/usageEvents';
import type { UsageStatus as EngineUsageStatus } from '@moonshot-ai/agent-core-v2/features/usage/agent/usage';
import type {
  AssistantDeltaEvent as EngineAssistantDeltaEvent,
  ThinkingDeltaEvent as EngineThinkingDeltaEvent,
  TurnStartedEvent as EngineTurnStartedEvent,
  TurnStepCompletedEvent as EngineTurnStepCompletedEvent,
  TurnStepInterruptedEvent as EngineTurnStepInterruptedEvent,
  TurnStepRetryingEvent as EngineTurnStepRetryingEvent,
  TurnStepStartedEvent as EngineTurnStepStartedEvent,
  TurnStepStreamResetEvent as EngineTurnStepStreamResetEvent,
} from '@moonshot-ai/agent-core-v2/agent/loop/turnEvents';
import type { TurnEndedEvent as EngineTurnEndedEvent } from '@moonshot-ai/agent-core-v2/agent/loop/turnOps';
import type {
  McpServerStatusEvent as EngineMcpServerStatusEvent,
  ToolCallDeltaEvent as EngineToolCallDeltaEvent,
  ToolCallStartedEvent as EngineToolCallStartedEvent,
  ToolListUpdatedEvent as EngineToolListUpdatedEvent,
  ToolUpdatedEvent as EngineToolUpdatedEvent,
} from '@moonshot-ai/agent-core-v2/agent/toolExecutor/toolExecutorEvents';
import type { HookResultEvent as EngineHookResultEvent } from '@moonshot-ai/agent-core-v2/features/externalHooks/agent/agentExternalHooksService';
import type { AutoReviewCompletedEvent as EngineAutoReviewCompletedEvent } from '@moonshot-ai/agent-core-v2/features/autoReview/autoReviewEvents';
import type { SkillActivatedEvent as EngineSkillActivatedEvent } from '@moonshot-ai/agent-core-v2/features/skill/skillOps';
import type { ToolInputDisplay as EngineToolInputDisplay } from '@moonshot-ai/agent-core-v2/tool/toolInputDisplay';
import type { ContextMessage as EngineContextMessage } from '@moonshot-ai/agent-core-v2/agent/contextMemory/types';
import type { McpOAuthAuthorizationUrlUpdateData as EngineMcpOAuthData } from '@moonshot-ai/agent-core-v2/features/mcp/agent/tools/auth';
import type {
  ContentPart as EngineContentPart,
  Role as EngineRole,
  ToolCall as EngineToolCall,
} from '@moonshot-ai/agent-core-v2/human/message';
import type { Message as EngineSdkMessage } from '@moonshot-ai/agent-core-v2/wire/message';
import type { ThinkingEffort as EngineThinkingEffort } from '@moonshot-ai/core/llm/request';

import type { Event as SdkEvent } from '#/events';
import type { ContextMessage as SdkContextMessage, PromptOrigin as SdkPromptOrigin } from '#/context';
import type { AgentReplayRecordPayload as SdkReplayPayload } from '#/replay';
import type * as Own from '../src/v1-dto';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2)
  ? ((<T>() => T extends B ? 1 : 2) extends (<T>() => T extends A ? 1 : 2) ? true : false)
  : false;
type Assert<T extends true> = T;

type _Event = Assert<Equal<Own.Event, EngineEvent>>;
type _PublicEvent = Assert<Equal<SdkEvent, EngineEvent>>;
type _UsageStatus = Assert<Equal<Own.UsageStatus, EngineUsageStatus>>;
type _TurnEnded = Assert<Equal<Own.TurnEndedEvent, EngineTurnEndedEvent>>;
type _TurnStarted = Assert<Equal<Own.TurnStartedEvent, EngineTurnStartedEvent>>;
type _StepStarted = Assert<Equal<Own.TurnStepStartedEvent, EngineTurnStepStartedEvent>>;
type _StepCompleted = Assert<Equal<Own.TurnStepCompletedEvent, EngineTurnStepCompletedEvent>>;
type _StepRetrying = Assert<Equal<Own.TurnStepRetryingEvent, EngineTurnStepRetryingEvent>>;
type _StepInterrupted = Assert<Equal<Own.TurnStepInterruptedEvent, EngineTurnStepInterruptedEvent>>;
type _StepStreamReset = Assert<Equal<Own.TurnStepStreamResetEvent, EngineTurnStepStreamResetEvent>>;
type _AssistantDelta = Assert<Equal<Own.AssistantDeltaEvent, EngineAssistantDeltaEvent>>;
type _ThinkingDelta = Assert<Equal<Own.ThinkingDeltaEvent, EngineThinkingDeltaEvent>>;
type _AgentStatus = Assert<Equal<Own.AgentStatusUpdatedEvent, EngineAgentStatusUpdatedEvent>>;
type _ToolCallStarted = Assert<Equal<Own.ToolCallStartedEvent, EngineToolCallStartedEvent>>;
type _ToolCallDelta = Assert<Equal<Own.ToolCallDeltaEvent, EngineToolCallDeltaEvent>>;
type _ToolUpdated = Assert<Equal<Own.ToolUpdatedEvent, EngineToolUpdatedEvent>>;
type _ToolListUpdated = Assert<Equal<Own.ToolListUpdatedEvent, EngineToolListUpdatedEvent>>;
type _McpServerStatus = Assert<Equal<Own.McpServerStatusEvent, EngineMcpServerStatusEvent>>;
type _HookResult = Assert<Equal<Own.HookResultEvent, EngineHookResultEvent>>;
type _AutoReview = Assert<Equal<Own.AutoReviewCompletedEvent, EngineAutoReviewCompletedEvent>>;
type _SkillActivated = Assert<Equal<Own.SkillActivatedEvent, EngineSkillActivatedEvent>>;
type _ToolInputDisplay = Assert<Equal<Own.ToolInputDisplay, EngineToolInputDisplay>>;
type _ReplayNonMessage = Assert<Equal<Own.NonMessageReplayRecordPayload, Exclude<EngineReplayPayload, { type: 'message' | 'config_updated' }>>>;
type _SdkReplayCoversEngine = Assert<
  (Exclude<EngineReplayPayload, { type: 'message' }> | { type: 'message'; message: SdkContextMessage; turnId?: number }) extends SdkReplayPayload
    ? true
    : false
>;
type _SdkContextCoversEngine = Assert<
  (Omit<Extract<EngineContextMessage, { role: 'system' | 'user' | 'tool' }>, 'toolCalls'> & { readonly toolCalls: EngineToolCall[] }) extends SdkContextMessage
    ? (Extract<EngineContextMessage, { role: 'assistant' }> extends SdkContextMessage ? true : false)
    : false
>;
type _PromptOriginHasBackgroundTask = Assert<Extract<SdkPromptOrigin, { kind: 'background_task' }> extends never ? false : true>;
type _McpOAuthData = Assert<Equal<Own.McpOAuthAuthorizationUrlUpdateData, EngineMcpOAuthData>>;
type _ContentPart = Assert<Equal<Own.ContentPart, EngineContentPart>>;
type _Role = Assert<Equal<Own.Role, EngineRole>>;
type _ToolCall = Assert<Equal<Own.ToolCall, EngineToolCall>>;
type _ThinkingEffort = Assert<Equal<Own.ThinkingEffort, EngineThinkingEffort>>;
type _SdkMessage = Assert<Equal<Own.SdkMessage, EngineSdkMessage>>;

describe('node-sdk self-owned v1 DTO parity', () => {
  it('keeps strict compile-time type identity with engine v1 contracts', () => {
    const checks: [
      _Event, _PublicEvent, _UsageStatus, _TurnEnded, _TurnStarted, _StepStarted, _StepCompleted,
      _StepRetrying, _StepInterrupted, _StepStreamReset, _AssistantDelta, _ThinkingDelta,
      _AgentStatus, _ToolCallStarted, _ToolCallDelta, _ToolUpdated, _ToolListUpdated,
      _McpServerStatus, _HookResult, _AutoReview, _SkillActivated, _ToolInputDisplay,
      _ReplayNonMessage, _SdkReplayCoversEngine, _SdkContextCoversEngine, _PromptOriginHasBackgroundTask,
      _McpOAuthData, _ContentPart, _Role, _ToolCall, _ThinkingEffort, _SdkMessage,
    ] = [
      true, true, true, true, true, true, true,
      true, true, true, true, true,
      true, true, true, true, true,
      true, true, true, true, true,
      true, true, true, true,
      true, true, true, true, true, true,
    ];
    expect(checks).toHaveLength(32);
  });
});
