import {
  DRAFT_REVIEW_AGENT_HELPER,
  isSubagentCancellationMessage,
  PROMPT_OPTIMIZER_AGENT_HELPER,
} from '@moonshot-ai/kimi-code-sdk';
import type { BackgroundTaskInfo, Event } from '@moonshot-ai/kimi-code-sdk';
import type { Component } from '@moonshot-ai/pi-tui';

import { t } from '#/i18n';
import type { RenderClock } from '#/utils/render-clock';

import { modelDisplayName } from '../components/dialogs/model-selector';
import {
  AgentSwarmProgressComponent,
  agentSwarmDescriptionFromArgs,
  agentSwarmGridHeightForTerminalRows,
} from '../components/messages/agent-swarm-progress';
import { MAIN_AGENT_ID } from '../constant/kimi-tui';
import type {
  BackgroundAgentMetadata,
  BackgroundAgentStatusPhase,
  ToolCallBlockData,
  ToolResultBlockData,
  TranscriptEntry,
} from '../types';
import { formatBackgroundAgentTranscript } from '../utils/background-agent-status';
import { argsRecord, serializeToolResultOutput } from '../utils/event-payload';
import { formatHookResultPlain } from '../utils/hook-result-format';
import { markTranscriptComponentTurnId } from '../utils/transcript-component-metadata';
import { nextTranscriptId } from '../utils/transcript-id';
import type { SessionEventHost } from './session-event-handler';
import { SubagentActivityStore } from './subagent-activity-store';

export interface SubagentInfo {
  readonly parentToolCallId: string;
  readonly name: string;
  readonly runInBackground: boolean;
  readonly swarmIndex?: number;
}

export type SubagentLifecycleEvent = Event & { type: `subagent.${string}` };
type SubagentLifecycleEventOf<Type extends SubagentLifecycleEvent['type']> =
  SubagentLifecycleEvent & { type: Type };

export interface SubAgentEventHandlerDependencies {
  readonly backgroundTasks: ReadonlyMap<string, BackgroundTaskInfo>;
  readonly backgroundTaskTranscriptedTerminal: Set<string>;
  readonly backgroundTaskTerminalEntries: Map<string, TranscriptEntry>;
  readonly syncBackgroundAgentBadge: () => void;
  /** Time source for tool-call timestamps; defaults to `Date.now`. */
  readonly now?: () => number;
  /** Time/frame-timer source for swarm panels; defaults to the system clock. */
  readonly clock?: RenderClock;
}

function renderedRowsAfterChild(
  children: readonly Component[],
  child: Component,
  width: number,
): number {
  const childIndex = children.indexOf(child);
  if (childIndex < 0) return 0;
  return children
    .slice(childIndex + 1)
    .reduce((sum, component) => sum + component.render(width).length, 0);
}

export class SubAgentEventHandler {
  readonly subagentInfo: Map<string, SubagentInfo> = new Map();
  private readonly agentSwarmProgress: Map<string, AgentSwarmProgressComponent> = new Map();
  /** History entry backing each swarm panel, so removal stays entry-driven. */
  private readonly agentSwarmProgressEntries = new Map<string, TranscriptEntry>();
  /**
   * Agents whose turn origin declared a background helper (the prompt
   * optimizer). Learned from each child's own `turn.started`, which is the one
   * event that carries the origin; cleared when the agent is disposed, since the
   * optimizer's fork lives exactly as long as one rewrite.
   */
  private readonly backgroundHelperAgents = new Map<string, string>();
  backgroundAgentMetadata: Map<string, BackgroundAgentMetadata> = new Map();
  /** Bounded per-agent activity fold feeding the background-agent detail view. */
  readonly activityStore: SubagentActivityStore;

  constructor(
    private readonly host: SessionEventHost,
    private readonly deps: SubAgentEventHandlerDependencies,
  ) {
    this.activityStore = new SubagentActivityStore(deps.now);
  }

  resetRuntimeState(): void {
    this.subagentInfo.clear();
    this.backgroundAgentMetadata.clear();
    this.activityStore.clear();
    this.backgroundHelperAgents.clear();
    this.clearAgentSwarmProgress();
  }

  /**
   * Record that `agentId` is a background helper, from the one event that says
   * so: its `turn.started` carries the origin the engine stamped. Only the
   * helper rewrite claims membership; any other turn by the same id clears it,
   * so a reused id cannot keep a stale label.
   */
  private noteBackgroundHelper(agentId: string, event: Event): void {
    if (event.type !== 'turn.started') return;
    if (event.origin?.kind === 'system_trigger' && event.origin.backgroundHelper !== undefined) {
      this.backgroundHelperAgents.set(agentId, event.origin.backgroundHelper);
      return;
    }
    this.backgroundHelperAgents.delete(agentId);
  }

  private helperOf(agentId: string): string | undefined {
    return this.backgroundHelperAgents.get(agentId);
  }

  private clearDraftReviewActivity(agentId: string): void {
    if (this.helperOf(agentId) !== DRAFT_REVIEW_AGENT_HELPER) return;
    this.host.draftReviewActivity.clear();
    this.backgroundHelperAgents.delete(agentId);
  }

  routeChildAgentEvent(event: Event): boolean {
    if (isSubagentLifecycleEvent(event)) return false;

    const childAgentId = event.agentId;
    if (childAgentId === MAIN_AGENT_ID) return false;

    this.noteBackgroundHelper(childAgentId, event);

    // Tee every child-agent event into the activity store before the routing
    // below swallows events: the BTW panel's routeEvent returns true for
    // every event it handles while the panel is mounted, and the paths
    // further down drop events whose parent card is gone (Ctrl+B) or never
    // existed (run_in_background) — that data still feeds the background
    // detail view.
    this.activityStore.applyEvent(event);

    const helper = this.helperOf(childAgentId);
    if (helper === PROMPT_OPTIMIZER_AGENT_HELPER) {
      this.host.promptOptimizerActivity.applyEvent(event);
      return true;
    }
    if (helper === DRAFT_REVIEW_AGENT_HELPER) {
      this.host.draftReviewActivity.begin();
      this.host.draftReviewActivity.applyEvent(event);
    }

    if (this.host.btwPanelController.routeEvent(event)) return true;

    const info = this.subagentInfo.get(childAgentId);
    if (info === undefined || info.parentToolCallId.length === 0) return true;

    const { parentToolCallId } = info;
    const swarmProgress = this.agentSwarmProgress.get(parentToolCallId);
    if (swarmProgress !== undefined) {
      // No per-event requestRender: the swarm component's own frame timer
      // (kept alive while members run) batches these deltas into ~12.5fps
      // re-renders instead of rendering the whole tree per delta.
      this.applySubagentEventToSwarmProgress(swarmProgress, event, childAgentId);
      return true;
    }

    const toolCall = this.host.streamingUI.getToolComponent(parentToolCallId);
    if (toolCall === undefined) return true;
    toolCall.setSubagentMeta(childAgentId, info.name);

    if (event.type === 'hook.result') {
      toolCall.appendSubagentText(formatHookResultPlain(event), 'text');
    } else if (event.type === 'assistant.delta') {
      toolCall.appendSubagentText(event.delta, 'text');
    } else if (event.type === 'thinking.delta') {
      toolCall.appendSubagentText(event.delta, 'thinking');
    } else if (event.type === 'tool.call.started') {
      toolCall.appendSubToolCall({
        id: `${childAgentId}:${event.toolCallId}`,
        name: event.name,
        args: argsRecord(event.args),
      });
    } else if (event.type === 'tool.call.delta') {
      toolCall.appendSubToolCallDelta({
        id: `${childAgentId}:${event.toolCallId}`,
        name: event.name,
        argumentsPart: event.argumentsPart ?? null,
      });
    } else if (
      event.type === 'tool.progress' &&
      (event.update.kind === 'stdout' ||
        event.update.kind === 'stderr' ||
        event.update.kind === 'status') &&
      event.update.text !== undefined
    ) {
      toolCall.appendSubToolLiveOutput(`${childAgentId}:${event.toolCallId}`, event.update.text, {
        replace: event.update.replace === true,
      });
    } else if (event.type === 'tool.result') {
      toolCall.finishSubToolCall({
        tool_call_id: `${childAgentId}:${event.toolCallId}`,
        output: serializeToolResultOutput(event.output),
        is_error: event.isError,
      });
    } else if (event.type === 'agent.status.updated') {
      const usageObj = event.usage;
      const totalUsage = usageObj?.total ?? usageObj?.currentTurn;
      toolCall.updateSubagentMetrics({
        contextTokens: event.contextTokens,
        usage: totalUsage,
        // The bound model alias rides every child status update (emitted right
        // after spawn); surface it on the subagent card. `modelDisplayName`
        // falls back to the alias itself when the entry is unknown.
        modelDisplay:
          event.model === undefined
            ? undefined
            : modelDisplayName(event.model, this.host.state.appState.availableModels[event.model]),
        effortDisplay: this.subagentEffortDisplay(event.thinkingEffort),
      });
    }
    return true;
  }

  handleLifecycleEvent(event: SubagentLifecycleEvent): void {
    switch (event.type) {
      case 'subagent.spawned':
        this.handleSubagentSpawned(event);
        return;
      case 'subagent.started':
        this.handleSubagentStarted(event);
        return;
      case 'subagent.suspended':
        this.handleSubagentSuspended(event);
        return;
      case 'subagent.completed':
        this.handleSubagentCompleted(event);
        return;
      case 'subagent.failed':
        this.handleSubagentFailed(event);
        return;
      case 'subagent.cancelled':
        this.handleSubagentCancelled(event);
        return;
    }
  }

  clearAgentSwarmProgress(): void {
    for (const progress of this.agentSwarmProgress.values()) {
      progress.dispose();
    }
    this.agentSwarmProgress.clear();
    this.agentSwarmProgressEntries.clear();
    this.host.updateActivityPane();
  }

  hasAgentSwarmProgress(toolCallId: string): boolean {
    return this.agentSwarmProgress.has(toolCallId);
  }

  hasActiveAgentSwarmToolCall(): boolean {
    return Array.from(this.agentSwarmProgress.values()).some((progress) =>
      progress.isToolCallActive(),
    );
  }

  syncAgentSwarmActivitySpinner(spinner: { renderInline(): string } | undefined): void {
    for (const progress of this.agentSwarmProgress.values()) {
      progress.setActivitySpinnerText(
        spinner === undefined ? undefined : () => spinner.renderInline(),
      );
    }
  }

  handleAgentSwarmToolCallStarted(toolCallId: string, args: Record<string, unknown>): void {
    const progress = this.ensureAgentSwarmProgress(toolCallId, args);
    progress.markInputComplete();
    this.requestRender();
  }

  handleAgentSwarmToolCallDelta(
    toolCallId: string,
    args: Record<string, unknown>,
    options: { readonly streamingArguments?: string | undefined },
  ): void {
    this.ensureAgentSwarmProgress(toolCallId, args, options);
    this.requestRender();
  }

  handleAgentSwarmToolResult(
    toolCallId: string,
    resultData: ToolResultBlockData,
    isError: boolean,
  ): void {
    const progress = this.agentSwarmProgress.get(toolCallId);
    if (progress === undefined) return;

    if (isError && isUserCancelledSubagentError(resultData.output)) {
      if (progress.isRequestStreaming()) {
        this.removeAgentSwarmProgress(toolCallId, progress);
      } else {
        progress.markToolCallEnded();
        progress.markActiveCancelled();
      }
    } else if (isError) {
      progress.markToolCallEnded();
      if (!progress.applyResult(resultData.output)) {
        progress.markSwarmFailed(resultData.output);
      }
    } else {
      progress.markToolCallEnded();
      progress.applyResult(resultData.output);
    }
    this.host.updateActivityPane();
    this.requestRender();
  }

  markActiveAgentSwarmsCancelled(): void {
    let updated = false;
    for (const [toolCallId, progress] of this.agentSwarmProgress) {
      if (progress.isRequestStreaming()) {
        this.removeAgentSwarmProgress(toolCallId, progress);
        updated = true;
        continue;
      }
      progress.markActiveCancelled();
      updated = true;
    }
    if (updated) this.requestRender();
  }

  private handleSubagentSpawned(event: SubagentLifecycleEventOf<'subagent.spawned'>): void {
    this.rememberSubagent(event);

    if (event.runInBackground) {
      const meta = this.buildBackgroundAgentMetadata(event);
      this.backgroundAgentMetadata.set(event.subagentId, meta);
      this.appendBackgroundAgentEntry('started', meta);
      this.deps.syncBackgroundAgentBadge();
      return;
    }

    this.handleForegroundSubagentSpawned(event);
  }

  private handleSubagentStarted(event: SubagentLifecycleEventOf<'subagent.started'>): void {
    const info = this.subagentInfo.get(event.subagentId);
    if (info === undefined) return;
    if (!info.runInBackground) this.handleForegroundSubagentStarted(event, info);
  }

  private handleSubagentSuspended(event: SubagentLifecycleEventOf<'subagent.suspended'>): void {
    const info = this.subagentInfo.get(event.subagentId);
    if (info === undefined) return;
    if (!info.runInBackground) this.handleForegroundSubagentSuspended(event, info);
  }

  private handleSubagentCompleted(event: SubagentLifecycleEventOf<'subagent.completed'>): void {
    this.clearDraftReviewActivity(event.subagentId);
    this.activityStore.markCompleted(event.subagentId, event.resultSummary);
    this.pruneForegroundOnlyRecord(event.subagentId);
    const backgroundMeta = this.backgroundAgentMetadata.get(event.subagentId);
    if (backgroundMeta !== undefined) {
      const taskId =
        backgroundMeta.taskId ??
        this.findAgentTaskId(event.subagentId, backgroundMeta, this.deps.backgroundTasks);
      this.backgroundAgentMetadata.delete(event.subagentId);
      this.deps.syncBackgroundAgentBadge();
      if (taskId !== undefined && this.deps.backgroundTaskTranscriptedTerminal.has(taskId)) {
        return;
      }
      if (taskId !== undefined) {
        this.deps.backgroundTaskTranscriptedTerminal.add(taskId);
      }
      const extras =
        event.resultSummary === undefined ? undefined : { resultSummary: event.resultSummary };
      const entry = this.appendBackgroundAgentEntry('completed', backgroundMeta, extras);
      if (taskId !== undefined) {
        this.deps.backgroundTaskTerminalEntries.set(taskId, entry);
      }
      return;
    }

    const info = this.subagentInfo.get(event.subagentId);
    if (info === undefined || info.runInBackground) return;
    this.handleForegroundSubagentCompleted(event, info);
  }

  private handleSubagentFailed(event: SubagentLifecycleEventOf<'subagent.failed'>): void {
    this.clearDraftReviewActivity(event.subagentId);
    this.activityStore.markFailed(event.subagentId, event.error);
    this.pruneForegroundOnlyRecord(event.subagentId);
    const backgroundMeta = this.backgroundAgentMetadata.get(event.subagentId);
    if (backgroundMeta !== undefined) {
      const taskId =
        backgroundMeta.taskId ??
        this.findAgentTaskId(event.subagentId, backgroundMeta, this.deps.backgroundTasks);
      const task = taskId === undefined ? undefined : this.deps.backgroundTasks.get(taskId);
      this.backgroundAgentMetadata.delete(event.subagentId);
      this.deps.syncBackgroundAgentBadge();
      if (task?.kind === 'agent' && task.status === 'timed_out') {
        return;
      }
      this.host.streamingUI.applyBackgroundTaskTerminalStatus({
        agentId: event.subagentId,
        description: backgroundMeta.description ?? '',
        status: 'failed',
        errorText: event.error,
      });
      if (taskId !== undefined && this.deps.backgroundTaskTranscriptedTerminal.has(taskId)) {
        return;
      }
      if (taskId !== undefined) {
        this.deps.backgroundTaskTranscriptedTerminal.add(taskId);
      }
      const entry = this.appendBackgroundAgentEntry('failed', backgroundMeta, {
        error: event.error,
      });
      if (taskId !== undefined) {
        this.deps.backgroundTaskTerminalEntries.set(taskId, entry);
      }
      return;
    }

    const info = this.subagentInfo.get(event.subagentId);
    if (info === undefined || info.runInBackground) return;
    this.handleForegroundSubagentFailed(event, info);
  }

  private handleSubagentCancelled(event: SubagentLifecycleEventOf<'subagent.cancelled'>): void {
    this.clearDraftReviewActivity(event.subagentId);
    this.activityStore.markFailed(event.subagentId);
    this.pruneForegroundOnlyRecord(event.subagentId);
    const backgroundMeta = this.backgroundAgentMetadata.get(event.subagentId);
    if (backgroundMeta !== undefined) {
      const taskId =
        backgroundMeta.taskId ??
        this.findAgentTaskId(event.subagentId, backgroundMeta, this.deps.backgroundTasks);
      this.backgroundAgentMetadata.delete(event.subagentId);
      this.deps.syncBackgroundAgentBadge();
      this.host.streamingUI.applyBackgroundTaskTerminalStatus({
        agentId: event.subagentId,
        description: backgroundMeta.description ?? '',
        status: 'killed',
      });
      if (taskId !== undefined && this.deps.backgroundTaskTranscriptedTerminal.has(taskId)) {
        return;
      }
      if (taskId !== undefined) {
        this.deps.backgroundTaskTranscriptedTerminal.add(taskId);
      }
      const entry = this.appendBackgroundAgentEntry('killed', backgroundMeta);
      if (taskId !== undefined) {
        this.deps.backgroundTaskTerminalEntries.set(taskId, entry);
      }
      return;
    }

    const info = this.subagentInfo.get(event.subagentId);
    if (info === undefined || info.runInBackground) return;
    this.handleForegroundSubagentCancelled(event, info);
  }

  private findAgentTaskId(
    subagentId: string,
    meta: BackgroundAgentMetadata,
    backgroundTasks: ReadonlyMap<string, BackgroundTaskInfo>,
  ): string | undefined {
    for (const info of backgroundTasks.values()) {
      if (info.kind !== 'agent') continue;
      if (info.agentId === subagentId) return info.taskId;
    }
    const description = meta.description ?? meta.agentName;
    if (description === undefined) return undefined;
    let match: string | undefined;
    for (const info of backgroundTasks.values()) {
      if (info.kind !== 'agent') continue;
      if (info.description !== description) continue;
      if (match !== undefined) return undefined;
      match = info.taskId;
    }
    return match;
  }

  /** A subagent that never became a background task (foreground-only) can
   *  never appear in /tasks, so its activity record is dropped at terminal
   *  state — otherwise records would pile up for the rest of the session. */
  private pruneForegroundOnlyRecord(subagentId: string): void {
    // A spawn-time background agent keeps its record even when the
    // background.task.started sync has not landed yet (short-lived agents).
    if (this.backgroundAgentMetadata.has(subagentId)) return;
    for (const info of this.deps.backgroundTasks.values()) {
      if (info.kind === 'agent' && info.agentId === subagentId) return;
    }
    this.activityStore.drop(subagentId);
  }

  /** Drop every foreground-only record. Called when the main turn ends: any
   *  foreground subagent of the turn is over at that point, and an aborted
   *  one emits no `subagent.completed`/`subagent.failed` to prune it. */
  dropForegroundOnlyActivityRecords(): void {
    for (const agentId of this.activityStore.agentIds()) {
      this.pruneForegroundOnlyRecord(agentId);
    }
    for (const [agentId, helper] of this.backgroundHelperAgents) {
      if (helper === DRAFT_REVIEW_AGENT_HELPER) {
        this.clearDraftReviewActivity(agentId);
      }
    }
  }

  private buildBackgroundAgentMetadata(
    event: SubagentLifecycleEventOf<'subagent.spawned'>,
  ): BackgroundAgentMetadata {
    const parent = this.host.streamingUI.getActiveToolCall(event.parentToolCallId);
    const description = parent?.args['description'] ?? event.description;
    return {
      agentId: event.subagentId,
      parentToolCallId: event.parentToolCallId,
      agentName: event.subagentName,
      description: typeof description === 'string' ? description : undefined,
      model: this.spawnedModelDisplay(event),
      effort: this.subagentEffortDisplay(event.thinkingEffort),
      taskId: event.taskId,
    };
  }

  private appendBackgroundAgentEntry(
    phase: BackgroundAgentStatusPhase,
    meta: BackgroundAgentMetadata,
    extras: { resultSummary?: string; error?: string } | undefined = undefined,
  ): TranscriptEntry {
    const status = formatBackgroundAgentTranscript(phase, meta, extras);
    const entry: TranscriptEntry = {
      id: nextTranscriptId(),
      kind: 'status',
      turnId: this.host.streamingUI.getTurnContext().turnId,
      renderMode: 'plain',
      content: status.headline,
      detail: status.detail,
      backgroundAgentStatus: status,
    };
    this.host.appendTranscriptEntry(entry);
    return entry;
  }

  private rememberSubagent(event: SubagentLifecycleEventOf<'subagent.spawned'>): void {
    this.subagentInfo.set(event.subagentId, {
      parentToolCallId: event.parentToolCallId,
      name: event.subagentName,
      runInBackground: event.runInBackground,
      swarmIndex: event.swarmIndex,
    });
    this.activityStore.ensureRecord({
      agentId: event.subagentId,
      agentName: event.subagentName,
      description: event.description,
      parentToolCallId: event.parentToolCallId,
      model: this.spawnedModelDisplay(event),
      effort: this.subagentEffortDisplay(event.thinkingEffort),
    });
  }

  private handleForegroundSubagentSpawned(
    event: SubagentLifecycleEventOf<'subagent.spawned'>,
  ): void {
    // The spawned event carries the display-normalized bound alias (newer
    // cores) — show it at spawn instead of waiting for the child's first
    // status frame. The `agent.status.updated` channel below stays as the
    // in-run update/fallback path.
    const modelDisplay = this.spawnedModelDisplay(event);
    const effortDisplay = this.subagentEffortDisplay(event.thinkingEffort);
    if (
      this.updateAgentSwarmProgress(event.parentToolCallId, (progress) => {
        progress.registerSubagent({
          agentId: event.subagentId,
          swarmIndex: event.swarmIndex,
        });
        if (modelDisplay !== undefined) progress.setModelDisplay(modelDisplay);
        if (effortDisplay !== undefined) progress.setEffortDisplay(effortDisplay);
      })
    ) {
      return;
    }

    let tc = this.getOrActivateToolComponent(event.parentToolCallId);
    tc ??= this.createStandaloneSubagentToolCall(event);
    if (tc === undefined) return;
    tc.onSubagentSpawned({
      agentId: event.subagentId,
      agentName: event.subagentName,
      runInBackground: event.runInBackground,
    });
    if (modelDisplay !== undefined || effortDisplay !== undefined) {
      tc.updateSubagentMetrics({ modelDisplay, effortDisplay });
    }
  }

  /** Map the spawned event's bound alias to a display name via the loaded
   *  model catalog; falls back to the alias itself for unknown entries. */
  private spawnedModelDisplay(
    event: SubagentLifecycleEventOf<'subagent.spawned'>,
  ): string | undefined {
    if (event.model === undefined) return undefined;
    return modelDisplayName(event.model, this.host.state.appState.availableModels[event.model]);
  }

  /** Concrete effort levels are always shown; the boolean states carry no
   *  level information — 'off' (no thinking) and 'on' (generic thinking) are
   *  both hidden. */
  private subagentEffortDisplay(effort: string | undefined): string | undefined {
    if (effort === undefined || effort === 'off' || effort === 'on') return undefined;
    return effort;
  }

  private handleForegroundSubagentStarted(
    event: SubagentLifecycleEventOf<'subagent.started'>,
    info: SubagentInfo,
  ): void {
    if (
      this.updateAgentSwarmProgress(info.parentToolCallId, (progress) => {
        progress.markStarted(event.subagentId);
      })
    ) {
      return;
    }

    const tc = this.getOrActivateToolComponent(info.parentToolCallId);
    if (tc === undefined) return;
    tc.onSubagentStarted({
      agentId: event.subagentId,
      agentName: info.name,
      runInBackground: info.runInBackground,
    });
  }

  private handleForegroundSubagentSuspended(
    event: SubagentLifecycleEventOf<'subagent.suspended'>,
    info: SubagentInfo,
  ): void {
    this.updateAgentSwarmProgress(info.parentToolCallId, (progress) => {
      progress.markSuspended({
        agentId: event.subagentId,
        reason: event.reason,
        swarmIndex: info.swarmIndex,
      });
    });
  }

  private handleForegroundSubagentCompleted(
    event: SubagentLifecycleEventOf<'subagent.completed'>,
    info: SubagentInfo,
  ): void {
    const { parentToolCallId } = info;
    if (
      this.updateAgentSwarmProgress(parentToolCallId, (progress) => {
        progress.markCompleted(event.subagentId, event.resultSummary);
      })
    ) {
      this.host.streamingUI.removeToolComponentIfInactive(parentToolCallId);
      return;
    }

    const tc = this.host.streamingUI.getToolComponent(parentToolCallId);
    if (tc === undefined) return;
    tc.onSubagentCompleted({
      contextTokens: event.contextTokens,
      usage: event.usage,
      resultSummary: event.resultSummary,
    });
    this.host.streamingUI.removeToolComponentIfInactive(parentToolCallId);
  }

  private handleForegroundSubagentFailed(
    event: SubagentLifecycleEventOf<'subagent.failed'>,
    info: SubagentInfo,
  ): void {
    const { parentToolCallId } = info;
    if (
      this.updateAgentSwarmProgress(parentToolCallId, (progress) => {
        this.markAgentSwarmFailedOrCancelled(progress, event.subagentId, event.error);
      })
    ) {
      this.host.streamingUI.removeToolComponentIfInactive(parentToolCallId);
      return;
    }

    const tc = this.host.streamingUI.getToolComponent(parentToolCallId);
    if (tc === undefined) return;
    tc.onSubagentFailed({ error: event.error });
    this.host.streamingUI.removeToolComponentIfInactive(parentToolCallId);
  }

  private handleForegroundSubagentCancelled(
    event: SubagentLifecycleEventOf<'subagent.cancelled'>,
    info: SubagentInfo,
  ): void {
    const { parentToolCallId } = info;
    if (
      this.updateAgentSwarmProgress(parentToolCallId, (progress) => {
        progress.markCancelled(event.subagentId);
      })
    ) {
      this.host.streamingUI.removeToolComponentIfInactive(parentToolCallId);
      return;
    }

    const tc = this.host.streamingUI.getToolComponent(parentToolCallId);
    if (tc === undefined) return;
    tc.onSubagentFailed({ error: t('tui.statusMessages.subagentAbortedByUser') });
    this.host.streamingUI.removeToolComponentIfInactive(parentToolCallId);
  }

  private applySubagentEventToSwarmProgress(
    progress: AgentSwarmProgressComponent,
    event: Event,
    subagentId: string,
  ): void {
    if (event.type === 'assistant.delta' || event.type === 'thinking.delta') {
      progress.appendModelDelta({ agentId: subagentId, delta: event.delta });
    } else if (event.type === 'tool.call.started') {
      progress.recordToolCall({ agentId: subagentId, toolCallId: event.toolCallId });
    } else if (event.type === 'agent.status.updated' && event.model !== undefined) {
      // The bound model alias rides every child status update (emitted right
      // after spawn). Swarm members share one binding, so the panel shows it
      // once in the header instead of per cell. `modelDisplayName` falls back
      // to the alias itself when the entry is unknown.
      progress.setModelDisplay(
        modelDisplayName(event.model, this.host.state.appState.availableModels[event.model]),
      );
      const effortDisplay = this.subagentEffortDisplay(event.thinkingEffort);
      if (effortDisplay !== undefined) progress.setEffortDisplay(effortDisplay);
    }
  }

  private updateAgentSwarmProgress(
    parentToolCallId: string,
    update: (progress: AgentSwarmProgressComponent) => void,
  ): boolean {
    const progress = this.agentSwarmProgress.get(parentToolCallId);
    if (progress === undefined) return false;
    update(progress);
    this.requestRender();
    return true;
  }

  private ensureAgentSwarmProgress(
    toolCallId: string,
    args: Record<string, unknown>,
    options: { readonly streamingArguments?: string | undefined } = {},
  ): AgentSwarmProgressComponent {
    const existing = this.agentSwarmProgress.get(toolCallId);
    if (existing !== undefined) {
      existing.updateArgs(args, options);
      return existing;
    }

    const progress = new AgentSwarmProgressComponent({
      description: agentSwarmDescriptionFromArgs(args),
      availableGridHeight: () => this.agentSwarmGridHeight(),
      requestRender: () => {
        this.requestRender();
      },
      clock: this.deps.clock,
    });
    progress.updateArgs(args, options);
    this.agentSwarmProgress.set(toolCallId, progress);
    const entry: TranscriptEntry = {
      id: nextTranscriptId(),
      kind: 'tool_call',
      turnId: this.host.streamingUI.getTurnContext().turnId,
      renderMode: 'plain',
      content: 'AgentSwarm',
    };
    this.agentSwarmProgressEntries.set(toolCallId, entry);
    this.host.streamingUI.finalizeLiveTextBuffers('tool');
    markTranscriptComponentTurnId(progress, this.host.streamingUI.getTurnContext().turnId);
    this.host.appendTranscriptEntry(entry, progress);
    this.host.updateActivityPane();
    this.requestRender();
    return progress;
  }

  private removeAgentSwarmProgress(
    toolCallId: string,
    progress: AgentSwarmProgressComponent,
  ): void {
    this.agentSwarmProgress.delete(toolCallId);
    progress.dispose();
    const entry = this.agentSwarmProgressEntries.get(toolCallId);
    this.agentSwarmProgressEntries.delete(toolCallId);
    if (entry !== undefined) {
      this.host.removeTranscriptEntries([entry]);
    } else {
      // Structural removal only: the container's ref-checked render cache
      // detects the child-list change; no tree-wide invalidate needed.
      this.host.state.transcriptContainer.removeChild(progress);
    }
    this.host.updateActivityPane();
  }

  private agentSwarmGridHeightFrame:
    | { readonly columns: number; readonly rows: number; readonly value: number | undefined }
    | undefined;

  /**
   * The measurement re-renders every dock child, so it is shared by every
   * swarm component for the rest of the current synchronous render pass
   * (frames are macrotask-separated, hence the microtask reset) instead of
   * being recomputed per component per frame.
   */
  private agentSwarmGridHeight(): number | undefined {
    const { state } = this.host;
    const terminalRows = state.ui.terminal.rows;
    const terminalColumns = state.ui.terminal.columns;
    const frame = this.agentSwarmGridHeightFrame;
    if (frame !== undefined && frame.columns === terminalColumns && frame.rows === terminalRows) {
      return frame.value;
    }
    const entry = {
      columns: terminalColumns,
      rows: terminalRows,
      value: this.measureAgentSwarmGridHeight(),
    };
    this.agentSwarmGridHeightFrame = entry;
    queueMicrotask(() => {
      if (this.agentSwarmGridHeightFrame === entry) this.agentSwarmGridHeightFrame = undefined;
    });
    return entry.value;
  }

  private measureAgentSwarmGridHeight(): number | undefined {
    const { state } = this.host;
    const terminalRows = state.ui.terminal.rows;
    const terminalColumns = state.ui.terminal.columns;
    if (!Number.isFinite(terminalColumns) || terminalColumns <= 0) {
      return agentSwarmGridHeightForTerminalRows(terminalRows);
    }

    const width = Math.floor(terminalColumns);
    const dock = state.dockContainer;
    // Fullscreen: the root children are empty (layout root holds a ScrollView +
    // dock); the chrome below the transcript is the dock's children instead.
    const rowsAfterSwarm = renderedRowsAfterChild(
      dock !== undefined ? [state.transcriptContainer, ...dock.children] : state.ui.children,
      state.transcriptContainer,
      width,
    );
    return agentSwarmGridHeightForTerminalRows(terminalRows, rowsAfterSwarm);
  }

  private markAgentSwarmFailedOrCancelled(
    progress: AgentSwarmProgressComponent,
    subagentId: string,
    error: string,
  ): void {
    if (isUserCancelledSubagentError(error)) {
      progress.markCancelled(subagentId);
    } else {
      progress.markFailed(subagentId, error);
    }
  }

  private getOrActivateToolComponent(parentToolCallId: string) {
    let component = this.host.streamingUI.getToolComponent(parentToolCallId);
    if (component !== undefined) return component;
    const toolCall = this.host.streamingUI.getActiveToolCall(parentToolCallId);
    if (toolCall === undefined) return;
    this.host.streamingUI.onToolCallStart(toolCall);
    return this.host.streamingUI.getToolComponent(parentToolCallId);
  }

  private createStandaloneSubagentToolCall(event: SubagentLifecycleEventOf<'subagent.spawned'>) {
    const description =
      event.description ?? t('tui.statusMessages.subagentRun', { name: event.subagentName });
    const { turnId, step } = this.host.streamingUI.getTurnContext();
    const toolCall: ToolCallBlockData = {
      id: event.parentToolCallId,
      name: 'Agent',
      args: {
        description,
        subagent_type: event.subagentName,
      },
      description,
      step,
      turnId,
    };
    this.host.streamingUI.onToolCallStart(toolCall);
    return this.host.streamingUI.getToolComponent(event.parentToolCallId);
  }

  private requestRender(): void {
    this.host.state.ui.requestRender();
  }
}

function isSubagentLifecycleEvent(event: Event): event is SubagentLifecycleEvent {
  return (
    event.type === 'subagent.spawned' ||
    event.type === 'subagent.started' ||
    event.type === 'subagent.suspended' ||
    event.type === 'subagent.completed' ||
    event.type === 'subagent.failed' ||
    event.type === 'subagent.cancelled'
  );
}

function isUserCancelledSubagentError(error: string): boolean {
  // Structured AgentSwarm results use outcome="aborted" and are parsed
  // separately; this is the prose fallback for engine-generated messages.
  // The list lives with the engine so the two sides cannot drift.
  return isSubagentCancellationMessage(error);
}
