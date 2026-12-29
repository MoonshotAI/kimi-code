import { randomUUID } from 'node:crypto';

import { Disposable, DisposableStore } from '#/_base/di/lifecycle';
import type { IAgentScopeHandle } from '#/_base/di/scope';
import { ILogService } from '#/_base/log/log';
import { abortable, abortError, createDeadlineAbortSignal, type DeadlineAbortSignal } from '#/_base/utils/abort';
import { ContextClear, ContextUndo } from '#/agent/contextMemory/contextEvents';
import { onCoreLoopEvent, type CoreLoopEvent } from '#/agent/loop/coreLoopEvent';
import { IAgentLoopService, type LoopSnapshot } from '#/agent/loop/loop';
import { turnKey } from '#/agent/loop/turnOps';
import { errorFromLlmMessage } from '#/features/providerCatalog/catalog/errors';
import { IAgentStateService } from '#/agent/state/agentState';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IEventBus } from '#/app/event/eventBus';
import { IFlagService } from '#/app/flag/flag';
import type { PredictionGeneratedEvent } from '#/app/telemetry/events';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IAgentPlanService } from '#/features/plan/plan';
import { createUserMessage, type Message } from '@moonshot-ai/core/llm/message';
import type { LlmOutcome, LlmTiming } from '@moonshot-ai/core/llm/response';
import type { TokenUsage } from '@moonshot-ai/core/llm/usage';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import {
  ISessionActivityView,
  type SessionActivityState,
} from '#/session/sessionActivity/sessionActivity';

import {
  ISessionPromptPredictionService,
  PROMPT_PREDICTION_FLAG_ID,
  PROMPT_PREDICTION_INSTRUCTION,
  PROMPT_PREDICTION_MAX_CHARS,
  PROMPT_PREDICTION_MAX_OUTPUT_TOKENS,
  PROMPT_PREDICTION_MAX_TURN_AGE_MS,
  PROMPT_PREDICTION_RESPONSE_FORMAT,
  PROMPT_PREDICTION_TIMEOUT_MS,
  type PromptPredictionCancelReason,
  type PromptPredictionInput,
} from './promptPrediction';

type PredictionOutcome =
  | 'generated'
  | 'empty'
  | 'invalid'
  | 'tool_call'
  | 'timeout'
  | 'cancelled'
  | 'stale'
  | 'error';

interface PredictionSlot {
  readonly turnId: number;
  readonly predictionId: string;
  readonly endedAt: number;
  readonly startedAt: number;
  readonly handle: IAgentScopeHandle;
  readonly controller: AbortController;
  readonly deadline: DeadlineAbortSignal;
  readonly callerIds: Set<string>;
  promise: Promise<string | null>;
  requested: boolean;
  settled: boolean;
  outcome: PredictionOutcome;
  predictionChars?: number;
  usage?: TokenUsage;
  requestId?: string;
  timing?: LlmTiming;
  cancelReason?: PromptPredictionCancelReason;
}

interface PredictionScope {
  readonly handle: IAgentScopeHandle;
  readonly loop: IAgentLoopService;
  readonly states: IAgentStateService;
  readonly plan: IAgentPlanService;
  readonly telemetry: ITelemetryService;
}

export class SessionPromptPredictionService extends Disposable implements ISessionPromptPredictionService {
  declare readonly _serviceBrand: undefined;

  private slot: PredictionSlot | undefined;
  private mainBus: DisposableStore | undefined;
  private mainHandle: IAgentScopeHandle | undefined;

  constructor(
    @IAgentLifecycleService private readonly agents: IAgentLifecycleService,
    @ISessionActivityView private readonly activity: ISessionActivityView,
    @IFlagService private readonly flags: IFlagService,
    @ILogService private readonly log: ILogService,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
  ) {
    super();
    const existing = this.agents.handleOf(MAIN_AGENT_ID);
    if (existing !== undefined) this.attachMainAgent(existing);
    this._register(this.activity.onDidChange((event) => {
      if (event.state.pendingInteraction !== 'none') this.abortActive('activity_interaction');
    }));
    this._register(this.flags.onDidChangeFlags(() => {
      if (!this.flags.enabled(PROMPT_PREDICTION_FLAG_ID)) this.invalidate('unspecified');
    }));
    this._register(this.agents.onWillClose((agent) => {
      if (agent.agentId === MAIN_AGENT_ID) this.invalidate('agent_will_close');
    }));
    this._register(this.agents.onDidCreateScope(({ handle }) => {
      if (handle.id !== MAIN_AGENT_ID || handle === this.mainHandle) return;
      this.invalidate('agent_replaced');
      this.attachMainAgent(handle);
    }));
    this._register(this.agents.onDidClose((agent) => {
      if (agent.agentId !== MAIN_AGENT_ID) return;
      this.invalidate('agent_closed');
      this.detachMainAgent();
    }));
    this._register({
      dispose: () => {
        this.slot?.deadline.clear();
        this.detachMainAgent();
      },
    });
  }

  predict(input: PromptPredictionInput): Promise<string | null> {
    const slot = this.slot;
    if (slot === undefined || !this.flags.enabled(PROMPT_PREDICTION_FLAG_ID)) return Promise.resolve(null);
    if (input.expectedTurnId !== undefined && input.expectedTurnId !== slot.turnId) return Promise.resolve(null);
    if (this.agents.handleOf(MAIN_AGENT_ID) !== slot.handle) return Promise.resolve(null);
    if (Date.now() - slot.endedAt > PROMPT_PREDICTION_MAX_TURN_AGE_MS) {
      this.invalidate('unspecified');
      return Promise.resolve(null);
    }
    slot.callerIds.add(input.predictionId);
    return slot.promise;
  }

  cancel(predictionId: string, reason: PromptPredictionCancelReason = 'unspecified'): boolean {
    const slot = this.slot;
    if (slot === undefined || slot.settled || slot.controller.signal.aborted) return false;
    if (predictionId !== slot.predictionId && !slot.callerIds.has(predictionId)) return false;
    this.abortActive(reason);
    return true;
  }

  override dispose(): void {
    this.invalidate('disposed');
    super.dispose();
  }

  private attachMainAgent(handle: IAgentScopeHandle): void {
    this.detachMainAgent();
    let bus: IEventBus;
    try {
      bus = handle.accessor.get(IEventBus);
    } catch {
      return;
    }
    const subscriptions = new DisposableStore();
    subscriptions.add(onCoreLoopEvent(bus, 'turn.started', (_event, envelope) => {
      if (envelope.agentId !== MAIN_AGENT_ID) return;
      this.invalidate('activity_turn_started');
    }));
    subscriptions.add(onCoreLoopEvent(bus, 'turn.resumed', (_event, envelope) => {
      if (envelope.agentId !== MAIN_AGENT_ID) return;
      this.invalidate('activity_turn_started');
    }));
    subscriptions.add(onCoreLoopEvent(bus, 'turn.ended', (_event, envelope) => {
      if (envelope.agentId !== MAIN_AGENT_ID) return;
      this.onTurnEnded(envelope);
    }));
    subscriptions.add(bus.subscribe(ContextUndo, () => this.invalidate('session')));
    subscriptions.add(bus.subscribe(ContextClear, () => this.invalidate('session')));
    this.mainBus = subscriptions;
    this.mainHandle = handle;
  }

  private detachMainAgent(): void {
    this.mainBus?.dispose();
    this.mainBus = undefined;
    this.mainHandle = undefined;
  }

  private onTurnEnded(envelope: CoreLoopEvent): void {
    const committed = envelope.committed;
    if (committed === undefined) return;
    if (!this.flags.enabled(PROMPT_PREDICTION_FLAG_ID)) return;
    if (this.bootstrap.args.nonInteractive === true) return;
    if (committed.reason !== 'completed' || committed.promptIds !== undefined) return;
    if (committed.continuation === 'turn') return;
    const scope = this.resolveScope();
    if (scope === undefined || !this.idle(scope.loop.snapshot(), this.activity.state())) return;

    this.invalidate('new_turn');
    const controller = new AbortController();
    const slot: PredictionSlot = {
      turnId: committed.turnId,
      predictionId: randomUUID(),
      endedAt: envelope.time,
      startedAt: Date.now(),
      handle: scope.handle,
      controller,
      deadline: createDeadlineAbortSignal(controller.signal, PROMPT_PREDICTION_TIMEOUT_MS),
      callerIds: new Set<string>(),
      promise: Promise.resolve(null),
      requested: false,
      settled: false,
      outcome: 'error',
    };
    this.slot = slot;
    slot.promise = this.run(slot, scope);
  }

  private async run(slot: PredictionSlot, scope: PredictionScope): Promise<string | null> {
    const contextSnapshot = scope.loop.rawHistory();
    let result: string | null = null;
    try {
      const plan = await abortable(scope.plan.status(), slot.deadline.signal);
      if (plan !== null || !this.stillCurrent(slot, scope, contextSnapshot)) {
        slot.outcome = 'stale';
        return null;
      }
      slot.requested = true;
      scope.telemetry.track2('prediction_requested', {
        prediction_id: slot.predictionId,
        turn_id: slot.turnId,
      });
      let requestId: string | undefined;
      const outcome = await abortable(scope.loop.requester.with({
        model: {
          maxOutputTokens: scope.loop.resolveMaxOutputTokens(PROMPT_PREDICTION_MAX_OUTPUT_TOKENS),
          responseFormat: PROMPT_PREDICTION_RESPONSE_FORMAT,
        },
        content: {
          messages: [...contextSnapshot, createUserMessage(PROMPT_PREDICTION_INSTRUCTION)],
        },
        attributes: { kind: 'prediction', turnId: slot.turnId },
        policy: { retry: { maxAttemptsPerStep: 1 } },
      }).generate(
        {},
        {
          signal: slot.deadline.signal,
          onEvent: (event) => {
            if (event.type === 'llm.delta.request_id') requestId = event.requestId;
          },
        },
      ), slot.deadline.signal);
      if (outcome.type === 'failed') throw errorFromLlmMessage(outcome.error, outcome.diagnostics);
      if (outcome.type === 'aborted') {
        const message = outcome.reason instanceof Error ? outcome.reason.message : 'The operation was aborted.';
        throw new DOMException(message, 'AbortError');
      }
      slot.usage = outcome.usage;
      slot.requestId = outcome.requestId ?? requestId;
      slot.timing = outcome.timing;
      const prediction = parsePrediction(outcome);
      if (prediction.text === null) {
        slot.outcome = outcome.message.toolCalls.length > 0
          ? 'tool_call'
          : prediction.empty ? 'empty' : 'invalid';
        return null;
      }
      slot.predictionChars = prediction.text.length;
      if ((await abortable(scope.plan.status(), slot.deadline.signal)) !== null) {
        slot.outcome = 'stale';
        return null;
      }
      if (!this.stillCurrent(slot, scope, contextSnapshot)) {
        slot.outcome = 'stale';
        return null;
      }
      slot.outcome = 'generated';
      result = prediction.text;
      return result;
    } catch {
      slot.outcome = slot.deadline.timedOut()
        ? 'timeout'
        : slot.deadline.signal.aborted
          ? 'cancelled'
          : 'error';
      return null;
    } finally {
      slot.settled = true;
      this.reportFinished(slot, scope);
      slot.deadline.clear();
      if (result === null && this.slot === slot) this.slot = undefined;
    }
  }

  private reportFinished(slot: PredictionSlot, scope: PredictionScope): void {
    if (!slot.requested) return;
    if (slot.outcome === 'error' && slot.deadline.signal.aborted) {
      slot.outcome = slot.deadline.timedOut() ? 'timeout' : 'cancelled';
    }
    const inputTokens = slot.usage === undefined
      ? undefined
      : slot.usage.inputOther +
        (slot.usage.inputCacheRead ?? 0) +
        slot.usage.inputCacheCreation;
    const cacheReadPct = inputTokens === undefined || inputTokens === 0
      ? undefined
      : Math.round(((slot.usage?.inputCacheRead ?? 0) / inputTokens) * 10_000) / 100;
    const properties: PredictionGeneratedEvent = {
      prediction_id: slot.predictionId,
      turn_id: slot.turnId,
      status: slot.outcome,
      reason: slot.outcome === 'cancelled'
        ? slot.cancelReason ?? 'unspecified'
        : undefined,
      duration_ms: Date.now() - slot.startedAt,
      prediction_chars: slot.predictionChars,
      input_tokens: inputTokens,
      input_other: slot.usage?.inputOther,
      output_tokens: slot.usage?.output,
      input_cache_read: slot.usage?.inputCacheRead,
      input_cache_creation: slot.usage?.inputCacheCreation,
      cache_read_pct: cacheReadPct,
      ttft_ms: slot.timing?.firstTokenLatencyMs,
      stream_duration_ms: slot.timing?.streamDurationMs,
      request_build_ms: slot.timing?.requestBuildMs,
      server_first_token_ms: slot.timing?.serverFirstTokenMs,
      server_decode_ms: slot.timing?.serverDecodeMs,
      client_consume_ms: slot.timing?.clientConsumeMs,
      client_blocked_ms: slot.timing?.clientBlockedMs,
      request_id: slot.requestId,
    };
    this.log.info('prompt prediction finished', properties);
    scope.telemetry.track2('prediction_generated', properties);
  }

  private abortActive(reason: PromptPredictionCancelReason): void {
    const slot = this.slot;
    if (slot === undefined || slot.controller.signal.aborted) return;
    if (slot.outcome !== 'generated') slot.outcome = 'cancelled';
    slot.cancelReason = reason;
    slot.controller.abort(abortError(`Prompt prediction cancelled: ${reason}`));
  }

  private invalidate(reason: PromptPredictionCancelReason): void {
    const slot = this.slot;
    if (slot === undefined) return;
    this.abortActive(reason);
    this.slot = undefined;
  }

  private resolveScope(): PredictionScope | undefined {
    const handle = this.agents.handleOf(MAIN_AGENT_ID);
    if (handle === undefined) return undefined;
    try {
      return {
        handle,
        loop: handle.accessor.get(IAgentLoopService),
        states: handle.accessor.get(IAgentStateService),
        plan: handle.accessor.get(IAgentPlanService),
        telemetry: handle.accessor.get(ITelemetryService),
      };
    } catch {
      return undefined;
    }
  }

  private stillCurrent(
    slot: PredictionSlot,
    scope: PredictionScope,
    contextSnapshot: readonly Message[],
  ): boolean {
    return (
      this.slot === slot &&
      !slot.deadline.signal.aborted &&
      this.flags.enabled(PROMPT_PREDICTION_FLAG_ID) &&
      this.agents.handleOf(MAIN_AGENT_ID) === slot.handle &&
      scope.loop.rawHistory() === contextSnapshot &&
      scope.states.get(turnKey).lastEnded?.turnId === slot.turnId &&
      this.idle(scope.loop.snapshot(), this.activity.state())
    );
  }

  private idle(loop: LoopSnapshot, activity: SessionActivityState): boolean {
    return (
      loop.state === 'idle' &&
      loop.activeTurnId === undefined &&
      loop.turn === undefined &&
      loop.queue.length === 0 &&
      loop.notificationCount === 0 &&
      !loop.hasPendingRequests &&
      !loop.paused &&
      !activity.mainTurnActive &&
      activity.pendingInteraction === 'none'
    );
  }
}

function parsePrediction(outcome: Extract<LlmOutcome, { type: 'done' }>): { readonly text: string | null; readonly empty: boolean } {
  if (outcome.finish?.finishReason !== 'completed' || outcome.message.toolCalls.length > 0) {
    return { text: null, empty: false };
  }
  const parts = outcome.message.content;
  if (parts.some((part) => part.type !== 'text' && part.type !== 'think')) return { text: null, empty: false };
  const text = parts.map((part) => part.type === 'text' ? part.text : '').join('').trim();
  if (text.length === 0) return { text: null, empty: true };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { text: null, empty: false };
  }
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => key !== 'show' && key !== 'message')
  ) {
    return { text: null, empty: false };
  }
  const { show, message } = value as { show?: unknown; message?: unknown };
  if ((show !== 'yes' && show !== 'no') || typeof message !== 'string') return { text: null, empty: false };
  if (show === 'no') return { text: null, empty: true };
  const prediction = message.trim();
  if (prediction.length === 0) return { text: null, empty: true };
  if (
    prediction.length > PROMPT_PREDICTION_MAX_CHARS ||
    /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/.test(prediction)
  ) {
    return { text: null, empty: false };
  }
  return { text: prediction, empty: false };
}
