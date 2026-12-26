import type { Message } from '@moonshot-ai/core/llm/message';
import { llmErrorName } from '@moonshot-ai/core/llm/response';
import { inputTotal, type TokenUsage } from '@moonshot-ai/core/llm/usage';
import type { StepStoppingEvent, StepStoppingVerdict } from '@moonshot-ai/core/loop/index';
import { onAbort } from '@moonshot-ai/core/utils/abort';
import { toDisposable, type IDisposable } from '#/_base/di/lifecycle';
import { Service } from '#/_base/di/service';
import type { KimiErrorPayload } from '#/_base/errors/serialize';
import { onUnexpectedError } from '#/_base/errors/unexpectedError';
import { Emitter, type Event } from '#/_base/event';
import { isAbortError } from '#/_base/utils/abort';
import { ContextApplyCompaction } from '#/agent/contextMemory/contextEvents';
import { onCoreTurnLifecycle } from '#/agent/loop/coreLoopEvent';
import { contextFromHistoryEntry, historyFromContextPreservingToolNotes } from '#/agent/loop/history';
import { IAgentLoopService, type LoopSuspensionBarrier } from '#/agent/loop/loop';
import type { LLMRequestTrace } from '#/agent/loop/requestObservation';
import type { ProfileModelContext } from '#/agent/profile/profile';
import { agentContextOfScope, IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { IEventBus } from '#/app/event/eventBus';
import type { CompactionFailedEvent, CompactionFinishedEvent } from '#/app/telemetry/events';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { ErrorCodes, Error2, fromErrorPayload, isError2, toKimiErrorPayload } from '#/errors';
import { AgentErrorEvent } from '#/features/mcp/agent/mcpEvents';
import { isLlmErrorMessage } from '#/features/providerCatalog/catalog/errors';
import { IAgentTodoService } from '#/features/todo/todoService';
import { ISessionTokenCountingService } from '#/features/tokenCounting/session/sessionTokenCounting';
import { IAgentToolSelectService } from '#/features/toolSelect/toolSelect';
import { AgentStatusUpdated } from '#/features/usage/agent/usageEvents';
import { ISessionRunGate } from '#/session/sessionActivity/sessionRunGate';
import { IEventDispatcher } from '#/state/eventDispatcher';
import type { WireLineRange } from '#/wire/record';
import { IWireService } from '#/wire/wire';

import {
  assistantUsageTotal,
  latestAssistantUsageTotal,
  usageAnchoredRequestTokens,
} from './compactionBudget';
import { historySafeToCompact, planCompactionCut } from './compactionCut';
import {
  buildContextCompactionShape,
  compactionProtectedTailStart,
} from './compactionHandoff';
import {
  CompactionBlocked,
  CompactionCancelled,
  CompactionCompleted,
  FullCompactionBegin,
  FullCompactionCancel,
  FullCompactionComplete,
  fullCompactionActiveTurnIdKey,
  fullCompactionCompactionCountInTurnKey,
  fullCompactionConsecutiveOverflowCompactionsKey,
  fullCompactionKey,
  fullCompactionLastCompactedTokenCountKey,
  fullCompactionObservedMaxContextTokensByModelKey,
  fullCompactionWireRangesKey,
} from './compactionOps';
import {
  computeObservedMaxContextTokens,
  findCompactionRequestId,
  runCompactionSummaryRequest,
  shouldRecoverFromContextOverflow,
  type CompactionSummaryProgress,
} from './compactionSummaryRunner';
import { decorateCompactionSummary } from './contextRecovery';
import {
  IAgentFullCompactionService,
  type FullCompactionInput,
  type FullCompactionTask,
  type PendingManualCompaction,
  type SubmitManualCompactionAck,
  type SubmitManualCompactionInput,
} from './fullCompaction';
import { ManualCompactionScheduler } from './manualCompactionScheduler';
import { RuntimeCompactionStrategy, type CompactionStrategy } from './strategy';
import type { CompactionBeginData, CompactionResult } from './types';

type CompactionTelemetryProperties = Pick<
  CompactionFinishedEvent,
  'input_tokens' | 'output_tokens' | 'input_cache_read' | 'input_cache_creation'
>;

interface ActiveCompaction extends FullCompactionTask {
  readonly originTurnId?: number;
  readonly quiescence?: IDisposable;
  readonly promptId?: string;
  trace?: LLMRequestTrace;
  blockedByTurn: boolean;
  historyChanged: boolean;
}

export class AgentFullCompactionService extends Service implements IAgentFullCompactionService {
  declare readonly _serviceBrand: undefined;
  private readonly willCompactListeners = new Set<(task: FullCompactionTask) => void | Promise<void>>();
  private readonly _onDidFinishCompaction = this._register(new Emitter<FullCompactionTask>());
  readonly onDidFinishCompaction: Event<FullCompactionTask> = this._onDidFinishCompaction.event;
  readonly onDidChangePendingManual: Event<PendingManualCompaction | null>;

  private readonly strategy: CompactionStrategy;
  private readonly manualScheduler: ManualCompactionScheduler;
  private _compacting: ActiveCompaction | null = null;
  private heldCompactionGates = 0;
  private lastAutoCompactionCompletedAt = 0;
  private readonly settledWaiters = new Set<() => void>();
  private readonly applyBoundaryWaiters = new Set<() => void>();
  private applyBoundaryDepth = 0;

  constructor(
    @ISessionTokenCountingService private readonly tokenCounting: ISessionTokenCountingService,
    @IAgentToolSelectService private readonly toolSelect: IAgentToolSelectService,
    @IAgentScopeContext private readonly agent: IAgentScopeContext,
    @IAgentTodoService private readonly todo: IAgentTodoService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IEventBus private readonly eventBus: IEventBus,
    @IAgentLoopService private readonly loopService: IAgentLoopService,
    @IAgentStateService private readonly states: IAgentStateService,
    @IWireService private readonly wire: IWireService,
    @ISessionRunGate private readonly runGate: ISessionRunGate,
  ) {
    super();
    this.states.contributeState(fullCompactionKey);
    this.states.contributeState(fullCompactionWireRangesKey);
    this.states.contributeState(fullCompactionCompactionCountInTurnKey);
    this.states.contributeState(fullCompactionObservedMaxContextTokensByModelKey);
    this.states.contributeState(fullCompactionLastCompactedTokenCountKey);
    this.states.contributeState(fullCompactionConsecutiveOverflowCompactionsKey);
    this.states.contributeState(fullCompactionActiveTurnIdKey);
    this.strategy = new RuntimeCompactionStrategy(
      () => this.resolveModelContextWithEffectiveMax(),
      (message) => this.tokenCounting.estimateMessage(message),
    );
    this.manualScheduler = this._register(
      new ManualCompactionScheduler({
        agentId: this.agent.agentId,
        loopService: this.loopService,
        dispatcher: this.dispatcher,
        getCompacting: () => this._compacting,
        lastAutoCompactionCompletedAt: () => this.lastAutoCompactionCompletedAt,
        startManual: (instruction, gate, promptId) =>
          this.start({ source: 'manual', instruction }, gate, promptId),
        notifySettled: () => this.notifySettled(),
      }),
    );
    this.onDidChangePendingManual = this.manualScheduler.onDidChangePending;
    this._register(
      this.dispatcher.afterRestore('full-compaction', () => {
        this.normalizeAfterReplay();
      }),
    );
    this._register(
      onCoreTurnLifecycle(this.eventBus, {
        onStarted: () => this.resetForTurn(),
        onEnded: () => {
          this.activeTurnId = undefined;
        },
      }),
    );
    this._register(
      this.loopService.addLoopHook({
        id: 'full-compaction',
        point: 'step.starting',
        onFailure: 'block',
        hook: (event, signal) => this.beforeStep(signal, event.turnId),
      }),
    );
    this._register(
      this.loopService.addLoopHook({
        id: 'full-compaction:after-step',
        point: 'step.stopping',
        blocking: false,
        hook: (event, signal) => {
          if (event.draft.type === 'aborted' || signal.aborted) return;
          return this.afterStep(event.draft.type !== 'failed');
        },
      }),
    );
    this._register(
      this.loopService.addLoopImplementer({
        id: 'full-compaction:recovery',
        point: 'step.stopping',
        onFailure: 'block',
        hook: (event, signal) => this.recoverStep(event, signal),
      }),
    );
    const barrier: LoopSuspensionBarrier = {
      hasPendingWork: () => this.busy,
      hasUserContinuation: () => this.manualScheduler.hasPending,
      ownsPrompt: (promptId) =>
        this.manualScheduler.ownsPrompt(promptId) || this._compacting?.promptId === promptId,
      cancel: (promptId) => this.cancel(promptId),
      settled: () => this.settled(),
    };
    this._register(this.loopService.registerSuspensionBarrier(barrier));
  }

  onWillCompact(listener: (task: FullCompactionTask) => void | Promise<void>): IDisposable {
    this.willCompactListeners.add(listener);
    return toDisposable(() => {
      this.willCompactListeners.delete(listener);
    });
  }

  private async recoverStep(
    event: StepStoppingEvent,
    signal: AbortSignal,
  ): Promise<StepStoppingVerdict | undefined> {
    if (event.draft.type !== 'failed') return undefined;
    if (signal.aborted || isAbortError(event.draft.error)) return undefined;
    if (
      !shouldRecoverFromContextOverflow(
        event.draft.error,
        this.currentRequestTokens(),
        this.getEffectiveMaxContextTokens(),
      )
    ) {
      return undefined;
    }
    return this.recoverFromContextOverflow(event.draft.error, event.turnId, signal);
  }

  private get compactionCountInTurn(): number {
    return this.states.get(fullCompactionCompactionCountInTurnKey);
  }

  private set compactionCountInTurn(value: number) {
    this.states.set(fullCompactionCompactionCountInTurnKey, value);
  }

  private get observedMaxContextTokensByModel(): Map<string, number> {
    return this.states.get(fullCompactionObservedMaxContextTokensByModelKey);
  }

  private get lastCompactedTokenCount(): number | null {
    return this.states.get(fullCompactionLastCompactedTokenCountKey);
  }

  private set lastCompactedTokenCount(value: number | null) {
    this.states.set(fullCompactionLastCompactedTokenCountKey, value);
  }

  private get consecutiveOverflowCompactions(): number {
    return this.states.get(fullCompactionConsecutiveOverflowCompactionsKey);
  }

  private set consecutiveOverflowCompactions(value: number) {
    this.states.set(fullCompactionConsecutiveOverflowCompactionsKey, value);
  }

  private get activeTurnId(): number | undefined {
    return this.states.get(fullCompactionActiveTurnIdKey);
  }

  private set activeTurnId(value: number | undefined) {
    this.states.set(fullCompactionActiveTurnIdKey, value);
  }

  get compacting(): FullCompactionTask | null {
    return this._compacting;
  }

  get pendingManual(): PendingManualCompaction | null {
    return this.manualScheduler.pending;
  }

  get busy(): boolean {
    return (
      this._compacting !== null ||
      this.manualScheduler.hasPending ||
      this.heldCompactionGates > 0
    );
  }

  cancel(promptId?: string): boolean {
    if (this.manualScheduler.cancel(promptId)) {
      return true;
    }
    const active = this._compacting;
    if (active === null) return false;
    if (promptId !== undefined && active.promptId !== promptId) return false;
    if (active.trigger === 'manual') {
      this.telemetry.track2('cancel', {
        from: 'compacting',
        request_id: active.requestId,
      });
    }
    active.abortController.abort();
    return true;
  }

  settled(): Promise<void> {
    if (!this.busy) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.settledWaiters.add(resolve);
    });
  }

  submitManual(input: SubmitManualCompactionInput = {}): SubmitManualCompactionAck {
    return this.manualScheduler.submit(input);
  }

  private notifySettled(): void {
    if (this.busy) return;
    for (const resolve of this.settledWaiters) resolve();
    this.settledWaiters.clear();
  }

  private getEffectiveMaxContextTokens(): number {
    const model = this.loopService.resolveModelContext().model;
    const configured = model.maxInputSize ?? model.maxContextSize ?? 0;
    const modelAlias = this.loopService.data().modelAlias;
    const observed =
      modelAlias === undefined ? undefined : this.observedMaxContextTokensByModel.get(modelAlias);
    if (observed === undefined) return configured;
    if (configured <= 0) return observed;
    return Math.min(configured, observed);
  }

  private resolveModelContextWithEffectiveMax(): ProfileModelContext {
    const resolved = this.loopService.resolveModelContext();
    const effectiveMax = this.getEffectiveMaxContextTokens();
    return {
      ...resolved,
      model: {
        ...resolved.model,
        maxContextSize: effectiveMax,
        maxInputSize: effectiveMax,
      },
    };
  }

  private currentRequestTokens(): number {
    return this.historyRequestTokens(this.loopService.rawHistory());
  }

  private historyRequestTokens(messages: readonly Message[]): number {
    const estimated = this.requestTokens(messages);
    const usageAnchored = usageAnchoredRequestTokens(messages, (tail) =>
      this.tokenCounting.estimateMessages(tail),
    );
    return usageAnchored === undefined ? estimated : Math.max(estimated, usageAnchored);
  }

  private requestTokens(messages: readonly Message[]): number {
    return this.tokenCounting.requestSize({
      systemPrompt: this.loopService.getSystemPrompt(),
      tools: this.toolSelect.defaultTools().filter((tool) => tool.deferred !== true),
      messages,
    });
  }

  private postCompactionOverheadTokens(): number {
    const preview = this.loopService.previewRequestContent();
    const previewOverhead = this.tokenCounting.requestSize({
      systemPrompt: preview.systemPrompt,
      tools: preview.tools.filter((tool) => tool.deferred !== true),
      messages: [],
    });
    return Math.max(this.requestTokens([]), previewOverhead);
  }

  private observeContextOverflow(estimatedRequestTokens: number): void {
    const modelAlias = this.loopService.data().modelAlias;
    if (modelAlias === undefined) return;
    const observed = computeObservedMaxContextTokens(
      estimatedRequestTokens,
      this.getEffectiveMaxContextTokens(),
    );
    if (observed === undefined) return;
    this.observedMaxContextTokensByModel.set(modelAlias, observed);
  }

  begin(input: FullCompactionInput): boolean {
    return this.start(input, undefined) !== undefined;
  }

  private start(
    input: FullCompactionInput,
    gate: IDisposable | undefined,
    promptId?: string,
  ): FullCompactionTask | undefined {
    if (this._compacting) return undefined;
    const data: CompactionBeginData = { source: input.source, instruction: input.instruction };
    if (data.source === 'manual') {
      this.runGate.begin();
    }
    if (!this.reserveCompactionSlot(data.source)) return undefined;

    const tokenCount = this.validateCompactionStart(data.source);
    const quiescence =
      gate ?? (data.source === 'manual' ? this.loopService.tryAcquireHold('quiescence') : undefined);
    if (data.source === 'manual' && quiescence === undefined) {
      throw new Error2(
        ErrorCodes.COMPACTION_UNABLE,
        'Cannot compact while a turn is active or another context change is running. Wait for it to finish, then retry.',
      );
    }
    try {
      void this.dispatcher.dispatch(
        new FullCompactionBegin({ ...data, agentId: this.agent.agentId }),
      );

      const active = this.createActiveCompaction(
        data.source,
        tokenCount,
        data.source === 'auto' ? this.activeTurnId : undefined,
        quiescence,
        promptId,
      );
      if (quiescence !== undefined) this.heldCompactionGates += 1;
      this._compacting = active.task;
      active.task.abortController.signal.addEventListener(
        'abort',
        () => this.cancelActive(active.task),
        { once: true },
      );
      void this.compactionWorker(active.task, data).then(active.resolve, active.reject);
      void active.task.promise.catch(() => undefined);
      return active.task;
    } catch (error) {
      if (quiescence !== undefined) {
        this.heldCompactionGates = Math.max(0, this.heldCompactionGates - 1);
      }
      quiescence?.dispose();
      throw error;
    }
  }

  private reserveCompactionSlot(source: CompactionBeginData['source']): boolean {
    if (source === 'manual') {
      this.compactionCountInTurn = 0;
    } else {
      this.compactionCountInTurn += 1;
    }
    return this.compactionCountInTurn <= this.strategy.maxCompactionPerTurn;
  }

  private validateCompactionStart(source: CompactionBeginData['source']): number {
    const history = this.loopService.rawHistory();
    if (history.length === 0) {
      throw new Error2(ErrorCodes.COMPACTION_UNABLE, 'No messages to compact in current history.');
    }
    if (source === 'manual' && this.loopService.snapshot().state !== 'idle') {
      throw new Error2(
        ErrorCodes.COMPACTION_UNABLE,
        'Cannot compact while a turn is active. Wait for it to finish, then retry.',
      );
    }
    return this.historyRequestTokens(history);
  }

  private createActiveCompaction(
    trigger: CompactionBeginData['source'],
    tokenCount: number,
    originTurnId: number | undefined,
    quiescence: IDisposable | undefined,
    promptId?: string,
  ): {
    readonly task: ActiveCompaction;
    readonly resolve: (result: CompactionResult) => void;
    readonly reject: (reason: unknown) => void;
  } {
    const abortController = new AbortController();
    let resolve!: (result: CompactionResult) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<CompactionResult>((onResolve, onReject) => {
      resolve = onResolve;
      reject = onReject;
    });
    return {
      task: {
        abortController,
        promise,
        trigger,
        tokenCount,
        startedAt: Date.now(),
        originTurnId,
        quiescence,
        promptId,
        get requestId() {
          return this.trace?.requestId;
        },
        blockedByTurn: false,
        historyChanged: false,
      },
      resolve,
      reject,
    };
  }

  override dispose(): void {
    this.manualScheduler.dispose();
    if (this._compacting !== null && !this._compacting.abortController.signal.aborted) {
      this._compacting.abortController.abort();
    }
    this.heldCompactionGates = 0;
    this.notifySettled();
    super.dispose();
  }

  private cancelActive(active: ActiveCompaction, error?: KimiErrorPayload): boolean {
    if (this._compacting !== active) return false;
    void this.dispatcher.dispatch(new FullCompactionCancel({ agentId: this.agent.agentId, error }));
    this._compacting = null;
    if (!active.abortController.signal.aborted) {
      active.abortController.abort();
    }
    void this.dispatcher.dispatch(new CompactionCancelled({ agentId: this.agent.agentId }));
    this.notifySettled();
    return true;
  }

  private discardForChangedHistory(active: ActiveCompaction): Error {
    active.historyChanged = true;
    this.cancelActive(active);
    return compactionCancelledReason(active);
  }

  private markCompleted(active: ActiveCompaction): boolean {
    if (this._compacting !== active) return false;
    void this.dispatcher.dispatch(new FullCompactionComplete({ agentId: this.agent.agentId }));
    if (active.trigger === 'auto') this.lastAutoCompactionCompletedAt = Date.now();
    this._compacting = null;
    this.notifySettled();
    return true;
  }

  private normalizeAfterReplay(): void {
    if (this.states.get(fullCompactionKey).phase !== 'running') return;
    void this.dispatcher.dispatch(new FullCompactionCancel({ agentId: this.agent.agentId }));
  }

  private resetForTurn(): void {
    this.compactionCountInTurn = 0;
    this.lastCompactedTokenCount = null;
    this.consecutiveOverflowCompactions = 0;
  }

  private async recoverFromContextOverflow(
    error: unknown,
    turnId: number,
    signal: AbortSignal,
  ): Promise<StepStoppingVerdict | undefined> {
    this.recordOverflowRecovery(error);
    const blocked = await this.atApplyBoundary(async () => {
      const didStartCompaction = this.beginAutoCompaction();
      if (!didStartCompaction && !this._compacting) return false;
      await this.block(signal, turnId);
      return true;
    });
    if (!blocked || signal.aborted) return undefined;
    return { type: 'continue', cause: { by: 'full-compaction', reason: 'retry' } };
  }

  private recordOverflowRecovery(error: unknown): void {
    this.observeContextOverflow(this.currentRequestTokens());
    this.consecutiveOverflowCompactions += 1;
    const maxAttempts = this.strategy.maxOverflowCompactionAttempts;
    if (this.consecutiveOverflowCompactions <= maxAttempts) return;
    throw new Error2(
      ErrorCodes.CONTEXT_OVERFLOW,
      `Compaction failed to bring the context under the model window after ${String(maxAttempts)} attempts.`,
      { cause: error instanceof Error ? error : undefined },
    );
  }

  private async beforeStep(signal: AbortSignal, turnId?: number): Promise<void> {
    this.activeTurnId = turnId;
    await this.atApplyBoundary(async () => {
      this.checkAutoCompaction();
      await this.block(signal, turnId);
    });
  }

  private async atApplyBoundary<T>(run: () => Promise<T>): Promise<T> {
    this.applyBoundaryDepth += 1;
    for (const wake of Array.from(this.applyBoundaryWaiters)) wake();
    try {
      return await run();
    } finally {
      this.applyBoundaryDepth -= 1;
    }
  }

  private async acquireApplyBoundary(
    active: ActiveCompaction,
    source: CompactionBeginData['source'],
    signal: AbortSignal,
  ): Promise<IDisposable | undefined> {
    const loop = this.loopService.loop;
    while (true) {
      signal.throwIfAborted();
      if (this._compacting !== active) throw compactionCancelledReason(active);
      if (this.applyBoundaryDepth > 0 || source === 'manual') return undefined;
      const status = loop.state.status;
      if (status === 'idle') return this.loopService.acquireGate();
      if (status !== 'running') return undefined;
      await new Promise<void>((resolve) => {
        const abortListener = onAbort(signal, () => wake());
        const wake = (): void => {
          this.applyBoundaryWaiters.delete(wake);
          abortListener[Symbol.dispose]();
          resolve();
        };
        this.applyBoundaryWaiters.add(wake);
        void loop.waitForIdle().then(wake, wake);
      });
    }
  }

  private async afterStep(answered: boolean): Promise<void> {
    if (answered) this.consecutiveOverflowCompactions = 0;
    if (this.strategy.checkAfterStep) {
      this.checkAutoCompaction(false);
    }
  }

  private checkAutoCompaction(throwOnLimit = true): boolean {
    if (this._compacting) return true;
    const usedTokens = latestAssistantUsageTotal(this.loopService.rawHistory());
    if (usedTokens === undefined || usedTokens <= 0) return false;
    if (this.lastCompactedTokenCount !== null && usedTokens <= this.lastCompactedTokenCount) {
      return false;
    }
    if (!this.strategy.shouldCompact(usedTokens)) return false;
    return this.beginAutoCompaction(throwOnLimit);
  }

  private beginAutoCompaction(throwOnLimit = true): boolean {
    if (this._compacting) return true;
    const maxCompactions = this.strategy.maxCompactionPerTurn;
    if (this.compactionCountInTurn >= maxCompactions) {
      if (throwOnLimit) {
        throw new Error2(
          ErrorCodes.CONTEXT_OVERFLOW,
          `Compaction limit exceeded (${String(maxCompactions)})`,
          { details: { maxCompactions } },
        );
      }
      return false;
    }
    return this.begin({ source: 'auto' });
  }

  private async block(signal?: AbortSignal, turnId?: number): Promise<void> {
    const discarded = await this.waitForActiveCompaction(signal, turnId);
    if (discarded && this.beginAutoCompaction()) {
      await this.waitForActiveCompaction(signal, turnId);
    }
  }

  private async waitForActiveCompaction(
    signal: AbortSignal | undefined,
    turnId: number | undefined,
  ): Promise<boolean> {
    const active = this._compacting;
    if (active === null) return false;
    active.blockedByTurn = true;
    this.propagateBlockingAbort(active, signal);
    void this.dispatcher.dispatch(new CompactionBlocked({ agentId: this.agent.agentId, turnId }));
    try {
      await active.promise;
      return false;
    } catch (error) {
      if (this.wasBlockingWaitAborted(active, signal, error)) return false;
      if (active.historyChanged) return true;
      throw error;
    }
  }

  private propagateBlockingAbort(active: ActiveCompaction, signal: AbortSignal | undefined): void {
    signal?.addEventListener(
      'abort',
      () => {
        if (this._compacting === active) active.abortController.abort();
      },
      { once: true },
    );
  }

  private wasBlockingWaitAborted(
    active: ActiveCompaction,
    signal: AbortSignal | undefined,
    error: unknown,
  ): boolean {
    return (
      signal?.aborted === true &&
      (active.abortController.signal.aborted || isAbortError(error))
    );
  }

  private async compactionWorker(
    active: ActiveCompaction,
    data: Readonly<CompactionBeginData>,
  ): Promise<CompactionResult> {
    try {
      const result = await this.compactionRound(active, data);
      if (this._compacting !== active) throw compactionCancelledReason(active);
      this.lastCompactedTokenCount = result.tokensAfter;
      if (!this.markCompleted(active)) {
        throw compactionCancelledReason(active);
      }
      const { contextSummary: _contextSummary, ...eventResult } = result;
      void this.dispatcher.dispatch(
        new CompactionCompleted({ agentId: this.agent.agentId, result: eventResult }),
      );
      return result;
    } catch (error) {
      if (active.abortController.signal.aborted || isAbortError(error)) {
        this.cancelActive(active);
        throw error;
      }
      const blockedByTurn = this._compacting === active && active.blockedByTurn;
      if (blockedByTurn) {
        this.cancelActive(active);
        throw error;
      }
      const payload = toKimiErrorPayload(error);
      this.cancelActive(active, payload);
      void this.dispatcher.dispatch(
        new AgentErrorEvent({ ...payload, agentId: this.agent.agentId }),
      );
      throw error;
    } finally {
      try {
        this._onDidFinishCompaction.fire(active);
      } finally {
        active.quiescence?.dispose();
        if (active.quiescence !== undefined) {
          this.heldCompactionGates = Math.max(0, this.heldCompactionGates - 1);
        }
        this.notifySettled();
      }
    }
  }

  private async compactionRound(
    active: ActiveCompaction,
    data: Readonly<CompactionBeginData>,
  ): Promise<CompactionResult> {
    const startedAt = Date.now();
    this.loopService.flushReminders();
    const originalRaw = [...this.loopService.rawHistory()];
    const originalHistory = this.loopService
      .previewRequestContent()
      .messages.map((entry) => contextFromHistoryEntry(entry));
    const cut = planCompactionCut(originalHistory);
    const anchor = cut.anchorIndex >= 0 ? originalHistory[cut.anchorIndex]! : undefined;
    const toolStubTokens = this.tokenCounting.estimateMessages(cut.toolStubs);
    const tokensBefore =
      cut.anchorIndex >= 0
        ? assistantUsageTotal(anchor!)!
        : this.historyRequestTokens(cut.summaryPrefix);
    const progress: CompactionSummaryProgress = {
      retryCount: 0,
      thinkingEffort: this.loopService.data().thinkingLevel,
    };

    try {
      const signal = active.abortController.signal;
      signal.throwIfAborted();

      await Promise.all([...this.willCompactListeners].map(async (listener) => listener(active)));

      const attempt = await runCompactionSummaryRequest({
        requester: this.loopService.requester,
        signal,
        customInstruction: data.instruction,
        originTurnId: active.originTurnId,
        anchorIndex: cut.anchorIndex,
        anchor,
        prefixToSummarize: cut.summaryPrefix,
        toolStubs: cut.toolStubs,
        toolStubTokens,
        tokensBefore,
        baseOverheadTokens: this.requestTokens([]),
        estimateMessage: (message) => this.tokenCounting.estimateMessage(message),
        estimateMessages: (messages) => this.tokenCounting.estimateMessages(messages),
        resolveModelContext: () => this.loopService.resolveModelContext(),
        resolveMaxOutputTokens: (cap) => this.loopService.resolveMaxOutputTokens(cap),
        getEffectiveMaxContextTokens: () => this.getEffectiveMaxContextTokens(),
        observeContextOverflow: (tokens) => this.observeContextOverflow(tokens),
        onRequestId: (requestId) => {
          active.trace = { requestId };
        },
        progress,
      });
      if (attempt.requestId !== undefined || active.trace?.requestId !== undefined) {
        active.trace = { requestId: attempt.requestId ?? active.trace?.requestId };
      }

      const applyGate = await this.acquireApplyBoundary(active, data.source, signal);
      try {
        if (!historySafeToCompact(this.loopService.rawHistory(), originalRaw)) {
          throw this.discardForChangedHistory(active);
        }

        const wireLines = await this.captureWireLines();
        signal.throwIfAborted();
        const decorated = decorateCompactionSummary({
          rawSummary: attempt.summary,
          rawSummaryOutputTokens: attempt.summaryOutputTokens,
          todos: this.todo.get(),
          wireLines,
          journalPath: this.wire.journalPath(),
          previousWireRanges: this.states.get(fullCompactionWireRangesKey),
          estimateText: (text) => this.tokenCounting.estimateText(text),
        });
        const dropped = attempt.droppedCount === 0 ? undefined : attempt.droppedCount;
        this.loopService.flushReminders();
        const currentRaw = this.loopService.rawHistory();
        if (!historySafeToCompact(currentRaw, originalRaw)) {
          throw this.discardForChangedHistory(active);
        }
        const currentHistory = currentRaw.map((entry) => contextFromHistoryEntry(entry));
        const protectedTailStart = compactionProtectedTailStart(currentHistory, originalRaw.length);
        const budget = this.strategy.postCompactionMessageBudget(
          this.postCompactionOverheadTokens(),
        );
        const postCompactionBudget = Number.isFinite(budget) ? budget : undefined;
        const compacted = buildContextCompactionShape(
          currentHistory,
          {
            summary: decorated.summary,
            contextSummary: decorated.contextSummary,
            compactedCount: cut.compactedCount,
            tokensBefore,
            droppedCount: dropped,
            postCompactionBudget,
            protectedTailStart,
            retentionStrategy: this.strategy.retentionStrategy.id,
          },
          {
            text: (text) => this.tokenCounting.estimateText(text),
            message: (message) => this.tokenCounting.estimateMessage(message),
            messages: (messages) => this.tokenCounting.estimateMessages(messages),
          },
          this.strategy.retentionStrategy,
        );
        let tokensAfter = compacted.tokensAfter;
        if (
          !this.loopService.replaceHistory(
            historyFromContextPreservingToolNotes(compacted.messages),
            'compaction',
            () => {
              tokensAfter = this.tokenCounting.statusSize(agentContextOfScope(this.agent));
              void this.dispatcher.dispatch(
                new ContextApplyCompaction({
                  agentId: this.agent.agentId,
                  summary: compacted.summary,
                  contextSummary: compacted.contextSummary,
                  compactedCount: compacted.compactedCount,
                  tokensBefore: compacted.tokensBefore,
                  tokensAfter,
                  summaryOutputTokens: decorated.summaryOutputTokens,
                  keptUserMessageCount: compacted.keptUserMessageCount,
                  keptHeadUserMessageCount: compacted.keptHeadUserMessageCount,
                  appendedInjectionCount: compacted.appendedInjectionCount,
                  droppedCount: dropped,
                  postCompactionBudget: compacted.postCompactionBudget,
                  protectedTailStart: compacted.protectedTailStart,
                  retentionStrategy: compacted.retentionStrategy,
                  wireLines,
                }),
              );
              void this.dispatcher.dispatch(
                new AgentStatusUpdated({
                  agentId: this.agent.agentId,
                  contextTokens: tokensAfter,
                }),
              );
            },
            {
              keepFrom: compacted.compactedCount,
              fields: {
                compaction: {
                  compactedCount: compacted.compactedCount,
                  ...(compacted.protectedTailStart === undefined
                    ? {}
                    : { protectedTailStart: compacted.protectedTailStart }),
                  ...(dropped === undefined ? {} : { droppedCount: dropped }),
                },
              },
            },
          )
        ) {
          throw new Error2(ErrorCodes.INTERNAL, 'Loop rejected compacted history');
        }
        const { messages: _messages, ...shape } = compacted;
        const result = { ...shape, tokensAfter };

        const properties: CompactionFinishedEvent = {
          turn_id: active.originTurnId,
          source: data.source,
          tokens_before: result.tokensBefore,
          tokens_after: result.tokensAfter,
          summary_chars: attempt.summary.length,
          duration_ms: Date.now() - startedAt,
          compacted_count: result.compactedCount,
          dropped_count: result.droppedCount,
          retry_count: progress.retryCount,
          round: 1,
          thinking_effort: progress.thinkingEffort,
          request_id: attempt.requestId,
          ...usageTelemetry(attempt.usage),
        };
        this.telemetry.track2('compaction_finished', properties);
        return result;
      } finally {
        applyGate?.dispose();
      }
    } catch (error) {
      if (isAbortError(error)) throw error;
      const properties: CompactionFailedEvent = {
        turn_id: active.originTurnId,
        source: data.source,
        tokens_before: tokensBefore,
        duration_ms: Date.now() - startedAt,
        round: 1,
        retry_count: progress.retryCount,
        thinking_effort: progress.thinkingEffort,
        error_type: isLlmErrorMessage(error)
          ? llmErrorName(error)
          : error instanceof Error
            ? error.name
            : 'Unknown',
        request_id: findCompactionRequestId(error) ?? active.requestId,
      };
      this.telemetry.track2('compaction_failed', properties);
      if (isLlmErrorMessage(error) && error.kind === 'auth') {
        throw fromErrorPayload(toKimiErrorPayload(error));
      }
      if (
        isError2(error) &&
        (error.code === ErrorCodes.AUTH_LOGIN_REQUIRED ||
          error.code === ErrorCodes.PROVIDER_AUTH_ERROR)
      ) {
        throw error;
      }
      throw new Error2(
        ErrorCodes.COMPACTION_FAILED,
        isLlmErrorMessage(error) ? `${llmErrorName(error)}: ${error.message}` : String(error),
        { cause: error },
      );
    }
  }

  private async captureWireLines(): Promise<WireLineRange | undefined> {
    try {
      await this.wire.flush();
    } catch (error) {
      onUnexpectedError(error);
      return undefined;
    }
    const end = this.wire.lineCount();
    const previous = this.states.get(fullCompactionWireRangesKey).at(-1);
    const start = Math.max(previous?.end ?? 0, this.wire.lastContextClearLine() ?? 0) + 1;
    if (end < start) return undefined;
    return { start, end };
  }
}

function usageTelemetry(usage: TokenUsage | null): CompactionTelemetryProperties {
  if (usage === null) return {};
  return {
    input_tokens: inputTotal(usage),
    output_tokens: usage.output,
    input_cache_read: usage.inputCacheRead,
    input_cache_creation: usage.inputCacheCreation,
  };
}

function compactionCancelledReason(active: ActiveCompaction | null): Error {
  const reason = active?.abortController.signal.reason;
  if (reason instanceof Error) return reason;
  const error = new Error('Compaction cancelled.');
  error.name = 'AbortError';
  return error;
}
