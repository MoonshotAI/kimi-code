import { toDisposable, type IDisposable } from '#/_base/di/lifecycle';
import { Service } from "#/_base/di/service";
import { defineState } from '#/state/state';
import { estimateMessageTokens } from '@moonshot-ai/core/llm/context-usage';
import { contentsOf } from '@moonshot-ai/core/llm/requester';
import { AgentStatusUpdated } from '#/features/usage/agent/usageEvents';
import {
  buildContextCompactionShape,
  collectCompactableUserMessages,
  COMPACT_USER_MESSAGE_HEAD_TOKENS,
  compactionProtectedTailStart,
  createCompactionContinuationMessage,
  createCompactionSummaryMessage,
  isRealUserInput,
} from '#/agent/contextMemory/compactionHandoff';
import { ContextApplyCompaction } from '#/agent/contextMemory/contextEvents';
import type { PromptOrigin } from '#/agent/contextMemory/types';
import { ISessionTokenCountingService } from '#/features/tokenCounting/session/sessionTokenCounting';
import { shouldKeepUnsignedThinking } from '#/features/tokenCounting/agent/tokenCounting';
import { protocolKeepsUnsignedThinking } from '#/features/providerCatalog/catalog/protocol/protocol-base';
import type { LLMRequestTrace } from '#/agent/loop/requestObservation';
import {
  llmErrorName,
  llmErrorRequestId,
  type FinishInfo,
  type LlmErrorMessage,
  type LlmOutcome,
} from '@moonshot-ai/core/llm/response';
import type { LlmResponseValidator } from '@moonshot-ai/core/llm/policy/policy';
import type { LlmRecovery } from '@moonshot-ai/core/llm/policy/recovery';
import { onAbort } from '@moonshot-ai/core/utils/abort';
import { retryBackoffDelay } from '#/_base/utils/retry';
import { IAgentLoopService, type LoopSuspensionBarrier } from '#/agent/loop/loop';
import { newMessageId } from '#/agent/contextMemory/messageId';
import type { StepStoppingEvent, StepStoppingVerdict } from '@moonshot-ai/core/loop/index';
import { onCoreTurnLifecycle } from '#/agent/loop/coreLoopEvent';
import { isAbortError } from '#/_base/utils/abort';
import type { ProfileModelContext } from '#/agent/profile/profile';
import { agentContextOfScope, IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentToolSelectService } from '#/features/toolSelect/toolSelect';
import { IAgentTodoService } from '#/features/todo/todoService';
import { renderTodoList } from '#/features/todo/todoItem';
import { onUnexpectedError } from '#/_base/errors/unexpectedError';
import type { WireLineRange } from '#/wire/record';
import { IWireService } from '#/wire/wire';
import {
  APIContextOverflowError,
  APIStatusError,
  errorDiagnostics,
  errorFromLlmMessage,
  isLlmErrorMessage,
  isRetryableGenerateError,
} from '#/features/providerCatalog/catalog/errors';
import {
  createToolMessage,
  createUserMessage,
  isVacuousContentPart,
  stripPrefixBoundSignatures,
  type AssistantMessage,
  type Message,
} from '@moonshot-ai/core/llm/message';
import { inputTotal, usageSourceOf, type TokenUsage } from '@moonshot-ai/core/llm/usage';
import { IEventBus } from '#/app/event/eventBus';
import type { CompactionFailedEvent, CompactionFinishedEvent } from '#/app/telemetry/events';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { ErrorCodes, Error2, fromErrorPayload, isCodedError, isError2, toKimiErrorPayload } from "#/errors";
import type { KimiErrorPayload } from "#/_base/errors/serialize";
import { AgentErrorEvent } from '#/features/mcp/agent/mcpEvents';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { ISessionRunGate } from '#/session/sessionActivity/sessionRunGate';
import { renderCompactionInstruction } from './compactionInstruction';
import {
  assistantUsageOf,
  assistantUsageTotal,
  buildCompactionSummaryWithTailNote,
  findLatestCommittedAssistantIndex,
  findLatestPostCompactionUsageIndex,
  findPostCompactionBoundary,
  POST_COMPACT_PRESERVED_TAIL_NOTE,
  projectCompactionBoundaryMessages,
  projectPreservedCompactionMessage,
} from './compactionBoundary';
import { compactionRequestUsedTokens } from './compactionBudget';
import {
  COMPACTION_TOOL_RESULT_STUB,
  estimateCarriedPrefixToolTokens,
  planCompactionCut,
  type CompactionCut,
  type PlanCompactionCutOptions,
} from './compactionCut';
import { renderContextRecoveryPointer } from './contextRecovery';

export {
  COMPACTION_TOOL_RESULT_STUB,
  planCompactionCut,
  POST_COMPACT_PRESERVED_TAIL_NOTE,
  type CompactionCut,
  type PlanCompactionCutOptions,
};
import {
  IAgentFullCompactionService,
  type FullCompactionInput,
  type FullCompactionTask,
  type PendingManualCompaction,
  type SubmitManualCompactionAck,
  type SubmitManualCompactionInput,
} from './fullCompaction';
import {
  RuntimeCompactionStrategy,
  type CompactionStrategy,
} from './strategy';
import {
  CompactionBlocked,
  CompactionCancelled,
  CompactionCompleted,
  CompactionScheduleChanged,
  fullCompactionKey,
  fullCompactionWireRangesKey,
  FullCompactionBegin,
  FullCompactionCancel,
  FullCompactionComplete,
} from './compactionOps';
import {
  type CompactionBeginData,
  type CompactionResult,
} from './types';
import { Emitter, type Event } from '#/_base/event';

export const MAX_COMPACTION_RETRY_ATTEMPTS = 5;
const DEFAULT_COMPACTION_MAX_COMPLETION_TOKENS = 128 * 1024;
const OVERFLOW_CONTEXT_SAFETY_RATIO = 0.85;
const OVERFLOW_STATUS_RECOVERY_RATIO = 0.5;
const MAX_COMPACTION_OVERFLOW_SHRINK_ATTEMPTS = 3;
const COMPACTION_OVERFLOW_SHRINK_RATIOS = [0.7, 0.5, 0.35] as const;
const MAX_COMPACTION_SUMMARY_CORRECTIONS = 1;
const MAX_SUMMARY_WRAPPER_OVERHEAD_CHARS = 32;
const COMPACTION_TOOL_CALL_REJECTION_TEXT =
  '<system>ERROR: Tool execution is disabled during context compaction.</system>\nDo NOT call any tools. Every message before the compaction prompt is historical conversation to summarize — do NOT answer or execute it. Output ONLY the complete handoff summary wrapped in <summary>...</summary> tags.';
const COMPACTION_INVALID_SUMMARY_RETRY_TEXT =
  'Your previous reply did not contain a valid <summary>...</summary> block. Every message before the compaction prompt is historical conversation to summarize — do NOT answer or execute it, and do NOT call any tools. Output ONLY the complete handoff summary wrapped in <summary>...</summary> tags.';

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

interface ScheduledManualCompaction {
  readonly promptId: string;
  instruction?: string;
  readonly requestedAt: number;
  readonly gate: IDisposable;
  cancelled: boolean;
}

interface SummaryRequest {
  readonly messages: Message[];
  readonly estimatedTokens: number;
  readonly usedTokens: number | undefined;
  readonly squeezedByWindow: boolean;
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

class CompactionInvalidSummaryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CompactionInvalidSummaryError';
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
  private readonly willCompactListeners = new Set<(task: FullCompactionTask) => void | Promise<void>>();
  private readonly _onDidFinishCompaction = this._register(new Emitter<FullCompactionTask>());
  readonly onDidFinishCompaction: Event<FullCompactionTask> = this._onDidFinishCompaction.event;
  private readonly _onDidChangePendingManual = this._register(new Emitter<PendingManualCompaction | null>());
  readonly onDidChangePendingManual: Event<PendingManualCompaction | null> = this._onDidChangePendingManual.event;

  private readonly strategy: CompactionStrategy;
  private _compacting: ActiveCompaction | null = null;
  private _pendingManual: ScheduledManualCompaction | null = null;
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
    this._register(this.loopService.addLoopHook({
      id: 'full-compaction',
      point: 'step.starting',
      onFailure: 'block',
      hook: (event, signal) => this.beforeStep(signal, event.turnId),
    }));
    this._register(this.loopService.addLoopHook({
      id: 'full-compaction:after-step',
      point: 'step.stopping',
      blocking: false,
      hook: (event, signal) => {
        if (event.draft.type === 'aborted' || event.draft.type === 'failed' || signal.aborted) return;
        return this.afterStep();
      },
    }));
    this._register(this.loopService.addLoopImplementer({
      id: 'full-compaction:recovery',
      point: 'step.stopping',
      onFailure: 'block',
      hook: (event, signal) => this.recoverStep(event, signal),
    }));
    const barrier: LoopSuspensionBarrier = {
      hasPendingWork: () => this.busy,
      hasUserContinuation: () => this._pendingManual !== null,
      ownsPrompt: (promptId) => this._pendingManual?.promptId === promptId || this._compacting?.promptId === promptId,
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
    const pending = this._pendingManual;
    if (pending === null) return null;
    return {
      promptId: pending.promptId,
      ...(pending.instruction === undefined ? {} : { instruction: pending.instruction }),
    };
  }

  get busy(): boolean {
    return this._compacting !== null || this._pendingManual !== null || this.heldCompactionGates > 0;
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
        } catch {
        }
      }
      if (scheduled.cancelled || this._pendingManual !== scheduled) return;
      if (scheduled.instruction === undefined && this.lastAutoCompactionCompletedAt >= scheduled.requestedAt) {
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
      } catch {
      }
    } catch (error) {
      if (this._pendingManual === scheduled) this.clearScheduled(scheduled);
      const payload = toKimiErrorPayload(error);
      void this.dispatcher.dispatch(new AgentErrorEvent({ ...payload, agentId: this.agent.agentId }));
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
    void this.dispatcher.dispatch(new CompactionScheduleChanged({
      agentId: this.agent.agentId,
      ...(pending === null ? {} : { promptId: pending.promptId, instruction: pending.instruction }),
    }));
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
    const projected = projectCompactionBoundaryMessages(messages);
    const estimated = this.requestOverheadTokens() + this.estimateHistoryMessages(projected);
    const usageAnchored = this.usageAnchoredRequestTokens(messages);
    return usageAnchored === undefined ? estimated : Math.max(estimated, usageAnchored);
  }

  private usageAnchoredRequestTokens(messages: readonly Message[]): number | undefined {
    const { index } = findLatestPostCompactionUsageIndex(messages);
    if (index < 0) return undefined;
    const usageTokens = assistantUsageTotal(messages[index]!);
    if (usageTokens === undefined) return undefined;
    return usageTokens + this.estimateHistoryMessages(messages.slice(index + 1));
  }

  private requestOverheadTokens(): number {
    return this.tokenCounting.requestSize({
      systemPrompt: this.loopService.getSystemPrompt(),
      tools: this.toolSelect.defaultTools().filter((tool) => tool.deferred !== true),
      messages: [],
    });
  }

  private postCompactionBudgets(): { target: number | undefined; limit: number } {
    const preview = this.loopService.previewRequestContent();
    const previewOverhead = this.tokenCounting.requestSize({
      systemPrompt: preview.systemPrompt,
      tools: preview.tools.filter((tool) => tool.deferred !== true),
      messages: [],
    });
    const overhead = Math.max(this.requestOverheadTokens(), previewOverhead);
    const target = this.strategy.postCompactionMessageBudget(overhead, 'target');
    const limit = this.strategy.postCompactionMessageBudget(overhead, 'limit');
    return {
      target: Number.isFinite(target) ? target : undefined,
      limit,
    };
  }

  private estimateHistoryMessage(
    message: Message,
    keepThinking = shouldKeepUnsignedThinking(this.loopService),
  ): number {
    return keepThinking
      ? this.tokenCounting.estimateMessage(message, { keepThinking: true })
      : this.tokenCounting.estimateMessage(message);
  }

  private estimateHistoryMessages(
    messages: readonly Message[],
    keepThinking = shouldKeepUnsignedThinking(this.loopService),
  ): number {
    return keepThinking
      ? this.tokenCounting.estimateMessages(messages, { keepThinking: true })
      : this.tokenCounting.estimateMessages(messages);
  }

  planCut(preserveLatestStep = true): CompactionCut {
    const preview = this.loopService.previewRequestContent().messages;
    const pendingReminders = this.loopService.loop.state.inbox.remind;
    return this.computeCut(
      [...preview, ...pendingReminders],
      preserveLatestStep,
      shouldKeepUnsignedThinking(this.loopService),
    );
  }

  private latestStepHasDanglingToolCall(): boolean {
    const dangling = this.loopService.loop.state.danglingToolCallIds;
    if (dangling.size === 0) return false;
    const raw = this.loopService.rawHistory();
    const step = raw[findLatestCommittedAssistantIndex(raw)];
    return step?.role === 'assistant' && step.toolCalls.some((call) => dangling.has(call.id));
  }

  private latestStepHasUnloadedDynamicToolCall(history: readonly Message[]): boolean {
    if (!this.toolSelect.enabled()) return false;
    return (
      this.toolSelect.hasUnloadedDynamicToolCall?.(
        history,
        findLatestCommittedAssistantIndex(history),
      ) ?? false
    );
  }

  private computeCut(
    history: readonly Message[],
    preserveLatestStep: boolean,
    keepThinking: boolean,
  ): CompactionCut {
    const requester = this.loopService.loop.baseRequester;
    const contents = requester === undefined ? undefined : contentsOf(requester);
    const requiresSignedToolThinking =
      contents?.protocol?.name === 'anthropic' &&
      !protocolKeepsUnsignedThinking('anthropic', contents.model?.spec?.name ?? '');
    const allowPreserve =
      preserveLatestStep && !this.latestStepHasUnloadedDynamicToolCall(history);
    return planCompactionCut(history, {
      preserveLatestStep: allowPreserve,
      keepThinking,
      requiresSignedToolThinking,
      postCompactionBudget: this.postCompactionBudgets().target,
      strategy: this.strategy.retentionStrategy,
      estimateMessage: (message) => this.estimateHistoryMessage(message, keepThinking),
      hasDanglingToolCalls: this.latestStepHasDanglingToolCall(),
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
    const quiescence = gate ?? (data.source === 'manual'
      ? this.loopService.tryAcquireHold('quiescence')
      : undefined);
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
      if (quiescence !== undefined) this.heldCompactionGates = Math.max(0, this.heldCompactionGates - 1);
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

  private async afterStep(): Promise<void> {
    this.consecutiveOverflowCompactions = 0;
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
        throw new Error2(ErrorCodes.CONTEXT_OVERFLOW, `Compaction limit exceeded (${String(maxCompactions)})`, {
          details: { maxCompactions },
        });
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
        if (active.quiescence !== undefined) this.heldCompactionGates = Math.max(0, this.heldCompactionGates - 1);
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
    const originalHistory = [...this.loopService.previewRequestContent().messages];
    let tokensBefore = 0;
    let retryCount = 0;
    let thinkingEffort = this.loopService.data().thinkingLevel;

    try {
      const signal = active.abortController.signal;
      signal.throwIfAborted();

      const keepThinking = shouldKeepUnsignedThinking(this.loopService);
      let cut = this.computeCut(originalHistory, true, keepThinking);
      const latestCommittedIndex = findLatestCommittedAssistantIndex(originalHistory);
      const latestAnchor = cut.latestUsageIndex >= 0 ? originalHistory[cut.latestUsageIndex]! : undefined;
      const latestStepHasUsage = latestAnchor !== undefined && cut.latestUsageIndex === latestCommittedIndex;
      tokensBefore = latestStepHasUsage
        ? assistantUsageTotal(latestAnchor)!
        : this.historyRequestTokens(originalHistory);
      const latestAnchorUsage = latestStepHasUsage ? assistantUsageOf(latestAnchor) : undefined;
      const measuredPrefixTokensFor = (activeCut: CompactionCut): number | undefined => {
        if (activeCut.preserveLatestStep) {
          if (!latestStepHasUsage) return undefined;
          return latestAnchorUsage !== undefined && inputTotal(latestAnchorUsage) > 0
            ? inputTotal(latestAnchorUsage)
            : undefined;
        }
        if (activeCut.anchorIndex < 0) return undefined;
        return assistantUsageTotal(originalHistory[activeCut.anchorIndex]!);
      };

      await Promise.all([...this.willCompactListeners].map(async (listener) => listener(active)));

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
      const instructionMessage = createUserMessage(instruction);
      const instructionTokens = this.estimateHistoryMessage(instructionMessage, keepThinking);
      const tokenProfile = buildHistoryTokenProfile(
        originalHistory,
        this.requestOverheadTokens(),
        (message) => this.estimateHistoryMessage(message, keepThinking),
      );
      let historyForModel: readonly Message[] = cut.summaryPrefix;
      let droppedCount = 0;
      let shrinkCount = 0;
      let attemptsUsed = 1;
      let retryingWithLatestStep = false;
      const includeLatestStep = (): void => {
        cut = this.computeCut(originalHistory, false, keepThinking);
        historyForModel = cut.summaryPrefix;
        droppedCount = 0;
        shrinkCount = 0;
      };
      const measureSummaryRequest = (messagesToCompact: readonly Message[]): SummaryRequest => {
        const anchor = cut.anchorIndex >= 0 ? originalHistory[cut.anchorIndex]! : undefined;
        const activeToolStubs =
          !cut.preserveLatestStep && cut.anchorIndex >= 0 && messagesToCompact.at(-1) === anchor
            ? cut.toolStubs
            : [];
        const messages: Message[] = [...messagesToCompact, ...activeToolStubs, instructionMessage];
        const profiledRequestTokens = tokenProfile.estimateRequest(messages);
        const activeToolStubTokens = this.estimateHistoryMessages(activeToolStubs, keepThinking);
        const measuredPrefixTokens = measuredPrefixTokensFor(cut);
        const estimatedTokens =
          messagesToCompact.length === cut.summaryPrefix.length && measuredPrefixTokens !== undefined
            ? Math.max(
                measuredPrefixTokens + activeToolStubTokens + instructionTokens,
                profiledRequestTokens,
              )
            : profiledRequestTokens;
        const anchorUsage = cut.preserveLatestStep ? latestAnchorUsage : assistantUsageOf(anchor);
        const usedTokens = compactionRequestUsedTokens({
          anchorUsage,
          includeAnchorOutput: !cut.preserveLatestStep,
          toolStubTokens: activeToolStubTokens,
          instructionTokens,
          estimatedRequestTokens: estimatedTokens,
          maxTokens: this.getEffectiveMaxContextTokens(),
          droppedCount,
        });
        const squeezedByWindow =
          maxContextTokens > 0 &&
          usedTokens !== undefined &&
          compactionMaxOutputSize !== undefined &&
          maxContextTokens - usedTokens < compactionMaxOutputSize;
        return {
          messages,
          estimatedTokens,
          usedTokens,
          squeezedByWindow,
        };
      };
      let summaryRequest = measureSummaryRequest(historyForModel);

      const truncation: LlmErrorMessage = {
        kind: 'provider',
        message: new CompactionTruncatedError().message,
        retryable: false,
      };
      const rejections = new WeakSet<LlmErrorMessage>();
      const invalidResponses = new WeakMap<
        LlmErrorMessage,
        {
          readonly message: AssistantMessage;
          readonly reason: 'tool_calls' | 'malformed_summary';
        }
      >();
      let correctionCount = 0;
      const validate: LlmResponseValidator = ({ message, finish }) => {
        if (finish?.finishReason === 'truncated') return truncation;
        const parsed = parseCompactionSummary(message, finish);
        if (parsed.ok) return undefined;
        if (parsed.reason === 'empty') {
          const empty: LlmErrorMessage = {
            kind: 'empty_response',
            message: 'The compaction response did not contain a non-empty summary.',
            finishReason: null,
            rawFinishReason: null,
            retryable: true,
          };
          rejections.add(empty);
          return empty;
        }
        const invalid: LlmErrorMessage = {
          kind: 'provider',
          name: 'CompactionInvalidSummaryError',
          message:
            parsed.reason === 'tool_calls'
              ? 'Compaction response attempted to call tools instead of producing a summary.'
              : 'Compaction response did not contain a valid <summary>...</summary> block.',
          retryable: false,
        };
        invalidResponses.set(invalid, { message, reason: parsed.reason });
        return invalid;
      };
      const recovery: LlmRecovery = {
        propose: (ctx) => {
          if (signal.aborted) return undefined;
          const error = ctx.error;
          const isContextOverflow = this.shouldRecoverFromContextOverflow(error, summaryRequest.estimatedTokens);
          const truncatedForLackOfRoom =
            summaryRequest.squeezedByWindow &&
            (error === truncation ||
              (error.kind === 'empty_response' &&
                (error.finishReason === 'truncated' || error.rawFinishReason === 'length')));
          if (isContextOverflow || truncatedForLackOfRoom) {
            if (isContextOverflow) this.observeContextOverflow(summaryRequest.estimatedTokens);
            if (
              shrinkCount >= MAX_COMPACTION_OVERFLOW_SHRINK_ATTEMPTS ||
              attemptsUsed >= maxAttempts ||
              (historyForModel.length <= 1 && !cut.preserveLatestStep)
            ) {
              return undefined;
            }
            let shrunk = shrinkCompactionHistoryAfterOverflow(
              historyForModel,
              shrinkCount + 1,
              tokenProfile.estimateMessage,
            );
            if (
              cut.preserveLatestStep &&
              (shrunk.length === 0 ||
                (isContextOverflow && !this.computeCut(originalHistory, true, keepThinking).preserveLatestStep))
            ) {
              if (shrinkCount === 0 && shrunk.length === 0) {
                includeLatestStep();
                shrunk = shrinkCompactionHistoryAfterOverflow(
                  historyForModel,
                  1,
                  tokenProfile.estimateMessage,
                );
              } else {
                let failedTokens = 0;
                for (const message of historyForModel) {
                  failedTokens += tokenProfile.estimateMessage(message);
                }
                const prevDropped = droppedCount;
                cut = this.computeCut(originalHistory, false, keepThinking);
                const remainingPrefix = dropLeadingToolResults(cut.summaryPrefix.slice(prevDropped));
                const ratio = COMPACTION_OVERFLOW_SHRINK_RATIOS[
                  Math.min(shrinkCount, COMPACTION_OVERFLOW_SHRINK_RATIOS.length - 1)
                ]!;
                const stubTokens = this.estimateHistoryMessages(cut.toolStubs, keepThinking);
                const budget = Math.max(0, Math.floor(failedTokens * ratio) - stubTokens);
                shrunk = remainingPrefix.length <= 1
                  ? []
                  : takeRecentMessagesWithinTokenBudget(
                      remainingPrefix,
                      budget,
                      tokenProfile.estimateMessage,
                    );
              }
            }
            if (shrunk.length === 0) return undefined;
            droppedCount = cut.summaryPrefix.length - shrunk.length;
            historyForModel = shrunk;
            shrinkCount += 1;
            attemptsUsed += 1;
            retryCount = 0;
            correctionCount = 0;
            summaryRequest = measureSummaryRequest(historyForModel);
            const next = summaryRequest;
            const nextDroppedCount = droppedCount;
            return {
              strategy: 'compaction',
              action: 'shrink',
              rewrite: (request) => ({
                ...request,
                content: { ...request.content, messages: next.messages, usedTokens: next.usedTokens },
                attributes: {
                  ...request.attributes,
                  logFields: { ...request.attributes?.logFields, droppedCount: nextDroppedCount },
                },
              }),
            };
          }
          const invalidResponse = invalidResponses.get(error);
          if (invalidResponse !== undefined) {
            if (
              correctionCount >= MAX_COMPACTION_SUMMARY_CORRECTIONS ||
              attemptsUsed >= maxAttempts
            ) {
              return undefined;
            }
            const followUpMessages = buildCompactionCorrectionMessages(
              invalidResponse.message,
              invalidResponse.reason,
            );
            const followUpTokens = this.tokenCounting.estimateMessages(followUpMessages);
            const nextEstimatedTokens = summaryRequest.estimatedTokens + followUpTokens;
            const nextUsedTokens =
              summaryRequest.usedTokens === undefined
                ? undefined
                : summaryRequest.usedTokens + followUpTokens;
            const nextSqueezedByWindow =
              maxContextTokens > 0 &&
              nextUsedTokens !== undefined &&
              compactionMaxOutputSize !== undefined &&
              maxContextTokens - nextUsedTokens < compactionMaxOutputSize;
            summaryRequest = {
              messages: [...summaryRequest.messages, ...followUpMessages],
              estimatedTokens: nextEstimatedTokens,
              usedTokens: nextUsedTokens,
              squeezedByWindow: nextSqueezedByWindow,
            };
            correctionCount += 1;
            attemptsUsed += 1;
            retryCount += 1;
            return {
              strategy: 'compaction',
              action:
                invalidResponse.reason === 'tool_calls'
                  ? 'reject_tool_calls'
                  : 'reject_invalid_summary',
              rewrite: (request) => ({
                ...request,
                content: {
                  ...request.content,
                  messages: [...request.content.messages, ...followUpMessages],
                  usedTokens:
                    request.content.usedTokens === undefined
                      ? nextUsedTokens
                      : request.content.usedTokens + followUpTokens,
                },
              }),
            };
          }
          if (error === truncation) return undefined;
          if (!rejections.has(error) && ctx.request.policy?.retry?.infiniteRetry === true) return undefined;
          if (attemptsUsed >= maxAttempts) return undefined;
          if (!isRetryableGenerateError(errorFromLlmMessage(error))) return undefined;
          attemptsUsed += 1;
          const delayMs = retryBackoffDelay(retryCount);
          retryCount += 1;
          return { strategy: 'compaction', action: 'retry', delayMs };
        },
      };

      while (true) {
        thinkingEffort = this.loopService.resolveModelContext().thinkingLevel;
        const outcome = await this.loopService.requester.with({
          model: { maxOutputTokens: this.loopService.resolveMaxOutputTokens(compactionMaxOutputSize) },
          content: { messages: summaryRequest.messages, usedTokens: summaryRequest.usedTokens },
          attributes: {
            kind: 'compaction',
            turnId: active.originTurnId,
            logFields: { droppedCount },
            promptCacheProbe: 'compaction',
          },
          policy: { retry: { maxAttemptsPerStep: 1 }, recoveries: [recovery], validate },
        }).generate({}, {
          signal,
          onEvent: (event) => {
            if (event.type === 'llm.delta.request_id') active.trace = { requestId: event.requestId };
          },
        });
        active.trace = { requestId: outcome.requestId ?? active.trace?.requestId };
        if (outcome.type === 'failed') {
          if (outcome.error === truncation) throw new CompactionTruncatedError();
          if (invalidResponses.has(outcome.error)) {
            throw new CompactionInvalidSummaryError(outcome.error.message);
          }
          throw errorFromLlmMessage(outcome.error, outcome.diagnostics);
        }
        if (outcome.type === 'aborted') {
          const message = outcome.reason instanceof Error ? outcome.reason.message : 'The operation was aborted.';
          throw new DOMException(message, 'AbortError');
        }
        thinkingEffort = this.loopService.resolveModelContext().thinkingLevel;
        const attempt = collectSummary(outcome, thinkingEffort);

        const applyGate = await this.acquireApplyBoundary(active, data.source, signal);
        try {
          if (!historySafeToCompact(this.loopService.rawHistory(), originalRaw)) {
            throw this.discardForChangedHistory(active);
          }

          const summary = await this.postProcessSummary(attempt.summary);
          const wireLines = await this.captureWireLines();
          signal.throwIfAborted();
          const recoveryFooter = this.renderRecoveryFooter(wireLines);
          const hasPreservedTail = cut.preserveLatestStep;
          const summaryText = buildCompactionSummaryWithTailNote(summary, hasPreservedTail);
          const contextSummary = recoveryFooter === undefined ? summaryText : `${summaryText}\n\n${recoveryFooter}`;
          const summaryOutputTokens =
            attempt.summaryOutputTokens === undefined
              ? undefined
              : attempt.summaryOutputTokens +
                (hasPreservedTail ? this.tokenCounting.estimateText(POST_COMPACT_PRESERVED_TAIL_NOTE) : 0) +
                (recoveryFooter === undefined ? 0 : this.tokenCounting.estimateText(recoveryFooter));
          const dropped = droppedCount === 0 ? undefined : droppedCount;
          this.loopService.flushReminders();
          const currentRaw = this.loopService.rawHistory();
          if (!historySafeToCompact(currentRaw, originalRaw)) {
            throw this.discardForChangedHistory(active);
          }
          const currentHistory = currentRaw;
          const protectedTailStart = compactionProtectedTailStart(currentHistory, originalRaw.length);
          const { target, limit } = this.postCompactionBudgets();
          const enforceWindow = hasPreservedTail || retryingWithLatestStep;
          const committed = currentHistory.filter(
            (entry) =>
              !(entry.role === 'assistant' && entry.attributes?.partial === true && entry.content.length === 0 && entry.toolCalls.length === 0),
          );
          const boundedProtectedStart = Math.min(
            Math.max(protectedTailStart, cut.compactedCount),
            committed.length,
          );
          const exemptTail = committed.slice(boundedProtectedStart);
          const retainedSlice = dropLeadingToolResults(
            committed.slice(cut.compactedCount, boundedProtectedStart),
          );
          const carriedToolTokens = hasPreservedTail
            ? estimateCarriedPrefixToolTokens(
                committed.slice(0, cut.compactedCount),
                committed.slice(cut.compactedCount),
                (message) => this.estimateHistoryMessage(message, keepThinking),
              )
            : 0;
          const retainedDefaultTokens = this.tokenCounting.estimateMessages(retainedSlice);
          const retainedWireSlice =
            hasPreservedTail && retainedSlice[0]?.role === 'assistant'
              ? [stripPrefixBoundSignatures(retainedSlice[0]), ...retainedSlice.slice(1)]
              : retainedSlice;
          const retainedWireTokens = this.estimateHistoryMessages(retainedWireSlice, keepThinking);
          const thinkingDelta = hasPreservedTail ? retainedDefaultTokens - retainedWireTokens : 0;
          const externalWireTokens =
            this.estimateHistoryMessages(exemptTail, keepThinking) + carriedToolTokens;

          let postCompactionBudget = target;
          if (enforceWindow && target !== undefined) {
            const baseDefaultBudget = Math.max(
              0,
              Math.min(target, limit) - externalWireTokens + thinkingDelta,
            );
            postCompactionBudget = baseDefaultBudget;
            if (retainedSlice.length > 0 && Number.isFinite(limit)) {
              const prefix = committed.slice(0, cut.compactedCount);
              const boundedDropped = Math.min(Math.max(droppedCount, 0), prefix.length);
              const unsummarizedUsers = collectCompactableUserMessages(prefix.slice(0, boundedDropped));
              const summarizedUsers = collectCompactableUserMessages(prefix.slice(boundedDropped));
              const firstUser = boundedDropped === 0 ? summarizedUsers[0] : undefined;
              const laterUsers = firstUser === undefined ? summarizedUsers : summarizedUsers.slice(1);
              const summaryDefaultTokens = this.tokenCounting.estimateMessage(
                createCompactionSummaryMessage(contextSummary),
              );
              const neededForVerbatimSuffix =
                summaryDefaultTokens +
                this.tokenCounting.estimateMessages(unsummarizedUsers) +
                (firstUser === undefined ? 0 : this.tokenCounting.estimateMessage(firstUser)) +
                Math.min(
                  COMPACT_USER_MESSAGE_HEAD_TOKENS,
                  this.tokenCounting.estimateMessages(laterUsers),
                ) +
                retainedDefaultTokens;
              const hasRealUserTail = [...retainedSlice, ...exemptTail].some(isRealUserInput);
              const continuationWireTokens = hasRealUserTail
                ? 0
                : this.estimateHistoryMessage(createCompactionContinuationMessage(), keepThinking);
              const maxDefaultBudgetWithinLimit = Math.max(
                0,
                limit - externalWireTokens - continuationWireTokens + thinkingDelta,
              );
              if (baseDefaultBudget < neededForVerbatimSuffix) {
                postCompactionBudget = Math.min(
                  maxDefaultBudgetWithinLimit,
                  Math.max(baseDefaultBudget, neededForVerbatimSuffix),
                );
              }
            }
          }

          const compacted = buildContextCompactionShape(currentHistory, {
            summary,
            contextSummary,
            compactedCount: cut.compactedCount,
            tokensBefore,
            droppedCount: dropped,
            postCompactionBudget,
            protectedTailStart,
            retentionStrategy: this.strategy.retentionStrategy.id,
          }, {
            text: (text) => this.tokenCounting.estimateText(text),
            message: (message) => this.tokenCounting.estimateMessage(message),
            messages: (messages) => this.tokenCounting.estimateMessages(messages),
          }, this.strategy.retentionStrategy);

          if (enforceWindow) {
            const preservedVerbatim =
              !hasPreservedTail ||
              retainedSlice.every((entry) => compacted.messages.includes(entry));
            const wireTokensAfter =
              this.estimateHistoryMessages(
                projectCompactionBoundaryMessages(compacted.messages),
                keepThinking,
              ) + carriedToolTokens;
            if (!preservedVerbatim || wireTokensAfter > limit) {
              const retainedStepSavings = hasPreservedTail
                ? retainedWireTokens + carriedToolTokens
                : 0;
              const fallbackCannotFit = wireTokensAfter - retainedStepSavings > limit;
              if (retryingWithLatestStep || (attemptsUsed >= maxAttempts && fallbackCannotFit)) {
                throw new Error('The summary and required messages exceed the context window.');
              }
              retryingWithLatestStep = true;
              includeLatestStep();
              summaryRequest = measureSummaryRequest(historyForModel);
              attemptsUsed += 1;
              retryCount += 1;
              correctionCount = 0;
              continue;
            }
          }

          let tokensAfter = compacted.tokensAfter;
          if (!this.loopService.replaceHistory(compacted.messages, 'compaction', () => {
            tokensAfter = this.tokenCounting.statusSize(agentContextOfScope(this.agent));
            void this.dispatcher.dispatch(new ContextApplyCompaction({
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
            }));
            void this.dispatcher.dispatch(
              new AgentStatusUpdated({
                agentId: this.agent.agentId,
                contextTokens: tokensAfter,
              }),
            );
          }, {
            keepFrom: compacted.compactedCount,
            fields: {
              compaction: {
                compactedCount: compacted.compactedCount,
                ...(compacted.protectedTailStart === undefined ? {} : { protectedTailStart: compacted.protectedTailStart }),
                ...(dropped === undefined ? {} : { droppedCount: dropped }),
              },
            },
          })) {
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
            retry_count: retryCount,
            round: 1,
            thinking_effort: thinkingEffort,
            request_id: attempt.requestId,
            ...usageTelemetry(attempt.usage),
          };
          this.telemetry.track2('compaction_finished', properties);
          return result;
        } finally {
          applyGate?.dispose();
        }
      }
    } catch (error) {
      if (isAbortError(error)) throw error;
      const properties: CompactionFailedEvent = {
        turn_id: active.originTurnId,
        source: data.source,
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

}

function latestAssistantUsageTotal(messages: readonly Message[]): number | undefined {
  const { index } = findLatestPostCompactionUsageIndex(messages);
  return index >= 0 ? assistantUsageTotal(messages[index]!) : undefined;
}

interface HistoryTokenProfile {
  readonly estimateMessage: (message: Message) => number;
  readonly estimateRequest: (messages: readonly Message[]) => number;
}

function buildHistoryTokenProfile(
  history: readonly Message[],
  baseOverheadTokens: number,
  estimateBase: (message: Message) => number,
): HistoryTokenProfile {
  const { summaryIndex, preservedAssistantIndex } = findPostCompactionBoundary(history);
  const weights = history.map((message, index) =>
    index === preservedAssistantIndex
      ? estimateBase(projectPreservedCompactionMessage(message))
      : estimateBase(message),
  );
  const anchors: { index: number; tokens: number }[] = [];
  for (let i = summaryIndex + 1; i < history.length; i++) {
    if (i === preservedAssistantIndex) continue;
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

type ParsedCompactionSummary =
  | { readonly ok: true; readonly summary: string; readonly rawText: string }
  | { readonly ok: false; readonly reason: 'empty' | 'tool_calls' | 'malformed_summary' };

function parseCompactionSummary(
  message: AssistantMessage,
  finish: FinishInfo | undefined,
): ParsedCompactionSummary {
  if (message.toolCalls.length > 0 || finish?.finishReason === 'tool_calls') {
    return { ok: false, reason: 'tool_calls' };
  }
  const rawText = message.content
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('')
    .trim();
  if (rawText.length === 0) {
    return { ok: false, reason: 'empty' };
  }
  const leadingOpen = /^<summary>\s*/i.exec(rawText);
  if (leadingOpen !== null) {
    const lastClose = findLastClosingSummaryTag(rawText, leadingOpen[0].length);
    if (lastClose < 0) return { ok: false, reason: 'malformed_summary' };
    const summary = rawText.slice(leadingOpen[0].length, lastClose).trim();
    if (summary.length === 0) return { ok: false, reason: 'malformed_summary' };
    return { ok: true, summary, rawText };
  }
  const trailingClose = /<\/summary>$/i.exec(rawText);
  if (trailingClose !== null) {
    const lineOpen = /(?:^|\r?\n)[ \t]*<summary>\s*/i.exec(rawText);
    if (lineOpen !== null && lineOpen.index + lineOpen[0].length <= trailingClose.index) {
      const summary = rawText
        .slice(lineOpen.index + lineOpen[0].length, trailingClose.index)
        .trim();
      if (summary.length === 0) return { ok: false, reason: 'malformed_summary' };
      return { ok: true, summary, rawText };
    }
  }
  const standaloneOpen = /\r?\n<summary>[ \t]*(?:\r?\n|$)/i.exec(rawText);
  if (
    standaloneOpen !== null &&
    !isInsideMarkdownFence(rawText, standaloneOpen.index) &&
    findLastClosingSummaryTag(rawText, standaloneOpen.index + standaloneOpen[0].length) < 0
  ) {
    return { ok: false, reason: 'malformed_summary' };
  }
  return { ok: true, summary: rawText, rawText };
}

function findLastClosingSummaryTag(text: string, fromIndex: number): number {
  const index = text.toLowerCase().lastIndexOf('</summary>');
  return index >= fromIndex ? index : -1;
}

function isInsideMarkdownFence(text: string, position: number): boolean {
  const fences = text.slice(0, position).match(/^ {0,3}(?:```|~~~)/gm);
  return fences !== null && fences.length % 2 === 1;
}

function buildCompactionCorrectionMessages(
  message: AssistantMessage,
  reason: 'tool_calls' | 'malformed_summary',
): Message[] {
  if (reason === 'tool_calls' && message.toolCalls.length > 0) {
    return [
      message,
      ...message.toolCalls.map((call) =>
        createToolMessage(call.id, COMPACTION_TOOL_CALL_REJECTION_TEXT, { isError: true }),
      ),
    ];
  }
  const hasAssistantContent = message.content.some((part) => !isVacuousContentPart(part));
  return hasAssistantContent
    ? [message, createUserMessage(COMPACTION_INVALID_SUMMARY_RETRY_TEXT)]
    : [createUserMessage(COMPACTION_INVALID_SUMMARY_RETRY_TEXT)];
}

function collectSummary(
  outcome: Extract<LlmOutcome, { type: 'done' }>,
  thinkingEffort: ProfileModelContext['thinkingLevel'],
): CompactionAttemptResult {
  const hasThinking =
    thinkingEffort !== 'off' ||
    outcome.message.content.some((part) => part.type === 'think');
  const parsed = parseCompactionSummary(outcome.message, outcome.finish);
  const summary = parsed.ok ? parsed.summary : '';
  const wrapperOverheadChars = parsed.ok ? parsed.rawText.length - parsed.summary.length : 0;
  const summaryOutputTokens =
    !hasThinking &&
    usageSourceOf(outcome.usage) === 'remote' &&
    wrapperOverheadChars <= MAX_SUMMARY_WRAPPER_OVERHEAD_CHARS
      ? outcome.usage.output
      : undefined;

  return {
    summary,
    summaryOutputTokens,
    usage: usageSourceOf(outcome.usage) === 'remote' ? outcome.usage : null,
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
    .every((message) => {
      const origin = message.attributes?.origin as PromptOrigin | undefined;
      return isRealUserInput(message) || origin?.kind === 'injection';
    });
}

export function shrinkCompactionHistoryAfterOverflow<T extends Message>(
  messages: readonly T[],
  attempt: number,
  estimateMessage: (message: T) => number = estimateMessageTokens,
): T[] {
  if (messages.length <= 1) return [];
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
  estimateMessage: (message: T) => number = estimateMessageTokens,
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

