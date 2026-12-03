import type { IDisposable } from '#/_base/di/lifecycle';
import { Service } from "#/_base/di/service";
import { LifecycleScope } from '#/app/scopes';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { defineState } from '#/state/state';
import { estimateTokensForMessage } from "#/session/tokenCounting/tokens";
import { buildCompactionSummaryText, buildContextCompactionShape, isRealUserInput } from '#/agent/contextMemory/compactionHandoff';
import { ContextApplyCompaction } from '#/agent/contextMemory/contextEvents';
import { contextFromHistoryEntry, historyFromContext } from '#/agent/loop/history';
import type { ContextMessage } from '#/agent/contextMemory/types';
import { ISessionTokenCountingService } from '#/session/tokenCounting/sessionTokenCounting';
import type { LLMRequestTrace } from '#/agent/loop/requestObservation';
import { llmErrorName, llmErrorRequestId, type LlmOutcome } from '@moonshot-ai/core/llm/response';
import { retryBackoffDelay, sleepForRetry } from '#/_base/utils/retry';
import { IAgentLoopService, type LoopErrorContext } from '#/agent/loop/loop';
import {
  llmRequesterLastMeasuredRequestKey,
  recordLlmContextMutation,
} from '#/agent/loop/requestObservation';
import { TurnStarted } from '#/agent/loop/turnEvents';
import { TurnEnded } from '#/agent/loop/turnOps';
import { isAbortError } from '#/_base/utils/abort';
import type { ProfileModelContext } from '#/agent/profile/profile';
import {
  agentContextOfScope,
  IAgentScopeContext,
} from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentToolSelectService } from '#/agent/toolSelect/toolSelect';
import { IAgentTodoService } from '#/features/todo/todoService';
import { renderTodoList } from '#/features/todo/todoItem';
import { onUnexpectedError } from '#/_base/errors/unexpectedError';
import type { WireLineRange } from '#/wire/record';
import { IWireService } from '#/wire/wire';
import {
  APIContextOverflowError,
  APIEmptyResponseError,
  APIStatusError,
  errorDiagnostics,
  errorFromLlmMessage,
  isLlmErrorMessage,
  isRetryableGenerateError,
} from '#/provider-catalog/errors';
import { createUserMessage, type Message } from '@moonshot-ai/core/llm/message';
import { emptyUsage, grandTotal, inputTotal, type TokenUsage } from '@moonshot-ai/core/llm/usage';
import { IEventBus } from '#/app/event/eventBus';
import type { CompactionFailedEvent, CompactionFinishedEvent } from '#/app/telemetry/events';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { ErrorCodes, Error2, fromErrorPayload, isCodedError, isError2, toKimiErrorPayload, unwrapErrorCause } from "#/errors";
import type { KimiErrorPayload } from "#/_base/errors/serialize";
import { AgentErrorEvent } from '#/agent/mcp/mcpEvents';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { ISessionRunGate } from '#/session/sessionActivity/sessionRunGate';
import { renderCompactionInstruction } from './compactionInstruction';
import { renderContextRecoveryPointer } from './contextRecovery';
import {
  IAgentFullCompactionService,
  type FullCompactionInput,
  type FullCompactionTask,
} from './fullCompaction';
import {
  RuntimeCompactionStrategy,
  type CompactionStrategy,
} from './strategy';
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
  type CompactionBeginData,
  type CompactionResult,
  type CompactionTriggerKind,
} from './types';
import { Emitter, type Event } from '#/_base/event';
import { OrderedHookSlot } from '#/hooks';

export const MAX_COMPACTION_RETRY_ATTEMPTS = 5;
const DEFAULT_COMPACTION_MAX_COMPLETION_TOKENS = 128 * 1024;
const OVERFLOW_CONTEXT_SAFETY_RATIO = 0.85;
const COMPLETION_BUDGET_ESTIMATE_MARGIN_RATIO = 0.02;
const OVERFLOW_STATUS_RECOVERY_RATIO = 0.5;
const MAX_COMPACTION_OVERFLOW_SHRINK_ATTEMPTS = 3;
const COMPACTION_OVERFLOW_SHRINK_RATIOS = [0.7, 0.5, 0.35] as const;

type CompactionTelemetryProperties = Pick<
  CompactionFinishedEvent,
  'input_tokens' | 'output_tokens' | 'input_cache_read' | 'input_cache_creation'
>;

interface ActiveCompaction extends FullCompactionTask {
  readonly originTurnId?: number;
  readonly quiescence?: IDisposable;
  readonly triggerKind: CompactionTriggerKind;
  trace?: LLMRequestTrace;
  blockedByTurn: boolean;
  historyChanged: boolean;
}

interface CompactionAttemptResult {
  readonly summary: string;
  readonly summaryOutputTokens?: number;
  readonly usage: TokenUsage | null;
  readonly requestId?: string;
}

class CompactionTruncatedError extends Error {
  constructor() {
    super('Compaction response was truncated before producing a complete summary.');
    this.name = 'CompactionTruncatedError';
  }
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
    this._register(
      this.dispatcher.hooks.onDidRestore.register('full-compaction', async (_ctx, next) => {
        this.normalizeAfterReplay();
        await next();
      }),
    );
    this._register(
      this.eventBus.subscribe(TurnStarted, () => this.resetForTurn()),
    );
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
      this.loopService.hooks.onDidFinishStep.register('full-compaction', async (ctx, next) => {
        if (!ctx.signal.aborted) await this.afterStep();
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
        request_id: active.requestId,
      });
    }
    active?.abortController.abort();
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
      systemPrompt: this.loopService.getSystemPrompt(),
      tools: this.toolSelect.defaultTools().filter((tool) => tool.deferred !== true),
      messages,
    });
  }

  private shouldRecoverFromContextOverflow(
    error: unknown,
    estimatedRequestTokens = this.currentRequestTokens(),
  ): boolean {
    if (isCodedError(error) && error.code === ErrorCodes.CONTEXT_OVERFLOW) return true;
    if (isLlmErrorMessage(error)) {
      if (error.kind === 'context_overflow') return true;
      if ((error.kind !== 'status' && error.kind !== 'request_too_large') || error.statusCode !== 413) return false;
      const effectiveMax = this.getEffectiveMaxContextTokens();
      return (
        effectiveMax > 0 &&
        estimatedRequestTokens >= effectiveMax * OVERFLOW_STATUS_RECOVERY_RATIO
      );
    }
    const statusError = findAPIStatusError(error);
    if (statusError instanceof APIContextOverflowError) return true;
    if (statusError === undefined || statusError.statusCode !== 413) return false;
    const effectiveMax = this.getEffectiveMaxContextTokens();
    return (
      effectiveMax > 0 &&
      estimatedRequestTokens >= effectiveMax * OVERFLOW_STATUS_RECOVERY_RATIO
    );
  }

  private observeContextOverflow(estimatedRequestTokens: number): void {
    if (!Number.isFinite(estimatedRequestTokens) || estimatedRequestTokens <= 0) return;
    const modelAlias = this.loopService.data().modelAlias;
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
    const triggerKind = input.trigger ?? (data.source === 'manual' ? 'manual' : 'threshold');
    if (data.source === 'manual') {
      this.runGate.begin();
    }
    if (!this.reserveCompactionSlot(data.source)) return false;

    const tokenCount = this.validateCompactionStart(data.source);
    const quiescence = data.source === 'manual'
      ? this.loopService.tryAcquireQuiescence()
      : undefined;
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
        triggerKind,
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
    triggerKind: CompactionTriggerKind,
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
        triggerKind,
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
    void this.dispatcher.dispatch(new FullCompactionCancel({ agentId: this.agent.agentId, error }));
    this._compacting = null;
    if (!active.abortController.signal.aborted) {
      active.abortController.abort();
    }
    void this.dispatcher.dispatch(new CompactionCancelled({ agentId: this.agent.agentId }));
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
    this._compacting = null;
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
    context: LoopErrorContext,
  ): Promise<boolean> {
    this.recordOverflowRecovery(context.error);
    const didStartCompaction = this.beginAutoCompaction('overflow_recovery');
    if (!didStartCompaction && !this._compacting) return false;

    await this.block(context.signal, context.turnId, 'overflow_recovery');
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
    this.checkAutoCompaction();
    await this.block(signal, turnId);
  }

  private async afterStep(): Promise<void> {
    this.consecutiveOverflowCompactions = 0;
    if (this.strategy.checkAfterStep) {
      this.checkAutoCompaction(false);
    }
  }

  private checkAutoCompaction(throwOnLimit = true): boolean {
    if (this._compacting) return true;
    if (
      this.lastCompactedTokenCount !== null &&
      this.tokenCountWithPending() <= this.lastCompactedTokenCount
    ) {
      return false;
    }
    const shouldCompact = this.strategy.shouldCompact(this.tokenCountWithPending());
    if (!shouldCompact) return false;
    return this.beginAutoCompaction('threshold', throwOnLimit);
  }

  private beginAutoCompaction(
    reason: 'threshold' | 'overflow_recovery' = 'threshold',
    throwOnLimit = true,
  ): boolean {
    if (this._compacting) return true;
    const maxCompactions = this.strategy.maxCompactionPerTurn;
    if (this.compactionCountInTurn >= maxCompactions) {
      if (throwOnLimit) {
        throw new Error2(ErrorCodes.CONTEXT_OVERFLOW, `Compaction limit exceeded (${String(maxCompactions)})`, {
          details: { maxCompactions },
        });
      }
      return false;
    }
    return this.begin({ source: 'auto', trigger: reason });
  }

  private async block(
    signal?: AbortSignal,
    turnId?: number,
    reason: 'threshold' | 'overflow_recovery' = 'threshold',
  ): Promise<void> {
    const discarded = await this.waitForActiveCompaction(signal, turnId);
    if (discarded && this.beginAutoCompaction(reason)) {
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
    void this.dispatcher.dispatch(
      new CompactionBlocked({ agentId: this.agent.agentId, turnId }),
    );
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
      void _contextSummary;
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
      void this.dispatcher.dispatch(new AgentErrorEvent({ ...payload, agentId: this.agent.agentId }));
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
    const originalRaw = [...this.loopService.rawHistory()];
    const originalHistory = this.loopService.previewRequestContent().messages.map((entry) => contextFromHistoryEntry(entry));
    const tokensBefore = this.historyRequestTokens(originalHistory);
    let retryCount = 0;
    let thinkingEffort = this.loopService.data().thinkingLevel;
    const lastMeasured = this.states.get(llmRequesterLastMeasuredRequestKey);
    const idleMs = lastMeasured === undefined ? undefined : startedAt - lastMeasured.finishedAt;
    const telemetryModel = this.loopService.data().modelAlias;
    const effectiveMax = this.getEffectiveMaxContextTokens();
    const telemetryMaxContextTokens = effectiveMax > 0 ? effectiveMax : undefined;
    const stripStrategies: string[] = [];
    const noteStripStrategy = (strategy: string): void => {
      if (!stripStrategies.includes(strategy)) stripStrategies.push(strategy);
    };
    const stripStrategySummary = (): string | undefined =>
      stripStrategies.length === 0 ? undefined : stripStrategies.join('+');

    try {
      const signal = active.abortController.signal;
      signal.throwIfAborted();

      await this.hooks.onWillCompact.run(active);

      const resolvedModel = this.loopService.resolveModelContext();
      thinkingEffort = resolvedModel.thinkingLevel;
      const maxContextTokens = resolvedModel.model.maxContextSize ?? 0;
      const defaultCompactionCap =
        maxContextTokens > 0
          ? Math.min(maxContextTokens, DEFAULT_COMPACTION_MAX_COMPLETION_TOKENS)
          : undefined;
      const compactionMaxOutputSize = resolvedModel.maxOutputSize ?? defaultCompactionCap;

      const instruction = renderCompactionInstruction({ customInstruction: data.instruction });

      const maxAttempts = resolvedModel.compactionMaxAttempts ?? MAX_COMPACTION_RETRY_ATTEMPTS;
      let attempt: CompactionAttemptResult | undefined;
      let historyForModel: readonly ContextMessage[] = originalHistory;
      let droppedCount = 0;
      let overflowShrinkCount = 0;
      let requestAttempts = 0;
      let cacheProbePending = true;
      const instructionMessage = createUserMessage(instruction);
      const tokenProfile = buildHistoryTokenProfile(
        originalHistory,
        this.requestTokens([]),
        (message) => this.tokenCounting.estimateMessage(message),
      );
      while (true) {
        const messagesToCompact = historyForModel;
        const messages: Message[] = [...messagesToCompact, instructionMessage];
        const estimatedCompactionRequestTokens =
          messagesToCompact.length === originalHistory.length
            ? this.historyRequestTokens(originalHistory) +
              this.tokenCounting.estimateMessage(instructionMessage)
            : tokenProfile.estimateRequest(messages);
        const effectiveMaxTokens = this.getEffectiveMaxContextTokens();
        const usedContextTokens =
          effectiveMaxTokens > 0
            ? estimatedCompactionRequestTokens +
              Math.ceil(effectiveMaxTokens * COMPLETION_BUDGET_ESTIMATE_MARGIN_RATIO)
            : undefined;
        const outputSqueezedByWindow =
          maxContextTokens > 0 &&
          usedContextTokens !== undefined &&
          compactionMaxOutputSize !== undefined &&
          maxContextTokens - usedContextTokens < compactionMaxOutputSize;
        requestAttempts += 1;

        try {
          thinkingEffort = this.loopService.resolveModelContext().thinkingLevel;
          const outcome = await this.loopService.requester.with({
            model: { maxOutputTokens: this.loopService.resolveMaxOutputTokens(compactionMaxOutputSize) },
            content: { messages: historyFromContext(messages), usedTokens: usedContextTokens },
            attributes: {
              kind: 'compaction',
              turnId: active.originTurnId,
              logFields: { droppedCount },
              promptCacheProbe: cacheProbePending ? 'compaction' : undefined,
            },
            policy: { retry: { maxAttemptsPerStep: 1 } },
          }).generate({}, {
            signal,
            onEvent: (event) => {
              if (event.type === 'llm.delta.request_id') active.trace = { requestId: event.requestId };
            },
          });
          active.trace = { requestId: outcome.requestId ?? active.trace?.requestId };
          if (outcome.type === 'failed') throw errorFromLlmMessage(outcome.error, outcome.diagnostics);
          if (outcome.type === 'aborted') {
            const message = outcome.reason instanceof Error ? outcome.reason.message : 'The operation was aborted.';
            throw new DOMException(message, 'AbortError');
          }
          cacheProbePending = false;
          attempt = collectSummary(outcome, thinkingEffort);
          break;
        } catch (error) {
          const isContextOverflow = this.shouldRecoverFromContextOverflow(
            error,
            estimatedCompactionRequestTokens,
          );
          const truncatedForLackOfRoom =
            error instanceof CompactionTruncatedError && outputSqueezedByWindow;
          if (isContextOverflow || truncatedForLackOfRoom) {
            if (isContextOverflow) this.observeContextOverflow(estimatedCompactionRequestTokens);
            overflowShrinkCount += 1;
            if (
              overflowShrinkCount > MAX_COMPACTION_OVERFLOW_SHRINK_ATTEMPTS ||
              requestAttempts >= maxAttempts ||
              messagesToCompact.length <= 1
            ) {
              throw error;
            }
            const before = messagesToCompact.length;
            historyForModel = shrinkCompactionHistoryAfterOverflow(
              messagesToCompact,
              overflowShrinkCount,
              tokenProfile.estimateMessage,
            );
            if (historyForModel.length === 0) throw error;
            noteStripStrategy('overflow_shrink');
            droppedCount += before - historyForModel.length;
            retryCount = 0;
            continue;
          }
          const unwrappedError = unwrapErrorCause(error);
          if (!isRetryableGenerateError(unwrappedError)) {
            throw error;
          }
          if (requestAttempts >= maxAttempts) {
            throw error;
          }
          await sleepForRetry(retryBackoffDelay(retryCount), signal);
          retryCount += 1;
        }
      }

      if (attempt === undefined) {
        throw new APIEmptyResponseError(
          'The compaction response did not contain a usable summary.',
        );
      }

      if (!historySafeToCompact(this.loopService.rawHistory(), originalRaw)) {
        throw this.discardForChangedHistory(active);
      }

      const summary = await this.postProcessSummary(attempt.summary);
      const wireLines = await this.captureWireLines();
      signal.throwIfAborted();
      const recoveryFooter = this.renderRecoveryFooter(wireLines);
      const summaryText = buildCompactionSummaryText(summary);
      const contextSummary = recoveryFooter === undefined ? summaryText : `${summaryText}\n\n${recoveryFooter}`;
      const summaryOutputTokens =
        attempt.summaryOutputTokens === undefined
          ? undefined
          : attempt.summaryOutputTokens +
            (recoveryFooter === undefined ? 0 : this.tokenCounting.estimateText(recoveryFooter));
      const dropped = droppedCount === 0 ? undefined : droppedCount;
      this.loopService.flushReminders();
      const currentRaw = this.loopService.rawHistory();
      if (!historySafeToCompact(currentRaw, originalRaw)) {
        throw this.discardForChangedHistory(active);
      }
      const currentHistory = currentRaw.map((entry) => contextFromHistoryEntry(entry));
      const compacted = buildContextCompactionShape(currentHistory, {
        summary,
        contextSummary,
        compactedCount: originalHistory.length,
        tokensBefore,
        summaryOutputTokens,
        requestOverheadTokens: this.requestTokens([]),
        droppedCount: dropped,
      }, {
        text: (text) => this.tokenCounting.estimateText(text),
        message: (message) => this.tokenCounting.estimateMessage(message),
        messages: (messages) => this.tokenCounting.estimateMessages(messages),
      });
      if (!this.loopService.replaceHistory(historyFromContext(compacted.messages), 'compaction', () => {
        void this.dispatcher.dispatch(new ContextApplyCompaction({
          agentId: this.agent.agentId,
          summary: compacted.summary,
          contextSummary: compacted.contextSummary,
          compactedCount: compacted.compactedCount,
          tokensBefore: compacted.tokensBefore,
          tokensAfter: compacted.tokensAfter,
          summaryOutputTokens,
          keptUserMessageCount: compacted.keptUserMessageCount,
          keptHeadUserMessageCount: compacted.keptHeadUserMessageCount,
          appendedInjectionCount: compacted.appendedInjectionCount,
          droppedCount: dropped,
          wireLines,
        }));
        recordLlmContextMutation(this.states, {
          kind: 'compaction',
          compactionTrigger: active.triggerKind,
          compactionStripStrategy: stripStrategySummary(),
        });
        this.tokenCounting.rebase(this.agent.agentContext, {
          length: compacted.messages.length,
          tokens: compacted.tokensAfter,
          measured: false,
        });
      })) {
        throw new Error2(ErrorCodes.INTERNAL, 'Loop rejected compacted history');
      }
      const { messages: _messages, ...result } = compacted;
      void _messages;

      const properties: CompactionFinishedEvent = {
        turn_id: active.originTurnId,
        source: data.source,
        trigger_kind: active.triggerKind,
        idle_ms: idleMs,
        model: telemetryModel,
        max_context_tokens: telemetryMaxContextTokens,
        strip_strategy: stripStrategySummary(),
        tokens_before: result.tokensBefore,
        tokens_after: result.tokensAfter,
        duration_ms: Date.now() - startedAt,
        compacted_count: result.compactedCount,
        dropped_count: result.droppedCount,
        retry_count: retryCount,
        round: 1,
        thinking_effort: thinkingEffort,
        request_id: attempt.requestId,
        ...usageTelemetry(attempt.usage),
      };
      this.telemetry.track2('compaction_finished', properties);
      return result;
    } catch (error) {
      if (isAbortError(error)) throw error;
      const properties: CompactionFailedEvent = {
        turn_id: active.originTurnId,
        source: data.source,
        trigger_kind: active.triggerKind,
        idle_ms: idleMs,
        model: telemetryModel,
        max_context_tokens: telemetryMaxContextTokens,
        strip_strategy: stripStrategySummary(),
        tokens_before: tokensBefore,
        duration_ms: Date.now() - startedAt,
        round: 1,
        retry_count: retryCount,
        thinking_effort: thinkingEffort,
        error_type: isLlmErrorMessage(error) ? llmErrorName(error) : error instanceof Error ? error.name : 'Unknown',
        request_id: findRequestId(error) ?? active.requestId,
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

  private async postProcessSummary(summary: string): Promise<string> {
    const todos = this.todo.get();
    if (todos.length === 0) {
      return summary;
    }
    return `${summary.trim()}\n\n${renderTodoList(todos, '## TODO List')}`;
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

  private renderRecoveryFooter(wireLines: WireLineRange | undefined): string | undefined {
    if (wireLines === undefined) return undefined;
    const journalPath = this.wire.journalPath();
    if (journalPath === undefined) return undefined;
    const windows = [...this.states.get(fullCompactionWireRangesKey), wireLines];
    return renderContextRecoveryPointer({ journalPath, windows });
  }

  private tokenCountWithPending(): number {
    const counted = this.tokenCounting.get(agentContextOfScope(this.agent)).size;
    const usageAnchored = this.usageAnchoredRequestTokens(this.loopService.rawHistory());
    return usageAnchored === undefined ? counted : Math.max(counted, usageAnchored);
  }
}

interface HistoryTokenProfile {
  readonly estimateMessage: (message: Message) => number;
  readonly estimateRequest: (messages: readonly Message[]) => number;
}

function assistantUsageTotal(message: Message): number | undefined {
  if (message.role !== 'assistant') return undefined;
  const usage = (message as ContextMessage).usage ?? message.attributes?.usage;
  if (usage === undefined) return undefined;
  const total = grandTotal(usage);
  return total !== undefined && Number.isFinite(total) && total > 0 ? total : undefined;
}

function buildHistoryTokenProfile(
  history: readonly ContextMessage[],
  baseOverheadTokens: number,
  estimateBase: (message: Message) => number,
): HistoryTokenProfile {
  const weights = history.map((message) => estimateBase(message));
  const anchors: { index: number; tokens: number }[] = [];
  for (let i = 0; i < history.length; i++) {
    const tokens = assistantUsageTotal(history[i]!);
    if (tokens !== undefined) {
      anchors.push({ index: i, tokens });
    }
  }
  if (anchors.length === 0) {
    return {
      estimateMessage: estimateBase,
      estimateRequest: (messages) => {
        let total = baseOverheadTokens;
        for (const message of messages) total += estimateBase(message);
        return total;
      },
    };
  }

  for (let k = anchors.length - 2; k >= 0; k--) {
    if (anchors[k]!.tokens > anchors[k + 1]!.tokens) {
      anchors[k]!.tokens = anchors[k + 1]!.tokens;
    }
  }

  let prevIndex = -1;
  let prevTokens = baseOverheadTokens;
  for (let k = 0; k < anchors.length; k++) {
    const { index, tokens } = anchors[k]!;
    let spanEstimate = 0;
    for (let j = prevIndex + 1; j <= index; j++) {
      spanEstimate += weights[j]!;
    }
    const measuredDelta = tokens - prevTokens;
    if (measuredDelta > spanEstimate) {
      distributeExcessTokens(
        weights,
        prevIndex + 1,
        index,
        spanEstimate,
        measuredDelta - spanEstimate,
      );
    }
    prevIndex = index;
    prevTokens = tokens;
  }

  const byMessage = new Map<Message, number>();
  for (let i = 0; i < history.length; i++) {
    byMessage.set(history[i]!, weights[i]!);
  }
  const estimateMessage = (message: Message): number =>
    byMessage.get(message) ?? estimateBase(message);
  return {
    estimateMessage,
    estimateRequest: (messages) => {
      let total = baseOverheadTokens;
      for (const message of messages) total += estimateMessage(message);
      return total;
    },
  };
}

function distributeExcessTokens(
  weights: number[],
  start: number,
  end: number,
  spanEstimate: number,
  excess: number,
): void {
  if (excess <= 0 || start > end) return;
  if (spanEstimate <= 0) {
    weights[end] = (weights[end] ?? 0) + excess;
    return;
  }
  const baseSlice = weights.slice(start, end + 1);
  let distributed = 0;
  for (let j = start; j <= end; j++) {
    const add = Math.floor((excess * baseSlice[j - start]!) / spanEstimate);
    weights[j] = weights[j]! + add;
    distributed += add;
  }
  weights[end] = weights[end]! + (excess - distributed);
}

function findAPIStatusError(error: unknown): APIStatusError | undefined {
  let current: unknown = error;
  const seen = new Set<unknown>();
  while (current !== undefined && current !== null && !seen.has(current)) {
    if (current instanceof APIStatusError) return current;
    seen.add(current);
    current = current instanceof Error ? current.cause : undefined;
  }
  return undefined;
}

function findRequestId(error: unknown): string | undefined {
  const diagnostics = errorDiagnostics(error);
  const diagnosticRequestId = diagnostics?.['requestId'];
  if (typeof diagnosticRequestId === 'string') return diagnosticRequestId;
  if (isLlmErrorMessage(error)) {
    const requestId = llmErrorRequestId(error);
    if (requestId !== undefined) return requestId;
  }
  return findAPIStatusError(error)?.requestId ?? undefined;
}

function collectSummary(
  outcome: Extract<LlmOutcome, { type: 'done' }>,
  thinkingEffort: ProfileModelContext['thinkingLevel'],
): CompactionAttemptResult {
  if (outcome.finish?.finishReason === 'truncated') {
    throw new CompactionTruncatedError();
  }

  const hasThinking =
    thinkingEffort !== 'off' ||
    outcome.message.content.some((part) => part.type === 'think');
  const summary = outcome.message.content
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('')
    .trim();
  if (summary.length === 0) {
    throw new APIEmptyResponseError(
      'The compaction response did not contain a non-empty summary.',
    );
  }

  const summaryOutputTokens =
    !hasThinking && outcome.usage !== undefined ? outcome.usage.output : undefined;

  return {
    summary,
    summaryOutputTokens,
    usage: outcome.usage ?? emptyUsage(),
    requestId: outcome.requestId,
  };
}

function historySafeToCompact(
  current: readonly Message[],
  original: readonly Message[],
): boolean {
  if (current.length < original.length) return false;
  if (!original.every((message, index) => message === current[index])) return false;
  return current
    .slice(original.length)
    .map((message) => contextFromHistoryEntry(message))
    .every((message) => isRealUserInput(message) || message.origin?.kind === 'injection');
}

function shrinkCompactionHistoryAfterOverflow<T extends Message>(
  messages: readonly T[],
  attempt: number,
  estimateMessage: (message: T) => number = estimateTokensForMessage,
): T[] {
  if (messages.length <= 1) return messages.slice();
  const ratio = COMPACTION_OVERFLOW_SHRINK_RATIOS[
    Math.min(attempt - 1, COMPACTION_OVERFLOW_SHRINK_RATIOS.length - 1)
  ]!;
  let totalTokens = 0;
  for (const message of messages) totalTokens += estimateMessage(message);
  const tokenBudget = Math.floor(totalTokens * ratio);
  return takeRecentMessagesWithinTokenBudget(messages, tokenBudget, estimateMessage);
}

function takeRecentMessagesWithinTokenBudget<T extends Message>(
  messages: readonly T[],
  tokenBudget: number,
  estimateMessage: (message: T) => number = estimateTokensForMessage,
): T[] {
  let start = messages.length;
  let tokens = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const messageTokens = estimateMessage(messages[i]!);
    if (tokens + messageTokens > tokenBudget) break;
    tokens += messageTokens;
    start = i;
  }
  if (start === 0) start = 1;
  return dropLeadingToolResults(messages.slice(start));
}

function dropLeadingToolResults<T extends { readonly role: string }>(messages: readonly T[]): T[] {
  let start = 0;
  while (start < messages.length && messages[start]!.role === 'tool') {
    start += 1;
  }
  return messages.slice(start);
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
