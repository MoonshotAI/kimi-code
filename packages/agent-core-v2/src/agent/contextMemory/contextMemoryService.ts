import { Disposable } from '#/_base/di/lifecycle';
import { ILogService } from '#/_base/log/log';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import type { Event2 } from '#/app/event/event2';
import { LifecycleScope } from '#/app/scopes';
import { ISessionTokenCountingService } from '#/session/tokenCounting/sessionTokenCounting';
import { IEventDispatcher } from '#/state/eventDispatcher';

import { buildContextCompactionShape, type TokenEstimate } from './compactionHandoff';
import {
  ContextApplyCompaction,
  ContextAppendLoopEvent,
  ContextAppendMessage,
  ContextClear,
  ContextSpliced,
  type ContextSplicedPayload,
} from './contextEvents';
import {
  IAgentContextMemoryService,
  type ContextCompactionInput,
  type ContextCompactionResult,
} from './contextMemory';
import { contextMemoryKey } from './contextOps';
import type { LoopRecordedEvent } from './loopEventFold';
import type { ContextMessage } from './types';

export class AgentContextMemoryService extends Disposable implements IAgentContextMemoryService {
  declare readonly _serviceBrand: undefined;

  history(): readonly ContextMessage[] {
    return this.get();
  }

  private revision = 0;

  constructor(
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @ISessionTokenCountingService private readonly tokenCounting: ISessionTokenCountingService,
    @IAgentStateService private readonly agentState: IAgentStateService,
    @ILogService private readonly log: ILogService,
  ) {
    super();
    this.agentState.contributeState(contextMemoryKey);
    this._register(
      this.agentState.onDidChange(contextMemoryKey)(() => {
        if (this.dispatcher.restorePhase === 'restoring') this.revision += 1;
      }),
    );
  }

  private get tokenEstimateFns(): TokenEstimate {
    return {
      text: (text) => this.tokenCounting.estimateText(text),
      message: (message) => this.tokenCounting.estimateMessage(message),
      messages: (messages) => this.tokenCounting.estimateMessages(messages),
    };
  }

  get(): readonly ContextMessage[] {
    return this.agentState.get(contextMemoryKey) as readonly ContextMessage[];
  }

  prefixRevision(): number {
    return this.revision;
  }

  append(...messages: readonly ContextMessage[]): void {
    if (messages.length === 0) return;
    const start = this.get().length;
    for (const message of messages) {
      this.dispatch(new ContextAppendMessage({ agentId: this.scopeContext.agentId, message }));
    }
    this.publishSplice({ start, deleteCount: 0, messages: [...messages] });
  }

  appendLoopEvent(event: LoopRecordedEvent): void {
    this.dispatch(new ContextAppendLoopEvent({ agentId: this.scopeContext.agentId, event }));
  }

  publishTrailingRemoval(previous: readonly ContextMessage[]): boolean {
    const cutIndex = previous.length - 1;
    if (cutIndex < 0) return false;
    const current = this.get();
    if (
      current.length !== cutIndex ||
      current.some((message, index) => message !== previous[index])
    ) {
      return false;
    }
    this.dispatchCutEvents(cutIndex);
    this.publishSplice({ start: cutIndex, deleteCount: 1, messages: [] });
    return true;
  }

  clear(): void {
    const deleteCount = this.get().length;
    if (deleteCount === 0) return;
    this.dispatchApplied(new ContextClear({ agentId: this.scopeContext.agentId }), () => {
      this.tokenCounting.rebase(this.scopeContext.agentContext, {
        length: 0,
        tokens: 0,
        measured: true,
      });
      this.publishSplice({ start: 0, deleteCount, messages: [] });
    });
  }

  applyCompaction(input: ContextCompactionInput): ContextCompactionResult {
    const history = this.get();
    const result = buildContextCompactionShape(history, input, this.tokenEstimateFns);
    this.dispatchApplied(
      new ContextApplyCompaction({
        agentId: this.scopeContext.agentId,
        summary: result.summary,
        contextSummary: result.contextSummary,
        compactedCount: result.compactedCount,
        tokensBefore: result.tokensBefore,
        tokensAfter: result.tokensAfter,
        summaryOutputTokens: input.summaryOutputTokens,
        keptUserMessageCount: result.keptUserMessageCount,
        keptHeadUserMessageCount: result.keptHeadUserMessageCount,
        appendedInjectionCount: result.appendedInjectionCount,
        droppedCount: result.droppedCount,
        wireLines: input.wireLines,
      }),
      () => {
        this.tokenCounting.rebase(this.scopeContext.agentContext, {
          length: result.messages.length,
          tokens: result.tokensAfter,
          measured: false,
        });
        this.publishSplice({
          start: 0,
          deleteCount: history.length,
          messages: [...result.messages],
          tokens: result.tokensAfter,
        });
      },
    );
    const { messages, ...publicResult } = result;
    return { ...publicResult, messages };
  }

  private publishSplice(input: Omit<ContextSplicedPayload, 'agentId'>): void {
    if (input.deleteCount > 0) this.revision += 1;
    this.dispatch(new ContextSpliced({ agentId: this.scopeContext.agentId, ...input }));
  }

  private dispatch(event: Event2<any>): void {
    void this.dispatcher
      .dispatch(event)
      .catch((error: unknown) => this.reportDispatchFailure(event, error));
  }

  private dispatchApplied(event: Event2<any>, followUp: () => void): void {
    const before = this.get();
    const pending = this.dispatcher.dispatch(event);
    if (this.get() !== before) {
      followUp();
      void pending.catch((error: unknown) => this.reportDispatchFailure(event, error));
      return;
    }
    void pending
      .then(followUp)
      .catch((error: unknown) => this.reportDispatchFailure(event, error));
  }

  private reportDispatchFailure(event: Event2<any>, error: unknown): void {
    this.log.warn('contextMemory.dispatchFailed', { event: event.type, error });
  }

  private dispatchCutEvents(cutIndex: number): void {
    this.tokenCounting.recordTruncation(this.scopeContext.agentContext, cutIndex);
  }
}

registerScopedService(
  LifecycleScope.Agent,
  IAgentContextMemoryService,
  AgentContextMemoryService,
  ScopeActivation.OnScopeCreated,
  'contextMemory',
);
