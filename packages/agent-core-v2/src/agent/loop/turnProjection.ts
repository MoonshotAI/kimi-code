import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';

import { toDisposable, type IDisposable } from '#/_base/di/lifecycle';
import { abortError } from '#/_base/utils/abort';
import { retryErrorFields } from '#/_base/utils/retry';
import type { IEventDispatcher } from '#/state/eventDispatcher';
import type { ITelemetryService } from '#/app/telemetry/telemetry';
import type {
  TurnEndedEvent as TurnEndedTelemetryEvent,
  TurnInterruptedEvent,
  TurnStartedEvent as TurnStartedTelemetryEvent,
} from '#/app/telemetry/events';
import type { IPluginService } from '#/features/plugin/app/plugin';
import type { ILogService } from '#/_base/log/log';
import type { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import type { ActiveTurnPrompts, AgentPromptProjection, PendingTurn } from './promptProjection';
import {
  pairedRequestMessages,
  type Loop,
  type LoopEmitted,
  type StepStartingEvent,
  type TurnOutcome,
  type TurnTrigger,
} from '@moonshot-ai/core/loop/index';
import { apiRequestId, type LLMRequestTrace } from '#/agent/loop/requestObservation';
import type { FinishReason, LlmTiming } from '@moonshot-ai/core/llm/response';
import type { ThinkingEffort } from '@moonshot-ai/core/llm/request';
import {
  mergeUsagePatch,
  toPublicUsage,
  type TokenUsage,
} from '@moonshot-ai/core/llm/usage';
import type { AssistantMessage, Message, UserMessage } from '@moonshot-ai/core/llm/message';
import type { ContextMessage } from '#/agent/contextMemory/types';
import { ContextSpliced } from '#/agent/contextMemory/contextEvents';
import { contextFromHistoryEntry, EMPTY_LOOP_PROMPT } from './history';
import { AgentErrorEvent } from '#/features/mcp/agent/mcpEvents';
import { isTurnStartingBlocked, turnResultFromCoreEnded } from './turnOutcome';
import { turnEndedPayloadFromCore } from './turnOps';
import type {
  LoopSnapshot,
  LoopStepTool,
  TurnResult,
} from './loop';

const MAX_STEP_SIGNAL_LISTENERS = 64;

interface CoreStepState {
  readonly number: number;
  readonly uuid: string;
  readonly signal: AbortSignal;
  entry?: AssistantMessage;
  usage?: TokenUsage;
  timing?: LlmTiming;
  providerFinishReason?: FinishReason;
  rawFinishReason?: string;
  pendingToolIds: Set<string>;
  tools: LoopStepTool[];
}

interface ActiveTurn {
  readonly id: number;
  readonly prompt: ActiveTurnPrompts;
  readonly controller: AbortController;
  steerController: AbortController;
  readonly startedAt: number;
  steps: number;
  gatedSteps: number;
  readonly steeredPromptIds: Set<string>;
  readonly stepIds: Map<number, string>;
  current: CoreStepState | undefined;
  lastStopReason: FinishReason | undefined;
  retry: { failedAttempt: number; nextAttempt: number; maxAttempts: number; delayMs: number; errorName?: string; statusCode?: number } | undefined;
  streamPartCount: number;
  mode: 'agent' | 'plan' | undefined;
  providerType: string | undefined;
  protocol: string | undefined;
}

type TurnEndedEvent = Extract<LoopEmitted, { type: 'turn.ended' }>;

type PendingTurnEnd =
  | {
      readonly kind: 'active';
      readonly turnId: number;
      readonly turn: ActiveTurn;
      readonly result: TurnResult;
    }
  | {
      readonly kind: 'blocked';
      readonly turnId: number;
      readonly outcome: Extract<TurnOutcome, { type: 'blocked' }>;
      readonly result: TurnResult;
      readonly notify: boolean;
    };

export interface TurnProjectionOptions {
  readonly dispatcher: IEventDispatcher;
  readonly scopeContext: IAgentScopeContext;
  readonly telemetry: ITelemetryService;
  readonly plugins: IPluginService;
  readonly logger: ILogService;
  readonly prompts: AgentPromptProjection;
  readonly recordStreamPart: (turnId: number, step: number, block: number) => void;
}

export class AgentTurnProjection {
  private active: ActiveTurn | undefined;
  private pendingEnd: PendingTurnEnd | undefined;
  private lastResultValue: TurnResult | undefined;
  private activeRequestId: string | undefined;
  private turnWatch: { timer: NodeJS.Timeout; signature: string; since: number; lastWarnAt: number } | undefined;
  private readonly promptOnlyTurnIds = new Set<number>();
  private readonly turnStartMessages = new Map<number, UserMessage>();
  private readonly turnTriggers = new Map<number, TurnTrigger>();
  private historyView: {
    readonly source: readonly Message[];
    readonly danglingToolCallIds: ReadonlySet<string> | undefined;
    readonly messages: readonly ContextMessage[];
  } | undefined;

  constructor(private readonly options: TurnProjectionOptions) {}

  get lastResult(): TurnResult | undefined {
    return this.lastResultValue;
  }

  get requestTrace(): LLMRequestTrace | undefined {
    return this.activeRequestId === undefined ? undefined : { requestId: this.activeRequestId };
  }

  thinkingEffort: ThinkingEffort | undefined;

  get steerSignal(): AbortSignal | undefined {
    return this.active?.steerController.signal;
  }

  isActive(turnId: number): boolean {
    return this.active?.id === turnId;
  }

  abort(turnId: number, reason: unknown): void {
    const active = this.active;
    if (active?.id !== turnId || active.controller.signal.aborted) return;
    active.controller.abort(reason);
  }

  history(source: readonly Message[], danglingToolCallIds?: ReadonlySet<string>): readonly ContextMessage[] {
    const previous = this.historyView;
    if (previous?.source === source && previous.danglingToolCallIds === danglingToolCallIds) return previous.messages;
    const paired = pairedRequestMessages(source, danglingToolCallIds);
    const messages = paired.map((entry, index) => {
      if (previous?.source[index] === entry) return previous.messages[index]!;
      return this.contextForHistory(entry);
    });
    this.historyView = { source, danglingToolCallIds, messages };
    return messages;
  }

  private contextForHistory(entry: Message): ContextMessage {
    return contextFromHistoryEntry(entry);
  }

  invalidateHistory(): void {
    this.historyView = undefined;
  }

  snapshot(loop: Loop | undefined, queue: readonly UserMessage[], notificationCount: number, paused: boolean, hasPendingRequests: boolean): LoopSnapshot {
    const active = this.active;
    const current = active?.current;
    const retry = active?.retry;
    const step = current?.number ?? active?.gatedSteps;
    return {
      state: loop?.state.status === 'running' || active !== undefined ? 'running' : 'idle',
      activeTurnId: loop?.state.turn?.id ?? active?.id,
      activePromptId: this.options.prompts.activePrompt()?.id,
      queue,
      notificationCount,
      paused,
      hasPendingRequests,
      turn: active === undefined || step === undefined
        ? undefined
        : {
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
          },
      activeRequestId: this.activeRequestId,
    };
  }

  stepStarting(event: StepStartingEvent): undefined {
    const turn = this.active;
    if (turn === undefined) return undefined;
    if (turn.steerController.signal.aborted) turn.steerController = new AbortController();
    turn.gatedSteps = event.step;
    if (!this.promptOnlyTurnIds.has(turn.id)) turn.steps = Math.max(turn.steps, event.step);
    turn.retry = undefined;
    this.activeRequestId = undefined;
    this.options.telemetry.setContext({ request_id: undefined });
    const step = turn.current ?? createStepState(event.step, turn.controller.signal);
    turn.current = step;
    EventEmitter.setMaxListeners(MAX_STEP_SIGNAL_LISTENERS, turn.controller.signal);
    return undefined;
  }

  stepTools(): readonly LoopStepTool[] {
    return this.active?.current?.tools ?? [];
  }

  subscribe(loop: Loop): IDisposable {
    return toDisposable(loop.subscribe((event) => {
      this.project(event, loop);
    }));
  }

  subscribeSettlement(loop: Loop): IDisposable {
    return toDisposable(loop.subscribe((event) => {
      if (event.type === 'turn.ended') this.settleEnded(event);
    }));
  }

  resultOf(turnId: number): TurnResult | undefined {
    return this.pendingEnd?.turnId === turnId ? this.pendingEnd.result : undefined;
  }

  private project(event: LoopEmitted, loop: Loop): void {
    if (event.type === 'turn.started') {
      this.turnTriggers.set(event.turnId, event.trigger);
      if (event.promptOnly === true) this.promptOnlyTurnIds.add(event.turnId);
      if (event.message !== undefined) this.turnStartMessages.set(event.turnId, event.message);
    }
    this.projectNow(event, loop);
    if (event.type === 'turn.ended') {
      this.promptOnlyTurnIds.delete(event.turnId);
      this.turnStartMessages.delete(event.turnId);
      this.turnTriggers.delete(event.turnId);
    }
  }

  private projectNow(event: LoopEmitted, loop: Loop): void {
    switch (event.type) {
      case 'turn.started': {
        if (event.promptOnly !== true || this.active !== undefined) return;
        const pending = this.options.prompts.activatePromptOnly(event);
        if (pending !== undefined) this.activate(pending, event.turnId);
        return;
      }
      case 'turn.resumed': {
        if (this.active !== undefined) return;
        const entry = event.message ?? EMPTY_LOOP_PROMPT;
        this.activate({ entry, trigger: event.trigger, message: entry }, event.turnId);
        return;
      }
      case 'step.started': {
        if (this.active === undefined) {
          const pending = this.options.prompts.activatePending(event.turnId);
          const startedMessage = this.turnStartMessages.get(event.turnId);
          const entry = pending?.entry ?? startedMessage ?? EMPTY_LOOP_PROMPT;
          const trigger = pending?.trigger ?? this.turnTriggers.get(event.turnId) ?? 'continue';
          const promptRecord = pending?.prompt
            ?? (trigger !== 'continue' && startedMessage !== undefined ? this.options.prompts.ensure(startedMessage, false) : undefined);
          this.activate(
            { entry, prompt: promptRecord, trigger, message: startedMessage ?? pending?.message ?? entry },
            event.turnId,
          );
        }
        const turn = this.active;
        if (turn === undefined || turn.id !== event.turnId) return;
        const step = createStepState(event.step, turn.controller.signal, event.stepId);
        turn.current = step;
        turn.stepIds.set(step.number, step.uuid);
        turn.streamPartCount = 0;
        return;
      }
      case 'llm.requested': {
        const turn = this.active;
        if (turn === undefined) return;
        this.activeRequestId = undefined;
        if (turn.retry === undefined && turn.current !== undefined) return;
        const stepNumber = turn.current?.number ?? turn.gatedSteps;
        turn.current = createStepState(stepNumber, turn.controller.signal, turn.stepIds.get(stepNumber));
        turn.retry = undefined;
        return;
      }
      case 'llm.delta.part': {
        const turn = this.active;
        if (turn === undefined) return;
        const step = turn.current;
        if (event.block !== undefined && step !== undefined) this.options.recordStreamPart(turn.id, event.step, event.block);
        turn.streamPartCount += 1;
        return;
      }
      case 'llm.delta.request_id': {
        this.activeRequestId = event.requestId;
        return;
      }
      case 'llm.ended': {
        const outcome = event.outcome;
        const errorRequestId = outcome.type === 'failed' ? apiRequestId(outcome.error) : undefined;
        this.activeRequestId = outcome.requestId ?? errorRequestId ?? this.activeRequestId;
        const step = this.active?.current;
        if (step !== undefined && outcome.type === 'done') {
          step.timing = outcome.timing;
          step.usage = toPublicUsage(outcome.usage);
        }
        return;
      }
      case 'llm.delta.usage': {
        const step = this.active?.current;
        if (step !== undefined) step.usage = toPublicUsage(mergeUsagePatch(step.usage, event.usage));
        return;
      }
      case 'llm.delta.finish': {
        const step = this.active?.current;
        if (step !== undefined) {
          step.providerFinishReason = event.finish.finishReason ?? undefined;
          step.rawFinishReason = event.finish.rawFinishReason ?? undefined;
        }
        return;
      }
      case 'llm.retry': {
        const turn = this.active;
        if (turn === undefined) return;
        if (event.reason === 'recovery') {
          turn.current = undefined;
          return;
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
        return;
      }
      case 'message.appended': {
        if (event.message === undefined) return;
        const history = loop.state.messages;
        const appended = history.at(-1);
        if (appended !== undefined) {
          void this.options.dispatcher.dispatch(new ContextSpliced({
            agentId: this.options.scopeContext.agentId,
            start: history.length - 1,
            deleteCount: 0,
            messages: [contextFromHistoryEntry(appended)],
          }));
        }
        this.options.prompts.appended(
          event,
          this.active !== undefined && this.active.id === event.turnId ? this.active.id : undefined,
        );
        if (event.source !== 'llm') return;
        const turn = this.active;
        const step = turn?.current;
        if (turn === undefined || step === undefined) return;
        step.entry = event.message as AssistantMessage;
        const attributes = step.entry.attributes;
        step.usage = attributes?.usage ?? step.usage;
        step.providerFinishReason = attributes?.finish?.finishReason ?? step.providerFinishReason;
        step.rawFinishReason = attributes?.finish?.rawFinishReason ?? step.rawFinishReason;
        const toolCalls = step.entry.toolCalls;
        if (toolCalls.length > 0) {
          step.pendingToolIds = new Set(toolCalls.map((call) => call.id));
          return;
        }
        if (attributes?.partial === true) return;
        if (turn.controller.signal.aborted) {
          turn.current = undefined;
          return;
        }
        turn.lastStopReason = step.providerFinishReason ?? 'completed';
        return;
      }
      case 'tool.ended': {
        const turn = this.active;
        const step = turn?.current;
        if (turn === undefined || step === undefined) return;
        step.pendingToolIds.delete(event.toolCallId);
        const toolCall = step.entry?.toolCalls.find((call) => call.id === event.toolCallId);
        if (toolCall !== undefined) step.tools.push({ toolCall, outcome: event.outcome, result: event.result });
        if (step.pendingToolIds.size > 0) return;
        if (turn.controller.signal.aborted) {
          turn.current = undefined;
          return;
        }
        turn.lastStopReason = 'tool_calls';
        return;
      }
      case 'tool.async_ended':
        return;
      case 'step.ended': {
        if (this.active?.current !== undefined) this.active.current = undefined;
        return;
      }
      case 'turn.ended': {
        const turn = this.active;
        if (turn !== undefined && turn.id === event.turnId) {
          this.finishTurn(turn, event);
          return;
        }
        if (!isTurnStartingBlocked(event.outcome)) return;
        this.endBlockedTurn(event, event.outcome);
        return;
      }
      case 'prompt.notified':
      case 'prompt.steered': {
        if (this.options.prompts.projectSteered(event)) this.active?.steerController.abort(abortError('Steered by new input'));
        return;
      }
      default:
        return;
    }
  }

  private endBlockedTurn(event: TurnEndedEvent, outcome: Extract<TurnOutcome, { type: 'blocked' }>): void {
    this.pendingEnd = {
      kind: 'blocked',
      turnId: event.turnId,
      outcome,
      result: turnResultFromCoreEnded(event),
      notify: this.turnTriggers.get(event.turnId) === 'notify',
    };
  }

  private activate(pending: PendingTurn, turnId: number): void {
    const promptRecord = pending.prompt;
    if (this.active !== undefined) return;
    const prompt = promptRecord === undefined
      ? this.options.prompts.beginWithoutPrompt()
      : this.options.prompts.begin(promptRecord, { ...pending.entry, content: pending.message.content });
    const controller = new AbortController();
    EventEmitter.setMaxListeners(MAX_STEP_SIGNAL_LISTENERS, controller.signal);
    const active: ActiveTurn = {
      id: turnId,
      prompt,
      controller,
      steerController: new AbortController(),
      startedAt: Date.now(),
      steps: 0,
      gatedSteps: 0,
      steeredPromptIds: new Set(),
      stepIds: new Map(),
      current: undefined,
      lastStopReason: undefined,
      retry: undefined,
      streamPartCount: 0,
      mode: undefined,
      providerType: undefined,
      protocol: undefined,
    };
    this.active = active;
    this.armTurnWatch(active);
    active.mode = this.options.telemetry.getContext().mode;
    const { provider_type, protocol } = this.options.telemetry.getContext();
    active.providerType = provider_type;
    active.protocol = protocol;
    this.options.telemetry.setContext({ turn_id: turnId });
    this.options.telemetry.setContext({ thinking_effort: this.thinkingEffort });
    const started: TurnStartedTelemetryEvent = {
      turn_id: turnId,
      mode: active.mode ?? 'agent',
      provider_type,
      protocol,
      enabled_plugins: this.options.plugins.enabledPluginIds()?.join(','),
    };
    this.options.telemetry.track2('turn_started', started);
    if (promptRecord !== undefined) this.options.prompts.launched(promptRecord, turnId);
  }

  private finishTurn(turn: ActiveTurn, event: TurnEndedEvent): void {
    if (this.active !== turn) return;
    const cancellation = turn.controller.signal.aborted
      ? { reason: turn.controller.signal.reason as unknown }
      : undefined;
    const result = turnResultFromCoreEnded(event, {
      ...(cancellation === undefined ? {} : { cancellation }),
      steps: turn.steps,
      truncated: turn.lastStopReason === 'truncated',
    });
    this.lastResultValue = result;
    this.active = undefined;
    this.options.prompts.endActive(turn.prompt);
    this.disarmTurnWatch();
    this.pendingEnd = { kind: 'active', turnId: turn.id, turn, result };
  }

  private settleEnded(event: TurnEndedEvent): void {
    const pending = this.pendingEnd;
    if (pending?.turnId !== event.turnId) return;
    this.pendingEnd = undefined;
    if (pending.kind === 'blocked') {
      const blocked = pending.outcome.cause.reason === 'blocked';
      if (pending.notify) this.options.prompts.activatePending(event.turnId);
      else this.options.prompts.gateRejected(event.turnId, blocked ? 'blocked' : 'failed', event.promptIds);
      if (!blocked) this.options.logger.warn('prompt gate failed', { error: pending.outcome.cause });
      return;
    }
    const { turn, result } = pending;
    const { error, durationMs = 0, interruptReason, requestId } = turnEndedPayloadFromCore(
      this.options.scopeContext.agentId,
      event,
      result,
    );
    if (error !== undefined) void this.options.dispatcher.dispatch(new AgentErrorEvent({ ...error, agentId: this.options.scopeContext.agentId }));
    this.options.prompts.complete(turn.id, result);
    if (interruptReason !== undefined) {
      const interrupted: TurnInterruptedEvent = {
        turn_id: turn.id,
        at_step: result.steps,
        mode: turn.mode ?? 'agent',
        interrupt_reason: interruptReason,
        provider_type: turn.providerType,
        protocol: turn.protocol,
        request_id: requestId,
      };
      this.options.telemetry.track2('turn_interrupted', interrupted);
    }
    const ended: TurnEndedTelemetryEvent = {
      turn_id: turn.id,
      reason: result.type === 'blocked' ? 'failed' : result.type,
      duration_ms: durationMs,
      mode: turn.mode ?? 'agent',
      error_type: error?.code,
      provider_type: turn.providerType,
      protocol: turn.protocol,
      request_id: requestId,
      enabled_plugins: this.options.plugins.enabledPluginIds()?.join(','),
    };
    this.options.telemetry.track2('turn_ended', ended);
    this.options.telemetry.setContext({ turn_id: undefined, request_id: undefined, thinking_effort: undefined });
    this.activeRequestId = undefined;
  }

  private armTurnWatch(active: ActiveTurn): void {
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
      this.options.logger.warn('turn watchdog: no new events from the running turn', {
        agentId: this.options.scopeContext.agentId,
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

  close(reason: unknown): void {
    const active = this.active;
    active?.controller.abort(reason);
    active?.steerController.abort(reason);
    this.disarmTurnWatch();
  }
}

function createStepState(number: number, signal: AbortSignal, uuid: string = randomUUID()): CoreStepState {
  return { number, uuid, signal, pendingToolIds: new Set(), tools: [] };
}
