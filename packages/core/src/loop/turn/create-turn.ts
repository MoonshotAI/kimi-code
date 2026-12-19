import { v4 as randomUUID } from 'uuid';
import { createActor, type Actor, type ActorControl, type ProcessControl } from '#/actor/index';
import type { UserMessage } from '#/llm/message';
import type { LlmOutcome, LlmTiming } from '#/llm/response';
import { withAbort, type AbortScope } from '#/utils/abort';
import type { LlmMessageTiming } from '../contract/emitted';
import type { QueuedItem } from '../contract/inbox';
import {
  convergeTurnOutcome,
  STEERED,
  type Cause,
  type StepOutcome,
  type TerminalTurnOutcome,
  type TurnOutcome,
} from '../contract/outcome';
import type { LoopProfile } from '../contract/profile';
import { hookFailureMessage, hookFailureReports, runtimeFailure, type HookFailure } from '#/hook/loop/failure';
import { isAbortError } from '#/llm/protocol/errors';
import {
  runMessageAppending,
  runStepEnding as runStepEndingHooks,
  runStepStarting,
  runToolBatchStarting,
  type StepEndingInput,
  type StepEndingRun,
  type StepStartingRun,
  type ToolBatchStartingRun,
} from '#/hook/loop/run';
import { runLoopRequest, type FullLoopLlmRequester, type LoopRequestProgress } from '../request';
import type {
  Turn,
  TurnEmitted,
  TurnEnding,
  TurnHookContext,
  TurnInput,
  TurnMessage,
  TurnPhase,
  TurnRuntime,
  TurnState,
  TurnStep,
  TurnToolBatchResult,
} from './contract';

interface OwnerRun<D> {
  readonly decision?: D;
  readonly appended: readonly TurnMessage[];
}

function llmMessageTiming(timing: LlmTiming | undefined): LlmMessageTiming | undefined {
  if (timing === undefined) return undefined;
  return {
    llmFirstTokenLatencyMs: timing.firstTokenLatencyMs,
    llmStreamDurationMs: timing.streamDurationMs,
  };
}

function toQueuedItem(item: TurnMessage): QueuedItem | undefined {
  if (item.kind === 'remind') return { kind: 'remind', message: item.message };
  return item.message.role === 'user' ? { kind: item.kind, message: item.message } : undefined;
}

type TurnControl = ActorControl<TurnState>;
type TurnProcess = ProcessControl<TurnState>;

function draftOutcome(step: TurnStep): StepOutcome {
  if (step.outcome !== undefined) return step.outcome;
  const llm = step.llm;
  if (llm === undefined) return { type: 'failed' };
  if (llm.type === 'aborted') return { type: 'aborted', reason: llm.reason };
  if (llm.type === 'failed') return { type: 'failed', error: llm.error };
  if (step.stopTurn === true) {
    return {
      type: 'done',
      cause: {
        by: 'tool',
        reason: 'stop_turn',
        ...(step.stopTurnReason === undefined ? {} : { message: step.stopTurnReason }),
      },
    };
  }
  if (llm.message.toolCalls.length === 0) return { type: 'done' };
  return { type: 'continue' };
}

function terminalFromHookFailures(
  failures: readonly HookFailure[],
  signal: AbortSignal,
): TerminalTurnOutcome | undefined {
  const blocking = failures.find((failure) => failure.blocking);
  if (blocking === undefined) return undefined;
  if (signal.aborted || isAbortError(blocking.error)) {
    return { type: 'aborted', reason: signal.aborted ? signal.reason : blocking.error };
  }
  return { type: 'failed', error: blocking.error };
}

function isFilteredDraft(step: TurnStep, draft: StepOutcome): boolean {
  if (draft.type !== 'done' && draft.type !== 'continue') return false;
  const llm = step.llm;
  if (llm?.type !== 'done') return false;
  return (llm.finish?.finishReason ?? llm.message.attributes?.finish?.finishReason) === 'filtered';
}

class ActorTurn implements Turn {
  readonly done: Promise<TurnOutcome>;

  private readonly scope: AbortScope;
  private readonly actor: Actor<TurnState>;
  private currentStep: TurnStep | undefined;
  private closingInput: object | undefined;
  private requester: FullLoopLlmRequester | undefined;
  private profile: LoopProfile | undefined;
  private readonly startedAt: number;
  private stopReason: string | undefined;
  private requestId: string | undefined;
  private toolsSettled = false;
  private filtered = false;
  private terminal: TerminalTurnOutcome | undefined;
  private started = false;
  private closeStarted = false;
  private abortFrom: 'created' | TurnPhase | undefined;
  private abortSettling = false;
  private abortGrace: ReturnType<typeof setTimeout> | undefined;
  private readonly expireAbortCallback: () => void;
  private activeBuffer: { active: boolean; messages: TurnMessage[] } | undefined;
  private uncommitted: TurnMessage[] = [];
  private forceCloseRequested = false;
  private bypassCloseWait: (() => void) | undefined;
  private doneSettled = false;
  private resolveDone!: (outcome: TurnOutcome) => void;

  constructor(input: TurnInput, private readonly runtime: TurnRuntime) {
    this.scope = withAbort(runtime.signal);
    this.actor = createActor<TurnState>({
      initial: { ...input, phase: 'created' },
    });
    this.expireAbortCallback = this.actor.bind(() => this.expireAbort());
    this.startedAt = Date.now();
    this.done = new Promise((resolve) => {
      this.resolveDone = resolve;
    });
  }

  get id(): number {
    return this.state.id;
  }

  get state(): TurnState {
    return this.actor.state;
  }

  private get phase(): 'created' | TurnPhase {
    return this.actor.state.phase;
  }

  private get step(): number {
    return this.actor.state.step;
  }

  private get closing(): boolean {
    return this.closeStarted || this.phase === 'finishing';
  }

  private get finished(): boolean {
    return this.actor.state.phase === 'finished';
  }

  private setPhase(ctrl: TurnControl, phase: 'created' | TurnPhase, step = this.step): void {
    ctrl.setState({ ...ctrl.state, phase, step });
  }

  private setOutcome(ctrl: TurnControl, outcome: TurnOutcome): void {
    ctrl.setState({ ...ctrl.state, outcome });
  }

  start(): void {
    if (this.started || this.closing || this.finished) return;
    this.started = true;
    this.actor.act((ctrl) => {
      ctrl.spawn((proc) => this.execute(proc));
    });
  }

  interrupt(cause: Cause = STEERED): void {
    if (!this.started || this.closing || this.finished) return;
    this.actor.act(() => {
      if (!this.started || this.closing || this.finished) return;
      const step = this.currentStep;
      if (step === undefined || this.state.outcome?.type === 'aborted') return;
      if ((this.phase !== 'stepStarting' && this.phase !== 'requesting') || step.toolCallStreaming) return;
      step.steerRequested = true;
      step.scope.abort(cause);
    });
  }

  abort(reason?: unknown, options?: { readonly force?: boolean }): void {
    if (this.doneSettled || ((this.closing || this.finished) && options?.force !== true)) return;
    this.actor.act((ctrl) => {
      if (this.doneSettled) return;
      if (options?.force === true) {
        this.forceCloseRequested = true;
        this.bypassCloseWait?.();
      }
      if (this.closing || this.finished) return;
      if (!this.started) {
        this.started = true;
        this.abortFrom = 'created';
        this.setOutcome(ctrl, { type: 'aborted', reason });
        this.setPhase(ctrl, 'aborting');
        this.finishTurn();
        return;
      }
      if (this.state.outcome?.type === 'aborted') {
        if (options?.force === true) this.expireAbort();
        return;
      }
      const at = this.phase;
      this.abortFrom = at;
      this.setOutcome(ctrl, { type: 'aborted', reason });
      this.setPhase(ctrl, 'aborting');
      const step = this.currentStep;
      if (step !== undefined) {
        step.outcome = { type: 'aborted', reason };
        step.batch.aborted = { reason };
      }
      this.scope.abort(reason);
      if (step !== undefined && (at === 'batching' || at === 'acting')) {
        const result = this.runtime.abortBatch(step.batch, reason, options);
        if (result !== undefined) {
          this.completeToolBatch(step, result);
          this.finishTurn();
          return;
        }
      }
      if (at === 'requesting') {
        if (options?.force === true) {
          this.expireAbort();
        } else {
          this.abortGrace = setTimeout(this.expireAbortCallback, this.runtime.abortGraceMs ?? 2_500);
        }
        return;
      }
      if (at === 'acting') return;
      this.finishTurn();
    });
  }

  private async execute(proc: TurnProcess): Promise<void> {
    try {
      const profile = this.runtime.read().profile;
      this.profile = {
        ...profile,
        tools: profile.tools === undefined ? undefined : [...profile.tools],
      };
      this.requester = this.runtime.requester();

      this.setPhase(proc, 'starting');
      const starting = await proc.step(() => this.invokeOwner<Extract<TurnOutcome, { type: 'done' | 'blocked' }>>(
        'starting',
        this.state,
        this.scope.signal,
      ));
      if (!this.running()) return;

      if (starting.decision !== undefined) {
        const blocked = starting.decision.type === 'blocked' ? starting.decision.cause : undefined;
        await this.runInitialInputs(proc, blocked, starting.appended);
        if (!this.running()) return;
        this.setOutcome(proc, starting.decision);
        return;
      }

      await this.runInitialInputs(proc, undefined, starting.appended);
      if (!this.running()) return;

      if (this.state.promptOnly) {
        this.setOutcome(proc, { type: 'done', cause: { by: 'loop', reason: 'prompt_only' } });
        return;
      }

      while (this.running() && this.state.outcome === undefined) {
        await this.executeStep(proc);
      }
    } catch (error) {
      if (!this.closing && !this.finished) {
        this.setOutcome(proc, { type: 'failed', error });
        if (this.currentStep !== undefined) this.currentStep.outcome = { type: 'failed', error };
      }
    } finally {
      this.finishTurn();
    }
  }

  private get point(): { readonly turnId: number; readonly step: number } {
    return { turnId: this.id, step: this.step };
  }

  private running(): boolean {
    return this.started && !this.closing && !this.finished;
  }

  private current(step: TurnStep): boolean {
    return this.running() && this.currentStep === step;
  }

  private accepts(step: TurnStep): boolean {
    return this.current(step) && this.phase !== 'aborting';
  }

  private acceptsAbort(step: TurnStep): boolean {
    return this.current(step) && this.phase === 'aborting';
  }

  private async invokeOwner<D>(
    point: 'starting' | 'requesting' | 'continuing',
    event: TurnState,
    signal: AbortSignal,
  ): Promise<OwnerRun<D>> {
    const hook = this.runtime.hooks[point] as ((event: never, ctx: TurnHookContext) => Promise<D | void>) | undefined;
    if (hook === undefined) return { appended: [] };
    const buffer: { active: boolean; messages: TurnMessage[] } = { active: true, messages: [] };
    this.activeBuffer = buffer;
    const close = (): void => {
      buffer.active = false;
      if (this.activeBuffer === buffer) this.activeBuffer = undefined;
    };
    try {
      const decision = await hook(event as never, {
        signal,
        append: (...messages) => {
          if (!buffer.active) throw new Error('turn hook context is no longer active');
          buffer.messages.push(...messages);
        },
      });
      return { decision: decision ?? undefined, appended: buffer.messages };
    } finally {
      close();
    }
  }

  private commit(message: TurnMessage, step?: TurnStep): void {
    if (message.failure !== undefined) {
      this.runtime.report(
        'message.appending',
        this.point,
        [{ failure: message.failure, message: message.message as UserMessage }],
        false,
      );
    }
    const promptId = message.message.role === 'user' ? message.message.attributes?.promptId : undefined;
    const appended = {
      type: 'message.appended' as const,
      turnId: this.id,
      ...(step === undefined ? {} : { step: step.number }),
      source: message.kind,
      ...(promptId === undefined ? {} : { promptId }),
    };
    if (message.blocked !== undefined) {
      this.runtime.emit({ ...appended, blocked: message.blocked });
      return;
    }
    this.runtime.emit({ ...appended, message: message.message });
  }

  private emit(event: TurnEmitted): void {
    this.runtime.emit(event);
  }

  private async runInitialInputs(
    proc: TurnProcess,
    blocked: Cause | undefined,
    extra: readonly TurnMessage[],
  ): Promise<void> {
    const queue = blocked === undefined ? [...extra] : [];
    if (blocked !== undefined) this.uncommitted.push(...extra);
    const useRuntime = this.runtime.peekInput !== undefined;
    let cursor = 0;
    while (this.running()) {
      const queued = queue[0];
      const item = queued ?? (useRuntime ? this.runtime.peekInput!(this.id) : this.state.initialPending[cursor]);
      if (item === undefined) return;
      const followUps = await this.appendInput(proc, item, blocked);
      if (followUps === undefined) {
        this.uncommitted.push(...queue);
        return;
      }
      if (queued !== undefined) queue.shift();
      else if (!useRuntime) {
        cursor += 1;
        if (cursor >= this.state.initialPending.length) this.runtime.committed(this.id);
      }
      queue.unshift(...followUps);
    }
    this.uncommitted.push(...queue);
  }

  private async runInputQueue(
    proc: TurnProcess,
    items: readonly TurnMessage[],
    step: TurnStep,
  ): Promise<void> {
    const queue = [...items];
    while (this.running() && queue.length > 0) {
      const followUps = await this.appendInput(proc, queue[0]!, undefined, step);
      if (followUps === undefined) {
        this.uncommitted.push(...queue);
        return;
      }
      queue.shift();
      queue.unshift(...followUps);
    }
    if (queue.length > 0) this.uncommitted.push(...queue);
  }

  private acceptsInput(step: TurnStep | undefined): boolean {
    return this.running() && this.phase !== 'aborting' && this.currentStep === step;
  }

  private async appendInput(
    proc: TurnProcess,
    item: TurnMessage,
    blocked: Cause | undefined,
    step?: TurnStep,
  ): Promise<readonly TurnMessage[] | undefined> {
    if (!this.acceptsInput(step)) return undefined;
    const resumePhase = this.phase;
    this.setPhase(proc, 'appending');

    const effectiveBlocked = blocked ?? item.blocked;
    let message = item.message;
    let decisionBlocked: Cause | undefined;
    let failures: HookFailure[] = [];
    const queued = toQueuedItem(item);
    if (effectiveBlocked === undefined && item.failure === undefined && queued !== undefined) {
      const run = await proc.step(() => runMessageAppending(
        this.runtime.extensions,
        { turnId: this.id, ...(step === undefined ? {} : { step: step.number }), item: queued },
        step?.scope.signal ?? this.scope.signal,
      ));
      if (!this.acceptsInput(step)) return undefined;
      message = run.message;
      decisionBlocked = run.blocked;
      failures = run.failures;
    }

    this.runtime.transition(() => {
      this.runtime.committed(this.id, [item]);
      this.commit({ kind: item.kind, message, blocked: effectiveBlocked ?? decisionBlocked, failure: item.failure }, step);
    });
    if (step !== undefined) this.setPhase(proc, resumePhase, step.number);
    return failures.map((failure) => ({
      kind: 'notify',
      message: hookFailureMessage('message.appending', failure.error),
      failure,
    }));
  }

  private async executeStep(proc: TurnProcess): Promise<void> {
    const scope = withAbort(this.scope.signal);
    const number = this.step + 1;
    const step: TurnStep = {
      id: randomUUID(),
      number,
      scope,
      batch: { turnId: this.id, step: number, calls: [], signal: scope.signal },
      steerRequested: false,
      toolCallStreaming: false,
    };
    this.setPhase(proc, 'stepStarting', number);
    this.currentStep = step;
    this.runtime.transition(() => {
      this.emit({ type: 'step.started', turnId: this.id, step: number, stepId: step.id });
    });
    if (!this.accepts(step) || this.finishSteeredStep(proc, step)) return;

    const starting = await proc.step(() => this.stepStarting(step));
    if (!this.accepts(step) || this.finishSteeredStep(proc, step)) return;
    this.runtime.transition(() => {
      this.runtime.report(
        'step.starting',
        this.point,
        hookFailureReports('step.starting', starting.failures),
        true,
      );
      if (starting.blocked !== undefined) {
        step.outcome = { type: 'blocked', at: 'step.starting', cause: starting.blocked };
        this.terminal ??= terminalFromHookFailures(starting.failures, step.scope.signal);
        this.setOutcome(proc, step.outcome);
      }
    });
    if (!this.accepts(step) || this.finishSteeredStep(proc, step)) return;

    if (starting.blocked !== undefined) {
      this.finalizeStep(proc, step);
      return;
    }

    this.setPhase(proc, 'requesting', step.number);
    const requesting = await proc.step(() => this.invokeOwner<Extract<TurnOutcome, { type: 'done' }>>(
      'requesting',
      this.state,
      step.scope.signal,
    ));
    if (!this.accepts(step) || this.finishSteeredStep(proc, step)) return;
    if (requesting.decision?.type === 'done') {
      this.uncommitted.push(...requesting.appended);
      step.outcome = requesting.decision;
      this.finalizeStep(proc, step);
      return;
    }

    if (requesting.appended.length > 0) {
      await this.runInputQueue(proc, requesting.appended, step);
      if (!this.running()) return;
      if (!this.accepts(step) || this.finishSteeredStep(proc, step)) return;
    }

    const turnOutcome = this.state.outcome;
    const requester = this.requester;
    const profile = this.profile;

    if (turnOutcome?.type === 'aborted') {
      this.completeRequest(step, {
        type: 'aborted',
        message: null,
        usage: undefined,
        reason: turnOutcome.reason,
      });
      this.finalizeStep(proc, step);
      return;
    }
    if (requester === undefined || profile === undefined) {
      step.outcome = { type: 'failed', error: new Error('loop has no requester') };
      this.setOutcome(proc, step.outcome);
      this.finalizeStep(proc, step);
      return;
    }
    if (!this.toolsSettled) {
      this.toolsSettled = true;
      this.runtime.transition(() => {
        if (profile.tools !== undefined) this.emit({ type: 'tools.settled', tools: [...profile.tools!] });
      });
    }

    const outcome = await this.executeRequest(proc, step, requester, profile);
    if (this.phase === 'aborting') {
      if (!this.acceptsAbort(step) || this.abortSettling) return;
      this.abortSettling = true;
      if (this.abortGrace !== undefined) clearTimeout(this.abortGrace);
      this.abortGrace = undefined;
      this.completeRequest(step, outcome);
      if (step.batch.calls.length === 0) {
        this.finishTurn();
        return;
      }
      const result = await proc.step(() => this.runtime.executeBatch(step.batch));
      this.completeAbortedBatch(step, result);
      return;
    }
    if (!this.accepts(step)) return;
    this.completeRequest(step, outcome);
    if (outcome.type !== 'done' && this.finishSteeredStep(proc, step)) return;

    if (step.batch.calls.length > 0) {
      this.setPhase(proc, 'batching');
      const batchStarting = await proc.step(() => this.batchStarting(step));
      if (this.acceptsAbort(step)) {
        const result = await proc.step(() => this.runtime.executeBatch(step.batch));
        this.completeAbortedBatch(step, result);
        return;
      }
      if (!this.accepts(step)) return;
      const reports = hookFailureReports('tool.batch-starting', batchStarting.failures);
      let result: TurnToolBatchResult;
      if (batchStarting.blocked !== undefined) {
        step.batch.blocked = batchStarting.blocked;
        result = await proc.step(() => this.runtime.transition(() => {
          const pending = this.runtime.executeBatch(step.batch);
          this.runtime.report('tool.batch-starting', this.point, reports, true);
          return pending;
        }));
      } else {
        this.runtime.transition(() => {
          this.runtime.report('tool.batch-starting', this.point, reports, true);
        });
        if (!this.accepts(step)) return;
        this.setPhase(proc, 'acting');
        result = await proc.step(() => this.runtime.executeBatch(step.batch));
      }
      if (this.acceptsAbort(step)) {
        this.completeAbortedBatch(step, result);
        return;
      }
      if (!this.accepts(step)) return;
      this.completeToolBatch(step, result);
    }

    if (this.state.outcome?.type === 'aborted') {
      this.finalizeStep(proc, step);
      return;
    }
    this.setPhase(proc, 'ending');
    const ending = await proc.step(() => {
      step.ending ??= this.stepEnding(step);
      return step.ending;
    });
    if (!this.accepts(step)) return;
    this.runtime.transition(() => {
      step.outcome = ending.outcome;
      this.terminal ??= terminalFromHookFailures(ending.failures.map((entry) => entry.failure), step.scope.signal);
      if (ending.outcome.type !== 'continue') this.setOutcome(proc, ending.outcome);
      for (const { point, failure } of ending.failures) {
        this.runtime.report(point, this.point, hookFailureReports(point, [failure]), true);
      }
    });
    if (!this.accepts(step)) return;

    if (ending.outcome.type !== 'continue') {
      this.finalizeStep(proc, step);
      return;
    }
    const continuing = await proc.step(() => this.invokeOwner<Extract<TurnOutcome, { type: 'done' }>>(
      'continuing',
      this.state,
      this.scope.signal,
    ));
    if (!this.accepts(step)) return;
    if (continuing.decision?.type === 'done') {
      this.uncommitted.push(...continuing.appended);
      step.outcome = continuing.decision;
      this.finalizeStep(proc, step);
      return;
    }
    if (continuing.appended.length > 0) {
      await this.runInputQueue(proc, continuing.appended, step);
      if (!this.running()) return;
      if (!this.accepts(step)) return;
    }
    this.finalizeStep(proc, step);
  }

  private async stepStarting(step: TurnStep): Promise<StepStartingRun> {
    try {
      const { messages, profile } = this.runtime.read();
      return await runStepStarting(
        this.runtime.extensions,
        {
          turnId: this.id,
          step: step.number,
          messages,
          profile,
        },
        step.scope.signal,
      );
    } catch (error) {
      return { failures: [runtimeFailure(error)] };
    }
  }

  private finishSteeredStep(proc: TurnProcess, step: TurnStep): boolean {
    if (!step.steerRequested || this.state.outcome?.type === 'aborted') return false;
    step.outcome = { type: 'done', cause: STEERED };
    this.runtime.transition(() => {
      this.emit(this.endedStep(step));
    });
    this.currentStep = undefined;
    this.setOutcome(proc, step.outcome);
    return true;
  }

  private executeRequest(
    proc: TurnProcess,
    step: TurnStep,
    requester: FullLoopLlmRequester,
    profile: LoopProfile,
  ): Promise<LlmOutcome> {
    this.setPhase(proc, 'requesting', step.number);
    return proc.step((_signal, requestStep) => {
      const onProgress = requestStep.bind((_ctrl, event: LoopRequestProgress) => {
        if (!this.accepts(step) || this.phase !== 'requesting') return;
        this.runtime.transition(() => this.requestProgress(step, event));
      });
      return runLoopRequest(
        requester,
        {
          turnId: step.batch.turnId,
          step: step.batch.step,
          messages: this.runtime.read().messages,
          profile,
          policy: this.runtime.policy.asPolicy(),
          signal: step.scope.signal,
          observer: this.runtime.llmObserver,
        },
        onProgress,
      );
    });
  }

  private requestProgress(step: TurnStep, event: LoopRequestProgress): void {
    if (!this.accepts(step) || this.phase !== 'requesting') return;
    if (event.type === 'llm.delta.request_id') this.requestId = event.requestId;
    if (event.type === 'llm.delta.part' && (event.part.type === 'function' || event.part.type === 'tool_call_part')) {
      step.toolCallStreaming = true;
    }
    this.emit({ ...event, ...this.point });
  }

  private completeRequest(step: TurnStep, outcome: LlmOutcome): void {
    if (!this.current(step)) return;
    this.runtime.transition(() => {
      step.llm = outcome;
      if (typeof outcome.requestId === 'string') this.requestId = outcome.requestId;
      if (outcome.type === 'done' && outcome.message.toolCalls.length === 0) {
        this.stopReason = outcome.finish?.finishReason ?? 'completed';
      }
      const toolCalls = outcome.type === 'done' ? outcome.message.toolCalls : [];
      step.batch.calls.push(...toolCalls.map((toolCall, index) => ({ key: `${this.id}:${this.step}:${index}`, toolCall })));
      this.emit({ type: 'llm.ended', ...this.point, outcome });
      const message = outcome.message;
      if (message !== undefined && message !== null) {
        this.emit({
          type: 'message.appended',
          ...this.point,
          source: outcome.type === 'failed' ? 'partial' : 'llm',
          message,
        });
      }
    });
  }

  private completeAbortedBatch(step: TurnStep, result: TurnToolBatchResult): void {
    if (!this.acceptsAbort(step)) return;
    this.completeToolBatch(step, result);
    this.finishTurn();
  }

  private async batchStarting(step: TurnStep): Promise<ToolBatchStartingRun> {
    try {
      return await runToolBatchStarting(
        this.runtime.extensions,
        { turnId: this.id, step: step.number, toolCalls: step.batch.calls.map((call) => call.toolCall) },
        this.scope.signal,
      );
    } catch (error) {
      return { failures: [runtimeFailure(error)] };
    }
  }

  private completeToolBatch(step: TurnStep, result: TurnToolBatchResult): void {
    if (!this.current(step)) return;
    this.runtime.transition(() => {
      if (result.failure !== undefined) {
        step.outcome = { type: 'failed', error: result.failure };
      }
      for (const [index] of step.batch.calls.entries()) {
        const outcome = result.outcomes[index];
        if (outcome === undefined || outcome === null) continue;
        if (outcome.stopTurn === true) {
          step.stopTurn = true;
          step.stopTurnReason ??= outcome.stopTurnReason;
        }
        this.emit({
          type: 'message.appended',
          ...this.point,
          source: 'tool',
          message: outcome.message,
        });
      }
    });
  }

  private async stepEnding(step: TurnStep): Promise<StepEndingRun> {
    const draft = draftOutcome(step);
    try {
      const input: StepEndingInput = {
        turnId: this.id,
        step: step.number,
        draft,
        messages: this.runtime.read().messages,
      };
      const ending = await runStepEndingHooks(this.runtime.extensions, input, this.scope.signal);
      if (!ending.stoppingDecided && isFilteredDraft(step, draft)) this.filtered = true;
      return ending;
    } catch (error) {
      return {
        outcome: draft,
        stoppingDecided: true,
        failures: [{ point: draft.type === 'continue' ? 'step.continuing' : 'step.stopping', failure: runtimeFailure(error) }],
      };
    }
  }

  private endedStep(step: TurnStep): Extract<TurnEmitted, { type: 'step.ended' }> {
    return {
      type: 'step.ended',
      turnId: this.id,
      step: step.number,
      outcome: step.outcome ?? { type: 'aborted' },
      timing: step.llm?.timing,
      llmTiming: llmMessageTiming(step.llm?.timing),
    };
  }

  private finalizeStep(ctrl: TurnControl, step: TurnStep): void {
    if (this.currentStep !== step) return;
    const outcome = step.outcome ?? { type: 'aborted' as const };
    step.outcome = outcome;
    if (outcome.type === 'done' && outcome.cause?.reason === 'stop_turn') {
      this.stopReason = outcome.cause.message ?? 'stop_turn';
    }
    this.runtime.transition(() => {
      this.emit(this.endedStep(step));
    });
    this.currentStep = undefined;
    if (outcome.type === 'continue') return;
    const current = this.state.outcome;
    if (current?.type === 'aborted') {
      step.outcome = current;
      return;
    }
    this.setOutcome(ctrl, outcome);
  }

  private expireAbort(): void {
    const turnOutcome = this.state.outcome;
    if (!this.running() || turnOutcome?.type !== 'aborted' || this.abortSettling) return;
    if (this.abortGrace !== undefined) clearTimeout(this.abortGrace);
    this.abortGrace = undefined;
    const at = this.abortFrom;
    if (at === 'requesting' && this.currentStep !== undefined) {
      this.abortSettling = true;
      this.completeRequest(this.currentStep, {
        type: 'aborted',
        message: null,
        usage: undefined,
        reason: turnOutcome.reason,
      });
      this.finishTurn();
      return;
    }
    const step = this.currentStep;
    if (step !== undefined && (at === 'batching' || at === 'acting')) {
      const result = this.runtime.abortBatch(step.batch, turnOutcome.reason, { force: true });
      if (result !== undefined) {
        this.completeToolBatch(step, result);
        this.finishTurn();
      }
      return;
    }
    this.finishTurn();
  }

  private finishTurn(): void {
    if (this.closing || this.finished) return;
    this.actor.act((ctrl) => {
      if (this.closing || this.finished) return;
      const at = this.abortFrom ?? this.phase;
      this.closeStarted = true;
      this.setPhase(ctrl, 'finishing');
      if (this.abortGrace !== undefined) clearTimeout(this.abortGrace);
      this.abortGrace = undefined;
      if (this.activeBuffer !== undefined) {
        this.activeBuffer.active = false;
        this.uncommitted.push(...this.activeBuffer.messages);
        this.activeBuffer = undefined;
      }
      const step = this.currentStep;
      ctrl.spawn((proc) => this.closeTurn(proc, at, step));
    });
  }

  private closeStep<T>(proc: TurnProcess, task: () => Promise<T> | T): Promise<T | undefined> {
    return proc.step<T | undefined>((_signal, step) => {
      let bypassed = false;
      const bypass = () => {
        bypassed = true;
        step.resolve(undefined);
      };
      this.bypassCloseWait = bypass;
      step.onExit(() => {
        if (this.bypassCloseWait === bypass) this.bypassCloseWait = undefined;
      });
      let result: Promise<T> | T;
      try {
        result = task();
      } catch (error) {
        if (bypassed || this.forceCloseRequested) return undefined;
        throw error;
      }
      const promise = Promise.resolve(result);
      void promise.catch(() => undefined);
      if (this.forceCloseRequested) {
        bypass();
        return undefined;
      }
      return promise;
    });
  }

  private async executeClosingInput(item: TurnMessage): Promise<readonly TurnMessage[]> {
    const token = {};
    this.closingInput = token;
    let message = item.message;
    let blocked = item.blocked;
    let failures: HookFailure[] = [];
    const queued = toQueuedItem(item);
    if (!this.forceCloseRequested && blocked === undefined && item.failure === undefined && queued !== undefined) {
      const run = await runMessageAppending(
        this.runtime.extensions,
        { turnId: this.id, item: queued },
        this.scope.signal,
      );
      if (this.doneSettled || this.closingInput !== token) return [];
      message = run.message;
      blocked = run.blocked;
      failures = run.failures;
    }
    if (this.doneSettled || this.closingInput !== token) return [];

    this.runtime.transition(() => {
      this.runtime.committed(this.id, [item]);
      this.commit({ kind: item.kind, message, blocked, failure: item.failure });
      this.closingInput = undefined;
    });
    return failures.map((failure) => ({
      kind: 'notify',
      message: hookFailureMessage('message.appending', failure.error),
      failure,
    }));
  }

  private async closeTurn(
    proc: TurnProcess,
    at: TurnEnding['at'],
    step: TurnStep | undefined,
  ): Promise<void> {
    let ending: StepEndingRun | undefined;
    if (step !== undefined && this.state.outcome?.type === 'aborted') {
      try {
        ending = await this.closeStep(proc, () => {
          step.ending ??= this.stepEnding(step);
          return step.ending;
        });
      } catch (error) {
        ending = {
          outcome: step.outcome ?? { type: 'aborted' },
          stoppingDecided: true,
          failures: [{ point: 'step.stopping', failure: runtimeFailure(error) }],
        };
      }
    }
    this.runtime.transition(() => {
      if (step !== undefined) {
        if (this.state.outcome?.type === 'aborted') step.outcome = this.state.outcome;
        else if (ending !== undefined) step.outcome = ending.outcome;
        if (ending !== undefined) {
          this.terminal ??= terminalFromHookFailures(ending.failures.map((entry) => entry.failure), step.scope.signal);
        }
        for (const { point, failure } of ending?.failures ?? []) {
          this.runtime.report(point, this.point, hookFailureReports(point, [failure]), true);
        }
        this.finalizeStep(proc, step);
      }
      const outcome = convergeTurnOutcome(this.state.outcome ?? { type: 'aborted' as const }, {
        filtered: this.filtered,
        terminal: this.terminal,
      });
      this.setOutcome(proc, outcome);
      this.setPhase(proc, 'finished');
    });
    let outcome: TurnOutcome = this.state.outcome ?? { type: 'aborted' };
    const appended: TurnMessage[] = [];
    const buffer = { active: true, messages: appended };
    this.activeBuffer = buffer;
    const turnEnding: TurnEnding = {
      turn: { ...this.state, outcome },
      at,
      uncommitted: this.uncommitted,
    };
    try {
      await this.closeStep(proc, () => this.runtime.hooks.ending?.(turnEnding, {
        append: (...messages) => {
          if (!buffer.active) throw new Error('turn hook context is no longer active');
          buffer.messages.push(...messages);
        },
      }));
    } catch (error) {
      outcome = { type: 'failed', error };
      this.setOutcome(proc, outcome);
    } finally {
      buffer.active = false;
      this.activeBuffer = undefined;
      this.uncommitted = [];
    }
    const closingQueue = [...appended];
    try {
      while (closingQueue.length > 0) {
        const item = closingQueue.shift()!;
        const followUps = await this.closeStep(proc, () => this.executeClosingInput(item));
        if (followUps !== undefined) closingQueue.unshift(...followUps);
      }
    } catch (error) {
      outcome = { type: 'failed', error };
    }
    const stopReason = this.state.promptOnly ? 'prompt_only' : this.stopReason;
    this.runtime.transition(() => {
      this.closingInput = undefined;
      this.doneSettled = true;
      this.setPhase(proc, 'finished');
      this.emit({
        type: 'turn.ended',
        turnId: this.id,
        outcome,
        promptIds: this.state.initialPending.flatMap((item) =>
          item.kind !== 'remind' && item.message.attributes?.promptId !== undefined
            ? [item.message.attributes.promptId]
            : []),
        durationMs: this.state.promptOnly ? 0 : Date.now() - this.startedAt,
        ...(stopReason === undefined ? {} : { stopReason }),
        requestId: this.requestId,
      });
      this.resolveDone(outcome);
      proc.defer(() => {
        void this.actor.close();
      });
    });
  }
}

export function createTurn(input: TurnInput, runtime: TurnRuntime): Turn {
  return new ActorTurn(input, runtime);
}
