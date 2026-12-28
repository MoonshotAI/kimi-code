import { toDisposable, type IDisposable } from '#/_base/di/lifecycle';
import { Service } from '#/_base/di/service';
import type { KimiErrorPayload } from '#/_base/errors/serialize';
import { onUnexpectedError } from '#/_base/errors/unexpectedError';
import { Emitter, type Event } from '#/_base/event';
import { isAbortError } from '#/_base/utils/abort';
import {
  buildCompactionLiveSuffixNoteText,
  buildCompactionSummaryText,
  buildContextCompactionShape,
  compactionProtectedTailStart,
  isRealUserInput,
} from '#/agent/contextMemory/compactionHandoff';
import {
  ContextApplyCompaction,
  ContextClear,
  ContextSpliced,
  ContextUndo,
} from '#/agent/contextMemory/contextEvents';
import { newMessageId } from '#/agent/contextMemory/messageId';
import type { PromptOrigin } from '#/agent/contextMemory/types';
import { ContextUndone } from '#/agent/undo/undoService';
import { onCoreTurnLifecycle } from '#/agent/loop/coreLoopEvent';
import { IAgentLoopService, type LoopSuspensionBarrier } from '#/agent/loop/loop';
import type { LLMRequestTrace } from '#/agent/loop/requestObservation';
import type { ProfileModelContext } from '#/agent/profile/profile';
import { agentContextOfScope, IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { IEventBus } from '#/app/event/eventBus';
import { IFlagService } from '#/app/flag/flag';
import type {
  CompactionFailedEvent,
  CompactionFinishedEvent,
  CompactionPrecomputeDiscardReason,
} from '#/app/telemetry/events';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import {
  Error2,
  ErrorCodes,
  fromErrorPayload,
  isCodedError,
  isError2,
  toKimiErrorPayload,
} from '#/errors';
import { AgentErrorEvent } from '#/features/mcp/agent/mcpEvents';
import {
  APIContextOverflowError,
  isLlmErrorMessage,
} from '#/features/providerCatalog/catalog/errors';
import { renderTodoList } from '#/features/todo/todoItem';
import { IAgentTodoService } from '#/features/todo/todoService';
import { ISessionTokenCountingService } from '#/features/tokenCounting/session/sessionTokenCounting';
import { IAgentToolSelectService } from '#/features/toolSelect/toolSelect';
import { AgentStatusUpdated } from '#/features/usage/agent/usageEvents';
import { ISessionRunGate } from '#/session/sessionActivity/sessionRunGate';
import { IEventDispatcher } from '#/state/eventDispatcher';
import type { WireLineRange } from '#/wire/record';
import { IWireService } from '#/wire/wire';
import type { Message } from '@moonshot-ai/core/llm/message';
import { llmErrorName } from '@moonshot-ai/core/llm/response';
import { inputTotal, type TokenUsage } from '@moonshot-ai/core/llm/usage';
import type { StepStoppingEvent, StepStoppingVerdict } from '@moonshot-ai/core/loop/index';
import { onAbort } from '@moonshot-ai/core/utils/abort';

import { renderCompactionInstruction } from './compactionInstruction';
import {
  CompactionBlocked,
  CompactionCancelled,
  CompactionCompleted,
  CompactionScheduleChanged,
  FullCompactionBegin,
  FullCompactionCancel,
  FullCompactionComplete,
  fullCompactionKey,
  fullCompactionWireRangesKey,
} from './compactionOps';
import {
  assistantUsageTotal,
  COMPACTION_TOOL_RESULT_STUB,
  findAPIStatusError,
  findRequestId,
  latestAssistantUsageTotal,
  MAX_COMPACTION_RETRY_ATTEMPTS,
  planCompactionCut,
  runCompactionSummary,
  shrinkCompactionHistoryAfterOverflow,
  type CompactionCut,
  type CompactionSummaryProgress,
  type CompactionSummaryResult,
} from './compactionSummary';
import { renderContextRecoveryPointer } from './contextRecovery';
import { ASYNC_COMPACTION_FLAG_ID } from './flag';
import {
  IAgentFullCompactionService,
  type FullCompactionInput,
  type FullCompactionTask,
  type PendingManualCompaction,
  type SubmitManualCompactionAck,
  type SubmitManualCompactionInput,
} from './fullCompaction';
import { CompactionStrategy } from './strategy';
import type { CompactionBeginData, CompactionResult } from './types';

export {
  COMPACTION_TOOL_RESULT_STUB,
  MAX_COMPACTION_RETRY_ATTEMPTS,
  planCompactionCut,
  shrinkCompactionHistoryAfterOverflow,
  type CompactionCut,
};

const OVERFLOW_CONTEXT_SAFETY_RATIO = 0.85;
const OVERFLOW_STATUS_RECOVERY_RATIO = 0.5;
const ASYNC_PRECOMPUTE_LEAD_MAX_TOKENS = 60_000;
const ASYNC_PRECOMPUTE_LEAD_RATIO = 0.15;
const ASYNC_MIN_BLOCK_THRESHOLD_TOKENS = 32_000;
const ASYNC_MAX_LIVE_SUFFIX_TOKENS = 60_000;
const ASYNC_MAX_LIVE_SUFFIX_BUDGET_RATIO = 0.35;
const ASYNC_CACHE_WARM_WINDOW_MS = 270_000;
const ASYNC_MAX_PRECOMPUTE_FAILURES = 2;

type CompactionTelemetryProperties = Pick<
  CompactionFinishedEvent,
  'input_tokens' | 'output_tokens' | 'input_cache_read' | 'input_cache_creation'
>;

interface PrecomputedCompaction {
  readonly snapshotPrefix: readonly Message[];
  readonly compactedCount: number;
  readonly tokensBefore: number;
  readonly wireLinesPromise: Promise<WireLineRange | undefined>;
  readonly modelAlias: string | undefined;
  readonly originTurnId: number | undefined;
  readonly abortController: AbortController;
  readonly startedAt: number;
  readonly promise: Promise<CompactionSummaryResult>;
  readonly progress: CompactionSummaryProgress;
  status: 'pending' | 'ready';
  joinedByForeground: boolean;
  result?: CompactionSummaryResult;
}

interface ActiveCompaction extends FullCompactionTask {
  readonly originTurnId?: number;
  readonly quiescence?: IDisposable;
  readonly promptId?: string;
  readonly precomputed?: PrecomputedCompaction;
  trace?: LLMRequestTrace;
  blockedByTurn: boolean;
  historyChanged: boolean;
}

interface ScheduledManualCompaction {
  readonly promptId: string;
  instruction?: string;
  readonly requestedAt: number;
  readonly gate: IDisposable;
  cancelled: boolean;
}

export class AgentFullCompactionService extends Service implements IAgentFullCompactionService {
  declare readonly _serviceBrand: undefined;
  private readonly willCompactListeners = new Set<
    (task: FullCompactionTask) => void | Promise<void>
  >();
  private readonly _onDidFinishCompaction = this._register(new Emitter<FullCompactionTask>());
  readonly onDidFinishCompaction: Event<FullCompactionTask> = this._onDidFinishCompaction.event;
  private readonly _onDidChangePendingManual = this._register(
    new Emitter<PendingManualCompaction | null>(),
  );
  readonly onDidChangePendingManual: Event<PendingManualCompaction | null> =
    this._onDidChangePendingManual.event;

  private readonly strategy: CompactionStrategy;
  private readonly observedMaxContextTokensByModel = new Map<string, number>();
  private _compacting: ActiveCompaction | null = null;
  private _pendingManual: ScheduledManualCompaction | null = null;
  private _precomputed: PrecomputedCompaction | null = null;
  private lastCompactedTokenCount: number | null = null;
  private consecutiveOverflowCompactions = 0;
  private precomputeFailuresInTurn = 0;
  private lastAnchorMessage: Message | undefined = undefined;
  private lastAnchorObservedAt = 0;
  private lastAnchorModelAlias: string | undefined = undefined;
  private activeTurnId: number | undefined = undefined;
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
    @IFlagService private readonly flags: IFlagService,
  ) {
    super();
    this.states.contributeState(fullCompactionKey);
    this.states.contributeState(fullCompactionWireRangesKey);
    this.strategy = CompactionStrategy.fromModelContext(() =>
      this.resolveModelContextWithEffectiveMax(),
    );
    this._register(
      this.flags.onDidChangeFlags(() => {
        if (!this.asyncCompactionEnabled()) {
          this.discardPrecompute('flag_disabled');
        }
      }),
    );
    this._register(
      this.eventBus.subscribe(ContextClear, (event) => {
        if (event.agentId === this.agent.agentId) {
          this.discardPrecompute('context_clear');
        }
      }),
    );
    this._register(
      this.eventBus.subscribe(ContextUndo, (event) => {
        if (event.agentId === this.agent.agentId) {
          this.discardPrecompute('context_undo');
        }
      }),
    );
    this._register(
      this.eventBus.subscribe(ContextUndone, (event) => {
        if (event.agentId === this.agent.agentId) {
          this.discardPrecompute('context_undo');
        }
      }),
    );
    this._register(
      this.eventBus.subscribe(ContextSpliced, (event) => {
        if (
          event.agentId === this.agent.agentId &&
          this._precomputed !== null &&
          event.start < this._precomputed.compactedCount
        ) {
          this.discardPrecompute('context_spliced');
        }
      }),
    );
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
      hasUserContinuation: () => this._pendingManual !== null,
      ownsPrompt: (promptId) =>
        this._pendingManual?.promptId === promptId || this._compacting?.promptId === promptId,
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
    if (!this.shouldRecoverFromContextOverflow(event.draft.error)) return undefined;
    return this.recoverFromContextOverflow(event.draft.error, event.turnId, signal);
  }

  get compacting(): FullCompactionTask | null {
    return this._compacting;
  }

  get pendingManual(): PendingManualCompaction | null {
    const pending = this._pendingManual;
    if (pending === null) return null;
    return {
      promptId: pending.promptId,
      ...(pending.instruction === undefined ? {} : { instruction: pending.instruction }),
    };
  }

  get busy(): boolean {
    return (
      this.compacting !== null || this._pendingManual !== null || this.heldCompactionGates > 0
    );
  }

  cancel(promptId?: string): boolean {
    const scheduled = this._pendingManual;
    if (scheduled !== null && (promptId === undefined || scheduled.promptId === promptId)) {
      this.clearScheduled(scheduled);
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
    if (this._compacting !== null) {
      throw new Error2(
        ErrorCodes.COMPACTION_UNABLE,
        'A compaction is already running. Wait for it to finish, then retry.',
      );
    }
    if (input.instruction !== undefined && input.instruction.trim().length > 0) {
      this.discardPrecompute('manual_instruction');
    }
    const pending = this._pendingManual;
    if (pending !== null) {
      if (input.instruction !== undefined && input.instruction !== pending.instruction) {
        pending.instruction = input.instruction;
        this.emitScheduleChanged();
      }
      return { promptId: pending.promptId, acceptedAs: 'queue' };
    }
    const loop = this.loopService.loop;
    if (loop.state.status !== 'running' && this.loopService.rawHistory().length === 0) {
      throw new Error2(ErrorCodes.COMPACTION_UNABLE, 'No messages to compact in current history.');
    }
    const promptId = input.promptId ?? newMessageId();
    const queuedIds = new Set([
      ...loop.state.inbox.normal.map((entry) => entry.attributes?.promptId),
      ...loop.state.inbox.notify.map((entry) => entry.attributes?.promptId),
    ]);
    if (queuedIds.has(promptId)) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, `prompt ${promptId} is already queued`);
    }
    if (this.loopService.canDispatchImmediately()) {
      this.start({ source: 'manual', instruction: input.instruction }, undefined, promptId);
      return { promptId, acceptedAs: 'compact' };
    }
    const gate = this.loopService.acquireGate();
    if (gate === undefined) {
      throw new Error2(ErrorCodes.SESSION_BUSY, 'Agent loop is closing');
    }
    const scheduled: ScheduledManualCompaction = {
      promptId,
      instruction: input.instruction,
      requestedAt: Date.now(),
      gate,
      cancelled: false,
    };
    this._pendingManual = scheduled;
    this.emitScheduleChanged();
    void this.runScheduled(scheduled);
    return { promptId, acceptedAs: 'queue' };
  }

  private async runScheduled(scheduled: ScheduledManualCompaction): Promise<void> {
    try {
      const loop = this.loopService.loop;
      while (!scheduled.cancelled) {
        await loop.waitForIdle();
        if (scheduled.cancelled || this._pendingManual !== scheduled) return;
        const state = loop.state;
        if (state.quiescing) {
          this.clearScheduled(scheduled);
          return;
        }
        if (
          state.status === 'idle' &&
          !state.resetting &&
          state.hold === undefined &&
          !state.completionPending
        ) {
          break;
        }
        await this.waitForScheduleWake();
      }
      if (scheduled.cancelled || this._pendingManual !== scheduled) return;
      const activeAuto = this._compacting;
      if (activeAuto !== null && activeAuto.trigger === 'auto') {
        try {
          await activeAuto.promise;
        } catch {}
      }
      if (scheduled.cancelled || this._pendingManual !== scheduled) return;
      if (
        scheduled.instruction === undefined &&
        this.lastAutoCompactionCompletedAt >= scheduled.requestedAt
      ) {
        this.clearScheduled(scheduled);
        return;
      }
      if (this.loopService.rawHistory().length === 0) {
        this.clearScheduled(scheduled);
        return;
      }
      const task = this.start(
        { source: 'manual', instruction: scheduled.instruction },
        scheduled.gate,
        scheduled.promptId,
      );
      this._pendingManual = null;
      this.emitScheduleChanged();
      if (task === undefined) return;
      try {
        await task.promise;
      } catch {}
    } catch (error) {
      if (this._pendingManual === scheduled) this.clearScheduled(scheduled);
      const payload = toKimiErrorPayload(error);
      void this.dispatcher.dispatch(
        new AgentErrorEvent({ ...payload, agentId: this.agent.agentId }),
      );
    } finally {
      if (this._pendingManual === scheduled) this.clearScheduled(scheduled);
      scheduled.gate.dispose();
      this.notifySettled();
    }
  }

  private waitForScheduleWake(): Promise<void> {
    const loop = this.loopService.loop;
    return new Promise<void>((resolve) => {
      const disposeQueue = loop.onDidChangeQueue(() => {
        disposeQueue();
        disposeEvents();
        resolve();
      });
      const disposeEvents = loop.subscribe(() => {
        disposeQueue();
        disposeEvents();
        resolve();
      });
    });
  }

  private clearScheduled(scheduled: ScheduledManualCompaction): void {
    if (this._pendingManual !== scheduled) return;
    scheduled.cancelled = true;
    this._pendingManual = null;
    scheduled.gate.dispose();
    this.emitScheduleChanged();
    this.notifySettled();
  }

  private emitScheduleChanged(): void {
    const pending = this.pendingManual;
    this._onDidChangePendingManual.fire(pending);
    void this.dispatcher.dispatch(
      new CompactionScheduleChanged({
        agentId: this.agent.agentId,
        ...(pending === null
          ? {}
          : { promptId: pending.promptId, instruction: pending.instruction }),
      }),
    );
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

  private postCompactionOverheadTokens(): number {
    const preview = this.loopService.previewRequestContent();
    const previewOverhead = this.tokenCounting.requestSize({
      systemPrompt: preview.systemPrompt,
      tools: preview.tools.filter((tool) => tool.deferred !== true),
      messages: [],
    });
    return Math.max(this.requestTokens([]), previewOverhead);
  }

  private shouldRecoverFromContextOverflow(
    error: unknown,
    estimatedRequestTokens = this.currentRequestTokens(),
  ): boolean {
    if (isCodedError(error) && error.code === ErrorCodes.CONTEXT_OVERFLOW) return true;
    if (isLlmErrorMessage(error)) {
      if (error.kind === 'context_overflow') return true;
      if (
        (error.kind !== 'status' && error.kind !== 'request_too_large') ||
        error.statusCode !== 413
      ) {
        return false;
      }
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

    const tokenCount = this.validateCompactionStart(data.source);
    const quiescence =
      gate ??
      (data.source === 'manual' ? this.loopService.tryAcquireHold('quiescence') : undefined);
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

      const precomputed = this.takeReusablePrecompute(data.instruction);
      const active = this.createActiveCompaction(
        data.source,
        tokenCount,
        data.source === 'auto' ? this.activeTurnId : undefined,
        quiescence,
        promptId,
        precomputed,
      );
      if (quiescence !== undefined) this.heldCompactionGates += 1;
      this._compacting = active.task;
      active.task.abortController.signal.addEventListener(
        'abort',
        () => {
          if (precomputed !== undefined && !precomputed.abortController.signal.aborted) {
            precomputed.abortController.abort(active.task.abortController.signal.reason);
          }
          this.cancelActive(active.task);
        },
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
    precomputed?: PrecomputedCompaction,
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
        precomputed,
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
    this.discardPrecompute('disposed');
    if (this._pendingManual !== null) this.clearScheduled(this._pendingManual);
    if (this._compacting !== null && !this._compacting.abortController.signal.aborted) {
      this._compacting.abortController.abort();
    }
    this.heldCompactionGates = 0;
    this.notifySettled();
    super.dispose();
  }

  private cancelActive(active: ActiveCompaction, error?: KimiErrorPayload): boolean {
    if (this._compacting !== active) return false;
    void this.dispatcher.dispatch(
      new FullCompactionCancel({ agentId: this.agent.agentId, error }),
    );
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
    this.precomputeFailuresInTurn = 0;
    this._compacting = null;
    this.notifySettled();
    return true;
  }

  private normalizeAfterReplay(): void {
    if (this.states.get(fullCompactionKey).phase !== 'running') return;
    void this.dispatcher.dispatch(new FullCompactionCancel({ agentId: this.agent.agentId }));
  }

  private resetForTurn(): void {
    this.lastCompactedTokenCount = null;
    this.consecutiveOverflowCompactions = 0;
    this.precomputeFailuresInTurn = 0;
  }

  private asyncCompactionEnabled(): boolean {
    return this.flags.enabled(ASYNC_COMPACTION_FLAG_ID);
  }

  private precomputeThresholdTokens(): number {
    const dueThreshold = this.strategy.thresholdTokens();
    if (!Number.isFinite(dueThreshold)) return Number.POSITIVE_INFINITY;
    if (dueThreshold < ASYNC_MIN_BLOCK_THRESHOLD_TOKENS) return Number.POSITIVE_INFINITY;
    const lead = Math.min(
      ASYNC_PRECOMPUTE_LEAD_MAX_TOKENS,
      Math.floor(dueThreshold * ASYNC_PRECOMPUTE_LEAD_RATIO),
    );
    return Math.max(1, dueThreshold - lead);
  }

  private maxLiveSuffixTokens(): number {
    const budget = this.strategy.postCompactionMessageBudget(this.postCompactionOverheadTokens());
    if (!Number.isFinite(budget) || budget <= 0) return ASYNC_MAX_LIVE_SUFFIX_TOKENS;
    return Math.max(
      1,
      Math.min(
        ASYNC_MAX_LIVE_SUFFIX_TOKENS,
        Math.floor(budget * ASYNC_MAX_LIVE_SUFFIX_BUDGET_RATIO),
      ),
    );
  }

  private observeLatestAnchor(): void {
    const rawHistory = this.loopService.rawHistory();
    const anchor = latestMeasuredAssistantMessage(rawHistory);
    if (anchor === undefined || anchor === this.lastAnchorMessage) return;
    this.lastAnchorMessage = anchor;
    this.lastAnchorObservedAt = Date.now();
    this.lastAnchorModelAlias = this.loopService.data().modelAlias;
  }

  private isCacheWarmForPrecompute(): boolean {
    if (this.lastAnchorObservedAt <= 0) return false;
    if (Date.now() - this.lastAnchorObservedAt > ASYNC_CACHE_WARM_WINDOW_MS) return false;
    return this.loopService.data().modelAlias === this.lastAnchorModelAlias;
  }

  private isPrecomputePrefixValid(
    precomputed: PrecomputedCompaction,
    history: readonly Message[],
  ): boolean {
    if (history.length < precomputed.snapshotPrefix.length) return false;
    return precomputed.snapshotPrefix.every((message, index) => message === history[index]);
  }

  private precomputeModelMismatch(precomputed: PrecomputedCompaction): boolean {
    return this.loopService.data().modelAlias !== precomputed.modelAlias;
  }

  private liveSuffixTokensOf(
    precomputed: PrecomputedCompaction,
    history: readonly Message[],
  ): number {
    const suffix = history.slice(precomputed.compactedCount);
    if (suffix.length === 0) return 0;
    const estimated = this.tokenCounting.estimateMessages(suffix);
    for (let i = suffix.length - 1; i >= 0; i--) {
      const usageTokens = assistantUsageTotal(suffix[i]!);
      if (usageTokens !== undefined) {
        const usageDelta =
          Math.max(0, usageTokens - precomputed.tokensBefore) +
          this.tokenCounting.estimateMessages(suffix.slice(i + 1));
        return Math.max(estimated, usageDelta);
      }
    }
    return estimated;
  }

  private precomputeInvalidReason(
    precomputed: PrecomputedCompaction,
    history: readonly Message[],
  ): CompactionPrecomputeDiscardReason | undefined {
    if (!this.isPrecomputePrefixValid(precomputed, history)) return 'history_replaced';
    if (this.precomputeModelMismatch(precomputed)) return 'model_switched';
    const suffix = history.slice(precomputed.compactedCount);
    if (!isLiveSuffixClosed(suffix)) return 'history_replaced';
    if (this.liveSuffixTokensOf(precomputed, history) > this.maxLiveSuffixTokens()) {
      return 'tail_too_long';
    }
    return undefined;
  }

  private discardPrecompute(reason: CompactionPrecomputeDiscardReason): void {
    const precomputed = this._precomputed;
    if (precomputed === null) return;
    this._precomputed = null;
    const status = precomputed.status;
    if (!precomputed.abortController.signal.aborted) {
      precomputed.abortController.abort();
    }
    this.telemetry.track2('compaction_precompute_discarded', {
      reason,
      status,
      duration_ms: Math.max(0, Date.now() - precomputed.startedAt),
      tokens_before: precomputed.tokensBefore,
    });
  }

  private takeReusablePrecompute(
    instruction: string | undefined,
  ): PrecomputedCompaction | undefined {
    const precomputed = this._precomputed;
    if (precomputed === null) return undefined;
    if (instruction !== undefined && instruction.trim().length > 0) {
      this.discardPrecompute('manual_instruction');
      return undefined;
    }
    const invalidReason = this.precomputeInvalidReason(precomputed, this.loopService.rawHistory());
    if (invalidReason !== undefined) {
      this.discardPrecompute(invalidReason);
      return undefined;
    }
    this._precomputed = null;
    precomputed.joinedByForeground = true;
    return precomputed;
  }

  private maybeStartPrecompute(): boolean {
    if (!this.asyncCompactionEnabled()) return false;
    if (this._compacting !== null || this._precomputed !== null || this._pendingManual !== null) {
      return false;
    }
    if (this.precomputeFailuresInTurn >= ASYNC_MAX_PRECOMPUTE_FAILURES) return false;
    const rawHistory = this.loopService.rawHistory();
    if (rawHistory.length === 0) return false;
    const usedTokens = latestAssistantUsageTotal(rawHistory);
    if (usedTokens === undefined || usedTokens <= 0) return false;
    if (this.lastCompactedTokenCount !== null && usedTokens <= this.lastCompactedTokenCount) {
      return false;
    }
    if (usedTokens < this.precomputeThresholdTokens()) return false;
    if (!this.isCacheWarmForPrecompute()) return false;

    const preview = this.loopService.previewRequestContent();
    const cut = planCompactionCut(preview.messages);
    if (cut.anchorIndex < 0 || cut.compactedCount <= 0 || rawHistory.length < cut.compactedCount) {
      return false;
    }
    const anchorUsageTokens = assistantUsageTotal(preview.messages[cut.anchorIndex]!);
    if (anchorUsageTokens === undefined) return false;

    const abortController = new AbortController();
    const startedAt = Date.now();
    const modelAlias = this.loopService.data().modelAlias;
    const originTurnId = this.activeTurnId;
    const snapshotPrefix = rawHistory.slice(0, cut.compactedCount);
    const wireLinesPromise = this.captureWireLines();
    const profileOverride = {
      systemPrompt: preview.systemPrompt,
      tools: [...preview.tools],
    };
    const progress: CompactionSummaryProgress = {
      retryCount: 0,
      thinkingEffort: this.loopService.data().thinkingLevel,
    };

    const promise = runCompactionSummary({
      requester: this.loopService.requester,
      tokenCounting: this.tokenCounting,
      cut,
      tokensBefore: anchorUsageTokens,
      baseOverheadTokens: this.requestTokens([]),
      instruction: renderCompactionInstruction({}),
      resolveModelContext: () => this.loopService.resolveModelContext(),
      resolveEffectiveMaxContextTokens: () => this.getEffectiveMaxContextTokens(),
      resolveMaxOutputTokens: (cap) => this.loopService.resolveMaxOutputTokens(cap),
      profileOverride,
      originTurnId,
      signal: abortController.signal,
      shouldRecoverFromContextOverflow: (error, estimated) =>
        this.shouldRecoverFromContextOverflow(error, estimated),
      onContextOverflow: (estimated) => this.observeContextOverflow(estimated),
      progress,
    });

    const entry: PrecomputedCompaction = {
      snapshotPrefix,
      compactedCount: cut.compactedCount,
      tokensBefore: anchorUsageTokens,
      wireLinesPromise,
      modelAlias,
      originTurnId,
      abortController,
      startedAt,
      promise,
      progress,
      status: 'pending',
      joinedByForeground: false,
    };
    this._precomputed = entry;

    void promise.then(
      (result) => {
        if (this._precomputed === entry && !abortController.signal.aborted) {
          entry.status = 'ready';
          entry.result = result;
        }
      },
      (error: unknown) => {
        if (this._precomputed === entry) {
          this._precomputed = null;
          if (!entry.joinedByForeground && !abortController.signal.aborted && !isAbortError(error)) {
            this.precomputeFailuresInTurn += 1;
            this.telemetry.track2('compaction_precompute_discarded', {
              reason: 'failed',
              status: 'pending',
              duration_ms: Math.max(0, Date.now() - startedAt),
              tokens_before: anchorUsageTokens,
            });
          }
        }
      },
    );
    return true;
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
      if (this.asyncCompactionEnabled()) {
        this.checkAsyncBlockingCompaction();
      } else {
        this.checkAutoCompaction();
      }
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
    if (answered) {
      this.consecutiveOverflowCompactions = 0;
      this.observeLatestAnchor();
    }
    if (this.asyncCompactionEnabled()) {
      if (this._precomputed !== null) {
        const invalidReason = this.precomputeInvalidReason(
          this._precomputed,
          this.loopService.rawHistory(),
        );
        if (invalidReason !== undefined) {
          this.discardPrecompute(invalidReason);
        }
      }
      this.maybeStartPrecompute();
      return;
    }
    if (this.strategy.checkAfterStep) {
      this.checkAutoCompaction();
    }
  }

  private checkAsyncBlockingCompaction(): boolean {
    if (this._compacting) return true;
    const rawHistory = this.loopService.rawHistory();
    if (this._precomputed !== null) {
      const invalidReason = this.precomputeInvalidReason(this._precomputed, rawHistory);
      if (invalidReason !== undefined) {
        this.discardPrecompute(invalidReason);
      }
    }
    const usedTokens = latestAssistantUsageTotal(rawHistory);
    if (usedTokens === undefined || usedTokens <= 0) return false;
    if (this.lastCompactedTokenCount !== null && usedTokens <= this.lastCompactedTokenCount) {
      return false;
    }
    if (!this.strategy.shouldCompact(usedTokens)) return false;
    return this.beginAutoCompaction();
  }

  private checkAutoCompaction(): boolean {
    if (this._compacting) return true;
    const usedTokens = latestAssistantUsageTotal(this.loopService.rawHistory());
    if (usedTokens === undefined || usedTokens <= 0) return false;
    if (this.lastCompactedTokenCount !== null && usedTokens <= this.lastCompactedTokenCount) {
      return false;
    }
    if (!this.strategy.shouldCompact(usedTokens)) return false;
    return this.beginAutoCompaction();
  }

  private beginAutoCompaction(): boolean {
    if (this._compacting) return true;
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
      const result =
        active.precomputed === undefined
          ? await this.compactionRound(active, data)
          : await this.applyPrecomputedRound(active, data, active.precomputed);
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
        active.quiescence?.dispose();
        if (active.quiescence !== undefined) {
          this.heldCompactionGates = Math.max(0, this.heldCompactionGates - 1);
        }
        this.notifySettled();
      } finally {
        this._onDidFinishCompaction.fire(active);
      }
    }
  }

  private async applyPrecomputedRound(
    active: ActiveCompaction,
    data: Readonly<CompactionBeginData>,
    precomputed: PrecomputedCompaction,
  ): Promise<CompactionResult> {
    const startedAt = Date.now();
    try {
      const signal = active.abortController.signal;
      signal.throwIfAborted();

      await Promise.all([...this.willCompactListeners].map(async (listener) => listener(active)));

      const wasReady = precomputed.status === 'ready' && precomputed.result !== undefined;
      const waitStartedAt = Date.now();
      const attempt = precomputed.result ?? (await precomputed.promise);
      const precomputeWaitMs = wasReady ? 0 : Math.max(0, Date.now() - waitStartedAt);
      active.trace = { requestId: attempt.requestId ?? precomputed.progress.requestId };

      const applyGate = await this.acquireApplyBoundary(active, data.source, signal);
      try {
        const preFlushRaw = this.loopService.rawHistory();
        if (this.precomputeInvalidReason(precomputed, preFlushRaw) !== undefined) {
          throw this.discardForChangedHistory(active);
        }
        const preFlushLength = preFlushRaw.length;
        const wireLines = await precomputed.wireLinesPromise;
        signal.throwIfAborted();

        this.loopService.flushReminders();
        const currentRaw = this.loopService.rawHistory();
        const effectivePreFlush = Math.min(preFlushLength, currentRaw.length);
        if (
          currentRaw.length < preFlushLength ||
          this.precomputeInvalidReason(precomputed, currentRaw.slice(0, effectivePreFlush)) !==
            undefined ||
          !onlyAllowedLateMessages(currentRaw.slice(effectivePreFlush))
        ) {
          throw this.discardForChangedHistory(active);
        }

        const liveSuffix = currentRaw.slice(precomputed.compactedCount, effectivePreFlush);
        const hasPostSnapshotSteps = liveSuffix.some(
          (message) => message.role === 'assistant' || message.role === 'tool',
        );
        const liveSuffixTokens = this.liveSuffixTokensOf(
          precomputed,
          currentRaw.slice(0, effectivePreFlush),
        );
        const protectedTailStart = compactionProtectedTailStart(currentRaw, effectivePreFlush);

        return await this.commitCompactedHistory({
          active,
          data,
          attempt,
          currentRaw,
          wireLines,
          compactedCount: precomputed.compactedCount,
          tokensBefore: precomputed.tokensBefore,
          protectedTailStart,
          startedAt,
          hasPostSnapshotSteps,
          precomputeTelemetry: {
            precomputed: true,
            precompute_wait_ms: precomputeWaitMs,
            live_suffix_tokens: liveSuffixTokens,
          },
        });
      } finally {
        applyGate?.dispose();
      }
    } catch (error) {
      return this.handleCompactionRoundError(
        error,
        active,
        data,
        precomputed.tokensBefore,
        startedAt,
        precomputed.progress,
      );
    }
  }

  private async compactionRound(
    active: ActiveCompaction,
    data: Readonly<CompactionBeginData>,
  ): Promise<CompactionResult> {
    const startedAt = Date.now();
    this.loopService.flushReminders();
    const originalRaw = [...this.loopService.rawHistory()];
    const originalHistory = [...this.loopService.previewRequestContent().messages];
    const cut = planCompactionCut(originalHistory);
    const compactedCount = cut.compactedCount;
    const tokensBefore =
      cut.anchorIndex >= 0
        ? assistantUsageTotal(originalHistory[cut.anchorIndex]!)!
        : this.historyRequestTokens(cut.summaryPrefix);
    const progress: CompactionSummaryProgress = {
      retryCount: 0,
      thinkingEffort: this.loopService.data().thinkingLevel,
    };

    try {
      const signal = active.abortController.signal;
      signal.throwIfAborted();

      await Promise.all([...this.willCompactListeners].map(async (listener) => listener(active)));

      const attempt = await runCompactionSummary({
        requester: this.loopService.requester,
        tokenCounting: this.tokenCounting,
        cut,
        tokensBefore,
        baseOverheadTokens: this.requestTokens([]),
        instruction: renderCompactionInstruction({ customInstruction: data.instruction }),
        resolveModelContext: () => this.loopService.resolveModelContext(),
        resolveEffectiveMaxContextTokens: () => this.getEffectiveMaxContextTokens(),
        resolveMaxOutputTokens: (cap) => this.loopService.resolveMaxOutputTokens(cap),
        originTurnId: active.originTurnId,
        signal,
        shouldRecoverFromContextOverflow: (error, estimated) =>
          this.shouldRecoverFromContextOverflow(error, estimated),
        onContextOverflow: (estimated) => this.observeContextOverflow(estimated),
        progress,
      });
      active.trace = { requestId: attempt.requestId ?? progress.requestId };

      const applyGate = await this.acquireApplyBoundary(active, data.source, signal);
      try {
        if (!historySafeToCompact(this.loopService.rawHistory(), originalRaw)) {
          throw this.discardForChangedHistory(active);
        }

        const wireLines = await this.captureWireLines();
        signal.throwIfAborted();
        this.loopService.flushReminders();
        const currentRaw = this.loopService.rawHistory();
        if (!historySafeToCompact(currentRaw, originalRaw)) {
          throw this.discardForChangedHistory(active);
        }
        const protectedTailStart = compactionProtectedTailStart(currentRaw, originalRaw.length);

        return await this.commitCompactedHistory({
          active,
          data,
          attempt,
          currentRaw,
          wireLines,
          compactedCount,
          tokensBefore,
          protectedTailStart,
          startedAt,
          hasPostSnapshotSteps: false,
        });
      } finally {
        applyGate?.dispose();
      }
    } catch (error) {
      return this.handleCompactionRoundError(error, active, data, tokensBefore, startedAt, progress);
    }
  }

  private async commitCompactedHistory(input: {
    readonly active: ActiveCompaction;
    readonly data: Readonly<CompactionBeginData>;
    readonly attempt: CompactionSummaryResult;
    readonly currentRaw: readonly Message[];
    readonly wireLines: WireLineRange | undefined;
    readonly compactedCount: number;
    readonly tokensBefore: number;
    readonly protectedTailStart: number;
    readonly startedAt: number;
    readonly hasPostSnapshotSteps: boolean;
    readonly precomputeTelemetry?: Pick<
      CompactionFinishedEvent,
      'precomputed' | 'precompute_wait_ms' | 'live_suffix_tokens'
    >;
  }): Promise<CompactionResult> {
    const {
      active,
      data,
      attempt,
      currentRaw,
      wireLines,
      compactedCount,
      tokensBefore,
      protectedTailStart,
      startedAt,
      hasPostSnapshotSteps,
      precomputeTelemetry,
    } = input;

    const summary = await this.postProcessSummary(attempt.summary);
    const recoveryFooter = this.renderRecoveryFooter(wireLines);
    const liveSuffixNote = hasPostSnapshotSteps ? buildCompactionLiveSuffixNoteText() : undefined;
    const summaryText = buildCompactionSummaryText(summary);
    const extraFooters = [recoveryFooter, liveSuffixNote].filter(
      (part): part is string => part !== undefined,
    );
    const contextSummary =
      extraFooters.length === 0 ? summaryText : `${summaryText}\n\n${extraFooters.join('\n\n')}`;
    const extraFooterTokens =
      extraFooters.length === 0 ? 0 : this.tokenCounting.estimateText(extraFooters.join('\n\n'));
    const summaryOutputTokens =
      attempt.summaryOutputTokens === undefined
        ? undefined
        : attempt.summaryOutputTokens + extraFooterTokens;
    const dropped = attempt.droppedCount === 0 ? undefined : attempt.droppedCount;
    const budget = this.strategy.postCompactionMessageBudget(this.postCompactionOverheadTokens());
    const postCompactionBudget = Number.isFinite(budget) ? budget : undefined;

    const compacted = buildContextCompactionShape(
      currentRaw,
      {
        summary,
        contextSummary,
        compactedCount,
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
    this.discardPrecompute('history_replaced');
    if (
      !this.loopService.replaceHistory(
        compacted.messages,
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
              summaryOutputTokens,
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
      retry_count: attempt.retryCount,
      round: 1,
      thinking_effort: attempt.thinkingEffort,
      request_id: attempt.requestId,
      ...usageTelemetry(attempt.usage),
      ...precomputeTelemetry,
    };
    this.telemetry.track2('compaction_finished', properties);
    return result;
  }

  private handleCompactionRoundError(
    error: unknown,
    active: ActiveCompaction,
    data: Readonly<CompactionBeginData>,
    tokensBefore: number,
    startedAt: number,
    progress: CompactionSummaryProgress,
  ): never {
    active.trace = { requestId: progress.requestId ?? active.trace?.requestId };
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
}

function latestMeasuredAssistantMessage(messages: readonly Message[]): Message | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (assistantUsageTotal(message) !== undefined) return message;
  }
  return undefined;
}

function isLiveSuffixClosed(messages: readonly Message[]): boolean {
  if (messages[0]?.role === 'tool') return false;
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]!;
    if (message.role !== 'assistant' || message.toolCalls.length === 0) continue;
    let answered = 0;
    for (let j = i + 1; j < messages.length && messages[j]!.role === 'tool'; j++) {
      answered += 1;
    }
    if (answered < message.toolCalls.length) return false;
  }
  return true;
}

function onlyAllowedLateMessages(messages: readonly Message[]): boolean {
  return messages.every((message) => {
    const origin = message.attributes?.origin as PromptOrigin | undefined;
    return isRealUserInput(message) || origin?.kind === 'injection';
  });
}

function historySafeToCompact(
  current: readonly Message[],
  original: readonly Message[],
): boolean {
  if (current.length < original.length) return false;
  if (!original.every((message, index) => message === current[index])) return false;
  return onlyAllowedLateMessages(current.slice(original.length));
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
