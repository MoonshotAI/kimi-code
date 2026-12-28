import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';

import { CoreErrors } from '#/_base/errors/codes';
import { Error2, isError2 } from '#/_base/errors/errors';
import { fromErrorPayload, isCodedError, toKimiErrorPayload } from '#/_base/errors/serialize';
import { abortError } from '#/_base/utils/abort';
import { retryErrorFields } from '#/_base/utils/retry';
import type { AssistantMessage, UserMessage } from '@moonshot-ai/core/llm/message';
import type { FinishReason, LlmOutcome, LlmTiming } from '@moonshot-ai/core/llm/response';
import { mergeUsagePatch, toPublicUsage, type TokenUsage } from '@moonshot-ai/core/llm/usage';
import type { Loop, LoopEmitted, StepStartingEvent, TurnOutcome } from '@moonshot-ai/core/loop/index';

import type { AgentActivityTurnSnapshot, LoopRunResult, LoopSnapshot, TurnResult } from './loop';
import { isTurnStartingBlocked, stepStopReason } from './outcome';

const MAX_STEP_SIGNAL_LISTENERS = 64;

interface RuntimeStepState {
  readonly number: number;
  readonly uuid: string;
  readonly signal: AbortSignal;
  entry?: AssistantMessage;
  usage?: TokenUsage;
  timing?: LlmTiming;
  providerFinishReason?: FinishReason;
  rawFinishReason?: string;
  llmOutcomeType?: LlmOutcome['type'];
  pendingToolIds: Set<string>;
}

export interface ActiveTurnRuntime {
  readonly id: number;
  readonly controller: AbortController;
  steerController: AbortController;
  readonly startedAt: number;
  steps: number;
  gatedSteps: number;
  readonly stepIds: Map<number, string>;
  current: RuntimeStepState | undefined;
  lastStopReason: FinishReason | undefined;
  stopReason: string | undefined;
  retry: AgentActivityTurnSnapshot['retry'] | undefined;
  streamPartCount: number;
}

export type TurnRuntimeTransition =
  | { readonly kind: 'settled'; readonly turn: ActiveTurnRuntime; readonly result: TurnResult }
  | { readonly kind: 'dropped'; readonly turnId: number }
  | { readonly kind: 'blocked'; readonly outcome: Extract<TurnOutcome, { type: 'blocked' }> }
  | undefined;

export interface TurnRuntimeOptions {
  readonly agentId: string;
  readonly isGatePassed: (turnId: number) => boolean;
  readonly onActivate?: (turnId: number) => void;
  readonly onGatePassed?: (turnId: number) => void;
  readonly recordStreamPart: (turnId: number, step: number, block: number) => void;
  readonly warn: (message: string, details: Record<string, unknown>) => void;
}

function createStepState(number: number, signal: AbortSignal, uuid: string = randomUUID()): RuntimeStepState {
  return { number, uuid, signal, pendingToolIds: new Set() };
}

export class AgentTurnRuntime {
  private active: ActiveTurnRuntime | undefined;
  private endingTurn: ActiveTurnRuntime | undefined;
  private turnWatch: { timer: NodeJS.Timeout; signature: string; since: number; lastWarnAt: number } | undefined;
  private readonly promptOnlyTurnIds = new Set<number>();
  private gateNotifiedTurnId: number | undefined;
  lastResult: TurnResult | undefined;

  constructor(private readonly options: TurnRuntimeOptions) {}

  get current(): ActiveTurnRuntime | undefined {
    return this.active ?? this.endingTurn;
  }

  get steerSignal(): AbortSignal | undefined {
    return this.active?.steerController.signal;
  }

  abort(turnId: number, reason: unknown): void {
    const active = this.active;
    if (active?.id !== turnId || active.controller.signal.aborted) return;
    active.controller.abort(reason);
  }

  abortSteer(): void {
    this.active?.steerController.abort(abortError('Steered by new input'));
  }

  close(reason: unknown): void {
    const active = this.active;
    active?.controller.abort(reason);
    active?.steerController.abort(reason);
    this.disarmTurnWatch();
  }

  stepStarting(event: StepStartingEvent): undefined {
    const turn = this.active;
    if (turn === undefined) return undefined;
    if (turn.steerController.signal.aborted) turn.steerController = new AbortController();
    turn.gatedSteps = event.step;
    if (!this.promptOnlyTurnIds.has(turn.id)) turn.steps = Math.max(turn.steps, event.step);
    turn.retry = undefined;
    const step = turn.current ?? createStepState(event.step, turn.controller.signal);
    turn.current = step;
    EventEmitter.setMaxListeners(MAX_STEP_SIGNAL_LISTENERS, turn.controller.signal);
    return undefined;
  }

  beginTurnEnded(turnId: number): void {
    const turn = this.active;
    if (turn === undefined || turn.id !== turnId) return;
    this.endingTurn = turn;
    this.active = undefined;
    this.disarmTurnWatch();
  }

  observe(event: LoopEmitted): TurnRuntimeTransition {
    const transition = this.reduce(event);
    if (event.type === 'turn.ended') {
      this.promptOnlyTurnIds.delete(event.turnId);
      if (this.gateNotifiedTurnId === event.turnId) this.gateNotifiedTurnId = undefined;
    }
    return transition;
  }

  snapshot(
    loop: Loop | undefined,
    queue: readonly UserMessage[],
    notificationCount: number,
    paused: boolean,
    hasPendingRequests: boolean,
    activePromptId: string | undefined,
    activeRequestId: string | undefined,
  ): LoopSnapshot {
    return {
      state: loop?.state.status === 'running' || this.active !== undefined ? 'running' : 'idle',
      activeTurnId: loop?.state.turn?.id ?? this.active?.id,
      activePromptId,
      queue,
      notificationCount,
      paused,
      hasPendingRequests,
      turn: this.snapshotTurn(loop),
      activeRequestId,
    };
  }

  snapshotTurn(loop: Loop | undefined): AgentActivityTurnSnapshot | undefined {
    const active = this.active;
    const current = active?.current;
    const retry = active?.retry;
    const step = current?.number ?? active?.gatedSteps;
    if (active === undefined || step === undefined) return undefined;
    return {
      turnId: active.id,
      phase: retry !== undefined ? 'retrying' : (current?.pendingToolIds.size ?? 0) > 0 ? 'tool_call' : 'running',
      step,
      stepId: active.stepIds.get(step),
      ending: active.controller.signal.aborted,
      endingReason: active.controller.signal.aborted ? 'aborted' : undefined,
      retry,
      activeToolCalls: (loop?.state.calls ?? []).map((call) => ({ toolCallId: call.toolCall.id, name: call.toolCall.name })),
      usage: current?.usage,
      timing: current?.timing,
      providerFinishReason: current?.providerFinishReason,
      rawFinishReason: current?.rawFinishReason,
      since: active.startedAt,
    };
  }

  private notifyGatePassed(turnId: number): void {
    if (this.gateNotifiedTurnId === turnId || !this.options.isGatePassed(turnId)) return;
    this.gateNotifiedTurnId = turnId;
    this.options.onGatePassed?.(turnId);
  }

  private reduce(event: LoopEmitted): TurnRuntimeTransition {
    if (event.type === 'turn.started') {
      if (event.promptOnly === true) this.promptOnlyTurnIds.add(event.turnId);
      if (event.startBlocked === true || this.active !== undefined) return undefined;
      this.activate(event.turnId);
      this.notifyGatePassed(event.turnId);
      return undefined;
    } else if (event.type === 'turn.resumed') {
      if (this.active !== undefined) return undefined;
      this.activate(event.turnId);
      this.notifyGatePassed(event.turnId);
      return undefined;
    } else if (event.type === 'step.started') {
      if (this.active === undefined) this.activate(event.turnId);
      const turn = this.active;
      if (turn === undefined || turn.id !== event.turnId) return undefined;
      this.notifyGatePassed(event.turnId);
      const step = createStepState(event.step, turn.controller.signal, event.stepId);
      turn.current = step;
      turn.stepIds.set(step.number, step.uuid);
      turn.streamPartCount = 0;
      return undefined;
    } else if (event.type === 'llm.requested') {
      const turn = this.active;
      if (turn === undefined) return undefined;
      if (turn.retry === undefined && turn.current !== undefined) return undefined;
      const stepNumber = turn.current?.number ?? turn.gatedSteps;
      turn.current = createStepState(stepNumber, turn.controller.signal, turn.stepIds.get(stepNumber));
      turn.retry = undefined;
      return undefined;
    } else if (event.type === 'llm.delta.part') {
      const turn = this.active;
      if (turn === undefined) return undefined;
      const step = turn.current;
      if (event.block !== undefined && step !== undefined) this.options.recordStreamPart(turn.id, event.step, event.block);
      turn.streamPartCount += 1;
      return undefined;
    } else if (event.type === 'llm.ended') {
      const outcome = event.outcome;
      const step = this.active?.current;
      if (step !== undefined) step.llmOutcomeType = outcome.type;
      if (step !== undefined && outcome.type === 'done') {
        step.timing = outcome.timing;
        step.usage = toPublicUsage(outcome.usage);
      }
      return undefined;
    } else if (event.type === 'llm.delta.usage') {
      const step = this.active?.current;
      if (step !== undefined) step.usage = toPublicUsage(mergeUsagePatch(step.usage, event.usage));
      return undefined;
    } else if (event.type === 'llm.delta.finish') {
      const step = this.active?.current;
      if (step !== undefined) {
        step.providerFinishReason = event.finish.finishReason ?? undefined;
        step.rawFinishReason = event.finish.rawFinishReason ?? undefined;
      }
      return undefined;
    } else if (event.type === 'llm.retry') {
      const turn = this.active;
      if (turn === undefined) return undefined;
      if (event.reason === 'recovery') {
        turn.current = undefined;
        return undefined;
      }
      const fields = retryErrorFields(event.error);
      turn.retry = {
        failedAttempt: event.failedAttempt,
        nextAttempt: event.nextAttempt,
        maxAttempts: event.maxAttempts,
        delayMs: event.delayMs,
        errorName: fields.errorName,
        statusCode: fields.statusCode,
      };
      turn.current = undefined;
      return undefined;
    } else if (event.type === 'message.appended') {
      if ((event.source === 'normal' || event.source === 'notify') && this.active?.id === event.turnId) {
        this.notifyGatePassed(event.turnId);
      }
      if (event.source !== 'llm') return undefined;
      const turn = this.active;
      const step = turn?.current;
      if (turn === undefined || step === undefined) return undefined;
      if (step.llmOutcomeType === 'failed') return undefined;
      step.entry = event.message as AssistantMessage;
      const attributes = step.entry.attributes;
      step.usage = attributes?.usage ?? step.usage;
      step.providerFinishReason = attributes?.finish?.finishReason ?? step.providerFinishReason;
      step.rawFinishReason = attributes?.finish?.rawFinishReason ?? step.rawFinishReason;
      const toolCalls = step.entry.toolCalls;
      if (toolCalls.length > 0) {
        step.pendingToolIds = new Set(toolCalls.map((call) => call.id));
        return undefined;
      }
      if (attributes?.partial === true) return undefined;
      if (turn.controller.signal.aborted) {
        turn.current = undefined;
        return undefined;
      }
      turn.lastStopReason = step.providerFinishReason ?? 'completed';
      return undefined;
    } else if (event.type === 'tool.ended') {
      const turn = this.active;
      const step = turn?.current;
      if (turn === undefined || step === undefined) return undefined;
      step.pendingToolIds.delete(event.toolCallId);
      if (step.pendingToolIds.size > 0) return undefined;
      if (turn.controller.signal.aborted) {
        turn.current = undefined;
        return undefined;
      }
      turn.lastStopReason = 'tool_calls';
      return undefined;
    } else if (event.type === 'step.ended') {
      const turn = this.active;
      if (turn !== undefined) {
        const stopReason = stepStopReason(event.outcome);
        if (stopReason !== undefined) turn.stopReason = stopReason;
        turn.current = undefined;
      }
      return undefined;
    } else if (event.type === 'turn.ended') {
      const turn = this.endingTurn?.id === event.turnId
        ? this.endingTurn
        : this.active?.id === event.turnId ? this.active : undefined;
      if (turn !== undefined) {
        this.endingTurn = undefined;
        const outcome = event.outcome;
        if (!this.options.isGatePassed(event.turnId) && !isTurnStartingBlocked(outcome)) {
          this.clearActive();
          return { kind: 'dropped', turnId: event.turnId };
        }
        this.notifyGatePassed(event.turnId);
        const result = this.resultOf(turn, outcome);
        this.lastResult = result;
        this.clearActive();
        return { kind: 'settled', turn, result };
      }
      if (isTurnStartingBlocked(event.outcome)) return { kind: 'blocked', outcome: event.outcome };
      return undefined;
    }
    return undefined;
  }

  private resultOf(turn: ActiveTurnRuntime, outcome: TurnOutcome): TurnResult {
    if (outcome.type === 'aborted' || turn.controller.signal.aborted) {
      const reason: unknown = (turn.controller.signal.aborted ? turn.controller.signal.reason : undefined)
        ?? (outcome.type === 'aborted' ? outcome.reason : undefined)
        ?? abortError('Turn aborted');
      return { type: 'cancelled', steps: turn.steps, reason };
    }
    if (outcome.type === 'failed') {
      const failure = outcome.error;
      const error: unknown = (isError2(failure) ? failure : undefined)
        ?? (isCodedError(failure) ? fromErrorPayload(toKimiErrorPayload(failure)) : undefined)
        ?? failure
        ?? new Error('Turn failed');
      return { type: 'failed', steps: turn.steps, error };
    }
    if (outcome.type === 'blocked') {
      return { type: 'failed', steps: turn.steps, error: new Error2(CoreErrors.codes.INTERNAL, outcome.cause.message ?? outcome.cause.reason) };
    }
    const result: LoopRunResult = {
      type: 'completed',
      steps: turn.steps,
      truncated: turn.lastStopReason === 'truncated',
      stopReason: turn.stopReason,
    };
    return result;
  }

  private activate(turnId: number): void {
    if (this.active !== undefined) return;
    const controller = new AbortController();
    EventEmitter.setMaxListeners(MAX_STEP_SIGNAL_LISTENERS, controller.signal);
    const active: ActiveTurnRuntime = {
      id: turnId,
      controller,
      steerController: new AbortController(),
      startedAt: Date.now(),
      steps: 0,
      gatedSteps: 0,
      stepIds: new Map(),
      current: undefined,
      lastStopReason: undefined,
      stopReason: this.promptOnlyTurnIds.has(turnId) ? 'prompt_only' : undefined,
      retry: undefined,
      streamPartCount: 0,
    };
    this.active = active;
    this.armTurnWatch(active);
    this.options.onActivate?.(turnId);
  }

  private clearActive(): void {
    this.active = undefined;
    this.disarmTurnWatch();
  }

  private armTurnWatch(active: ActiveTurnRuntime): void {
    this.disarmTurnWatch();
    const signatureOf = (): string => [
      active.gatedSteps,
      active.steps,
      active.streamPartCount,
      active.current?.pendingToolIds.size ?? 0,
      active.retry?.nextAttempt ?? 0,
    ].join(':');
    const watch = { timer: undefined as unknown as NodeJS.Timeout, signature: signatureOf(), since: Date.now(), lastWarnAt: 0 };
    watch.timer = setInterval(() => {
      if (this.active !== active) {
        this.disarmTurnWatch();
        return;
      }
      const signature = signatureOf();
      if (signature !== watch.signature) {
        watch.signature = signature;
        watch.since = Date.now();
        return;
      }
      const silentMs = Date.now() - watch.since;
      if (silentMs < 10 * 60_000 || Date.now() - watch.lastWarnAt < 10 * 60_000) return;
      watch.lastWarnAt = Date.now();
      this.options.warn('turn watchdog: no new events from the running turn', {
        agentId: this.options.agentId,
        turnId: active.id,
        silentMinutes: Math.round(silentMs / 60_000),
        steps: active.steps,
      });
    }, 60_000);
    watch.timer.unref();
    this.turnWatch = watch;
  }

  private disarmTurnWatch(): void {
    if (this.turnWatch === undefined) return;
    clearInterval(this.turnWatch.timer);
    this.turnWatch = undefined;
  }
}
