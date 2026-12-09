import type { IDisposable } from '#/_base/di/lifecycle';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { Service } from '#/_base/di/service';
import { Emitter, type Event } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { isAbortError } from '#/_base/utils/abort';
import type { KimiErrorPayload } from '#/_base/errors/serialize';
import { IAgentContextMemoryService } from '#/agent/contextMemory/contextMemory';
import { isRealUserInput } from '#/agent/contextMemory/compactionHandoff';
import { closeTrailingOpenToolExchange } from '#/agent/contextMemory/openToolExchange';
import type { ContextMessage } from '#/agent/contextMemory/types';
import { IAgentLoopService, type LoopErrorContext } from '#/agent/loop/loop';
import { historyFromContextPreservingToolNotes } from '#/agent/loop/history';
import { TurnStarted } from '#/agent/loop/turnEvents';
import { TurnEnded } from '#/agent/loop/turnOps';
import { AgentErrorEvent } from '#/agent/mcp/mcpEvents';
import { IAgentProfileService, type ProfileModelContext } from '#/agent/profile/profile';
import { agentContextOfScope, IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentToolSelectService } from '#/agent/toolSelect/toolSelect';
import { IEventBus } from '#/app/event/eventBus';
import type { Event2 } from '#/app/event/event2';
import { LifecycleScope } from '#/app/scopes';
import type { CompactionFailedEvent, CompactionFinishedEvent } from '#/app/telemetry/events';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import {
  ErrorCodes,
  Error2,
  isCodedError,
  isError2,
  toKimiErrorPayload,
} from '#/errors';
import { IAgentTodoService } from '#/features/todo/todoService';
import { IAgentTaskService } from '#/agent/task/task';
import { IAssociativeMemoryService } from '#/features/associativeMemory/service';
import { OrderedHookSlot } from '#/hooks';
import {
  APIContextOverflowError,
  errorFromLlmMessage,
  isLlmErrorMessage,
} from '#/llm-adapter/contract/errors';
import { toLlmMessage, type Message } from '#/llm-adapter/contract/message';
import type { LLMRequestTrace } from '#/llm-adapter/contract/request-trace';
import { ISessionRunGate } from '#/session/sessionActivity/sessionRunGate';
import { ISessionTokenCountingService } from '#/session/tokenCounting/sessionTokenCounting';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { defineState } from '#/state/state';
import { IWireService } from '#/wire/wire';
import type { ToolDescription as Tool } from '#human/llm/message';
import { inputTotal, type TokenUsage } from '#human/llm/usage';

import { renderCompactionInstruction } from './compactionInstruction';
import { generateCompactionSummary } from './compactionGeneration';
import { applyCompactionRound, nonHistoryStateFingerprint } from './compactionApply';
import {
  CompactionBlocked,
  CompactionCancelled,
  CompactionCompleted,
  fullCompactionKey,
  fullCompactionWireRangesKey,
  FullCompactionBegin,
  FullCompactionCancel,
  FullCompactionComplete,
} from './compactionOps';
import {
  assistantUsageTotal,
  buildHistoryTokenProfile,
  findAPIStatusError,
  historySafeToCompact,
  resolveCompactionSummaryBudget,
} from './compactionUtils';
import {
  IAgentFullCompactionService,
  type FullCompactionInput,
  type FullCompactionTask,
} from './fullCompaction';
import { RuntimeCompactionStrategy, type CompactionStrategy } from './strategy';
import { type CompactionBeginData, type CompactionResult } from './types';

export const MAX_COMPACTION_RETRY_ATTEMPTS = 5;
const DEFAULT_COMPACTION_MAX_COMPLETION_TOKENS = 128 * 1024;
const OVERFLOW_CONTEXT_SAFETY_RATIO = 0.85;
const OVERFLOW_STATUS_RECOVERY_RATIO = 0.5;

type CompactionTelemetryProperties = Pick<
  CompactionFinishedEvent,
  'input_tokens' | 'output_tokens' | 'input_cache_read' | 'input_cache_creation'
>;

interface ActiveCompaction extends FullCompactionTask {
  readonly originTurnId?: number;
  readonly quiescence?: IDisposable;
  trace?: LLMRequestTrace;
  blockedByTurn: boolean;
  historyChanged: boolean;
}

export const fullCompactionCompactionCountInTurnKey = defineState<number>(
  'fullCompaction.compactionCountInTurn',
  () => 0,
);
export const fullCompactionObservedMaxContextTokensByModelKey = defineState<Map<string, number>>(
  'fullCompaction.observedMaxContextTokensByModel',
  () => new Map(),
);
export const fullCompactionLastCompactedTokenCountKey = defineState<number | null>(
  'fullCompaction.lastCompactedTokenCount',
  () => null,
);
export const fullCompactionConsecutiveOverflowCompactionsKey = defineState<number>(
  'fullCompaction.consecutiveOverflowCompactions',
  () => 0,
);
export const fullCompactionActiveTurnIdKey = defineState<number | undefined>(
  'fullCompaction.activeTurnId',
  () => undefined as number | undefined,
);

export class AgentFullCompactionService extends Service implements IAgentFullCompactionService {
  declare readonly _serviceBrand: undefined;
  readonly hooks: IAgentFullCompactionService['hooks'] = {
    onWillCompact: new OrderedHookSlot<FullCompactionTask>(),
  };
  private readonly _onDidFinishCompaction = this._register(new Emitter<FullCompactionTask>());
  readonly onDidFinishCompaction: Event<FullCompactionTask> = this._onDidFinishCompaction.event;

  private readonly strategy: CompactionStrategy;
  private _compacting: ActiveCompaction | null = null;

  constructor(
    @IAgentContextMemoryService private readonly context: IAgentContextMemoryService,
    @ISessionTokenCountingService private readonly tokenCounting: ISessionTokenCountingService,
    @IAgentProfileService private readonly profile: IAgentProfileService,
    @IAgentToolSelectService private readonly toolSelect: IAgentToolSelectService,
    @IAgentScopeContext private readonly agent: IAgentScopeContext,
    @IAgentTodoService private readonly todo: IAgentTodoService,
    @IAgentTaskService private readonly task: IAgentTaskService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IEventBus private readonly eventBus: IEventBus,
    @IAgentLoopService private readonly loopService: IAgentLoopService,
    @IAgentStateService private readonly states: IAgentStateService,
    @IWireService private readonly wire: IWireService,
    @ISessionRunGate private readonly runGate: ISessionRunGate,
    @IAssociativeMemoryService private readonly associativeMemory: IAssociativeMemoryService,
    @ILogService private readonly log: ILogService,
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
    this._register(
      this.dispatcher.hooks.onDidRestore.register('full-compaction', async (_ctx, next) => {
        this.normalizeAfterReplay();
        await next();
      }),
    );
    this._register(this.eventBus.subscribe(TurnStarted, () => this.resetForTurn()));
    this._register(
      this.eventBus.subscribe(TurnEnded, () => {
        this.activeTurnId = undefined;
      }),
    );
    this._register(
      this.loopService.hooks.onWillBeginStep.register('full-compaction', async (ctx, next) => {
        await this.beforeStep(ctx.signal, ctx.turnId);
        await next();
      }),
    );
    this._register(
      this.loopService.hooks.onDidFinishStep.register('full-compaction', async (_ctx, next) => {
        await this.afterStep();
        await next();
      }),
    );
    this._register(
      this.loopService.registerLoopErrorHandler({
        id: 'full-compaction',
        match: (context) => this.shouldRecoverFromContextOverflow(context.error),
        handle: (context) => this.recoverFromContextOverflow(context),
      }),
    );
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

  cancel(): void {
    const active = this._compacting;
    if (active !== null) {
      this.telemetry.track2('cancel', {
        from: 'compacting',
        trace_id: active.trace?.requestId,
      });
    }
    active?.abortController.abort();
  }

  private getEffectiveMaxContextTokens(): number {
    const capability = this.profile.data().modelCapabilities;
    const configured = capability.max_input_tokens ?? capability.max_context_tokens;
    const modelAlias = this.profile.data().modelAlias;
    const observed =
      modelAlias === undefined ? undefined : this.observedMaxContextTokensByModel.get(modelAlias);
    if (observed === undefined) return configured;
    if (configured <= 0) return observed;
    return Math.min(configured, observed);
  }

  private resolveModelContextWithEffectiveMax(): ProfileModelContext {
    const resolved = this.profile.resolveModelContext();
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
    return this.historyRequestTokens(this.context.get());
  }

  private historyRequestTokens(messages: readonly Message[]): number {
    const estimated = this.requestTokens(messages);
    const usageAnchored = this.usageAnchoredRequestTokens(messages);
    return usageAnchored === undefined ? estimated : Math.max(estimated, usageAnchored);
  }

  private usageAnchoredRequestTokens(messages: readonly Message[]): number | undefined {
    for (let i = messages.length - 1; i >= 0; i--) {
      const usageTokens = assistantUsageTotal(messages[i]!);
      if (usageTokens !== undefined) {
        return usageTokens + this.tokenCounting.estimateMessages(messages.slice(i + 1));
      }
    }
    return undefined;
  }

  private requestTokens(messages: readonly Message[]): number {
    return this.tokenCounting.requestSize({
      systemPrompt: this.profile.getSystemPrompt(),
      tools: this.defaultTools().filter((tool) => tool.deferred !== true),
      messages: messages.map(toLlmMessage),
    });
  }

  private defaultTools(): readonly Tool[] {
    const baseline = this.loopService.baselineTools();
    if (baseline.length > 0) return baseline;
    return this.toolSelect.defaultTools().length > 0 ? this.toolSelect.defaultTools() : this.toolSelect.initialTools();
  }

  private shouldRecoverFromContextOverflow(
    error: unknown,
    estimatedRequestTokens = this.currentRequestTokens(),
  ): boolean {
    if (isCodedError(error) && error.code === ErrorCodes.CONTEXT_OVERFLOW) return true;
    if (isContextOverflowPayload(error)) return true;
    const normalized = isLlmErrorMessage(error as never)
      ? errorFromLlmMessage(error as Parameters<typeof errorFromLlmMessage>[0])
      : error;
    const statusError = findAPIStatusError(normalized);
    if (statusError instanceof APIContextOverflowError) return true;
    if (statusError === undefined || statusError.statusCode !== 413) return false;
    const effectiveMax = this.getEffectiveMaxContextTokens();
    return (
      effectiveMax > 0 && estimatedRequestTokens >= effectiveMax * OVERFLOW_STATUS_RECOVERY_RATIO
    );
  }

  private observeContextOverflow(estimatedRequestTokens: number): void {
    if (!Number.isFinite(estimatedRequestTokens) || estimatedRequestTokens <= 0) return;
    const modelAlias = this.profile.data().modelAlias;
    if (modelAlias === undefined) return;
    const observed = Math.max(
      1,
      Math.floor(estimatedRequestTokens * OVERFLOW_CONTEXT_SAFETY_RATIO),
    );
    const current = this.getEffectiveMaxContextTokens();
    if (current > 0 && observed >= current) return;
    this.observedMaxContextTokensByModel.set(modelAlias, observed);
  }

  begin(input: FullCompactionInput): boolean {
    if (this._compacting) return false;
    const data: CompactionBeginData = { source: input.source, instruction: input.instruction };
    if (data.source === 'manual') {
      this.runGate.begin();
    }
    if (!this.reserveCompactionSlot(data.source)) return false;

    const tokenCount = this.validateCompactionStart(data.source);
    const quiescence =
      data.source === 'manual' ? this.loopService.tryAcquireQuiescence() : undefined;
    if (data.source === 'manual' && quiescence === undefined) {
      throw new Error2(
        ErrorCodes.COMPACTION_UNABLE,
        'Cannot compact while a turn is active or another context change is running. Wait for it to finish, then retry.',
      );
    }
    try {
      this.dispatch(new FullCompactionBegin({ ...data, agentId: this.agent.agentId }));

      const active = this.createActiveCompaction(
        data.source,
        tokenCount,
        data.source === 'auto' ? this.activeTurnId : undefined,
        quiescence,
      );
      this._compacting = active.task;
      active.task.abortController.signal.addEventListener(
        'abort',
        () => this.cancelActive(active.task),
        { once: true },
      );
      void this.compactionWorker(active.task, data).then(active.resolve, active.reject);
      void active.task.promise.catch(() => undefined);
      return true;
    } catch (error) {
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
    const history = this.context.get();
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
        originTurnId,
        quiescence,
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
    if (this._compacting !== null && !this._compacting.abortController.signal.aborted) {
      this._compacting.abortController.abort();
    }
    super.dispose();
  }

  private cancelActive(active: ActiveCompaction, error?: KimiErrorPayload): boolean {
    if (this._compacting !== active) return false;
    this.dispatch(new FullCompactionCancel({ agentId: this.agent.agentId, error }));
    this._compacting = null;
    if (!active.abortController.signal.aborted) {
      active.abortController.abort();
    }
    this.dispatch(new CompactionCancelled({ agentId: this.agent.agentId }));
    return true;
  }

  private discardForChangedHistory(active: ActiveCompaction): Error {
    active.historyChanged = true;
    this.cancelActive(active);
    return compactionCancelledReason(active);
  }

  private async markCompleted(active: ActiveCompaction): Promise<boolean> {
    if (this._compacting !== active) return false;
    await this.dispatcher.dispatch(new FullCompactionComplete({ agentId: this.agent.agentId }));
    await this.wire.flush();
    this._compacting = null;
    return true;
  }

  private normalizeAfterReplay(): void {
    if (this.states.get(fullCompactionKey).phase !== 'running') return;
    this.dispatch(new FullCompactionCancel({ agentId: this.agent.agentId }));
  }

  private dispatch(event: Event2<any>): void {
    void this.dispatcher
      .dispatch(event)
      .catch((error: unknown) => this.log.warn('fullCompaction.dispatchFailed', {
        event: event.type,
        error,
      }));
  }

  private resetForTurn(): void {
    this.compactionCountInTurn = 0;
    this.lastCompactedTokenCount = null;
    this.consecutiveOverflowCompactions = 0;
  }

  private async recoverFromContextOverflow(context: LoopErrorContext): Promise<boolean> {
    this.recordOverflowRecovery(context.error);
    const didStartCompaction = this.beginAutoCompaction();
    if (!didStartCompaction && !this._compacting) return false;

    await this.block(context.signal, context.turnId);
    return this.retryFailedDriver(context);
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

  private retryFailedDriver(context: LoopErrorContext): boolean {
    if (context.signal.aborted) return false;
    context.retry();
    return true;
  }

  private async beforeStep(signal: AbortSignal, turnId?: number): Promise<void> {
    this.activeTurnId = turnId;
    if (!this.profile.hasModel()) return;
    this.checkAutoCompaction();
    await this.block(signal, turnId);
  }

  private async afterStep(): Promise<void> {
    this.consecutiveOverflowCompactions = 0;
    if (!this.profile.hasModel()) return;
    if (this.strategy.checkAfterStep) {
      this.checkAutoCompaction(false);
    }
  }

  private checkAutoCompaction(throwOnLimit = true): boolean {
    if (this._compacting) return true;
    if (!this.profile.hasModel()) return false;
    if (
      this.lastCompactedTokenCount !== null &&
      this.tokenCountWithPending() <= this.lastCompactedTokenCount
    ) {
      return false;
    }
    if (!this.strategy.shouldCompact(this.tokenCountWithPending())) return false;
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
          {
            details: { maxCompactions },
          },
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
    this.dispatch(new CompactionBlocked({ agentId: this.agent.agentId, turnId }));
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
      signal?.aborted === true && (active.abortController.signal.aborted || isAbortError(error))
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
      if (!(await this.markCompleted(active))) {
        throw compactionCancelledReason(active);
      }
      const { contextSummary: _contextSummary, ...eventResult } = result;
      void _contextSummary;
      this.dispatch(new CompactionCompleted({ agentId: this.agent.agentId, result: eventResult }));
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
      this.dispatch(new AgentErrorEvent({ ...payload, agentId: this.agent.agentId }));
      throw error;
    } finally {
      try {
        this._onDidFinishCompaction.fire(active);
      } finally {
        active.quiescence?.dispose();
      }
    }
  }

  private async compactionRound(
    active: ActiveCompaction,
    data: Readonly<CompactionBeginData>,
  ): Promise<CompactionResult> {
    const startedAt = Date.now();
    this.loopService.flushReminders();
    const originalHistory = [...this.context.get()];
    const applyDeps = {
      context: this.context,
      todo: this.todo,
      task: this.task,
      associativeMemory: this.associativeMemory,
      log: this.log,
      wire: this.wire,
      states: this.states,
      estimateText: (text: string) => this.tokenCounting.estimateText(text),
    };
    const nonHistoryStateBefore = nonHistoryStateFingerprint(applyDeps);
    const tokensBefore = this.historyRequestTokens(originalHistory);
    const generationState = { retryCount: 0 };
    let thinkingEffort = this.profile.data().thinkingLevel;

    try {
      const signal = active.abortController.signal;
      signal.throwIfAborted();

      await this.hooks.onWillCompact.run(active);

      const resolvedModel = this.profile.resolveModelContext();
      thinkingEffort = resolvedModel.thinkingLevel;
      const maxContextTokens = resolvedModel.model.maxContextSize ?? 0;
      const defaultCompactionCap =
        maxContextTokens > 0
          ? Math.min(maxContextTokens, DEFAULT_COMPACTION_MAX_COMPLETION_TOKENS)
          : undefined;
      const compactionMaxOutputSize = resolvedModel.maxOutputSize ?? defaultCompactionCap;

      const instruction = renderCompactionInstruction({ customInstruction: data.instruction });
      const tokenProfile = buildHistoryTokenProfile(
        originalHistory,
        this.requestTokens([]),
        (message) => this.tokenCounting.estimateMessage(message),
      );

      const maxAttempts = resolvedModel.compactionMaxAttempts ?? MAX_COMPACTION_RETRY_ATTEMPTS;
      let droppedCount = 0;
      const generation = await generateCompactionSummary({
        state: generationState,
        history: originalHistory,
        instruction,
        signal,
        maxAttempts,
        compactionMaxOutputSize,
        originTurnId: active.originTurnId,
        tokenProfile,
        tools: this.defaultTools().filter((tool) => tool.deferred !== true),
        getEffectiveMaxContextTokens: () => this.getEffectiveMaxContextTokens(),
        getThinkingLevel: () => {
          thinkingEffort = this.loopService.resolveModelContext().thinkingLevel;
          return thinkingEffort;
        },
        llmRequester: this.loopService.requester,
        resolveMaxOutputTokens: (maxOutputSize) => this.loopService.resolveMaxOutputTokens(maxOutputSize),
        shouldRecoverFromContextOverflow: (error, estimatedTokens) =>
          this.shouldRecoverFromContextOverflow(error, estimatedTokens),
        observeContextOverflow: (estimatedTokens) => this.observeContextOverflow(estimatedTokens),
        setTrace: (trace) => {
          active.trace = trace;
        },
      });
      const attempt = generation.attempt;
      droppedCount = generation.droppedCount;

      const apply = await applyCompactionRound(
        applyDeps,
        {
          attemptSummary: attempt.summary,
          attemptSummaryOutputTokens: attempt.summaryOutputTokens,
          attemptUsage: attempt.usage,
          originalHistory,
          nonHistoryStateBefore,
          tokensBefore,
          droppedCount,
          requestOverheadTokens: this.requestTokens([]),
          inFlightTurn: this.inFlightTurnOf(this.context.get()),
          maxSummaryTokens: resolveCompactionSummaryBudget(this.getEffectiveMaxContextTokens()),
        },
        signal,
        () => {
          if (!historySafeToCompact(this.context.get(), originalHistory)) {
            throw this.discardForChangedHistory(active);
          }
          this.cancelActive(active);
          throw compactionCancelledReason(active);
        },
      );
      const result = {
        summary: apply.summary,
        tokensBefore: apply.tokensBefore,
        tokensAfter: apply.tokensAfter,
        compactedCount: apply.compactedCount,
        droppedCount: apply.droppedCount,
      };
      await this.dispatcher.flush();
      this.loopService.replaceHistory(
        historyFromContextPreservingToolNotes(apply.messages),
        'compaction',
      );

      const properties: CompactionFinishedEvent = {
        turn_id: active.originTurnId,
        source: data.source,
        tokens_before: result.tokensBefore,
        tokens_after: result.tokensAfter,
        duration_ms: Date.now() - startedAt,
        compacted_count: result.compactedCount,
        dropped_count: result.droppedCount,
        retry_count: generationState.retryCount,
        round: 1,
        thinking_effort: thinkingEffort,
        trace_id: attempt.traceId,
        ...usageTelemetry(attempt.usage),
      };
      this.telemetry.track2('compaction_finished', properties);
      return result;
    } catch (error) {
      if (isAbortError(error)) throw error;
      const properties: CompactionFailedEvent = {
        turn_id: active.originTurnId,
        source: data.source,
        tokens_before: tokensBefore,
        duration_ms: Date.now() - startedAt,
        round: 1,
        retry_count: generationState.retryCount,
        thinking_effort: thinkingEffort,
        error_type: error instanceof Error ? error.name : 'Unknown',
        trace_id: findAPIStatusError(error)?.traceId ?? active.trace?.requestId,
      };
      this.telemetry.track2('compaction_failed', properties);
      if (
        isError2(error) &&
        (error.code === ErrorCodes.AUTH_LOGIN_REQUIRED ||
          error.code === ErrorCodes.PROVIDER_AUTH_ERROR)
      ) {
        throw error;
      }
      throw new Error2(ErrorCodes.COMPACTION_FAILED, String(error), { cause: error });
    }
  }

  private inFlightTurnOf(history: readonly ContextMessage[]): ContextMessage[] {
    if (this.loopService.snapshot().state !== 'running') return [];
    let lastUserIndex = -1;
    for (let i = (history as never as unknown[]).length - 1; i >= 0; i--) {
      if (isRealUserInput(history[i]!)) {
        lastUserIndex = i;
        break;
      }
    }
    if (lastUserIndex === -1) return [];
    return closeTrailingOpenToolExchange(history.slice(lastUserIndex + 1));
  }

  private tokenCountWithPending(): number {
    const counted = this.tokenCounting.get(agentContextOfScope(this.agent)).size;
    const usageAnchored = this.usageAnchoredRequestTokens(this.context.get());
    return usageAnchored === undefined ? counted : Math.max(counted, usageAnchored);
  }
}

function isContextOverflowPayload(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { kind?: unknown }).kind === 'context_overflow'
  );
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

registerScopedService(
  LifecycleScope.Agent,
  IAgentFullCompactionService,
  AgentFullCompactionService,
  ScopeActivation.OnScopeCreated,
  'fullCompaction',
);
