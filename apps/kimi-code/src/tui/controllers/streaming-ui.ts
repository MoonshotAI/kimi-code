import type { Session } from '@moonshot-ai/kimi-code-sdk';
import type { Component } from '@moonshot-ai/pi-tui';

import { t } from '#/i18n';
import {
  SYSTEM_RENDER_CLOCK,
  type RenderClock,
  type RenderTimerHandle,
} from '#/utils/render-clock';

import { currentWorkingTip } from '../components/chrome/working-tips';
import { CompactionComponent } from '../components/dialogs/compaction';
import { AgentGroupComponent } from '../components/messages/agent-group';
import { AssistantMessageComponent } from '../components/messages/assistant-message';
import { ReadGroupComponent } from '../components/messages/read-group';
import { ThinkingComponent } from '../components/messages/thinking';
import { ToolCallComponent } from '../components/messages/tool-call';
import { STREAMING_UI_FLUSH_MS, UNNAMED_TOOL_CALL_NAME } from '../constant/streaming';
import type { TUIState } from '../state';
import type {
  AppState,
  Elapsed,
  LivePaneState,
  QueuedMessage,
  ToolCallBlockData,
  ToolResultBlockData,
  TranscriptEntry,
} from '../types';
import { appendStreamingArgsPreview, parseStreamingArgs } from '../utils/event-payload';
import { notifyTerminalOnce } from '../utils/terminal-notification';
import {
  getTranscriptComponentTurnId,
  markTranscriptComponentTurnId,
} from '../utils/transcript-component-metadata';
import { nextTranscriptId } from '../utils/transcript-id';
import { TurnTimeline } from '../utils/turn-timeline';

export interface StreamingUIHost {
  state: TUIState;
  session: Session | undefined;
  toggleTranscriptFold(component: Component): boolean;
  setAppState(patch: Partial<AppState>): void;
  patchLivePane(patch: Partial<LivePaneState>): void;
  resetLivePane(): void;
  updateActivityPane(): void;
  /** Repaints the activity line only when transcript grouping can move a running Bash into a group. */
  updateActivityPaneForTranscriptGrouping(): void;
  updateQueueDisplay(): void;
  requireSession(): Session;
  deferUserMessages: boolean;
  shiftQueuedMessage(): QueuedMessage | undefined;
  /**
   * Single mounting entry points (implemented by `TranscriptRendererController`
   * through `KimiTUI`): an entry plus its component, a component for an
   * already-accounted entry, and an in-place child replacement.
   */
  appendTranscriptEntry(entry: TranscriptEntry, component?: Component): void;
  mountTranscriptComponent(entry: TranscriptEntry, component: Component): void;
  replaceTranscriptChild(previous: Component, next: Component, entry?: TranscriptEntry): boolean;
  removeTranscriptEntries?(entries: readonly TranscriptEntry[]): void;
  mergeCurrentTurnSteps(): void;
  mergeCompletedTurnAssistants(): void;
}

/**
 * Time and timer sources for the coalescing flush and the queued-message
 * dispatch. Injected by callers that need to drive those delays (tests), and
 * left at the system clock everywhere else.
 */
export interface StreamingUITimingOptions {
  readonly clock?: RenderClock | undefined;
}

export class StreamingUIController {
  private flushTimer: RenderTimerHandle | undefined;
  private lastFlushAt: number | undefined;
  private pendingAssistantFlush = false;
  private pendingThinkingFlush = false;
  private pendingOutputTokens = 0;
  private readonly clock: RenderClock;
  readonly pendingToolCallFlushIds = new Set<string>();
  readonly backgroundNotificationTurnIds = new Set<string>();

  // ---------------------------------------------------------------------------
  // Streaming runtime state (private — accessed via semantic methods below)
  // ---------------------------------------------------------------------------

  private _currentTurnId: string | undefined = undefined;
  private _currentStep = 0;
  private _assistantDraft = '';
  private _thinkingDraft = '';
  private _streamingBlock: { component: AssistantMessageComponent; entry: TranscriptEntry } | null =
    null;
  private _activeThinkingComponent: ThinkingComponent | undefined = undefined;
  private _activeThinkingEntry: TranscriptEntry | undefined = undefined;
  private _activeCompactionBlock: CompactionComponent | undefined = undefined;
  private _activeCompactionEntry: TranscriptEntry | undefined = undefined;
  private _activeToolCalls = new Map<string, ToolCallBlockData>();
  /** Entry backing each in-flight tool card, so the history entry can carry the result. */
  private readonly _toolCallEntries = new Map<string, TranscriptEntry>();
  private _runningWaitForCalls = new Set<string>();
  private _streamingToolCallArguments = new Map<
    string,
    { name?: string; argumentsText: string; startedAtMs: number }
  >();
  private _pendingToolComponents = new Map<string, ToolCallComponent>();
  private _pendingAgentGroup: {
    readonly turnId: string | undefined;
    readonly step: number;
    solo?: ToolCallComponent;
    group?: AgentGroupComponent;
  } | null = null;
  private _pendingReadGroup: {
    readonly turnId: string | undefined;
    readonly step: number;
    solo?: ToolCallComponent;
    group?: ReadGroupComponent;
  } | null = null;
  private _stepOutput: { entries: TranscriptEntry[]; toolCallIds: string[] } = {
    entries: [],
    toolCallIds: [],
  };

  readonly timeline = new TurnTimeline();

  constructor(
    private readonly host: StreamingUIHost,
    options: StreamingUITimingOptions = {},
  ) {
    this.clock = options.clock ?? SYSTEM_RENDER_CLOCK;
  }

  // ---------------------------------------------------------------------------
  // Turn context — read/write accessors
  // ---------------------------------------------------------------------------

  getTurnContext(): { turnId: string | undefined; step: number } {
    return { turnId: this._currentTurnId, step: this._currentStep };
  }

  setTurnId(turnId: string | undefined): void {
    this._currentTurnId = turnId;
  }

  setStep(step: number): void {
    this._currentStep = step;
    this._stepOutput = { entries: [], toolCallIds: [] };
  }

  hasActiveTurn(): boolean {
    return this._currentTurnId !== undefined;
  }

  // ---------------------------------------------------------------------------
  // Text streaming — semantic write accessors
  // ---------------------------------------------------------------------------

  appendThinkingDelta(delta: string): void {
    this._thinkingDraft += delta;
    this.pendingThinkingFlush = true;
  }

  appendAssistantDelta(delta: string): void {
    if (this._streamingBlock === null) {
      this.onStreamingTextStart();
    }
    this._assistantDraft += delta;
    this.pendingAssistantFlush = true;
  }

  addOutputTokens(tokens: number): void {
    if (tokens <= 0) return;
    this.pendingOutputTokens += tokens;
  }

  resetPendingOutputTokens(): void {
    this.pendingOutputTokens = 0;
  }

  hasThinkingDraft(): boolean {
    return this._thinkingDraft.length > 0;
  }

  hasActiveThinkingComponent(): boolean {
    return this._activeThinkingComponent !== undefined;
  }

  hasStreamingBlock(): boolean {
    return this._streamingBlock !== null;
  }

  getStreamingBlockComponent(): AssistantMessageComponent | undefined {
    return this._streamingBlock?.component;
  }

  clearAssistantDraft(): void {
    this._assistantDraft = '';
  }

  // ---------------------------------------------------------------------------
  // Tool call state — semantic accessors
  // ---------------------------------------------------------------------------

  getActiveToolCall(id: string): ToolCallBlockData | undefined {
    return this._activeToolCalls.get(id);
  }

  hasActiveToolCall(id: string): boolean {
    return this._activeToolCalls.has(id);
  }

  /** Marks a main-agent WaitFor call as actually waiting — its first
   *  progress update arrives only once the wait began, never for calls that
   *  were rejected, skipped, or had nothing to wait for. Returns whether the
   *  call was newly marked. */
  markWaitForRunning(toolCallId: string): boolean {
    if (this._activeToolCalls.get(toolCallId)?.name !== 'WaitFor') return false;
    if (this._runningWaitForCalls.has(toolCallId)) return false;
    this._runningWaitForCalls.add(toolCallId);
    return true;
  }

  isWaitForRunning(): boolean {
    return this._runningWaitForCalls.size > 0;
  }

  setActiveToolCall(id: string, toolCall: ToolCallBlockData): void {
    this._activeToolCalls.set(id, toolCall);
  }

  removeActiveToolCall(id: string): void {
    this._activeToolCalls.delete(id);
  }

  getToolComponent(id: string): ToolCallComponent | undefined {
    return this._pendingToolComponents.get(id);
  }

  removeToolComponent(id: string): void {
    this._pendingToolComponents.delete(id);
  }

  hasPendingAgentGroup(): boolean {
    return this._pendingAgentGroup !== null;
  }

  hasPendingReadGroup(): boolean {
    return this._pendingReadGroup !== null;
  }

  removeToolComponentIfInactive(toolCallId: string): void {
    if (!this._activeToolCalls.has(toolCallId)) {
      this._pendingToolComponents.delete(toolCallId);
    }
  }

  /**
   * Push the actual terminal status of a background agent task into the
   * matching `Agent` tool call component so its snapshot phase no longer
   * trusts the spawn-success ToolResult (which would otherwise label every
   * terminated bg agent — including `lost` ones — as `✓ Completed`).
   *
   * Resolution policy: an `args.agentId` is treated as authoritative — we
   * either find a card whose `getSubagentAgentId()` returns the same id
   * (in-memory metadata for live foreground, parsed from the spawn-success
   * `agent_id: ...` line for live backgrounded and replayed cards) or we
   * skip. We deliberately do NOT fall back to description match when
   * `agentId` is provided, because:
   *   - On resume, `applyTerminalBackgroundAgentStatuses` iterates every
   *     persisted terminal task, including ones whose tool calls fell
   *     outside the `REPLAY_TURN_LIMIT` window. A description fallback
   *     would let an old `lost` task stamp its status onto an unrelated
   *     recent Agent card that happens to share `args.description`.
   *   - During a live spawn / terminate race, the same card can briefly
   *     appear in both `_pendingToolComponents` and `transcriptContainer`,
   *     so a description match could double-visit the same component and
   *     mark itself ambiguous. agentId match short-circuits on the first
   *     hit and is immune.
   *
   * Description fallback is kept as a best-effort path only when
   * `agentId` is unknown — that is, on resume of pre-PR sessions whose
   * disk records pre-date `agent_id` persistence.
   *
   * Search scope includes both in-flight components and already-mounted
   * cards (some live in `transcriptContainer` standalone, others are
   * borrowed by an `AgentGroupComponent` and reachable only via
   * `getToolComponents()`).
   *
   * Returns true iff a component was found and updated.
   */
  applyBackgroundTaskTerminalStatus(args: {
    agentId?: string | undefined;
    description: string;
    status: 'completed' | 'failed' | 'timed_out' | 'killed' | 'lost';
    /**
     * Real failure message to surface on the card. Pass the `subagent.failed`
     * event's `error` for live crashes — it is far more useful than the
     * friendly generic the card falls back to. Omit on the resume / terminate
     * path where no real error is available.
     */
    errorText?: string | undefined;
  }): boolean {
    const useAgentIdOnly = args.agentId !== undefined;
    let agentIdMatch: ToolCallComponent | undefined;
    let descMatch: ToolCallComponent | undefined;
    let descAmbiguous = false;
    const visit = (tc: ToolCallComponent): void => {
      if (agentIdMatch !== undefined) return;
      if (useAgentIdOnly) {
        if (tc.getSubagentAgentId() === args.agentId) agentIdMatch = tc;
        return;
      }
      if (tc.getAgentToolDescription() !== args.description) return;
      if (descMatch !== undefined) {
        descAmbiguous = true;
        return;
      }
      descMatch = tc;
    };

    for (const tc of this._pendingToolComponents.values()) {
      visit(tc);
      if (agentIdMatch !== undefined) break;
    }
    if (agentIdMatch === undefined) {
      for (const child of this.host.state.transcriptContainer.children) {
        if (child instanceof ToolCallComponent) {
          visit(child);
        } else if (child instanceof AgentGroupComponent) {
          for (const tc of child.getToolComponents()) {
            visit(tc);
            if (agentIdMatch !== undefined) break;
          }
        }
        if (agentIdMatch !== undefined) break;
      }
    }
    const target = useAgentIdOnly ? agentIdMatch : descAmbiguous ? undefined : descMatch;
    if (target === undefined) return false;
    target.setBackgroundTaskTerminalStatus(args.status, { errorText: args.errorText });
    return true;
  }

  /**
   * Mark a foreground subagent card as detached-to-background (`◐ backgrounded`).
   * Routed from a `task.started` event whose `info.kind === 'agent'`,
   * keyed by `agentId`. Returns true iff a matching component was found.
   *
   * Gated to cards that are currently foreground-running: `task.started`
   * also fires for `Agent(run_in_background=true)` launches and for background
   * resumes, and those must not mutate older completed rows that happen to share
   * the same `agentId` (a resume's new card has no parsed `agent_id` yet, so the
   * search can otherwise hit the previous completed card).
   */
  markSubagentBackgrounded(agentId: string | undefined): boolean {
    if (agentId === undefined) return false;
    const visit = (tc: ToolCallComponent): boolean => {
      if (tc.getSubagentAgentId() !== agentId) return false;
      const phase = tc.getSubagentSnapshot().phase;
      if (phase !== 'running' && phase !== 'queued' && phase !== 'spawning') return false;
      tc.markBackgrounded();
      return true;
    };
    for (const tc of this._pendingToolComponents.values()) {
      if (visit(tc)) return true;
    }
    for (const child of this.host.state.transcriptContainer.children) {
      if (child instanceof ToolCallComponent) {
        if (visit(child)) return true;
      } else if (child instanceof AgentGroupComponent) {
        for (const tc of child.getToolComponents()) {
          if (visit(tc)) return true;
        }
      }
    }
    return false;
  }

  /** Registers a tool call that arrived via tool.call.started.
   *  Clears any pending streaming state for this id, updates or creates the
   *  component, and returns whether the call was new (no previous entry). */
  registerToolCall(toolCall: ToolCallBlockData): boolean {
    const existing = this._activeToolCalls.get(toolCall.id);
    this._activeToolCalls.set(toolCall.id, toolCall);
    this.pendingToolCallFlushIds.delete(toolCall.id);
    this._streamingToolCallArguments.delete(toolCall.id);
    const existingComponent = this._pendingToolComponents.get(toolCall.id);
    if (existingComponent !== undefined) {
      existingComponent.updateToolCall(toolCall);
      this.updateToolCallEntry(toolCall);
    } else if (existing === undefined) {
      this.finalizeLiveTextBuffers('tool');
      if (toolCall.name !== 'Agent' && toolCall.name !== 'AgentSwarm') {
        this.onToolCallStart(toolCall);
      }
    }
    return existing === undefined;
  }

  /** Accumulates a streaming tool-call argument delta. */
  accumulateToolCallDelta(
    id: string,
    eventName: string | undefined,
    argumentsPart: string | null | undefined,
  ): void {
    const existing = this._streamingToolCallArguments.get(id);
    const argumentsText = appendStreamingArgsPreview(existing?.argumentsText, argumentsPart);
    const name = eventName ?? existing?.name ?? this._activeToolCalls.get(id)?.name ?? UNNAMED_TOOL_CALL_NAME;
    const startedAtMs = existing?.startedAtMs ?? this.clock.now();
    this._streamingToolCallArguments.set(id, { name, argumentsText, startedAtMs });
    this.pendingToolCallFlushIds.add(id);
  }

  getStreamingToolCallPreview(
    id: string,
  ):
    | { name: string; args: Record<string, unknown>; argumentsText: string; startedAtMs: number }
    | undefined {
    const streaming = this._streamingToolCallArguments.get(id);
    if (streaming === undefined) return undefined;
    return {
      name: streaming.name ?? this._activeToolCalls.get(id)?.name ?? UNNAMED_TOOL_CALL_NAME,
      args: parseStreamingArgs(streaming.argumentsText),
      argumentsText: streaming.argumentsText,
      startedAtMs: streaming.startedAtMs,
    };
  }

  /** Completes a tool call: delivers the result and removes tracking state.
   *  Returns the matched ToolCallBlockData, or undefined if no call was tracked. */
  completeToolResult(
    toolCallId: string,
    result: ToolResultBlockData,
  ): ToolCallBlockData | undefined {
    const matchedCall = this._activeToolCalls.get(toolCallId);
    if (matchedCall !== undefined) {
      this.onToolCallEnd(toolCallId, result);
    }
    this._activeToolCalls.delete(toolCallId);
    this._runningWaitForCalls.delete(toolCallId);
    this._streamingToolCallArguments.delete(toolCallId);
    return matchedCall;
  }

  /** Marks in-flight tool calls as truncated when a step hits max_tokens.
   *  Returns the count of tool calls that were truncated. */
  markStepTruncated(turnId: string, step: number): number {
    let count = 0;
    for (const toolCall of this._activeToolCalls.values()) {
      if (toolCall.result !== undefined) continue;
      if (toolCall.streamingArguments === undefined) continue;
      if (toolCall.turnId !== turnId) continue;
      if (toolCall.step !== step) continue;
      toolCall.truncated = true;
      const component = this._pendingToolComponents.get(toolCall.id);
      if (component !== undefined) {
        component.updateToolCall(toolCall);
      }
      count += 1;
    }
    this._streamingToolCallArguments.clear();
    return count;
  }

  /** Tears down replay-specific state after session history has been rendered. */
  cleanupAfterReplay(completedToolCallIds: Set<string>): void {
    this._activeToolCalls.clear();
    for (const toolCallId of completedToolCallIds) {
      this._pendingToolComponents.delete(toolCallId);
    }
    this._pendingAgentGroup = null;
    this._pendingReadGroup = null;
    this._currentTurnId = undefined;
    this._currentStep = 0;
    this._streamingToolCallArguments.clear();
    this.pendingToolCallFlushIds.clear();
    this._toolCallEntries.clear();
    this._activeThinkingEntry = undefined;
    this._activeCompactionEntry = undefined;
    this.host.state.ui.requestRender();
  }

  // ---------------------------------------------------------------------------
  // Dispose helpers (moved from KimiTUI)
  // ---------------------------------------------------------------------------

  disposeActiveThinkingComponent(): void {
    if (this._activeThinkingComponent !== undefined) {
      this._activeThinkingComponent.dispose();
      this._activeThinkingComponent = undefined;
    }
    this._activeThinkingEntry = undefined;
  }

  /**
   * Stops the timers of in-flight tool cards without disposing them: they are
   * mounted in the transcript and must survive a step/turn boundary so a late
   * result can still land. Disposing them here left disposed components in the
   * tree that could never be updated again.
   */
  private freezePendingToolComponents(): void {
    for (const component of this._pendingToolComponents.values()) {
      component.stopTimers();
    }
    this._pendingToolComponents.clear();
  }

  disposeActiveCompactionBlock(): void {
    if (this._activeCompactionBlock !== undefined) {
      this._activeCompactionBlock.dispose();
      this._activeCompactionBlock = undefined;
    }
  }

  // ---------------------------------------------------------------------------
  // Flush control
  // ---------------------------------------------------------------------------

  hasPending(): boolean {
    return (
      this.pendingAssistantFlush ||
      this.pendingThinkingFlush ||
      this.pendingToolCallFlushIds.size > 0 ||
      this.pendingOutputTokens > 0
    );
  }

  clearFlushTimer(): void {
    if (this.flushTimer === undefined) return;
    this.clock.clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
  }

  private clearFlushTimerIfIdle(): void {
    if (this.hasPending()) return;
    this.clearFlushTimer();
  }

  discardPending(): void {
    this.clearFlushTimer();
    this.pendingAssistantFlush = false;
    this.pendingThinkingFlush = false;
    this.pendingOutputTokens = 0;
    this.pendingToolCallFlushIds.clear();
  }

  scheduleFlush(): void {
    if (!this.hasPending()) return;
    if (this.flushTimer !== undefined) return;
    const delay =
      this.lastFlushAt === undefined
        ? 0
        : Math.max(0, STREAMING_UI_FLUSH_MS - (this.clock.now() - this.lastFlushAt));
    this.flushTimer = this.clock.setTimeout(() => {
      this.flushTimer = undefined;
      this.flush();
    }, delay);
  }

  flushNow(): void {
    this.clearFlushTimer();
    this.flush();
  }

  private flush(): void {
    if (!this.hasPending()) return;
    this.lastFlushAt = this.clock.now();
    const shouldFlushThinking = this.pendingThinkingFlush;
    const shouldFlushAssistant = this.pendingAssistantFlush;
    const outputTokenDelta = this.pendingOutputTokens;
    const toolCallIds = [...this.pendingToolCallFlushIds];
    this.pendingThinkingFlush = false;
    this.pendingAssistantFlush = false;
    this.pendingOutputTokens = 0;
    this.pendingToolCallFlushIds.clear();

    if (shouldFlushThinking && this._thinkingDraft.length > 0) {
      this.onThinkingUpdate(this._thinkingDraft);
    }
    if (shouldFlushAssistant) {
      this.onStreamingTextUpdate(this._assistantDraft);
    }
    for (const id of toolCallIds) {
      this.flushToolCallPreview(id);
    }
    if (outputTokenDelta > 0) {
      this.host.setAppState({
        outputTokens: this.host.state.appState.outputTokens + outputTokenDelta,
      });
    }
  }

  markAssistantDirty(): void {
    this.pendingAssistantFlush = true;
  }

  markThinkingDirty(): void {
    this.pendingThinkingFlush = true;
  }

  // ---------------------------------------------------------------------------
  // Text streaming
  // ---------------------------------------------------------------------------

  flushThinkingToTranscript(nextMode: LivePaneState['mode'] = 'idle'): void {
    this.flushNow();
    this._thinkingDraft = '';
    this.onThinkingEnd();
    this.host.patchLivePane({ mode: nextMode });
  }

  finalizeAssistantStream(): void {
    this.flushNow();
    if (this._streamingBlock !== null) {
      this.onStreamingTextEnd();
    }
    this._assistantDraft = '';
    this.host.updateActivityPane();
    this.host.state.ui.requestRender();
  }

  resetLiveText(): void {
    this.pendingAssistantFlush = false;
    this.pendingThinkingFlush = false;
    this.pendingOutputTokens = 0;
    this.clearFlushTimerIfIdle();
    this._assistantDraft = '';
    this._streamingBlock = null;
    this._thinkingDraft = '';
    this.disposeActiveThinkingComponent();
  }

  resetToolUi(): void {
    this.pendingToolCallFlushIds.clear();
    this.clearFlushTimerIfIdle();
    this._streamingToolCallArguments.clear();
    this.freezePendingToolComponents();
    this._pendingAgentGroup = null;
    this._pendingReadGroup = null;
    this.resetToolCallState();
  }

  resetToolCallState(): void {
    this._activeToolCalls.clear();
    this._runningWaitForCalls.clear();
    this._toolCallEntries.clear();
  }

  discardStepOutput(): void {
    this.resetLiveText();
    this.resetToolUi();
    if (this._stepOutput.toolCallIds.length > 0) {
      this.timeline.forget(this._stepOutput.toolCallIds);
    }
    if (this._stepOutput.entries.length > 0) {
      this.host.removeTranscriptEntries?.(this._stepOutput.entries);
    }
    this._stepOutput = { entries: [], toolCallIds: [] };
  }

  finalizeLiveTextBuffers(nextMode: LivePaneState['mode'] = 'idle'): void {
    this.flushThinkingToTranscript(nextMode);
    this.finalizeAssistantStream();
  }

  finalizeTurn(
    sendQueued: (item: QueuedMessage) => void,
    continuation: 'turn' | 'background' | 'none' = 'none',
  ): void {
    this.timeline.turnEnded();
    const { state } = this.host;
    if (state.appState.streamingPhase === 'idle') {
      this._currentTurnId = undefined;
      return;
    }
    this.host.deferUserMessages = false;
    const completedTurnKey =
      this._currentTurnId ?? `local:${String(state.appState.streamingStartTime)}`;
    this.finalizeLiveTextBuffers('idle');
    // The finished turn keeps only its conclusion-bearing tail; intermediate
    // chatter folds into the step summary.
    this.host.mergeCompletedTurnAssistants();
    this.resetToolCallState();
    this._currentTurnId = undefined;
    if (continuation === 'turn') return;

    const next = this.host.shiftQueuedMessage();
    if (next !== undefined) {
      // The message is out of the queue but not yet sent. Mark the dispatch
      // pending *before* setAppState — that call synchronously retries
      // queued-goal promotion, which would otherwise see an empty queue and an
      // idle phase and start a goal ahead of this message.
      state.queuedMessageDispatchPending = true;
      this.host.setAppState({ streamingPhase: 'idle' });
      this.host.resetLivePane();
      this.clock.setTimeout(() => {
        state.queuedMessageDispatchPending = false;
        sendQueued(next);
      }, 0);
      return;
    }

    this.host.setAppState({ streamingPhase: 'idle' });
    this.host.resetLivePane();
    notifyTerminalOnce(state, `turn-complete:${completedTurnKey}`, {
      title:
        continuation === 'background'
          ? t('tui.messages.streamingBackgroundTasks')
          : t('tui.messages.streamingTaskComplete'),
      body: state.appState.sessionTitle ?? undefined,
    });
  }

  // ---------------------------------------------------------------------------
  // Live Render Hooks
  // ---------------------------------------------------------------------------

  onStreamingTextStart(): void {
    this._pendingAgentGroup = null;
    this._pendingReadGroup = null;
    const entry = {
      id: nextTranscriptId(),
      kind: 'assistant' as const,
      turnId: this._currentTurnId,
      renderMode: 'markdown' as const,
      content: '',
      modelText: true,
    };
    const component = new AssistantMessageComponent();
    this._streamingBlock = { component, entry };
    this._stepOutput.entries.push(entry);
    this.host.appendTranscriptEntry(entry, component);
  }

  onStreamingTextUpdate(fullText: string): void {
    const block = this._streamingBlock;
    if (block !== null) {
      block.entry.content = fullText;
      block.component.updateContent(fullText, { transient: true });
      this.host.state.ui.requestRender();
    }
  }

  onStreamingTextEnd(): void {
    const block = this._streamingBlock;
    if (block !== null) {
      block.component.updateContent(block.entry.content, { transient: false });
    }
    this._streamingBlock = null;
  }

  onThinkingUpdate(fullText: string): void {
    // Skip thinking that carries nothing visible — empty (e.g. encrypted
    // reasoning) or whitespace-only (a model occasionally streams a single
    // space as thinking). Session replay funnels through here as well, so a
    // stored whitespace-only think part never becomes a bare bullet line.
    if (fullText.trim().length === 0 && this._activeThinkingComponent === undefined) return;
    const { state } = this.host;
    if (this._activeThinkingComponent === undefined) {
      this._pendingAgentGroup = null;
      this._pendingReadGroup = null;
      const component = new ThinkingComponent(fullText, true, 'live', state.ui);
      component.setToggleHandler(() => {
        this.host.toggleTranscriptFold(component);
      });
      if (state.transcriptContainer.toolOutputExpanded) component.setExpanded(true);
      this._activeThinkingComponent = component;
      const entry: TranscriptEntry = {
        id: nextTranscriptId(),
        kind: 'thinking',
        turnId: this._currentTurnId,
        renderMode: 'plain',
        content: fullText,
      };
      this._activeThinkingEntry = entry;
      this._stepOutput.entries.push(entry);
      this.host.appendTranscriptEntry(entry, component);
      return;
    }
    this._activeThinkingComponent.setText(fullText);
    if (this._activeThinkingEntry !== undefined) this._activeThinkingEntry.content = fullText;
    state.ui.requestRender();
  }

  onThinkingEnd(): void {
    if (this._activeThinkingComponent === undefined) return;
    const component = this._activeThinkingComponent;
    component.finalize(elapsedSince(component.startedAtMs, this.host.state.appState.isReplaying));
    this._activeThinkingComponent = undefined;
    this._activeThinkingEntry = undefined;
    this.host.state.ui.requestRender();
    this.host.mergeCurrentTurnSteps();
  }

  onToolCallStart(toolCall: ToolCallBlockData): void {
    if (toolCall.name === 'AskUserQuestion') return;

    const { state } = this.host;
    const tc = new ToolCallComponent(toolCall, undefined, state.ui, state.appState.workDir);
    if (state.transcriptContainer.toolOutputExpanded) tc.setExpanded(true);
    this._pendingToolComponents.set(toolCall.id, tc);

    const entry = this.createToolCallEntry(toolCall);
    this._toolCallEntries.set(toolCall.id, entry);
    this._stepOutput.toolCallIds.push(toolCall.id);
    this._stepOutput.entries.push(entry);

    if (toolCall.name !== 'Agent') this._pendingAgentGroup = null;
    if (toolCall.name !== 'Read') this._pendingReadGroup = null;

    let handled = this.tryAttachAgentToolCall(toolCall, tc, entry);
    if (!handled) handled = this.tryAttachReadToolCall(toolCall, tc, entry);
    if (!handled) {
      this.host.appendTranscriptEntry(entry, tc);
    }
    this.host.updateActivityPaneForTranscriptGrouping();

    if (toolCall.name === 'ExitPlanMode' && typeof toolCall.args['plan'] !== 'string') {
      const session = this.host.requireSession();
      const toolCallId = toolCall.id;
      void (async () => {
        try {
          const plan = await session.getPlan();
          tc.setPlanInfo(plan === null ? {} : { plan: plan.content, path: plan.path ?? undefined });
        } catch {
          if (this._pendingToolComponents.get(toolCallId) !== tc) return;
          tc.setPlanInfo({});
        }
      })();
    }
  }

  /**
   * One TranscriptEntry per live tool call, so the history ledger stays in
   * sync with the mounted cards (the result is written back on completion).
   */
  private createToolCallEntry(toolCall: ToolCallBlockData): TranscriptEntry {
    return {
      id: nextTranscriptId(),
      kind: 'tool_call',
      turnId: toolCall.turnId ?? this._currentTurnId,
      renderMode: 'plain',
      content: toolCall.name,
      toolCallData: toolCall,
    };
  }

  /** Keeps the history entry pointing at the freshest call data. */
  private updateToolCallEntry(toolCall: ToolCallBlockData): void {
    const entry = this._toolCallEntries.get(toolCall.id);
    if (entry === undefined) return;
    entry.toolCallData = toolCall;
    entry.turnId = toolCall.turnId ?? entry.turnId;
    entry.content = toolCall.name;
  }

  onToolCallEnd(toolCallId: string, result: ToolResultBlockData): void {
    const { state } = this.host;
    const matchedCall = this._activeToolCalls.get(toolCallId);
    const tc = this._pendingToolComponents.get(toolCallId);
    if (tc) {
      tc.setResult(result, elapsedSince(tc.startedAtMs, state.appState.isReplaying));
      this._pendingToolComponents.delete(toolCallId);
      const entry = this._toolCallEntries.get(toolCallId);
      if (entry !== undefined) {
        if (matchedCall !== undefined) {
          matchedCall.result = result;
          entry.toolCallData = matchedCall;
        }
      }
      this._toolCallEntries.delete(toolCallId);
      this.host.updateActivityPaneForTranscriptGrouping();
      state.ui.requestRender();
      this.host.mergeCurrentTurnSteps();
      return;
    }

    if (matchedCall?.name === 'AskUserQuestion') {
      const completed = new ToolCallComponent(
        matchedCall,
        result,
        state.ui,
        state.appState.workDir,
      );
      if (state.transcriptContainer.toolOutputExpanded) completed.setExpanded(true);
      matchedCall.result = result;
      this.host.appendTranscriptEntry(this.createToolCallEntry(matchedCall), completed);
    }
    this.host.mergeCurrentTurnSteps();
  }

  beginCompaction(instruction?: string): void {
    const { state } = this.host;
    if (this._activeCompactionBlock !== undefined) {
      this._activeCompactionBlock.markDone();
      this._activeCompactionBlock = undefined;
      this._activeCompactionEntry = undefined;
    }
    const block = new CompactionComponent(state.ui, instruction, currentWorkingTip()?.text);
    const entry: TranscriptEntry = {
      id: nextTranscriptId(),
      kind: 'status',
      turnId: this._currentTurnId,
      renderMode: 'plain',
      content: instruction ?? '',
      compactionData: { instruction },
    };
    this._activeCompactionBlock = block;
    this._activeCompactionEntry = entry;
    markTranscriptComponentTurnId(block, this._currentTurnId);
    if (state.transcriptContainer.toolOutputExpanded) {
      block.setExpanded(true);
    }
    this.host.appendTranscriptEntry(entry, block);
  }

  endCompaction(tokensBefore?: number, tokensAfter?: number, summary?: string): void {
    const block = this._activeCompactionBlock;
    if (block === undefined) return;
    block.markDone(tokensBefore, tokensAfter, summary);
    if (this._activeCompactionEntry !== undefined) {
      this._activeCompactionEntry.compactionData = {
        instruction: this._activeCompactionEntry.compactionData?.instruction,
        tokensBefore,
        tokensAfter,
        summary,
      };
    }
    this._activeCompactionBlock = undefined;
    this._activeCompactionEntry = undefined;
    this.host.state.ui.requestRender();
  }

  cancelCompaction(): void {
    const block = this._activeCompactionBlock;
    if (block === undefined) return;
    block.markCanceled();
    if (this._activeCompactionEntry !== undefined) {
      this._activeCompactionEntry.compactionData = {
        instruction: this._activeCompactionEntry.compactionData?.instruction,
        result: 'cancelled',
      };
    }
    this._activeCompactionBlock = undefined;
    this._activeCompactionEntry = undefined;
    this.host.state.ui.requestRender();
  }

  // ---------------------------------------------------------------------------
  // Tool call grouping
  // ---------------------------------------------------------------------------

  private flushToolCallPreview(id: string): void {
    const streaming = this._streamingToolCallArguments.get(id);
    if (streaming === undefined) return;
    const toolCall: ToolCallBlockData = {
      id,
      name: streaming.name ?? this._activeToolCalls.get(id)?.name ?? UNNAMED_TOOL_CALL_NAME,
      args: parseStreamingArgs(streaming.argumentsText),
      streamingArguments: streaming.argumentsText,
      streamingStartedAtMs: streaming.startedAtMs,
      step: this._currentStep,
      turnId: this._currentTurnId,
    };
    this._activeToolCalls.set(id, toolCall);

    if (this._thinkingDraft.length > 0 || this._streamingBlock !== null) {
      this.finalizeLiveTextBuffers('tool');
    }

    const existingComponent = this._pendingToolComponents.get(id);
    if (existingComponent !== undefined) {
      existingComponent.updateToolCall(toolCall);
      this.updateToolCallEntry(toolCall);
      this.host.updateActivityPaneForTranscriptGrouping();
    } else if (toolCall.name !== 'Agent' && toolCall.name !== 'AgentSwarm') {
      this.onToolCallStart(toolCall);
    }
  }

  private tryAttachAgentToolCall(
    toolCall: ToolCallBlockData,
    tc: ToolCallComponent,
    entry: TranscriptEntry,
  ): boolean {
    if (toolCall.name !== 'Agent') {
      this._pendingAgentGroup = null;
      return false;
    }

    const step = toolCall.step ?? this._currentStep;
    const turnId = toolCall.turnId ?? this._currentTurnId;
    const pending = this._pendingAgentGroup;

    if (pending !== null && (pending.step !== step || pending.turnId !== turnId)) {
      this._pendingAgentGroup = null;
    }

    const cur = this._pendingAgentGroup;
    if (cur === null) {
      this._pendingAgentGroup = { step, turnId, solo: tc };
      this.host.mountTranscriptComponent(entry, tc);
      return true;
    }

    if (cur.group !== undefined) {
      cur.group.attach(toolCall.id, tc);
      return true;
    }

    const solo = cur.solo;
    if (solo === undefined) {
      this._pendingAgentGroup = { step, turnId, solo: tc };
      this.host.mountTranscriptComponent(entry, tc);
      return true;
    }
    const group = this.upgradeSoloAgentToGroup(solo);
    group.attach(toolCall.id, tc);
    this._pendingAgentGroup = { step, turnId, group };
    this.host.state.ui.requestRender();
    return true;
  }

  private upgradeSoloAgentToGroup(solo: ToolCallComponent): AgentGroupComponent {
    const { state } = this.host;
    const group = new AgentGroupComponent(state.ui);
    markTranscriptComponentTurnId(group, getTranscriptComponentTurnId(solo) ?? this._currentTurnId);
    const previousEntry = this._toolCallEntries.get(solo.toolCallView.id);
    if (!this.host.replaceTranscriptChild(solo, group, previousEntry)) {
      state.transcriptContainer.addChild(group);
    }
    group.attach(solo.toolCallView.id, solo);
    return group;
  }

  private tryAttachReadToolCall(
    toolCall: ToolCallBlockData,
    tc: ToolCallComponent,
    entry: TranscriptEntry,
  ): boolean {
    if (toolCall.name !== 'Read') {
      this._pendingReadGroup = null;
      return false;
    }

    const step = toolCall.step ?? this._currentStep;
    const turnId = toolCall.turnId ?? this._currentTurnId;
    const pending = this._pendingReadGroup;

    if (pending !== null && (pending.step !== step || pending.turnId !== turnId)) {
      this._pendingReadGroup = null;
    }

    const cur = this._pendingReadGroup;
    if (cur === null) {
      this._pendingReadGroup = { step, turnId, solo: tc };
      this.host.mountTranscriptComponent(entry, tc);
      return true;
    }

    if (cur.group !== undefined) {
      cur.group.attach(toolCall.id, tc);
      return true;
    }

    const solo = cur.solo;
    if (solo === undefined) {
      this._pendingReadGroup = { step, turnId, solo: tc };
      this.host.mountTranscriptComponent(entry, tc);
      return true;
    }
    const group = this.upgradeSoloReadToGroup(solo);
    group.attach(toolCall.id, tc);
    this._pendingReadGroup = { step, turnId, group };
    this.host.state.ui.requestRender();
    return true;
  }

  private upgradeSoloReadToGroup(solo: ToolCallComponent): ReadGroupComponent {
    const { state } = this.host;
    const group = new ReadGroupComponent(state.ui);
    markTranscriptComponentTurnId(group, getTranscriptComponentTurnId(solo) ?? this._currentTurnId);
    if (state.transcriptContainer.toolOutputExpanded) group.setExpanded(true);
    const previousEntry = this._toolCallEntries.get(solo.toolCallView.id);
    if (!this.host.replaceTranscriptChild(solo, group, previousEntry)) {
      state.transcriptContainer.addChild(group);
    }
    group.attach(solo.toolCallView.id, solo);
    return group;
  }
}

/** Replayed cards never measured their own runtime, so their elapsed stays unknown. */
function elapsedSince(startedAtMs: number, isReplaying: boolean): Elapsed {
  return isReplaying ? { known: false } : { known: true, ms: Date.now() - startedAtMs };
}
