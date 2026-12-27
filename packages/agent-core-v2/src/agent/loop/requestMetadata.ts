import { registerEvent2Class } from '#/app/event/event2';
import type { AgentLLMRequestSource } from '#/features/usage/agent/usage';
import { TurnEnded, TurnPrompt } from '#/agent/loop/turnOps';
import type { LlmResolver } from '@moonshot-ai/core/llm/policy/resolver';
import type { LlmRequest } from '@moonshot-ai/core/llm/request';
import { requestSourceOf } from './requesterContract';
import type { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import {
  isSubagentMeta,
  subagentParentAgentId,
  subagentProfileName,
  subagentSwarmItem,
} from '#/session/agentLifecycle/subagentMetadata';
import type { AgentMeta } from '#/session/sessionMetadata/sessionMetadata';
import type { ISessionRequestAttributionService } from '#/session/requestAttribution/requestAttribution';
import type { StepReason, TurnTrigger } from '#/session/requestAttribution/attributionFacts';

registerEvent2Class(TurnPrompt);
registerEvent2Class(TurnEnded);

export { turnTriggerOf, userInputIdOf } from '#/session/requestAttribution/attributionFacts';
export type { StepReason, TurnTrigger } from '#/session/requestAttribution/attributionFacts';

export type AgentRole =
  | 'main'
  | 'btw'
  | 'tower_worker'
  | 'swarm_member'
  | 'subagent'
  | 'other';

export type SessionMode = 'interactive' | 'non_interactive';

export interface RequestMetadata {
  readonly agentRole: AgentRole;
  readonly turnTrigger?: TurnTrigger;
  readonly stepReason?: StepReason;
  readonly sessionMode: SessionMode;
  readonly userInputId?: string;
  readonly parentRequestId?: string;
}

export function agentRoleOf(agentId: string, meta: AgentMeta | undefined): AgentRole {
  if (agentId === MAIN_AGENT_ID) return 'main';
  if (meta?.labels?.['btw'] === 'true') return 'btw';
  if (subagentProfileName(meta) === 'tower-worker') return 'tower_worker';
  if (subagentSwarmItem(meta) !== undefined) return 'swarm_member';
  return isSubagentMeta(meta) ? 'subagent' : 'other';
}

export function requestMetadataHeaders(metadata: RequestMetadata): Record<string, string> {
  return {
    'X-Msh-Client-Metadata': JSON.stringify({
      agent_role: metadata.agentRole,
      turn_trigger: metadata.turnTrigger,
      step_reason: metadata.stepReason,
      session_mode: metadata.sessionMode,
      user_input_id: metadata.userInputId,
      parent_request_id: metadata.parentRequestId,
    }).replaceAll(
      /[\u007F-\uFFFF]/g,
      (ch) => `\\u${ch.codePointAt(0)!.toString(16).padStart(4, '0')}`,
    ),
  };
}

export function createRequestMetadataResolver(
  tracker: RequestMetadataTracker,
  enabled: (request: LlmRequest) => boolean,
): LlmResolver {
  return {
    id: 'agent-request-metadata',
    resolve: async (request) => {
      if (!enabled(request)) return request;
      await tracker.ready;
      const headers = requestMetadataHeaders(tracker.resolve(requestSourceOf(request.attributes)));
      return {
        ...request,
        endpoint: {
          ...request.endpoint,
          headers: { ...request.endpoint?.headers, ...headers },
        },
      };
    },
  };
}

export class RequestMetadataTracker {
  readonly ready: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly scopeContext: IAgentScopeContext,
    private readonly sessionMode: SessionMode,
    private readonly attribution: ISessionRequestAttributionService,
  ) {}

  resolve(source: AgentLLMRequestSource | undefined): RequestMetadata {
    const agentId = this.scopeContext.agentId;
    const agentRole = agentRoleOf(agentId, this.scopeContext.meta);
    const turn = source?.type === 'turn';
    const compact = source?.type === 'operation' && source.requestKind === 'full_compaction';
    const recorded = this.attribution.requestMetadata(agentId);
    const activeTurn = recorded.activeTurn;
    const forkedFrom = this.scopeContext.meta?.forkedFrom ?? this.scopeContext.forkedFrom;
    const forkedUserInputId =
      forkedFrom === undefined ? undefined : this.attribution.of(forkedFrom).userInputId;
    return {
      agentRole,
      turnTrigger: turn
        ? activeTurn?.turnTrigger
        : compact
          ? (activeTurn?.turnTrigger ?? 'user')
          : undefined,
      stepReason: turn ? activeTurn?.stepReason : compact ? 'compact' : undefined,
      sessionMode: this.sessionMode,
      userInputId: recorded.userInputId ?? forkedUserInputId,
      parentRequestId:
        agentRole === 'main' || agentRole === 'btw'
          ? undefined
          : recorded.parentRequestId,
    };
  }

  parentAgentId(): string {
    const meta = this.scopeContext.meta;
    return (
      subagentParentAgentId(meta) ??
      meta?.forkedFrom ??
      this.scopeContext.forkedFrom ??
      MAIN_AGENT_ID
    );
  }
}
