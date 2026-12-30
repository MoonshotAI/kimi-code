import { randomUUID } from 'node:crypto';

import type { Fiber, ServiceFunctionRecipe } from '#/_base/di/fiber';
import { DisposableStore } from '#/_base/di/lifecycle';
import type { IAgentScopeHandle } from '#/_base/di/scope';
import { ILogService } from '#/_base/log/log';
import { abortable, abortError, createDeadlineAbortSignal, type DeadlineAbortSignal } from '#/_base/utils/abort';
import { ContextUndone } from '#/agent/undo/undoService';
import { onLoopEvent, type AgentLoopEvent } from '#/agent/loop/agentLoopEvent';
import { IAgentLoopService, type LoopSnapshot } from '#/agent/loop/loop';
import { errorFromLlmMessage } from '#/features/providerCatalog/catalog/errors';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import type { ClientKind } from '#/app/clientKind/clientKind';
import { IConfigService } from '#/app/config/config';
import { IEventBus } from '#/app/event/eventBus';
import type { PredictionGeneratedEvent } from '#/app/telemetry/events';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IAgentPlanService } from '#/features/plan/plan';
import { createUserMessage, type Message } from '@moonshot-ai/core/llm/message';
import type { LlmOutcome, LlmTiming } from '@moonshot-ai/core/llm/response';
import type { LoopEmitted } from '@moonshot-ai/core/loop/index';
import type { TokenUsage } from '@moonshot-ai/core/llm/usage';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import {
  ISessionActivityView,
  type SessionActivityState,
} from '#/session/sessionActivity/sessionActivity';

import {
  PROMPT_PREDICTION_SECTION,
  type PromptPredictionConfig,
} from './configSection';
import {
  ISessionPromptPredictionService,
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
  readonly plan: IAgentPlanService;
  readonly telemetry: ITelemetryService;
}

const PROMPT_PREDICTION_DEFAULT_CLIENT_KINDS: ReadonlySet<ClientKind> = new Set([
  'cli',
  'cli/web',
  'cli/rc',
  'desktop',
  'desktop/rc',
]);

export const sessionPromptPredictionService = Object.assign(
  (fiber: Fiber): ISessionPromptPredictionService => {
    const agents = fiber.get(IAgentLifecycleService);
    const activity = fiber.get(ISessionActivityView);
    const config = fiber.get(IConfigService);
    const log = fiber.get(ILogService);
    const bootstrap = fiber.get(IBootstrapService);

    function isEnabled(): boolean {
      if (
        bootstrap.clientKind !== undefined &&
        !PROMPT_PREDICTION_DEFAULT_CLIENT_KINDS.has(bootstrap.clientKind)
      ) {
        const { managedValue, memoryValue, envValue, userValue } =
          config.inspect<PromptPredictionConfig>(PROMPT_PREDICTION_SECTION);
        for (const layer of [managedValue, memoryValue, envValue, userValue]) {
          if (layer?.enabled !== undefined) return layer.enabled;
        }
        return false;
      }
      return config.get<PromptPredictionConfig>(PROMPT_PREDICTION_SECTION)?.enabled === true;
    }

    let slot: PredictionSlot | undefined;
    let mainBus: DisposableStore | undefined;
    let mainHandle: IAgentScopeHandle | undefined;

    function abortActive(reason: PromptPredictionCancelReason): void {
      if (slot === undefined || slot.controller.signal.aborted) return;
      if (slot.outcome !== 'generated') slot.outcome = 'cancelled';
      slot.cancelReason = reason;
      slot.controller.abort(abortError(`Prompt prediction cancelled: ${reason}`));
    }

    function invalidate(reason: PromptPredictionCancelReason): void {
      if (slot === undefined) return;
      abortActive(reason);
      slot = undefined;
    }

    function detachMainAgent(): void {
      mainBus?.dispose();
      mainBus = undefined;
      mainHandle = undefined;
    }

    function attachMainAgent(handle: IAgentScopeHandle): void {
      detachMainAgent();
      let bus: IEventBus;
      try {
        bus = handle.accessor.get(IEventBus);
      } catch {
        return;
      }
      const subscriptions = new DisposableStore();
      const committedTurnIds = new Set<number>();
      const markCommitted = (turnId: number): void => {
        committedTurnIds.add(turnId);
      };
      subscriptions.add(onLoopEvent(bus, 'turn.starting', (_event, envelope) => {
        if (envelope.agentId !== MAIN_AGENT_ID) return;
        invalidate('activity_turn_started');
      }));
      subscriptions.add(onLoopEvent(bus, 'turn.started', (event, envelope) => {
        if (envelope.agentId !== MAIN_AGENT_ID) return;
        invalidate('activity_turn_started');
      }));
      subscriptions.add(onLoopEvent(bus, 'step.started', (event, envelope) => {
        if (envelope.agentId === MAIN_AGENT_ID) markCommitted(event.turnId);
      }));
      subscriptions.add(onLoopEvent(bus, 'turn.resumed', (event, envelope) => {
        if (envelope.agentId !== MAIN_AGENT_ID) return;
        markCommitted(event.turnId);
        invalidate('activity_turn_started');
      }));
      subscriptions.add(onLoopEvent(bus, 'message.appended', (event, envelope) => {
        if (envelope.agentId !== MAIN_AGENT_ID) return;
        if (event.blocked === true || (event.source !== 'normal' && event.source !== 'notify')) return;
        markCommitted(event.turnId);
      }));
      subscriptions.add(onLoopEvent(bus, 'turn.ended', (event, envelope) => {
        if (envelope.agentId !== MAIN_AGENT_ID) return;
        if (!committedTurnIds.delete(event.turnId)) return;
        onTurnEnded(event, envelope);
      }));
      subscriptions.add(bus.subscribe(ContextUndone, () => invalidate('session')));
      subscriptions.add(onLoopEvent(bus, 'context.settled', (event, envelope) => {
        if (envelope.agentId !== MAIN_AGENT_ID) return;
        if (event.reason === 'clear' || event.reason === 'context.clear') invalidate('session');
      }));
      mainBus = subscriptions;
      mainHandle = handle;
    }

    function resolveScope(): PredictionScope | undefined {
      const handle = agents.handleOf(MAIN_AGENT_ID);
      if (handle === undefined) return undefined;
      try {
        return {
          handle,
          loop: handle.accessor.get(IAgentLoopService),
          plan: handle.accessor.get(IAgentPlanService),
          telemetry: handle.accessor.get(ITelemetryService),
        };
      } catch {
        return undefined;
      }
    }

    function idle(loop: LoopSnapshot, state: SessionActivityState): boolean {
      return (
        loop.state === 'idle' &&
        loop.activeTurnId === undefined &&
        loop.turn === undefined &&
        loop.queue.length === 0 &&
        loop.notificationCount === 0 &&
        !loop.hasPendingRequests &&
        !loop.paused &&
        !state.mainTurnActive &&
        state.pendingInteraction === 'none'
      );
    }

    function stillCurrent(
      current: PredictionSlot,
      scope: PredictionScope,
      contextSnapshot: readonly Message[],
    ): boolean {
      return (
        slot === current &&
        !current.deadline.signal.aborted &&
        isEnabled() &&
        agents.handleOf(MAIN_AGENT_ID) === current.handle &&
        scope.loop.rawHistory() === contextSnapshot &&
        idle(scope.loop.snapshot(), activity.state())
      );
    }

    function reportFinished(finished: PredictionSlot, scope: PredictionScope): void {
      if (!finished.requested) return;
      if (finished.outcome === 'error' && finished.deadline.signal.aborted) {
        finished.outcome = finished.deadline.timedOut() ? 'timeout' : 'cancelled';
      }
      const inputTokens = finished.usage === undefined
        ? undefined
        : finished.usage.inputOther +
          (finished.usage.inputCacheRead ?? 0) +
          finished.usage.inputCacheCreation;
      const cacheReadPct = inputTokens === undefined || inputTokens === 0
        ? undefined
        : Math.round(((finished.usage?.inputCacheRead ?? 0) / inputTokens) * 10_000) / 100;
      const properties: PredictionGeneratedEvent = {
        prediction_id: finished.predictionId,
        turn_id: finished.turnId,
        status: finished.outcome,
        reason: finished.outcome === 'cancelled'
          ? finished.cancelReason ?? 'unspecified'
          : undefined,
        duration_ms: Date.now() - finished.startedAt,
        prediction_chars: finished.predictionChars,
        input_tokens: inputTokens,
        input_other: finished.usage?.inputOther,
        output_tokens: finished.usage?.output,
        input_cache_read: finished.usage?.inputCacheRead,
        input_cache_creation: finished.usage?.inputCacheCreation,
        cache_read_pct: cacheReadPct,
        ttft_ms: finished.timing?.firstTokenLatencyMs,
        stream_duration_ms: finished.timing?.streamDurationMs,
        request_build_ms: finished.timing?.requestBuildMs,
        server_first_token_ms: finished.timing?.serverFirstTokenMs,
        server_decode_ms: finished.timing?.serverDecodeMs,
        client_consume_ms: finished.timing?.clientConsumeMs,
        client_blocked_ms: finished.timing?.clientBlockedMs,
        request_id: finished.requestId,
      };
      log.info('prompt prediction finished', properties);
      scope.telemetry.track2('prediction_generated', properties);
    }

    async function run(current: PredictionSlot, scope: PredictionScope): Promise<string | null> {
      const contextSnapshot = scope.loop.rawHistory();
      let result: string | null = null;
      try {
        const plan = await abortable(scope.plan.status(), current.deadline.signal);
        if (plan !== null || !stillCurrent(current, scope, contextSnapshot)) {
          current.outcome = 'stale';
          return null;
        }
        current.requested = true;
        scope.telemetry.track2('prediction_requested', {
          prediction_id: current.predictionId,
          turn_id: current.turnId,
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
          attributes: { kind: 'prediction', turnId: current.turnId },
          policy: { retry: { maxAttemptsPerStep: 1 } },
        }).generate(
          {},
          {
            signal: current.deadline.signal,
            onEvent: (event) => {
              if (event.type === 'llm.delta.request_id') requestId = event.requestId;
            },
          },
        ), current.deadline.signal);
        if (outcome.type === 'failed') throw errorFromLlmMessage(outcome.error, outcome.diagnostics);
        if (outcome.type === 'aborted') {
          const message = outcome.reason instanceof Error ? outcome.reason.message : 'The operation was aborted.';
          throw new DOMException(message, 'AbortError');
        }
        current.usage = outcome.usage;
        current.requestId = outcome.requestId ?? requestId;
        current.timing = outcome.timing;
        const prediction = parsePrediction(outcome);
        if (prediction.text === null) {
          current.outcome = outcome.message.toolCalls.length > 0
            ? 'tool_call'
            : prediction.empty ? 'empty' : 'invalid';
          return null;
        }
        current.predictionChars = prediction.text.length;
        if ((await abortable(scope.plan.status(), current.deadline.signal)) !== null) {
          current.outcome = 'stale';
          return null;
        }
        if (!stillCurrent(current, scope, contextSnapshot)) {
          current.outcome = 'stale';
          return null;
        }
        current.outcome = 'generated';
        result = prediction.text;
        return result;
      } catch {
        current.outcome = current.deadline.timedOut()
          ? 'timeout'
          : current.deadline.signal.aborted
            ? 'cancelled'
            : 'error';
        return null;
      } finally {
        current.settled = true;
        reportFinished(current, scope);
        current.deadline.clear();
        if (result === null && slot === current) slot = undefined;
      }
    }

    function onTurnEnded(event: Extract<LoopEmitted, { type: 'turn.ended' }>, envelope: AgentLoopEvent): void {
      if (!isEnabled()) return;
      if (bootstrap.args.nonInteractive === true) return;
      if (event.outcome.type !== 'done') return;
      if (event.continuation === 'turn') return;
      const scope = resolveScope();
      if (scope === undefined || !idle(scope.loop.snapshot(), activity.state())) return;

      invalidate('new_turn');
      const controller = new AbortController();
      const created: PredictionSlot = {
        turnId: event.turnId,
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
      slot = created;
      created.promise = run(created, scope);
    }

    const subscriptions = new DisposableStore();
    subscriptions.add(activity.onDidChange((event) => {
      if (event.state.pendingInteraction !== 'none') abortActive('activity_interaction');
    }));
    subscriptions.add(config.onDidChangeConfiguration((event) => {
      if (event.domain === PROMPT_PREDICTION_SECTION && !isEnabled()) invalidate('unspecified');
    }));
    subscriptions.add(agents.onWillClose((agent) => {
      if (agent.agentId === MAIN_AGENT_ID) invalidate('agent_will_close');
    }));
    subscriptions.add(agents.onDidCreateScope(({ handle }) => {
      if (handle.id !== MAIN_AGENT_ID || handle === mainHandle) return;
      invalidate('agent_replaced');
      attachMainAgent(handle);
    }));
    subscriptions.add(agents.onDidClose((agent) => {
      if (agent.agentId !== MAIN_AGENT_ID) return;
      invalidate('agent_closed');
      detachMainAgent();
    }));
    const existing = agents.handleOf(MAIN_AGENT_ID);
    if (existing !== undefined) attachMainAgent(existing);

    fiber.effect(() => () => {
      const active = slot;
      invalidate('disposed');
      active?.deadline.clear();
      subscriptions.dispose();
      detachMainAgent();
    });

    return {
      _serviceBrand: undefined,
      predict(input: PromptPredictionInput): Promise<string | null> {
        const current = slot;
        if (current === undefined || !isEnabled()) return Promise.resolve(null);
        if (input.expectedTurnId !== undefined && input.expectedTurnId !== current.turnId) return Promise.resolve(null);
        if (agents.handleOf(MAIN_AGENT_ID) !== current.handle) return Promise.resolve(null);
        if (Date.now() - current.endedAt > PROMPT_PREDICTION_MAX_TURN_AGE_MS) {
          invalidate('unspecified');
          return Promise.resolve(null);
        }
        current.callerIds.add(input.predictionId);
        return current.promise;
      },
      cancel(predictionId: string, reason: PromptPredictionCancelReason = 'unspecified'): boolean {
        if (slot === undefined || slot.settled || slot.controller.signal.aborted) return false;
        if (predictionId !== slot.predictionId && !slot.callerIds.has(predictionId)) return false;
        abortActive(reason);
        return true;
      },
    };
  },
  {
    inject: [
      IAgentLifecycleService,
      ISessionActivityView,
      IConfigService,
      ILogService,
      IBootstrapService,
    ],
  },
) as ServiceFunctionRecipe;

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
