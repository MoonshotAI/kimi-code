/**
 * Per-live-session event/interaction wiring for the v2 client.
 *
 * One wiring instance per live session scope, created by `SDKRpcClientV2`
 * when a session materializes (create / resume / fork / reload) and disposed
 * when it closes. Two responsibilities:
 *
 * 1. Event forwarding: subscribe every live agent's `IEventBus` (the agents
 *   present at wiring time plus every later `onDidCreate`, so subagents that
 *   appear mid-turn are covered) and push each event through
 *   {@link translateDomainEvent} into the client's `receiveEvent` — the same
 *   synchronous, in-emission-order delivery v1's push model has (both engines
 *   dispatch to listeners inside the emitter's call stack).
 * 2. The approval / question / user-tool bridge: v1's engine calls the
 *   client's `requestApproval` / `requestQuestion` / `toolCall` callbacks
 *   (push), where v2 parks a pending interaction in the process-global
 *   interaction kernel and waits for a response (pull). The bridge watches
 *   `onDidChangePending`, feeds each new pending interaction of this session
 *   (matched by its `sessionId` tag) to the client
 *   callback — the base class's own public method, so the v1 semantics (the
 *   no-handler cancellation, the handler-failure error event) are inherited
 *   verbatim — and writes the outcome back through the kernel's `respond`.
 *   The kernel's `respond` no-ops on an id that is no longer
 *   pending, so a late answer after a turn cancellation is safe.
 */
import type { UserMessage } from '@moonshot-ai/core/llm/message';

import type { Event, ToolInputDisplay } from '../v1-dto';
import { subscribeLegacyPromptEvents } from '#/v2/legacyPromptProjector';
import { subscribeLegacyTurnEvents } from '#/v2/legacyTurnProjector';
import {
  agentContextOf,
  AgentLoopEvent,
  INTERACTION_TAG_AGENT_ID,
  INTERACTION_TAG_SESSION_ID,
  IAgentLifecycleService,
  IAgentLoopService, ISessionRequestAttributionService,
  IEventBus,
  interactions,
  isMissingConfiguredModelError,
  ISessionTokenCountingService,
  ISessionUsageService,
  MAIN_AGENT_ID,
  toDisposable,
  type Event2,
  type IAgentScopeHandle,
  type IDisposable,
  type Interaction,
  type ISessionScopeHandle,
} from '@moonshot-ai/agent-core-v2';
import { IProviderCatalogService } from '@moonshot-ai/agent-core-v2/features/providerCatalog/catalog/providerCatalogService';

import type {
  ApprovalRequest,
  ApprovalResponse,
  QuestionRequest,
  QuestionResult,
  ToolCallRequest,
  ToolCallResponse,
} from '#/interaction';
import { translateDomainEvent } from '#/v2/event-mapper';

/**
 * The client surface the wiring drives — the base class's own public methods,
 * so the v1 handler semantics are reused rather than re-implemented.
 */
export interface SessionEventSink {
  receiveEvent(event: Event): void;
  requestApproval(
    request: ApprovalRequest & { sessionId: string; agentId: string },
  ): Promise<ApprovalResponse>;
  requestQuestion(
    request: QuestionRequest & { sessionId: string; agentId: string },
  ): Promise<QuestionResult>;
  toolCall(request: ToolCallRequest): Promise<ToolCallResponse>;
}

/**
 * The v2 approval payload (`agent-core-v2/src/features/interaction/approval.ts` —
 * the package index exports only the service identifier, not the model). A
 * superset of v1's `ApprovalRequest`: the extra id/sessionId fields are
 * stripped when the handler is fed, while agentId remains available.
 */
interface ApprovalInteractionPayload {
  readonly id?: string;
  readonly sessionId?: string;
  readonly agentId?: string;
  readonly turnId?: number;
  readonly toolCallId?: string;
  readonly toolName: string;
  readonly action: string;
  readonly display: ToolInputDisplay;
  readonly approvalDetail?: ApprovalRequest['approvalDetail'];
}

/** The v2 question payload (`agent-core-v2/src/features/interaction/question.ts`). */
interface QuestionInteractionPayload {
  readonly id?: string;
  readonly turnId?: number;
  readonly toolCallId?: string;
  readonly questions: QuestionRequest['questions'];
}

/** The v2 user-tool execution payload (`agent-core-v2/src/agent/userTool/userToolService.ts`). */
interface UserToolInteractionPayload {
  readonly turnId: number;
  readonly toolCallId: string;
  readonly name: string;
  readonly args: unknown;
}

export class SessionEventWiring {
  private readonly disposables: IDisposable[] = [];
  private readonly agentSubscriptions = new Map<string, IDisposable[]>();
  /** Pending interactions already handed to the sink (the kernel re-fires the full pending set on every change). */
  private readonly bridgedInteractionIds = new Set<string>();
  private disposed = false;

  constructor(
    private readonly session: ISessionScopeHandle,
    private readonly sink: SessionEventSink,
  ) {
    const manager = session.accessor.get(IAgentLifecycleService);
    this.disposables.push(
      toDisposable(
        interactions.onDidChangePending(() => {
          this.bridgeNewPendingInteractions();
        }),
      ),
      toDisposable(
        interactions.onDidResolve(({ id }) => {
          this.bridgedInteractionIds.delete(id);
        }),
      ),
    );
    this.disposables.push(
      manager.onDidCreate((context) => {
        const handle = manager.handleOf(context.agentId);
        if (handle !== undefined) this.attachAgent(handle);
      }),
      manager.onDidClose((context) => {
        this.detachAgent(context.agentId);
      }),
    );
    for (const agent of manager.list()) {
      const handle = manager.handleOf(agent.agentId);
      if (handle !== undefined) this.attachAgent(handle);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    for (const subscriptions of this.agentSubscriptions.values()) {
      for (const subscription of subscriptions) subscription.dispose();
    }
    this.agentSubscriptions.clear();
  }

  private attachAgent(agent: IAgentScopeHandle): void {
    if (this.disposed || this.agentSubscriptions.has(agent.id)) return;
    const sessionId = this.session.id;
    const agentId = agent.id;
    const bus = agent.accessor.get(IEventBus);
    const loop = agent.accessor.get(IAgentLoopService) as IAgentLoopService | undefined;
    const attribution = agent.accessor.get(ISessionRequestAttributionService) as ISessionRequestAttributionService | undefined;
    this.agentSubscriptions.set(agentId, [
      subscribeLegacyTurnEvents(bus, {
        agentId,
        snapshot: () => loop?.snapshot(),
        resumedMessage: (turnId, promptIds) => {
          const live = loop?.loop?.state.turn;
          if (live?.id === turnId && live.message !== undefined) return live.message;
          const promptId = promptIds[0];
          if (promptId === undefined) return undefined;
          return loop?.rawHistory?.().findLast(
            (message): message is UserMessage => message.role === 'user' && message.attributes?.promptId === promptId,
          );
        },
        turnSummary: (turnId) => attribution?.turnSummary(agentId, turnId),
        onEvent: (event) => {
          const translated = translateDomainEvent(event, sessionId, agentId);
          if (translated !== undefined) this.sink.receiveEvent(translated);
        },
      }),
      subscribeLegacyPromptEvents(bus, {
        agentId,
        loop,
        onEvent: (event) => {
          const translated = translateDomainEvent(event, sessionId, agentId);
          if (translated !== undefined) this.sink.receiveEvent(translated);
        },
      }),
      bus.subscribe((event) => {
        if (event instanceof AgentLoopEvent || event.type === AgentLoopEvent.type) return;
        if (event.type === 'prompt.submitted' || event.type === 'prompt.queued'
          || event.type === 'prompt.completed' || event.type === 'prompt.aborted') return;
        const enriched =
          event.type === 'agent.status.updated' ? withStatusSnapshot(agent, event) : event;
        const translated = translateDomainEvent(enriched, sessionId, agentId);
        if (translated !== undefined) this.sink.receiveEvent(translated);
      }),
    ]);
  }

  private detachAgent(agentId: string): void {
    const subscriptions = this.agentSubscriptions.get(agentId);
    if (subscriptions === undefined) return;
    this.agentSubscriptions.delete(agentId);
    for (const subscription of subscriptions) subscription.dispose();
  }

  private bridgeNewPendingInteractions(): void {
    if (this.disposed) return;
    const pending = interactions.findAll({
      resolved: false,
      tags: { [INTERACTION_TAG_SESSION_ID]: this.session.id },
    });
    for (const interaction of pending) {
      if (this.bridgedInteractionIds.has(interaction.id)) continue;
      this.bridgedInteractionIds.add(interaction.id);
      switch (interaction.kind) {
        case 'approval':
          void this.bridgeApproval(interaction);
          break;
        case 'question':
          void this.bridgeQuestion(interaction);
          break;
        case 'user_tool':
          void this.bridgeUserTool(interaction);
          break;
      }
    }
  }

  /**
   * Feed a pending approval to the client's approval handler (through the
   * base-class `requestApproval`, which owns the no-handler cancellation and
   * the handler-failure error event) and decide the kernel request with the
   * outcome. The kernel notification fires synchronously at park time, so the
   * handler is invoked at the same relative moment as v1's push.
   */
  private async bridgeApproval(interaction: Interaction): Promise<void> {
    const payload = interaction.payload as ApprovalInteractionPayload;
    try {
      const response = await this.sink.requestApproval({
        turnId: payload.turnId,
        toolCallId: payload.toolCallId ?? interaction.id,
        toolName: payload.toolName,
        action: payload.action,
        display: payload.display,
        approvalDetail: payload.approvalDetail,
        sessionId: this.session.id,
        agentId: payload.agentId ?? interactionAgentId(interaction) ?? MAIN_AGENT_ID,
      });
      interactions.respond(interaction.id, response);
    } catch {}
  }

  /**
   * Same bridge for a pending question: the base-class `requestQuestion`
   * answers `null` when no handler is registered or the handler failed —
   * mapped onto the kernel's dismiss, which is how both engines' ask-user
   * tool reads an unanswered question.
   */
  private async bridgeQuestion(interaction: Interaction): Promise<void> {
    const payload = interaction.payload as QuestionInteractionPayload;
    try {
      const result = await this.sink.requestQuestion({
        turnId: payload.turnId,
        toolCallId: payload.toolCallId,
        questions: payload.questions,
        sessionId: this.session.id,
        agentId: interactionAgentId(interaction) ?? MAIN_AGENT_ID,
      });
      interactions.respond(interaction.id, result);
    } catch {}
  }

  /**
   * Same bridge for a user-tool execution: v1 routes custom tool calls to the
   * client's `toolCall` callback (the base class answers "not supported" with
   * an error output); without this the v2 tool would wait forever.
   */
  private async bridgeUserTool(interaction: Interaction): Promise<void> {
    const payload = interaction.payload as UserToolInteractionPayload;
    try {
      const result = await this.sink.toolCall({
        turnId: payload.turnId,
        toolCallId: payload.toolCallId,
        args: payload.args,
      });
      interactions.respond(interaction.id, result);
    } catch {}
  }
}

function interactionAgentId(interaction: Interaction): string | undefined {
  const value = interaction.tags[INTERACTION_TAG_AGENT_ID];
  return typeof value === 'string' ? value : undefined;
}

/**
 * v2 emits agent status in independent slices (see `agent/usage/usageOps.ts`
 * in agent-core-v2), and the model slice rides only the bind-time emission —
 * for a subagent that reaches the client before `subagent.spawned` and is
 * dropped there, so subagent cards never learn the model. Fold a consistent
 * usage + context + model snapshot into every status event at this edge,
 * restoring the v1 combined-payload contract regardless of slice timing.
 * Mirrors kap-server's `readLegacyStatus` bridge; the v1 edge lives in the
 * two client-facing packages so the core engine stays free of v1
 * wire-compatibility concerns.
 */
function withStatusSnapshot(agent: IAgentScopeHandle, event: Event2<any>): Event2<any> {
  const profile = agent.accessor.get(IAgentLoopService) as IAgentLoopService | undefined;
  const usageService = agent.accessor.get(ISessionUsageService) as ISessionUsageService | undefined;
  const tokenCounting = agent.accessor.get(ISessionTokenCountingService) as
    | ISessionTokenCountingService
    | undefined;
  if (profile === undefined || usageService === undefined || tokenCounting === undefined) {
    return event;
  }
  const context = agentContextOf(agent);
  const contextTokens = tokenCounting.statusSize(context);
  const { modelAlias, maxContextTokens } = readStatusModelContext(agent);
  const contextUsage =
    Number.isFinite(contextTokens) && maxContextTokens > 0
      ? contextTokens / maxContextTokens
      : undefined;
  return Object.assign({}, event, {
    usage: usageService.status(context),
    contextTokens,
    maxContextTokens: maxContextTokens > 0 ? maxContextTokens : undefined,
    contextUsage,
    model: modelAlias,
  }) as unknown as Event2<any>;
}

export function readStatusModelContext(agent: IAgentScopeHandle): {
  readonly modelAlias: string;
  readonly maxContextTokens: number;
} {
  const profile = agent.accessor.get(IAgentLoopService);
  const modelAlias = profile.getModel();
  let modelSpec;
  try {
    modelSpec = modelAlias === '' ? undefined : profile.resolveModelContext().model;
  } catch (error) {
    if (!isMissingConfiguredModelError(error, modelAlias)) {
      throw error;
    }
  }
  let maxContextTokens = modelSpec?.maxInputSize ?? modelSpec?.maxContextSize ?? 0;
  if (maxContextTokens === 0) {
    const catalog = agent.accessor.get(IProviderCatalogService) as IProviderCatalogService | undefined;
    const defaultModel = catalog?.getDefaultModelId();
    if (defaultModel !== undefined && defaultModel.length > 0 && catalog !== undefined) {
      try {
        const model = catalog.get(defaultModel);
        maxContextTokens = model.spec.maxInputSize ?? model.spec.maxContextSize ?? 0;
      } catch {}
    }
  }
  return { modelAlias, maxContextTokens };
}
