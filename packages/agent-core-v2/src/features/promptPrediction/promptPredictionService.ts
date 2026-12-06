import type { ServiceIdentifier } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import type { IAgentScopeHandle } from '#/_base/di/scope';
import { ILogService } from '#/_base/log/log';
import { abortable, abortError, createDeadlineAbortSignal, type DeadlineAbortSignal } from '#/_base/utils/abort';
import { IAgentLoopService, type LoopSnapshot } from '#/agent/loop/loop';
import { turnKey } from '#/agent/loop/turnOps';
import { IAgentModeMutexService } from '#/agent/modeMutex/modeMutex';
import { errorFromLlmMessage } from '#/provider-catalog/errors';
import { IAgentStateService } from '#/agent/state/agentState';
import { IFlagService } from '#/app/flag/flag';
import type { PredictionGeneratedEvent } from '#/app/telemetry/events';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IAgentGoalService } from '#/features/goal/goalService';
import { IAgentPlanService } from '#/features/plan/plan';
import { createUserMessage, type Message } from '@moonshot-ai/core/llm/message';
import type { LlmOutcome, LlmTiming } from '@moonshot-ai/core/llm/response';
import type { TokenUsage } from '@moonshot-ai/core/llm/usage';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import {
  ISessionActivityView,
  type SessionActivityCause,
  type SessionActivityState,
} from '#/session/sessionActivity/sessionActivity';

import {
  ISessionPromptPredictionService,
  PROMPT_PREDICTION_FLAG_ID,
  PROMPT_PREDICTION_INSTRUCTION,
  PROMPT_PREDICTION_MAX_CHARS,
  PROMPT_PREDICTION_MAX_OUTPUT_TOKENS,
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

const ACTIVITY_CANCEL_REASONS = {
  turn_started: 'activity_turn_started',
  turn_ended: 'activity_turn_ended',
  background: 'activity_background',
  interaction: 'activity_interaction',
  agent_lifecycle: 'activity_agent_lifecycle',
} as const satisfies Record<SessionActivityCause, PromptPredictionCancelReason>;

interface ActivePrediction {
  readonly predictionId: string;
  readonly expectedTurnId: number;
  readonly controller: AbortController;
  readonly deadline: DeadlineAbortSignal;
  readonly startedAt: number;
  requested: boolean;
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
  readonly modeMutex?: IAgentModeMutexService;
  readonly goal?: IAgentGoalService;
}

export class SessionPromptPredictionService extends Disposable implements ISessionPromptPredictionService {
  declare readonly _serviceBrand: undefined;

  private readonly attemptedTurnIds = new Set<number>();
  private active: ActivePrediction | undefined;

  constructor(
    @IAgentLifecycleService private readonly agents: IAgentLifecycleService,
    @ISessionActivityView private readonly activity: ISessionActivityView,
    @IFlagService private readonly flags: IFlagService,
    @ILogService private readonly log: ILogService,
  ) {
    super();
    this._register(this.activity.onDidChange((event) => {
      this.abortActive(ACTIVITY_CANCEL_REASONS[event.cause]);
    }));
    this._register(this.agents.onWillClose((agent) => {
      if (agent.agentId === MAIN_AGENT_ID) this.abortActive('agent_will_close');
    }));
    this._register(this.agents.onDidCreateScope(({ handle }) => {
      if (handle.id === MAIN_AGENT_ID && handle !== this.activeHandle) {
        this.abortActive('agent_replaced');
      }
    }));
    this._register(this.agents.onDidClose((agent) => {
      if (agent.agentId === MAIN_AGENT_ID) this.abortActive('agent_closed');
    }));
  }

  private activeHandle: IAgentScopeHandle | undefined;

  async predict(input: PromptPredictionInput): Promise<string | null> {
    if (!this.flags.enabled(PROMPT_PREDICTION_FLAG_ID) || this.active !== undefined) return null;
    const scope = this.resolveScope();
    if (scope === undefined || !this.sourceTurnMatches(scope, input.expectedTurnId)) return null;
    if (this.attemptedTurnIds.has(input.expectedTurnId)) return null;
    if (!this.idle(scope.loop.snapshot(), this.activity.state())) return null;

    const contextSnapshot = scope.loop.rawHistory();
    this.attemptedTurnIds.add(input.expectedTurnId);
    const controller = new AbortController();
    const active: ActivePrediction = {
      predictionId: input.predictionId,
      expectedTurnId: input.expectedTurnId,
      controller,
      deadline: createDeadlineAbortSignal(controller.signal, PROMPT_PREDICTION_TIMEOUT_MS),
      startedAt: Date.now(),
      requested: false,
      outcome: 'error',
    };
    this.active = active;
    this.activeHandle = scope.handle;
    try {
      if ((await this.isSuppressedByMode(scope, active.deadline.signal)) || !this.stillCurrent(active, scope, contextSnapshot)) {
        active.outcome = 'stale';
        return null;
      }
      active.requested = true;
      scope.telemetry.track2('prediction_requested', {
        prediction_id: active.predictionId,
        turn_id: active.expectedTurnId,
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
        attributes: { kind: 'prediction', turnId: active.expectedTurnId },
        policy: { retry: { maxAttemptsPerStep: 1 } },
      }).generate(
        {},
        {
          signal: active.deadline.signal,
          onEvent: (event) => {
            if (event.type === 'llm.delta.request_id') requestId = event.requestId;
          },
        },
      ), active.deadline.signal);
      if (outcome.type === 'failed') throw errorFromLlmMessage(outcome.error as Parameters<typeof errorFromLlmMessage>[0]);
      if (outcome.type === 'aborted') {
        const message = outcome.reason instanceof Error ? outcome.reason.message : 'The operation was aborted.';
        throw new DOMException(message, 'AbortError');
      }
      active.usage = outcome.usage;
      active.requestId = outcome.requestId ?? requestId;
      active.timing = outcome.timing;
      const prediction = parsePrediction(outcome);
      if (prediction.text === null) {
        active.outcome = outcome.message.toolCalls.length > 0
          ? 'tool_call'
          : prediction.empty ? 'empty' : 'invalid';
        return null;
      }
      active.predictionChars = prediction.text.length;
      if (await this.isSuppressedByMode(scope, active.deadline.signal)) {
        active.outcome = 'stale';
        return null;
      }
      if (!this.stillCurrent(active, scope, contextSnapshot)) {
        active.outcome = 'stale';
        return null;
      }
      active.outcome = 'generated';
      return prediction.text;
    } catch {
      active.outcome = active.deadline.timedOut()
        ? 'timeout'
        : active.deadline.signal.aborted
          ? 'cancelled'
          : 'error';
      return null;
    } finally {
      if (active.requested) {
        if (active.outcome === 'error' && active.deadline.signal.aborted) {
          active.outcome = active.deadline.timedOut() ? 'timeout' : 'cancelled';
        }
        const inputTokens = active.usage === undefined
          ? undefined
          : active.usage.inputOther +
            (active.usage.inputCacheRead ?? 0) +
            active.usage.inputCacheCreation;
        const cacheReadPct = inputTokens === undefined || inputTokens === 0
          ? undefined
          : Math.round(((active.usage?.inputCacheRead ?? 0) / inputTokens) * 10_000) / 100;
        const properties: PredictionGeneratedEvent = {
          prediction_id: active.predictionId,
          turn_id: active.expectedTurnId,
          status: active.outcome,
          reason: active.outcome === 'cancelled'
            ? active.cancelReason ?? 'unspecified'
            : undefined,
          duration_ms: Date.now() - active.startedAt,
          prediction_chars: active.predictionChars,
          input_tokens: inputTokens,
          input_other: active.usage?.inputOther,
          output_tokens: active.usage?.output,
          input_cache_read: active.usage?.inputCacheRead,
          input_cache_creation: active.usage?.inputCacheCreation,
          cache_read_pct: cacheReadPct,
          ttft_ms: active.timing?.firstTokenLatencyMs,
          stream_duration_ms: active.timing?.streamDurationMs,
          request_build_ms: active.timing?.requestBuildMs,
          server_first_token_ms: active.timing?.serverFirstTokenMs,
          server_decode_ms: active.timing?.serverDecodeMs,
          client_consume_ms: active.timing?.clientConsumeMs,
          client_blocked_ms: active.timing?.clientBlockedMs,
          request_id: active.requestId,
        };
        this.log.info('prompt prediction finished', properties);
        scope.telemetry.track2('prediction_generated', properties);
      }
      active.deadline.clear();
      if (this.active === active) {
        this.active = undefined;
        this.activeHandle = undefined;
      }
    }
  }

  cancel(predictionId: string, reason: PromptPredictionCancelReason = 'unspecified'): boolean {
    const active = this.active;
    if (
      active === undefined ||
      active.predictionId !== predictionId ||
      active.controller.signal.aborted
    ) {
      return false;
    }
    active.outcome = 'cancelled';
    active.cancelReason = reason;
    active.controller.abort(abortError(`Prompt prediction cancelled: ${reason}`));
    return true;
  }

  override dispose(): void {
    this.abortActive('disposed');
    super.dispose();
  }

  private abortActive(reason: PromptPredictionCancelReason): void {
    const active = this.active;
    if (active === undefined || active.controller.signal.aborted) return;
    if (active.outcome !== 'generated') active.outcome = 'cancelled';
    active.cancelReason = reason;
    active.controller.abort(abortError(`Prompt prediction cancelled: ${reason}`));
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
        modeMutex: optionalService(handle, IAgentModeMutexService),
        goal: optionalService(handle, IAgentGoalService),
      };
    } catch {
      return undefined;
    }
  }

  private async isSuppressedByMode(
    scope: PredictionScope,
    signal: AbortSignal,
  ): Promise<boolean> {
    if ((await abortable(scope.plan.status(), signal)) !== null) {
      return true;
    }
    if ((scope.modeMutex?.activeModes().length ?? 0) > 0) {
      return true;
    }
    if (scope.goal?.getGoal().goal?.status === 'active') {
      return true;
    }
    return false;
  }

  private sourceTurnMatches(scope: PredictionScope, expectedTurnId: number): boolean {
    const lastEnded = scope.states.get(turnKey).lastEnded;
    return (
      lastEnded?.turnId === expectedTurnId &&
      lastEnded.reason === 'completed' &&
      this.activity.state().lastTurnReason === 'completed'
    );
  }

  private stillCurrent(
    active: ActivePrediction,
    scope: PredictionScope,
    contextSnapshot: readonly Message[],
  ): boolean {
    return (
      this.active === active &&
      this.activeHandle === scope.handle &&
      !active.deadline.signal.aborted &&
      this.flags.enabled(PROMPT_PREDICTION_FLAG_ID) &&
      this.agents.handleOf(MAIN_AGENT_ID) === scope.handle &&
      scope.loop.rawHistory() === contextSnapshot &&
      this.sourceTurnMatches(scope, active.expectedTurnId) &&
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
      !activity.busy &&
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

function optionalService<T>(
  handle: IAgentScopeHandle,
  id: ServiceIdentifier<T>,
): T | undefined {
  try {
    return handle.accessor.get(id);
  } catch {
    return undefined;
  }
}
