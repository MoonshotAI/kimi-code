import { registerEvent2Class } from '#/app/event/event2';
import type { IEventBus } from '#/app/event/eventBus';
import { combinedDisposable, type IDisposable } from '#/_base/di/lifecycle';
import type { PromptOrigin } from '#/agent/contextMemory/types';
import type { AgentLLMRequestSource } from '#/features/usage/agent/usage';
import { onCoreLoopEvent } from '#/agent/loop/coreLoopEvent';
import { TurnEnded, TurnPrompt, TurnSubagentModel } from '#/agent/loop/turnOps';
import { PromptAborted, PromptCompleted, PromptSubmitted } from '#/agent/prompt/promptEvents';
import type { LoopEmitted } from '@moonshot-ai/core/loop/index';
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
import type { ISessionRequestAttributionService, SubagentDispatch } from '#/session/requestAttribution/requestAttribution';
import type { IEventDispatcher } from '#/state/eventDispatcher';

registerEvent2Class(TurnPrompt);
registerEvent2Class(TurnEnded);
registerEvent2Class(TurnSubagentModel);

export type AgentRole =
  | 'main'
  | 'btw'
  | 'tower_worker'
  | 'swarm_member'
  | 'subagent'
  | 'other';

export type TurnTrigger =
  | 'user'
  | 'skill'
  | 'plugin_command'
  | 'subagent_task'
  | 'swarm_retry'
  | 'goal_continuation'
  | 'cron'
  | 'background_task'
  | 'tower_inbox'
  | 'shell_background'
  | 'other';

export type StepReason = 'turn_start' | 'tool_results' | 'compact';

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

export function turnTriggerOf(origin: PromptOrigin | undefined): TurnTrigger {
  if (origin === undefined) return 'other';
  switch (origin.kind) {
    case 'user':
      return 'user';
    case 'skill_activation':
      return origin.trigger === 'user-slash' ? 'skill' : 'other';
    case 'plugin_command':
      return 'plugin_command';
    case 'system_trigger':
      if (origin.name === 'subagent') return 'subagent_task';
      if (origin.name === 'goal_continuation') return 'goal_continuation';
      return 'other';
    case 'retry':
      return 'swarm_retry';
    case 'cron_job':
    case 'cron_missed':
      return 'cron';
    case 'task':
      return 'background_task';
    case 'injection':
      if (origin.variant === 'tower_inbox') return 'tower_inbox';
      if (origin.variant === 'shell_command_backgrounded') return 'shell_background';
      return 'other';
    default:
      return 'other';
  }
}

export function userInputIdOf(
  origin: PromptOrigin | undefined,
  promptId: string | undefined,
): string | undefined {
  if (promptId === undefined || promptId.length === 0) return undefined;
  if (origin === undefined) return undefined;
  if (origin.kind === 'user') return promptId;
  if (origin.kind === 'skill_activation' && origin.trigger === 'user-slash') return promptId;
  if (origin.kind === 'plugin_command') return promptId;
  return undefined;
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

interface AttributionState {
  readonly userInputId?: string;
  readonly parentRequestId?: string;
  readonly lastRequestId?: string;
  readonly activeTurn?: {
    readonly turnId: number;
    readonly turnTrigger: TurnTrigger;
    readonly stepReason: StepReason;
  };
}

export class RequestMetadataTracker implements IDisposable {
  private state: AttributionState = {};
  private readonly subscription: IDisposable;
  private readonly attachment: IDisposable | undefined;
  readonly ready: Promise<unknown>;

  constructor(
    private readonly scopeContext: IAgentScopeContext,
    dispatcher: IEventDispatcher,
    bus: IEventBus,
    private readonly sessionMode: SessionMode,
    private readonly attribution?: ISessionRequestAttributionService,
  ) {
    const pending = new Map<string, SubagentDispatch>();
    const capture = () => this.attribution?.captureSubagentDispatch(this.scopeContext.agentId, this.parentAgentId());
    this.subscription = combinedDisposable(
      onCoreLoopEvent(bus, 'step.ended', event => this.onStepEnded(event)),
      bus.subscribe(PromptSubmitted, event => {
        if (event.origin.kind !== 'system_trigger' || event.origin.name !== 'subagent') return;
        const dispatch = capture();
        if (dispatch !== undefined) pending.set(event.promptId, dispatch);
      }),
      bus.subscribe(PromptAborted, event => pending.delete(event.promptId)),
      bus.subscribe(PromptCompleted, event => pending.delete(event.promptId)),
    );
    const participant = {
      id: 'llm.requestMetadata',
      events: [TurnPrompt, TurnEnded],
      undoable: false,
      getState: () => this.state,
      commit: (next: AttributionState) => {
        this.state = next;
        if (next.userInputId !== undefined) {
          this.attribution?.noteUserInput(this.scopeContext.agentId, next.userInputId);
        }
        if (next.activeTurn === undefined) {
          this.attribution?.noteActiveRequest(
            this.scopeContext.agentId,
            next.lastRequestId,
            false,
          );
        }
      },
      transition: (state: AttributionState, event: unknown, ctx: { readonly silent: boolean }) => {
        if (event instanceof TurnPrompt) {
          const isDispatch = !ctx.silent && event.origin.kind === 'system_trigger' && event.origin.name === 'subagent';
          const submitted = event.promptId === undefined ? undefined : pending.get(event.promptId);
          if (!ctx.silent && event.promptId !== undefined) pending.delete(event.promptId);
          const dispatched = isDispatch ? (submitted ?? capture())?.(event.turnId) : undefined;
          return {
            userInputId:
              userInputIdOf(event.origin, event.promptId) ??
              dispatched?.userInputId ??
              state.userInputId,
            parentRequestId: dispatched?.parentRequestId ?? state.parentRequestId,
            lastRequestId: ctx.silent ? state.lastRequestId : undefined,
            activeTurn:
              event.turnId === undefined
                ? undefined
                : {
                    turnId: event.turnId,
                    turnTrigger: turnTriggerOf(event.origin),
                    stepReason: 'turn_start' as const,
                  },
          };
        }
        if (event instanceof TurnEnded) {
          const lastRequestId =
            event.requestId ??
            (event.error?.details?.['requestId'] as string | undefined) ??
            state.lastRequestId;
          if (state.activeTurn?.turnId !== event.turnId) return { ...state, lastRequestId };
          return { ...state, activeTurn: undefined, lastRequestId };
        }
        return state;
      },
    };
    this.attachment = dispatcher.restorePhase === 'failed' ? undefined : dispatcher.attach(participant);
    this.ready = Promise.resolve();
  }

  dispose(): void {
    this.attachment?.dispose();
    this.subscription.dispose();
  }

  private onStepEnded(event: Extract<LoopEmitted, { type: 'step.ended' }>): void {
    const activeTurn = this.state.activeTurn;
    if (activeTurn === undefined || activeTurn.turnId !== event.turnId) return;
    if (activeTurn.stepReason === 'tool_results') return;
    const outcome = event.outcome;
    if (outcome.type !== 'continue' && outcome.type !== 'done') return;
    const reason = outcome.cause?.reason;
    if (reason === 'retry' || reason === 'crashed' || reason === 'steered') return;
    this.state = {
      ...this.state,
      activeTurn: { ...activeTurn, stepReason: 'tool_results' },
    };
  }

  resolve(source: AgentLLMRequestSource | undefined): RequestMetadata {
    const agentRole = agentRoleOf(this.scopeContext.agentId, this.scopeContext.meta);
    const turn = source?.type === 'turn';
    const compact = source?.type === 'operation' && source.requestKind === 'full_compaction';
    const activeTurn = this.state.activeTurn;
    const recorded = this.attribution?.of(this.scopeContext.agentId);
    const forkedFrom = this.scopeContext.meta?.forkedFrom ?? this.scopeContext.forkedFrom;
    const forkedUserInputId =
      forkedFrom === undefined ? undefined : this.attribution?.of(forkedFrom).userInputId;
    return {
      agentRole,
      turnTrigger: turn
        ? activeTurn?.turnTrigger
        : compact
          ? (activeTurn?.turnTrigger ?? 'user')
          : undefined,
      stepReason: turn ? activeTurn?.stepReason : compact ? 'compact' : undefined,
      sessionMode: this.sessionMode,
      userInputId: this.state.userInputId ?? recorded?.userInputId ?? forkedUserInputId,
      parentRequestId:
        agentRole === 'main' || agentRole === 'btw'
          ? undefined
          : (this.state.parentRequestId ?? recorded?.parentRequestId),
    };
  }

  private parentAgentId(): string {
    const meta = this.scopeContext.meta;
    return (
      subagentParentAgentId(meta) ??
      meta?.forkedFrom ??
      this.scopeContext.forkedFrom ??
      MAIN_AGENT_ID
    );
  }
}
