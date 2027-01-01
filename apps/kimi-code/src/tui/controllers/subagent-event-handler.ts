import type {
  AgentClosedEvent,
  AgentOpenedEvent,
  BackgroundTaskInfo,
  Event,
  TokenUsage,
  ToolUpdatedEvent,
} from '@moonshot-ai/kimi-code-sdk';
import type { Component } from '@moonshot-ai/pi-tui';

import { t } from '#/tui/i18n';

import {
  AgentSwarmProgressComponent,
  agentSwarmDescriptionFromArgs,
  agentSwarmGridHeightForTerminalRows,
  isAgentSwarmRejection,
} from '../components/messages/agent-swarm-progress';
import { modelDisplayName } from '../components/dialogs/model-selector';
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
import { toolStatusText } from '../utils/tool-status-text';
import { markTranscriptComponentTurnId } from '../utils/transcript-component-metadata';
import { nextTranscriptId } from '../utils/transcript-id';
import type { SessionEventHost } from './session-event-handler';
import { SubagentActivityStore, type SubagentActivityRecord } from './subagent-activity-store';

export interface SubagentInfo {
  readonly parentToolCallId: string;
  readonly name: string;
  readonly runInBackground: boolean;
  readonly swarmIndex?: number;
}

export interface SubagentRunContext {
  readonly agentId: string;
  readonly parentToolCallId: string;
  readonly name: string;
  readonly runInBackground: boolean;
  readonly swarmIndex?: number;
  readonly description?: string;
  readonly model?: string;
  readonly thinkingEffort?: string;
  readonly taskId?: string;
}

export type SubagentSettlement =
  | {
      readonly outcome: 'completed';
      readonly summary?: string;
      readonly contextTokens?: number;
      readonly usage?: TokenUsage;
    }
  | { readonly outcome: 'failed'; readonly error: string }
  | { readonly outcome: 'cancelled' };

export interface SubAgentEventHandlerDependencies {
  readonly backgroundTasks: ReadonlyMap<string, BackgroundTaskInfo>;
  readonly backgroundTaskTranscriptedTerminal: Set<string>;
  readonly backgroundTaskTerminalEntries: Map<string, TranscriptEntry>;
  readonly syncBackgroundAgentBadge: () => void;
  readonly onSubagentSettled?: (record: SubagentActivityRecord) => void;
}

type AgentBackgroundTaskInfo = Extract<BackgroundTaskInfo, { kind: 'agent' }>;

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

function runKey(toolCallId: string, agentId: string): string {
  return `${toolCallId}\0${agentId}`;
}

export class SubAgentEventHandler {
  readonly subagentInfo: Map<string, SubagentInfo> = new Map();
  private readonly agentSwarmProgress: Map<string, AgentSwarmProgressComponent> = new Map();
  private readonly toolStatuses = new Map<string, string>();
  private readonly detachedToolCalls = new Set<string>();
  private readonly spawnedRuns = new Set<string>();
  private readonly startedRuns = new Set<string>();
  private readonly summaryPendingRuns = new Set<string>();
  private readonly settledRuns = new Set<string>();
  private readonly backgroundStarts = new Set<string>();
  private readonly suspendedByToolCall = new Map<string, Set<string>>();
  private readonly reportedSurveyRuns = new Set<string>();
  private readonly latestStatus = new Map<string, { contextTokens?: number; usage?: TokenUsage }>();
  private readonly openFailedAgents = new Set<string>();
  backgroundAgentMetadata: Map<string, BackgroundAgentMetadata> = new Map();
  readonly activityStore = new SubagentActivityStore();

  constructor(
    private readonly host: SessionEventHost,
    private readonly deps: SubAgentEventHandlerDependencies,
  ) {}

  resetRuntimeState(): void {
    this.subagentInfo.clear();
    this.toolStatuses.clear();
    this.detachedToolCalls.clear();
    this.spawnedRuns.clear();
    this.startedRuns.clear();
    this.summaryPendingRuns.clear();
    this.settledRuns.clear();
    this.backgroundStarts.clear();
    this.suspendedByToolCall.clear();
    this.reportedSurveyRuns.clear();
    this.latestStatus.clear();
    this.openFailedAgents.clear();
    this.backgroundAgentMetadata.clear();
    this.activityStore.clear();
    this.clearAgentSwarmProgress();
  }

  descriptionOf(agentId: string): string | undefined {
    return (
      this.activityStore.get(agentId)?.description ??
      this.backgroundAgentMetadata.get(agentId)?.description
    );
  }

  handleAgentOpened(event: AgentOpenedEvent): void {
    if (event.agentId === MAIN_AGENT_ID) return;
    if (event.source !== 'subagent') return;
    const parentToolCallId = event.parentToolCallId ?? '';
    const context: SubagentRunContext = {
      agentId: event.agentId,
      parentToolCallId,
      name: event.profile ?? 'subagent',
      runInBackground: event.runInBackground === true,
      swarmIndex: event.swarmIndex,
      description: event.description,
      model: event.model,
      thinkingEffort: event.thinkingEffort,
    };
    this.host.programStatus?.startSubagent({
      agentId: event.agentId,
      title: context.description ?? context.name,
    });
    this.notifySurvey(context);
    this.spawnRun(context, false);
  }

  handleAgentClosed(event: AgentClosedEvent): void {
    if (event.agentId === MAIN_AGENT_ID) return;
    if (event.reason === 'open_failed') this.openFailedAgents.add(event.agentId);
    if (event.reason !== 'open_failed') return;
    const info = this.subagentInfo.get(event.agentId);
    const key = runKey(info?.parentToolCallId ?? '', event.agentId);
    if (this.settledRuns.has(key)) return;
    const record = this.activityStore.get(event.agentId);
    if (record?.status === 'running') {
      this.activityStore.markFailed(event.agentId, t({ en: 'Agent failed to start', zh: '智能体启动失败' }));
    }
    this.settledRuns.add(key);
    this.host.programStatus?.failSubagent(
      event.agentId,
      t({ en: 'Agent failed to start', zh: '智能体启动失败' }),
    );
  }

  handleParentToolUpdated(event: ToolUpdatedEvent): void {
    if (event.detached) this.detachedToolCalls.add(event.toolCallId);
    const suspended = readSwarmSuspended(event.fields);
    if (suspended !== undefined) this.applySwarmSuspensions(event.toolCallId, suspended);
    const task = readAgentTaskFields(event.fields);
    if (task === undefined) return;
    const parentArgs = this.host.streamingUI.getActiveToolCall?.(event.toolCallId)?.args;
    const context: SubagentRunContext = {
      agentId: task.agentId,
      parentToolCallId: event.toolCallId,
      name: task.subagentType ?? stringArg(parentArgs, 'subagent_type') ?? 'subagent',
      runInBackground:
        event.detached || parentArgs?.['run_in_background'] === true,
      description: task.description ?? stringArg(parentArgs, 'description'),
      model: task.model,
      thinkingEffort: task.thinkingEffort,
      taskId: event.taskId,
    };
    this.notifySurvey(context);
    const known = this.startedRuns.has(runKey(context.parentToolCallId, context.agentId));
    if (known) {
      this.host.programStatus?.touchSubagent(context.agentId);
    } else {
      this.host.programStatus?.startSubagent({
        agentId: context.agentId,
        title: context.description ?? context.name,
        taskId: event.taskId,
      });
    }
    if (event.status === 'running' || event.status === 'stopping') {
      if (event.detached) this.ensureBackgroundStart(context);
      this.startRun(context);
      return;
    }
    if (context.runInBackground || this.detachedToolCalls.has(event.toolCallId)) return;
    const settlement = settlementFromToolUpdated(event, task);
    this.settle(context, settlement);
  }

  handleParentToolResult(
    toolCallId: string,
    toolName: string | undefined,
    resultData: ToolResultBlockData,
    isError: boolean,
  ): void {
    const detached = this.detachedToolCalls.has(toolCallId);
    if (isAgentCall(toolName) || this.hasTrackedForegroundRun(toolCallId)) {
      const contexts = this.contextsForToolCall(toolCallId);
      const context = contexts[0] ?? this.unlinkedContextFromResult(toolCallId, resultData.output);
      if (context !== undefined) {
        const background = detached || context.runInBackground || isBackgroundStartOutput(resultData.output);
        if (!background) {
          const settlement = parseAgentToolResult(resultData.output, isError);
          this.backfillSummary(context, settlement);
          this.settle(context, settlement);
        }
      }
    }
    if (toolName === 'AgentSwarm' || this.agentSwarmProgress.has(toolCallId)) {
      this.settleUnreportedSwarmMembers(toolCallId, resultData.output, isError);
    }
  }

  handleAgentTaskEvent(info: AgentBackgroundTaskInfo, started: boolean): void {
    const agentId = info.agentId;
    if (agentId === undefined) return;
    const parentToolCallId = info.parentToolCallId ?? '';
    const context: SubagentRunContext = {
      agentId,
      parentToolCallId,
      name: info.subagentType ?? 'subagent',
      runInBackground: info.detached === true && info.swarmIndex === undefined,
      swarmIndex: info.swarmIndex,
      description: info.description,
      model: info.model,
      thinkingEffort: info.thinkingEffort,
      taskId: info.taskId,
    };
    this.notifySurvey(context);
    if (started) {
      this.host.programStatus?.startSubagent({
        agentId,
        title: context.description ?? context.name,
        taskId: info.taskId,
      });
      this.startRun(context);
      return;
    }
    this.settle(context, settlementFromTaskInfo(info), { taskTimedOut: info.status === 'timed_out' });
  }

  noteChildTurnStarted(childAgentId: string): void {
    const info = this.subagentInfo.get(childAgentId);
    this.host.programStatus?.touchSubagent(childAgentId);
    if (info === undefined) return;
    this.startRun({
      agentId: childAgentId,
      parentToolCallId: info.parentToolCallId,
      name: info.name,
      runInBackground: info.runInBackground,
      swarmIndex: info.swarmIndex,
      description: this.activityStore.get(childAgentId)?.description,
    });
  }

  routeChildAgentEvent(event: Event): boolean {
    if (event.type === 'agent.opened' || event.type === 'agent.closed') {
      if (event.agentId === MAIN_AGENT_ID) return false;
      if (event.type === 'agent.opened') this.handleAgentOpened(event);
      else this.handleAgentClosed(event);
      return true;
    }

    const childAgentId = event.agentId;
    if (childAgentId === MAIN_AGENT_ID) return false;
    if (this.host.btwPanelController.routeEvent(event)) return true;
    if (
      event.type === 'agent.status.updated' ||
      event.type === 'tool.call.started' ||
      event.type === 'tool.result'
    ) {
      this.host.programStatus?.touchSubagent(childAgentId);
    } else if (event.type === 'turn.started') {
      this.noteChildTurnStarted(childAgentId);
    }

    this.activityStore.applyEvent(event);

    if (event.type === 'agent.status.updated') {
      const usageObj = event.usage;
      this.latestStatus.set(childAgentId, {
        contextTokens: event.contextTokens,
        usage: usageObj?.total ?? usageObj?.currentTurn,
      });
    }

    const info = this.subagentInfo.get(childAgentId);
    if (info === undefined || info.parentToolCallId.length === 0) return true;

    const { parentToolCallId } = info;
    const swarmProgress = this.agentSwarmProgress.get(parentToolCallId);
    if (swarmProgress !== undefined) {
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
    } else if (event.type === 'tool.updated') {
      const key = `${childAgentId}\0${event.toolCallId}`;
      if (event.output !== undefined) {
        if (event.output.text.length > 0) {
          toolCall.appendSubToolLiveOutput(`${childAgentId}:${event.toolCallId}`, event.output.text);
        }
      } else {
        const status = toolStatusText(event.fields);
        if (status !== undefined && this.toolStatuses.get(key) !== status) {
          this.toolStatuses.set(key, status);
          toolCall.appendSubToolLiveOutput(
            `${childAgentId}:${event.toolCallId}`,
            status,
            { replace: event.fields['statusReplace'] === true },
          );
        }
      }
    } else if (event.type === 'tool.result') {
      this.toolStatuses.delete(`${childAgentId}\0${event.toolCallId}`);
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
        modelDisplay:
          event.model === undefined
            ? undefined
            : modelDisplayName(event.model, this.host.state.appState.availableModels[event.model]),
        effortDisplay: this.subagentEffortDisplay(event.thinkingEffort),
      });
    }
    return true;
  }

  clearAgentSwarmProgress(): void {
    for (const progress of this.agentSwarmProgress.values()) {
      progress.dispose();
    }
    this.agentSwarmProgress.clear();
    this.host.updateActivityPane();
  }

  hasAgentSwarmProgress(toolCallId: string): boolean {
    return this.agentSwarmProgress.has(toolCallId);
  }

  hasActiveAgentSwarmToolCall(): boolean {
    return Array.from(this.agentSwarmProgress.values()).some((progress) =>
      progress.isToolCallActive()
    );
  }

  syncAgentSwarmActivitySpinner(
    spinner: { renderInline(): string } | undefined,
  ): void {
    for (const progress of this.agentSwarmProgress.values()) {
      progress.setActivitySpinnerText(
        spinner === undefined ? undefined : () => spinner.renderInline(),
      );
    }
  }

  handleAgentSwarmToolCallStarted(
    toolCallId: string,
    args: Record<string, unknown>,
  ): void {
    if (!this.showsAgentSwarmProgress(toolCallId)) return;
    const progress = this.ensureAgentSwarmProgress(toolCallId, args);
    progress.markInputComplete();
    this.requestRender();
  }

  handleAgentSwarmToolCallDelta(
    toolCallId: string,
    args: Record<string, unknown>,
    options: { readonly streamingArguments?: string | undefined },
  ): void {
    if (!this.showsAgentSwarmProgress(toolCallId)) return;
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

    if (isError && !progress.hasSubagents() && isAgentSwarmRejection(resultData.output)) {
      this.removeAgentSwarmProgress(toolCallId, progress);
    } else if (isError && isUserCancelledSubagentError(resultData.output)) {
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

  dropForegroundOnlyActivityRecords(): void {
    for (const agentId of this.activityStore.agentIds()) {
      this.pruneForegroundOnlyRecord(agentId);
    }
  }

  private spawnRun(context: SubagentRunContext, started: boolean): void {
    if (this.openFailedAgents.has(context.agentId)) return;
    this.rememberSubagent(context);
    const key = runKey(context.parentToolCallId, context.agentId);
    if (this.settledRuns.has(key)) return;
    if (context.runInBackground) {
      this.ensureBackgroundStart(context);
      this.spawnedRuns.add(key);
      this.startedRuns.add(key);
      return;
    }
    if (context.parentToolCallId.length === 0) return;
    const freshSpawn = !this.spawnedRuns.has(key);
    const freshStart = started && !this.startedRuns.has(key);
    this.attachForeground(context, freshSpawn, freshStart);
    this.spawnedRuns.add(key);
    if (started) this.startedRuns.add(key);
  }

  private startRun(context: SubagentRunContext): void {
    this.spawnRun(context, true);
  }

  private backfillSummary(context: SubagentRunContext, settlement: SubagentSettlement): void {
    if (settlement.outcome !== 'completed' || settlement.summary === undefined) return;
    const key = runKey(context.parentToolCallId, context.agentId);
    if (!this.summaryPendingRuns.delete(key)) return;
    const cached = this.latestStatus.get(context.agentId);
    const handled = this.updateAgentSwarmProgress(context.parentToolCallId, (progress) => {
      progress.markCompleted(context.agentId, settlement.summary);
    });
    if (handled) return;
    const tc = this.host.streamingUI.getToolComponent(context.parentToolCallId);
    tc?.onSubagentCompleted({
      contextTokens: cached?.contextTokens,
      usage: cached?.usage,
      resultSummary: settlement.summary,
    });
  }

  private rememberSubagent(context: SubagentRunContext): void {
    const info: SubagentInfo = {
      parentToolCallId: context.parentToolCallId,
      name: context.name,
      runInBackground: context.runInBackground,
      swarmIndex: context.swarmIndex,
    };
    const previous = this.subagentInfo.get(context.agentId);
    if (previous === undefined || context.parentToolCallId.length > 0) {
      this.subagentInfo.set(context.agentId, info);
    }
    const existing = this.activityStore.get(context.agentId);
    if (
      existing !== undefined &&
      existing.status !== 'running' &&
      (existing.parentToolCallId === context.parentToolCallId || context.parentToolCallId.length === 0)
    ) {
      return;
    }
    this.activityStore.ensureRecord({
      agentId: context.agentId,
      agentName: context.name,
      description: context.description,
      parentToolCallId: context.parentToolCallId,
      model: this.modelDisplay(context.model),
      effort: this.subagentEffortDisplay(context.thinkingEffort),
    });
  }

  private attachForeground(context: SubagentRunContext, freshSpawn: boolean, freshStart: boolean): void {
    const modelDisplay = this.modelDisplay(context.model);
    const effortDisplay = this.subagentEffortDisplay(context.thinkingEffort);
    this.ensureStartedAgentSwarmProgress(context.parentToolCallId);
    if (this.updateAgentSwarmProgress(context.parentToolCallId, (progress) => {
      if (freshSpawn) {
        progress.registerSubagent({
          agentId: context.agentId,
          swarmIndex: context.swarmIndex,
          description: context.description,
        });
      }
      if (freshStart) progress.markStarted(context.agentId);
      if (modelDisplay !== undefined) progress.setModelDisplay(modelDisplay);
      if (effortDisplay !== undefined) progress.setEffortDisplay(effortDisplay);
    })) {
      return;
    }

    let tc = this.getOrActivateToolComponent(context.parentToolCallId);
    tc ??= this.createStandaloneSubagentToolCall(context);
    if (tc === undefined) return;
    if (freshSpawn) {
      tc.onSubagentSpawned({
        agentId: context.agentId,
        agentName: context.name,
        runInBackground: context.runInBackground,
      });
    }
    if (freshStart) {
      tc.onSubagentStarted({
        agentId: context.agentId,
        agentName: context.name,
        runInBackground: context.runInBackground,
      });
    }
    if (modelDisplay !== undefined || effortDisplay !== undefined) {
      tc.updateSubagentMetrics({ modelDisplay, effortDisplay });
    }
  }

  private ensureBackgroundStart(context: SubagentRunContext): void {
    const key = runKey(context.parentToolCallId, context.agentId);
    const existing = this.backgroundAgentMetadata.get(context.agentId);
    if (existing !== undefined) {
      this.deps.syncBackgroundAgentBadge();
      return;
    }
    const parent = this.host.streamingUI.getActiveToolCall?.(context.parentToolCallId);
    const description = parent?.args['description'] ?? context.description;
    const meta: BackgroundAgentMetadata = {
      agentId: context.agentId,
      parentToolCallId: context.parentToolCallId,
      agentName: context.name,
      description: typeof description === 'string' ? description : undefined,
      model: this.modelDisplay(context.model),
      effort: this.subagentEffortDisplay(context.thinkingEffort),
      taskId: context.taskId,
    };
    this.backgroundAgentMetadata.set(context.agentId, meta);
    if (!this.backgroundStarts.has(key)) {
      this.backgroundStarts.add(key);
      this.appendBackgroundAgentEntry('started', meta);
    }
    this.deps.syncBackgroundAgentBadge();
  }

  private settle(
    context: SubagentRunContext,
    settlement: SubagentSettlement,
    options: { readonly taskTimedOut?: boolean } = {},
  ): void {
    const key = runKey(context.parentToolCallId, context.agentId);
    if (this.settledRuns.has(key)) return;
    this.settledRuns.add(key);
    const { agentId } = context;
    const prior = this.activityStore.get(agentId);
    const preservedSummary =
      prior !== undefined &&
      prior.status !== 'running' &&
      (prior.parentToolCallId === context.parentToolCallId || context.parentToolCallId.length === 0) &&
      settlement.outcome === 'completed' &&
      settlement.summary === undefined
        ? prior.resultSummary
        : undefined;
    const effectiveSettlement: SubagentSettlement =
      settlement.outcome === 'completed' && preservedSummary !== undefined
        ? { ...settlement, summary: preservedSummary }
        : settlement;
    this.rememberSubagent(context);
    const record = this.activityStore.get(agentId);

    if (effectiveSettlement.outcome === 'completed' && effectiveSettlement.summary === undefined) {
      this.summaryPendingRuns.add(key);
    }
    if (effectiveSettlement.outcome === 'completed' && preservedSummary === undefined) {
      this.activityStore.markCompleted(agentId, effectiveSettlement.summary);
    } else if (effectiveSettlement.outcome === 'failed') {
      this.activityStore.markFailed(agentId, effectiveSettlement.error);
    } else if (effectiveSettlement.outcome === 'cancelled') {
      this.activityStore.markCancelled(agentId);
    }
    this.pruneForegroundOnlyRecord(agentId);

    if (settlement.outcome === 'completed') {
      this.host.programStatus?.completeSubagent(agentId);
    } else if (settlement.outcome === 'failed') {
      this.host.programStatus?.failSubagent(agentId, settlement.error);
    } else {
      this.host.programStatus?.cancelSubagent(agentId);
    }

    const backgroundMeta = this.backgroundAgentMetadata.get(agentId);
    if (backgroundMeta !== undefined) {
      this.settleBackgroundAgent(agentId, backgroundMeta, effectiveSettlement, options.taskTimedOut === true);
    } else if (!context.runInBackground) {
      this.settleForegroundAgent(context, effectiveSettlement);
    }
    if (record !== undefined) this.deps.onSubagentSettled?.(record);
  }

  private settleBackgroundAgent(
    agentId: string,
    meta: BackgroundAgentMetadata,
    settlement: SubagentSettlement,
    taskTimedOut: boolean,
  ): void {
    const taskId =
      meta.taskId ??
      this.findAgentTaskId(agentId, meta, this.deps.backgroundTasks);
    this.backgroundAgentMetadata.delete(agentId);
    this.deps.syncBackgroundAgentBadge();

    if (taskId !== undefined && this.deps.backgroundTaskTranscriptedTerminal.has(taskId)) return;
    if (taskId !== undefined) this.deps.backgroundTaskTranscriptedTerminal.add(taskId);
    if (taskTimedOut) return;
    const phase: BackgroundAgentStatusPhase = settlement.outcome === 'completed'
      ? 'completed'
      : settlement.outcome === 'cancelled'
        ? 'killed'
        : 'failed';
    const extras = settlement.outcome === 'completed'
      ? (settlement.summary === undefined ? undefined : { resultSummary: settlement.summary })
      : settlement.outcome === 'failed'
        ? { error: settlement.error }
        : undefined;
    const entry = this.appendBackgroundAgentEntry(phase, meta, extras);
    if (taskId !== undefined) this.deps.backgroundTaskTerminalEntries.set(taskId, entry);
  }

  private settleForegroundAgent(context: SubagentRunContext, settlement: SubagentSettlement): void {
    const { parentToolCallId, agentId } = context;
    const cached = this.latestStatus.get(agentId);
    if (this.updateAgentSwarmProgress(parentToolCallId, (progress) => {
      if (settlement.outcome === 'completed') {
        progress.markCompleted(agentId, settlement.summary);
      } else if (settlement.outcome === 'failed') {
        this.markAgentSwarmFailedOrCancelled(progress, agentId, settlement.error);
      } else {
        progress.markCancelled(agentId);
      }
    })) {
      this.host.streamingUI.removeToolComponentIfInactive(parentToolCallId);
      return;
    }

    const tc = this.host.streamingUI.getToolComponent(parentToolCallId);
    if (tc !== undefined) {
      if (settlement.outcome === 'completed') {
        tc.onSubagentCompleted({
          contextTokens: settlement.contextTokens ?? cached?.contextTokens,
          usage: settlement.usage ?? cached?.usage,
          resultSummary: settlement.summary ?? '',
        });
      } else if (settlement.outcome === 'failed') {
        tc.onSubagentFailed({ error: settlement.error });
      } else {
        tc.onSubagentFailed({ error: t({ en: 'Aborted by the user', zh: '已手动中断' }) });
      }
    }
    this.host.streamingUI.removeToolComponentIfInactive(parentToolCallId);
  }

  private applySwarmSuspensions(
    toolCallId: string,
    entries: readonly { readonly agentId: string; readonly swarmIndex?: number; readonly reason: string }[],
  ): void {
    const previous = this.suspendedByToolCall.get(toolCallId) ?? new Set<string>();
    const current = new Set(entries.map((entry) => entry.agentId));
    for (const entry of entries) {
      this.updateAgentSwarmProgress(toolCallId, (progress) => {
        progress.markSuspended({
          agentId: entry.agentId,
          reason: entry.reason,
          swarmIndex: entry.swarmIndex,
        });
      });
    }
    for (const agentId of previous) {
      if (current.has(agentId)) continue;
      this.updateAgentSwarmProgress(toolCallId, (progress) => {
        progress.markStarted(agentId);
      });
    }
    this.suspendedByToolCall.set(toolCallId, current);
  }

  private settleUnreportedSwarmMembers(toolCallId: string, output: string, isError: boolean): void {
    const contexts = this.contextsForToolCall(toolCallId);
    if (contexts.length === 0) return;
    const failures = parseSwarmMemberOutcomes(output);
    for (const context of contexts) {
      const key = runKey(toolCallId, context.agentId);
      if (this.settledRuns.has(key)) continue;
      const entry = failures.get(context.agentId);
      if (entry !== undefined) {
        this.settle(context, entry);
      } else if (isError && isUserCancelledSubagentError(output)) {
        this.settle(context, { outcome: 'cancelled' });
      }
    }
  }

  private contextsForToolCall(toolCallId: string): SubagentRunContext[] {
    const contexts: SubagentRunContext[] = [];
    for (const [agentId, info] of this.subagentInfo) {
      if (info.parentToolCallId !== toolCallId) continue;
      const record = this.activityStore.get(agentId);
      const meta = this.backgroundAgentMetadata.get(agentId);
      contexts.push({
        agentId,
        parentToolCallId: toolCallId,
        name: info.name,
        runInBackground: info.runInBackground,
        swarmIndex: info.swarmIndex,
        description: record?.description ?? meta?.description,
        model: meta?.model,
      });
    }
    return contexts;
  }

  private hasTrackedForegroundRun(toolCallId: string): boolean {
    for (const info of this.subagentInfo.values()) {
      if (info.parentToolCallId === toolCallId && !info.runInBackground) return true;
    }
    return false;
  }

  private unlinkedContextFromResult(toolCallId: string, output: string): SubagentRunContext | undefined {
    const agentId = /^agent_id:[ \t]*(\S+)/m.exec(output)?.[1];
    if (agentId === undefined) return undefined;
    const parent = this.host.streamingUI.getActiveToolCall?.(toolCallId);
    return {
      agentId,
      parentToolCallId: toolCallId,
      name: stringArg(parent?.args, 'subagent_type') ?? 'subagent',
      runInBackground: parent?.args['run_in_background'] === true,
      description: stringArg(parent?.args, 'description'),
    };
  }

  private notifySurvey(context: SubagentRunContext): void {
    const key = runKey(context.parentToolCallId, context.agentId);
    if (this.reportedSurveyRuns.has(key)) return;
    this.reportedSurveyRuns.add(key);
    this.host.surveyController?.notifySubagentSpawned({
      parentToolCallId: context.parentToolCallId === '' ? undefined : context.parentToolCallId,
      swarmIndex: context.swarmIndex,
      model: context.model,
    });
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

  private pruneForegroundOnlyRecord(subagentId: string): void {
    if (this.backgroundAgentMetadata.has(subagentId)) return;
    for (const info of this.deps.backgroundTasks.values()) {
      if (info.kind === 'agent' && info.agentId === subagentId) return;
    }
    this.activityStore.drop(subagentId);
  }

  private modelDisplay(model: string | undefined): string | undefined {
    if (model === undefined) return undefined;
    return modelDisplayName(model, this.host.state.appState.availableModels[model]);
  }

  private subagentEffortDisplay(effort: string | undefined): string | undefined {
    if (effort === undefined || effort === 'off' || effort === 'on') return undefined;
    return effort;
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

  private showsAgentSwarmProgress(toolCallId: string): boolean {
    return this.host.state.appState.swarmMode || this.agentSwarmProgress.has(toolCallId);
  }

  private ensureStartedAgentSwarmProgress(parentToolCallId: string): void {
    if (this.agentSwarmProgress.has(parentToolCallId)) return;
    const toolCall = this.host.streamingUI.getActiveToolCall?.(parentToolCallId);
    if (toolCall?.name !== 'AgentSwarm') return;
    this.ensureAgentSwarmProgress(parentToolCallId, toolCall.args).markInputComplete();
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
      ui: this.host.state.ui,
    });
    progress.updateArgs(args, options);
    this.agentSwarmProgress.set(toolCallId, progress);
    this.host.streamingUI.finalizeLiveTextBuffers('tool');
    markTranscriptComponentTurnId(progress, this.host.streamingUI.getTurnContext().turnId);
    this.host.state.transcriptContainer.addChild(progress);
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
    const children = this.host.state.transcriptContainer.children;
    const index = children.indexOf(progress);
    if (index >= 0) {
      this.host.state.transcriptContainer.removeChild(progress);
    }
    this.host.updateActivityPane();
  }

  private agentSwarmGridHeightFrame:
    | { readonly columns: number; readonly rows: number; readonly value: number | undefined }
    | undefined;

  private agentSwarmGridHeight(): number | undefined {
    const { state } = this.host;
    const terminalRows = state.ui.terminal.rows;
    const terminalColumns = state.ui.terminal.columns;
    const frame = this.agentSwarmGridHeightFrame;
    if (
      frame !== undefined &&
      frame.columns === terminalColumns &&
      frame.rows === terminalRows
    ) {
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
    const component = this.host.streamingUI.getToolComponent(parentToolCallId);
    if (component !== undefined) return component;
    const toolCall = this.host.streamingUI.getActiveToolCall?.(parentToolCallId);
    if (toolCall === undefined) return undefined;
    this.host.streamingUI.onToolCallStart(toolCall);
    return this.host.streamingUI.getToolComponent(parentToolCallId);
  }

  private createStandaloneSubagentToolCall(context: SubagentRunContext) {
    if (context.parentToolCallId.length === 0) return undefined;
    const description = context.description ?? t({
      en: `Run ${context.name} agent`,
      zh: `运行 ${context.name} 智能体`,
    });
    const { turnId, step } = this.host.streamingUI.getTurnContext();
    const toolCall: ToolCallBlockData = {
      id: context.parentToolCallId,
      name: 'Agent',
      args: {
        description,
        subagent_type: context.name,
      },
      description,
      step,
      turnId,
    };
    this.host.streamingUI.onToolCallStart(toolCall);
    return this.host.streamingUI.getToolComponent(context.parentToolCallId);
  }

  private requestRender(): void {
    this.host.state.ui.requestRender();
  }
}

function isUserCancelledSubagentError(error: string): boolean {
  switch (error.trim()) {
    case 'Aborted by the user':
    case 'The user manually interrupted this subagent batch.':
    case 'The subagent was stopped before it finished by user.':
      return true;
    default:
      return false;
  }
}

function stringArg(args: Readonly<Record<string, unknown>> | undefined, key: string): string | undefined {
  const value = args?.[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function isAgentCall(name: string | undefined): boolean {
  return name === 'Agent' || name === 'AgentTool';
}

interface AgentTaskFields {
  readonly agentId: string;
  readonly description?: string;
  readonly subagentType?: string;
  readonly model?: string;
  readonly thinkingEffort?: string;
  readonly stopReason?: string;
  readonly timedOut?: boolean;
}

function readAgentTaskFields(fields: Readonly<Record<string, unknown>>): AgentTaskFields | undefined {
  const raw = fields['task'];
  if (raw === null || typeof raw !== 'object') return undefined;
  const task = raw as Record<string, unknown>;
  if (task['kind'] !== 'agent' || typeof task['agentId'] !== 'string') return undefined;
  return {
    agentId: task['agentId'],
    description: typeof task['description'] === 'string' ? task['description'] : undefined,
    subagentType: typeof task['subagentType'] === 'string' ? task['subagentType'] : undefined,
    model: typeof task['model'] === 'string' ? task['model'] : undefined,
    thinkingEffort: typeof task['thinkingEffort'] === 'string' ? task['thinkingEffort'] : undefined,
    stopReason: typeof task['stopReason'] === 'string' ? task['stopReason'] : undefined,
    timedOut: task['timedOut'] === true,
  };
}

function readSwarmSuspended(
  fields: Readonly<Record<string, unknown>>,
): { readonly agentId: string; readonly swarmIndex?: number; readonly reason: string }[] | undefined {
  const raw = fields['swarmSuspended'];
  if (!Array.isArray(raw)) return undefined;
  return raw.flatMap((entry) => {
    if (entry === null || typeof entry !== 'object') return [];
    const item = entry as Record<string, unknown>;
    if (typeof item['agentId'] !== 'string') return [];
    return [{
      agentId: item['agentId'],
      swarmIndex: typeof item['swarmIndex'] === 'number' ? item['swarmIndex'] : undefined,
      reason: typeof item['reason'] === 'string' ? item['reason'] : '',
    }];
  });
}

function isBackgroundStartOutput(output: string): boolean {
  return /^status:[ \t]*running\b/m.test(output) && /^automatic_notification:[ \t]*true\b/m.test(output);
}

function parseAgentSummary(output: string): string | undefined {
  const marker = output.indexOf('[summary]\n');
  if (marker < 0) return undefined;
  const rest = output.slice(marker + '[summary]\n'.length);
  const end = rest.search(/\nresume_hint:|\nnext_step:|\nnote:/);
  const summary = (end < 0 ? rest : rest.slice(0, end)).trim();
  return summary.length > 0 ? summary : undefined;
}

export function parseAgentToolResult(output: string, isError: boolean): SubagentSettlement {
  const stopReason = /^stop_reason:[ \t]*(\S+)/m.exec(output)?.[1];
  const status = /^status:[ \t]*(\S+)/m.exec(output)?.[1];
  const errorMatch = /^subagent error:[ \t]*(.+)$/m.exec(output)?.[1]?.trim();
  if (stopReason === 'cancelled' || (errorMatch !== undefined && isUserCancelledSubagentError(errorMatch))) {
    return { outcome: 'cancelled' };
  }
  if (!isError && (status === 'completed' || status === undefined)) {
    return { outcome: 'completed', summary: parseAgentSummary(output) };
  }
  return {
    outcome: 'failed',
    error: errorMatch ?? (status === undefined ? output.trim() || 'Subagent failed' : `Subagent ${status}`),
  };
}

function settlementFromToolUpdated(event: ToolUpdatedEvent, task: AgentTaskFields): SubagentSettlement {
  if (event.status === 'aborted' || (task.stopReason !== undefined && isUserCancelledSubagentError(task.stopReason))) {
    return { outcome: 'cancelled' };
  }
  if (event.status === 'failed' || task.timedOut === true) {
    return { outcome: 'failed', error: task.stopReason ?? (task.timedOut === true ? 'Agent timed out.' : 'Subagent failed') };
  }
  return { outcome: 'completed', summary: undefined };
}

function settlementFromTaskInfo(info: AgentBackgroundTaskInfo): SubagentSettlement {
  if (info.status === 'completed') {
    return { outcome: 'completed', summary: info.resultSummary };
  }
  if (isUserCancelledSubagentError(info.stopReason ?? '') || (info.status === 'killed' && info.stopReason === undefined)) {
    return { outcome: 'cancelled' };
  }
  return { outcome: 'failed', error: info.stopReason ?? info.resultSummary ?? (info.status === 'timed_out' ? 'Agent timed out.' : 'Subagent failed') };
}

export function parseSwarmMemberOutcomes(output: string): Map<string, SubagentSettlement> {
  const outcomes = new Map<string, SubagentSettlement>();
  for (const match of output.matchAll(/<subagent\b([^>]*?)(?:\/>|>([\s\S]*?)<\/subagent>)/g)) {
    const attrs = match[1] ?? '';
    const body = match[2] ?? '';
    const agentId = /\bagent_id="([^"]+)"/.exec(attrs)?.[1];
    const outcome = /\boutcome="([^"]+)"/.exec(attrs)?.[1];
    if (agentId === undefined || outcome === undefined) continue;
    if (outcome === 'completed') outcomes.set(agentId, { outcome: 'completed', summary: body || undefined });
    else if (outcome === 'aborted' || outcome === 'cancelled' || outcome === 'killed') {
      outcomes.set(agentId, { outcome: 'cancelled' });
    } else {
      outcomes.set(agentId, { outcome: 'failed', error: body || `Subagent ${outcome}` });
    }
  }
  return outcomes;
}
