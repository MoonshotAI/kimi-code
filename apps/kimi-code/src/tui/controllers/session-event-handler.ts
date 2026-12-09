import type {
  BackgroundTaskInfo,
  Event,
  GoalChange,
  Session,
  SessionMetaUpdatedEvent,
  TokenUsage,
} from '@moonshot-ai/kimi-code-sdk';
import {
  BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
  isBusinessMembershipRevokedCode,
  log,
} from '@moonshot-ai/kimi-code-sdk';
import type { Component, Focusable } from '@moonshot-ai/pi-tui';

import { revokeCliBusinessMembership } from '../utils/business-membership';

import type { BackgroundTasksMiniController } from './background-tasks-mini';
import type { DraftReviewActivityController } from './draft-review-activity';
import type { PromptOptimizerActivityController } from './prompt-optimizer-activity';

/** Narrowed event shapes consumed by the private handlers below. */
type StatusUpdatedEvent = Extract<Event, { type: 'agent.status.updated' }>;
type TurnStartedEvent = Extract<Event, { type: 'turn.started' }>;
type TurnEndedEvent = Extract<Event, { type: 'turn.ended' }>;
type TurnStepStartedEvent = Extract<Event, { type: 'turn.step.started' }>;
type TurnStepCompletedEvent = Extract<Event, { type: 'turn.step.completed' }>;
type TurnStepInterruptedEvent = Extract<Event, { type: 'turn.step.interrupted' }>;
type TurnStepRetryingEvent = Extract<Event, { type: 'turn.step.retrying' }>;
type TurnStepStreamResetEvent = Extract<Event, { type: 'turn.step.stream_reset' }>;
type CronFiredEvent = Extract<Event, { type: 'cron.fired' }>;
type ErrorEvent = Extract<Event, { type: 'error' }>;
type WarningEvent = Extract<Event, { type: 'warning' }>;
type GoalUpdatedEvent = Extract<Event, { type: 'goal.updated' }>;
type HookResultEvent = Extract<Event, { type: 'hook.result' }>;
type SkillActivatedEvent = Extract<Event, { type: 'skill.activated' }>;
type PluginCommandActivatedEvent = Extract<Event, { type: 'plugin_command.activated' }>;
type ThinkingDeltaEvent = Extract<Event, { type: 'thinking.delta' }>;
type AssistantDeltaEvent = Extract<Event, { type: 'assistant.delta' }>;
type ToolCallDeltaEvent = Extract<Event, { type: 'tool.call.delta' }>;
type ToolCallStartedEvent = Extract<Event, { type: 'tool.call.started' }>;
type ToolProgressEvent = Extract<Event, { type: 'tool.progress' }>;
type ToolResultEvent = Extract<Event, { type: 'tool.result' }>;
type CompactionStartedEvent = Extract<Event, { type: 'compaction.started' }>;
type CompactionCompletedEvent = Extract<Event, { type: 'compaction.completed' }>;
type CompactionCancelledEvent = Extract<Event, { type: 'compaction.cancelled' }>;
type BackgroundTaskEvent = Extract<
  Event,
  { type: 'background.task.started' | 'background.task.terminated' }
>;

import { t } from '#/i18n';
import { currentTheme } from '#/tui/theme';
import type { ColorToken } from '#/tui/theme';
import { openUrl } from '#/utils/open-url';
import {
  SYSTEM_RENDER_CLOCK,
  type RenderClock,
  type RenderTimerHandle,
} from '#/utils/render-clock';
import { formatStepDebugTiming } from '#/utils/usage/debug-timing';

import { createGoal as startGoalCommand } from '../commands/goal';
import { MoonLoader } from '../components/chrome/moon-loader';
import { buildGoalMarker } from '../components/messages/goal-markers';
import {
  HelloWorldModeMarkerComponent,
  HelloWorldStageMarkerComponent,
  type HelloWorldModeMarkerState,
} from '../components/messages/hello-world-markers';
import { StatusMessageComponent } from '../components/messages/status-message';
import {
  SwarmModeMarkerComponent,
  type SwarmModeMarkerState,
} from '../components/messages/swarm-markers';
import { errorReportHintLine } from '../constant/feedback';
import {
  getOauthLoginRequiredStartupNotice,
  OAUTH_LOGIN_REQUIRED_CODE,
} from '../constant/kimi-tui';
import {
  readGoalQueue,
  removeGoalQueueItem,
  restoreGoalQueueItem,
  type UpcomingGoal,
} from '../goal-queue-store';
import type { TUIState } from '../state';
import { sumTokenUsage } from '../types';
import type {
  AppState,
  LivePaneState,
  QueuedMessage,
  SkillActivationTrigger,
  ToolCallBlockData,
  ToolResultBlockData,
  TranscriptEntry,
} from '../types';
import { formatBackgroundTaskTranscript } from '../utils/background-task-status';
import { formatLocalizedError } from '../utils/error-display';
import {
  argsRecord,
  formatErrorMessage,
  serializeToolResultOutput,
  stringValue,
} from '../utils/event-payload';
import { buildGoalCompletionMessage } from '../utils/goal-completion';
import { formatHookResultMarkdown } from '../utils/hook-result-format';
import { McpOAuthAuthorizationUrlOpener } from '../utils/mcp-oauth';
import {
  formatMcpStartupStatusSummary,
  mcpServerStatusKey,
  type McpServerStatusSnapshot,
  selectMcpStartupStatusRows,
} from '../utils/mcp-server-status';
import { isTurnPromptEvent, isTurnSteerEvent, isUserSteerOrigin } from '../utils/steer-delivery';
import { nextTranscriptId } from '../utils/transcript-id';
import { isToolCallId } from '../utils/turn-timeline';
import type { BtwPanelController } from './btw-panel';
import type { StepCacheBreak } from './cache-hint-controller';
import { NotifyController } from './notify';
import { isPluginMcpToolName, PluginUpdateNotifier } from './plugin-update-notifier';
import type { StreamingUIController } from './streaming-ui';
import { SubAgentEventHandler } from './subagent-event-handler';
import type { SurveyController } from './survey-controller';
import type { TasksBrowserController } from './tasks-browser';

export interface SessionEventHost {
  state: TUIState;
  session: Session | undefined;
  aborted: boolean;
  authFlow?: {
    handleBusinessMembershipRevoked(
      workspaceNameFallback?: string,
      options?: { readonly useFallbackOnly?: boolean },
    ): Promise<void> | void;
    lastBusinessWorkspaceName?(): string | undefined;
  };
  sessionEventUnsubscribe: (() => void) | undefined;
  readonly streamingUI: StreamingUIController;
  readonly surveyController: SurveyController;
  readonly programStatus?: { setAuthRequired(required: boolean): void };

  requireSession(): Session;
  setAppState(patch: Partial<AppState>): void;
  patchLivePane(patch: Partial<LivePaneState>): void;
  resetLivePane(): void;
  showError(msg: string): void;
  showStatus(msg: string, color?: ColorToken): void;
  showNotice(title: string, detail?: string): void;
  refreshEnvironmentSlot(): Promise<void>;
  updateActivityPane(): void;
  /** One-row live status above the input box for an in-flight Ctrl+P rewrite. */
  readonly promptOptimizerActivity: PromptOptimizerActivityController;
  /** One-row live status above the input box for an in-flight draft review. */
  readonly draftReviewActivity: DraftReviewActivityController;
  track(event: string, props?: Record<string, unknown>): void;
  recordSessionActivity(): void;
  noteStepUsage(usage: TokenUsage | undefined, cacheBreak?: StepCacheBreak): void;
  /** Folds one completed step into the readout. The decode window comes from
   *  the engine (first and last token-bearing part) rather than from a clock
   *  read here: only `llm.streaming.part` sees every part, including the
   *  tool-call argument deltas that never reach the host event stream. */
  noteStepCacheStats(
    usage: TokenUsage | undefined,
    window: { llmFirstTokenOffsetMs?: number; llmLastTokenOffsetMs?: number },
  ): void;
  noteSessionTurnStarted(): void;
  noteSessionStepCompleted(
    usage: TokenUsage | undefined,
    llmStreamDurationMs: number | undefined,
    llmFirstTokenLatencyMs: number | undefined,
  ): void;
  noteSessionToolCompleted(deltaMs: number): void;
  noteCompactionFinished(): void;
  handleTurnStarted?(event: Extract<Event, { type: 'turn.started' }>): void;
  handleTurnEnded?(event: Extract<Event, { type: 'turn.ended' }>): void;
  handleBackgroundTaskStatus?(info: BackgroundTaskInfo): void;
  mountEditorReplacement(panel: Component & Focusable, onDisplaced?: () => void): void;
  restoreEditor(): void;
  restoreInputText(text: string): void;
  appendTranscriptEntry(entry: TranscriptEntry, component?: Component): void;
  replaceTranscriptChild(previous: Component, next: Component, entry?: TranscriptEntry): boolean;
  removeTranscriptEntries(entries: readonly TranscriptEntry[]): void;
  moveTranscriptEntryToEnd(entry: TranscriptEntry): boolean;
  handleShellOutput(event: { commandId: string; update: { kind: string; text?: string } }): void;
  handleShellStarted(event: { commandId: string; taskId: string }): void;
  sendNormalUserInput(text: string): void;
  updateTerminalTitle(): void;
  sendQueuedMessage(session: Session, item: QueuedMessage): void;
  shiftQueuedMessage(): QueuedMessage | undefined;
  steerQueuedMessagesIntoRunningTurn(): void;
  acknowledgeSteerDelivery?(input: unknown, promptIds?: readonly string[]): void;
  acknowledgePromptQueued?(promptId: string): void;
  acknowledgeSteerTurnPrompt?(promptId: string | undefined, input: unknown, origin: unknown): void;
  acknowledgeSteerTurnStarted?(promptId?: string): void;
  releaseSteerDelivery?(promptId: string): void;
  lastCompactionTrigger: CompactionStartedEvent['trigger'] | undefined;
  autoCompactionSerial: number;
  completedCompactionSerial: number;
  handleTurnStarted?(event: TurnStartedEvent): void;
  handleTurnEnded?(event: TurnEndedEvent): void;
  handlePromptPredictionTurnEnded?(event: TurnEndedEvent): void;
  handlePromptPredictionIdle?(): void;
  readonly btwPanelController: BtwPanelController;
  readonly tasksBrowserController: TasksBrowserController;
  readonly backgroundTasksMiniController?: BackgroundTasksMiniController;
}

/**
 * Estimate token count from text content. Matches the heuristic the token
 * estimator has always used: ASCII chars ≈ 4/token, non-ASCII (CJK,
 * emoji) ≈ 1/token.
 */
function estimateTokensFromText(text: string): number {
  let ascii = 0;
  let nonAscii = 0;
  for (const ch of text) {
    if (ch.charCodeAt(0) < 128) ascii++;
    else nonAscii++;
  }
  return Math.ceil(ascii / 4 + nonAscii);
}

export type SessionEventTimers = Pick<RenderClock, 'setTimeout' | 'clearTimeout'>;

export class SessionEventHandler {
  readonly notifications: NotifyController;
  readonly subAgentEventHandler: SubAgentEventHandler;
  private readonly pluginUpdateNotifier: PluginUpdateNotifier;

  constructor(
    private readonly host: SessionEventHost,
    pluginUpdateNotifier?: PluginUpdateNotifier,
    private readonly timers: SessionEventTimers = SYSTEM_RENDER_CLOCK,
  ) {
    this.notifications = new NotifyController(host.state);
    this.subAgentEventHandler = new SubAgentEventHandler(host, {
      backgroundTasks: this.backgroundTasks,
      backgroundTaskTranscriptedTerminal: this.backgroundTaskTranscriptedTerminal,
      backgroundTaskTerminalEntries: this.backgroundTaskTerminalEntries,
      syncBackgroundAgentBadge: () => {
        this.syncBackgroundTaskBadge();
      },
    });
    this.pluginUpdateNotifier =
      pluginUpdateNotifier ??
      new PluginUpdateNotifier({
        getSession: () => this.host.session,
        workDir: host.state.appState.workDir,
        notify: (message) => {
          this.host.showStatus(message, 'warning');
        },
      });
  }

  // Runtime state – owned by this handler, reset between sessions.
  backgroundTasks: Map<string, BackgroundTaskInfo> = new Map();
  backgroundTaskTranscriptedTerminal: Set<string> = new Set();
  private backgroundTaskTerminalEntries: Map<string, TranscriptEntry> = new Map();

  seenSkillActivationIds: Set<string> = new Set();
  renderedPluginCommandActivationIds: Set<string> = new Set();
  renderedMcpServerStatusKeys: Map<string, string> = new Map();
  mcpServerStatusSpinners: Map<string, { spinner: MoonLoader; entry: TranscriptEntry }> = new Map();
  mcpServers: Map<string, McpServerStatusSnapshot> = new Map();
  private goalCompletionAwaitingClear = false;
  private goalCompletionTurnEnded = false;
  private currentTurnHasAssistantText = false;
  private turnHadAssistantTextBeforeStep = false;
  private pluginCommandTurns: Map<string, string> = new Map();
  private pluginMcpToolsUsedInTurn: Set<string> = new Set();
  /** `tool.call.started` timestamps for the footer tool-duration stat; entries
   *  are removed when the matching `tool.result` arrives. */
  private toolStartTimes: Map<string, number> = new Map();
  private pendingModelBlockedFallback: GoalChange | undefined;
  private queuedGoalPromotionPending = false;
  private queuedGoalPromotionInFlight = false;
  private queuedGoalPromotionTimer: RenderTimerHandle | undefined;
  private stepRetryAttemptTimer: RenderTimerHandle | undefined;

  resetRuntimeState(): void {
    this.backgroundTasks.clear();
    this.backgroundTaskTranscriptedTerminal.clear();
    this.backgroundTaskTerminalEntries.clear();
    this.subAgentEventHandler.resetRuntimeState();
    this.notifications.reset();
    this.seenSkillActivationIds.clear();
    this.renderedPluginCommandActivationIds.clear();
    this.renderedMcpServerStatusKeys.clear();
    this.mcpServers.clear();
    this.goalCompletionAwaitingClear = false;
    this.goalCompletionTurnEnded = false;
    this.currentTurnHasAssistantText = false;
    this.turnHadAssistantTextBeforeStep = false;
    this.pluginCommandTurns.clear();
    this.pluginMcpToolsUsedInTurn.clear();
    this.pendingModelBlockedFallback = undefined;
    this.queuedGoalPromotionPending = false;
    this.queuedGoalPromotionInFlight = false;
    this.clearQueuedGoalPromotionTimer();
    // Clear the retry timer AND the stale `stepRetry` appState — switching
    // sessions mid-backoff must not leave the previous session's countdown.
    this.clearStepRetry();
    this.stopAllMcpServerStatusSpinners();
  }

  clearAgentSwarmProgress(): void {
    this.subAgentEventHandler.clearAgentSwarmProgress();
  }

  hasActiveAgentSwarmToolCall(): boolean {
    return this.subAgentEventHandler.hasActiveAgentSwarmToolCall();
  }

  syncAgentSwarmActivitySpinner(spinner: MoonLoader | undefined): void {
    this.subAgentEventHandler.syncAgentSwarmActivitySpinner(spinner);
  }

  startSubscription(): void {
    const { host } = this;
    const session = host.requireSession();
    const sendQueued = (item: QueuedMessage): void => {
      host.sendQueuedMessage(session, item);
    };
    host.sessionEventUnsubscribe?.();
    const mcpOAuthOpener = new McpOAuthAuthorizationUrlOpener(openUrl);
    const { sessionId } = host.state.appState;
    host.sessionEventUnsubscribe = session.onEvent((event) => {
      if (host.aborted) return;
      if (event.sessionId !== sessionId) return;
      if (event.type === 'tool.progress') {
        mcpOAuthOpener.handleToolProgress(event);
      }
      this.handleEvent(event, sendQueued);
    });
    void this.syncMcpServerStatusSnapshot(session);
  }

  async syncMcpServerStatusSnapshot(session: Session): Promise<void> {
    const { host } = this;
    let servers: readonly McpServerStatusSnapshot[];
    try {
      servers = await session.listMcpServers();
    } catch (error) {
      if (host.session !== session || host.aborted) return;
      const message = error instanceof Error ? error.message : String(error);
      host.showError(t('tui.statusMessages.failedToSyncMcp', { message }));
      return;
    }
    if (host.session !== session || host.state.appState.sessionId !== session.id) return;

    const visible = selectMcpStartupStatusRows(servers);
    const visibleNames = new Set(visible.map((server) => server.name));
    for (const server of visible) {
      if (this.renderedMcpServerStatusKeys.has(server.name)) continue;
      this.renderMcpServerStatus(server);
    }

    this.mcpServers.clear();
    for (const server of servers) {
      this.mcpServers.set(server.name, server);
    }
    const hidden: McpServerStatusSnapshot[] = [];
    for (const server of servers) {
      if (visibleNames.has(server.name)) continue;
      if (this.renderedMcpServerStatusKeys.has(server.name)) continue;
      this.renderedMcpServerStatusKeys.set(server.name, mcpServerStatusKey(server));
      hidden.push(server);
    }
    const summary = formatMcpStartupStatusSummary(servers);
    host.setAppState({ mcpServersSummary: summary || null });
  }

  handleEvent(event: Event, sendQueued: (item: QueuedMessage) => void): void {
    if ('origin' in event && event.origin === 'shellCommand') return;
    this.notifications.handleEvent(event);
    if (this.subAgentEventHandler.routeChildAgentEvent(event)) return;

    if ('turnId' in event && event.turnId !== undefined) {
      this.host.streamingUI.setTurnId(String(event.turnId));
    }

    const rawEvent: object = event;
    if (isTurnSteerEvent(rawEvent)) {
      if (isUserSteerOrigin(rawEvent)) {
        this.host.acknowledgeSteerDelivery?.(rawEvent.input, rawEvent.promptIds);
      }
      return;
    }
    if (isTurnPromptEvent(rawEvent)) {
      this.host.acknowledgeSteerTurnPrompt?.(rawEvent.promptId, rawEvent.input, rawEvent.origin);
      return;
    }

    switch (event.type) {
      case 'turn.started':
        this.handleTurnBegin(event);
        break;
      case 'turn.ended':
        this.handleTurnEnd(event, sendQueued);
        break;
      case 'prompt.queued': this.host.acknowledgePromptQueued?.(event.promptId); break;
      case 'prompt.completed':
        this.handlePromptCompleted(event);
        break;
      case 'turn.step.started':
        this.handleStepBegin(event);
        break;
      case 'turn.step.interrupted':
        this.handleStepInterrupted(event);
        break;
      case 'turn.step.completed':
        this.handleStepCompleted(event);
        break;
      case 'turn.step.retrying':
        this.handleStepRetrying(event);
        break;
      case 'turn.step.stream_reset':
        this.handleStepStreamReset(event);
        break;
      case 'tool.progress':
        this.handleToolProgress(event);
        break;
      case 'shell.output':
        this.host.handleShellOutput(event);
        break;
      case 'shell.started':
        this.host.handleShellStarted(event);
        break;
      case 'assistant.delta':
        this.handleAssistantDelta(event);
        break;
      case 'hook.result':
        this.handleHookResult(event);
        break;
      case 'thinking.delta':
        this.handleThinkingDelta(event);
        break;
      case 'tool.call.started':
        this.handleToolCall(event);
        break;
      case 'tool.call.delta':
        this.handleToolCallDelta(event);
        break;
      case 'tool.result':
        this.handleToolResult(event);
        break;
      case 'agent.status.updated':
        this.handleStatusUpdate(event);
        break;
      case 'session.meta.updated':
        this.handleSessionMetaChanged(event);
        break;
      case 'goal.updated':
        this.handleGoalUpdated(event);
        break;
      case 'skill.activated':
        this.handleSkillActivated(event);
        break;
      case 'plugin_command.activated':
        this.handlePluginCommandActivated(event);
        break;
      case 'error':
        this.handleSessionError(event);
        break;
      case 'warning':
        this.handleSessionWarning(event);
        break;
      case 'compaction.started':
        this.handleCompactionBegin(event);
        break;
      case 'compaction.completed':
        this.handleCompactionEnd(event, sendQueued);
        break;
      case 'compaction.blocked':
        break;
      case 'compaction.cancelled':
        this.handleCompactionCancel(event, sendQueued);
        break;
      case 'subagent.spawned':
        this.host.surveyController.notifySubagentSpawned(event);
        this.subAgentEventHandler.handleLifecycleEvent(event);
        break;
      case 'subagent.started':
      case 'subagent.suspended':
      case 'subagent.completed':
      case 'subagent.failed':
      case 'subagent.cancelled':
        this.subAgentEventHandler.handleLifecycleEvent(event);
        break;
      case 'background.task.started':
      case 'background.task.terminated':
        this.handleBackgroundTaskEvent(event);
        break;
      case 'cron.fired':
        this.handleCronFired(event);
        break;
      case 'environment.status.changed':
        void this.host.refreshEnvironmentSlot();
        break;
      case 'mcp.server.status':
        this.renderMcpServerStatus(event.server);
        break;
      case 'tool.list.updated':
        break;
      default:
        break;
    }
  }

  stopAllMcpServerStatusSpinners(): void {
    for (const { spinner } of this.mcpServerStatusSpinners.values()) {
      spinner.stop();
    }
    this.mcpServerStatusSpinners.clear();
  }

  // ---------------------------------------------------------------------------
  // Private handlers
  // ---------------------------------------------------------------------------

  private handleTurnBegin(event: TurnStartedEvent): void {
    this.host.streamingUI.timeline.turnStarted();
    this.host.acknowledgeSteerTurnStarted?.(event.promptId);
    this.host.handleTurnStarted?.(event);
    this.currentTurnHasAssistantText = false;
    this.turnHadAssistantTextBeforeStep = false;
    if (event.origin?.kind === 'plugin_command') {
      this.pluginCommandTurns.set(String(event.turnId), event.origin.pluginId);
    } else {
      this.host.noteSessionTurnStarted();
    }
    if (event.origin?.kind === 'task') {
      this.host.streamingUI.backgroundNotificationTurnIds.add(String(event.turnId));
      this.anchorTaskNotificationTurn(event.origin.taskId, event.origin.status);
    }
    this.clearAgentSwarmProgress();
    this.host.streamingUI.resetToolUi();
    this.host.streamingUI.setStep(0);
    this.host.patchLivePane({
      mode: 'waiting',
      pendingApproval: null,
      pendingQuestion: null,
    });
    this.host.setAppState({
      streamingPhase: 'waiting',
      streamingStartTime: Date.now(),
    });
  }

  private handleCronFired(event: CronFiredEvent): void {
    this.host.streamingUI.flushNow();
    this.host.appendTranscriptEntry({
      id: nextTranscriptId(),
      kind: 'cron',
      turnId: this.host.streamingUI.getTurnContext().turnId,
      renderMode: 'plain',
      content: event.prompt,
      cronData: {
        jobId: event.origin.jobId,
        cron: event.origin.cron,
        recurring: event.origin.recurring,
        coalescedCount: event.origin.coalescedCount,
        stale: event.origin.stale,
      },
    });
  }

  private handleTurnEnd(event: TurnEndedEvent, sendQueued: (item: QueuedMessage) => void): void {
    this.host.streamingUI.timeline.turnEnded(event.reason === 'completed' ? 'completed' : 'stopped');
    this.host.handleTurnEnded?.(event);
    this.host.streamingUI.flushNow();
    this.clearStepRetry();
    if (event.reason === 'cancelled') {
      this.markActiveAgentSwarmsCancelled();
    }
    // Aborted foreground subagents emit no completed/failed lifecycle event
    // (v2 suppresses it for aborts), so their activity records would linger
    // until the session reset — prune them when the owning turn ends.
    this.subAgentEventHandler.dropForegroundOnlyActivityRecords();
    // A tool interrupted by the turn end (abort, max_tokens without result)
    // would otherwise leave a stale start timestamp that a later same-id
    // result could match — drop the whole map at the turn boundary.
    this.toolStartTimes.clear();
    if (event.reason === 'failed' && event.error?.code === 'provider.filtered') {
      this.host.showStatus(t('tui.statusMessages.turnStoppedFiltered'), 'error');
    }
    if (event.reason === 'blocked') {
      this.host.showStatus(t('tui.statusMessages.turnStoppedBlocked'), 'error');
    }
    this.host.streamingUI.resetToolUi();
    this.host.streamingUI.finalizeTurn(sendQueued, event.continuation);
    this.host.handlePromptPredictionTurnEnded?.(event);
    this.host.recordSessionActivity();
    this.renderPendingModelBlockedFallback();
    this.currentTurnHasAssistantText = false;
    this.goalCompletionTurnEnded = true;
    // Plugin usage is reported once the whole turn's output has ended — but a
    // cancelled turn cut the output short, so skip the notice there.
    const reportPluginUsage = event.reason !== 'cancelled';
    const pluginCommandPluginId = this.pluginCommandTurns.get(String(event.turnId));
    if (pluginCommandPluginId !== undefined) {
      this.pluginCommandTurns.delete(String(event.turnId));
      if (reportPluginUsage) {
        void this.pluginUpdateNotifier.handlePluginCommandCompleted(pluginCommandPluginId);
      }
    }
    if (reportPluginUsage) {
      for (const toolName of this.pluginMcpToolsUsedInTurn) {
        void this.pluginUpdateNotifier.handleMcpToolCompleted(toolName);
      }
    }
    this.pluginMcpToolsUsedInTurn.clear();
    this.scheduleQueuedGoalPromotion();
    if (this.host.state.appState.streamingPhase === 'idle') {
      this.host.handlePromptPredictionIdle?.();
    }
  }

  private handlePromptCompleted(event: Extract<Event, { type: 'prompt.completed' }>): void {
    // A steer the engine rejected before consuming it never reaches turn.steer
    // or turn.started, so its entry would stay faded for the rest of the
    // session without this release.
    if (event.reason === 'blocked' || event.reason === 'failed') {
      this.host.releaseSteerDelivery?.(event.promptId);
    }
  }

  private handleStepBegin(event: TurnStepStartedEvent): void {
    this.turnHadAssistantTextBeforeStep = this.currentTurnHasAssistantText;
    this.host.streamingUI.timeline.abandonUnstarted();
    this.host.streamingUI.flushNow();
    this.host.streamingUI.setStep(event.step);
    this.host.streamingUI.resetToolUi();
    this.host.streamingUI.finalizeLiveTextBuffers('waiting');
    this.host.patchLivePane({
      mode: 'waiting',
      pendingApproval: null,
      pendingQuestion: null,
    });
    this.host.setAppState({
      streamingPhase: 'waiting',
      streamingStartTime: Date.now(),
    });
  }

  private handleStepCompleted(event: TurnStepCompletedEvent): void {
    this.host.streamingUI.timeline.abandonUnstarted();
    this.host.streamingUI.flushNow();
    this.clearStepRetry();
    this.host.noteStepUsage(event.usage, event.cacheBreak);
    this.host.noteStepCacheStats(event.usage, {
      llmFirstTokenOffsetMs: event.llmFirstTokenOffsetMs,
      llmLastTokenOffsetMs: event.llmLastTokenOffsetMs,
    });
    this.host.noteSessionStepCompleted(
      event.usage,
      event.llmStreamDurationMs,
      event.llmFirstTokenLatencyMs,
    );
    this.maybeShowDebugTiming(event);

    if (event.providerFinishReason === 'filtered') {
      this.host.showNotice(
        t('tui.statusMessages.policyBlocked'),
        t('tui.statusMessages.outputFiltered', {
          reason: event.rawFinishReason ?? 'content_filter',
        }),
      );
      return;
    }

    if (event.finishReason !== 'max_tokens') return;

    const truncatedCount = this.host.streamingUI.markStepTruncated(
      String(event.turnId),
      event.step,
    );

    const title =
      truncatedCount > 0
        ? t('tui.statusMessages.maxTokensTruncated')
        : t('tui.statusMessages.maxTokensNoToolCall');
    const detail = this.isAnthropicSessionActive()
      ? t('tui.statusMessages.maxTokensHint')
      : undefined;
    this.host.showNotice(title, detail);
  }

  private handleStepRetrying(event: TurnStepRetryingEvent): void {
    this.host.streamingUI.timeline.abandonUnstarted();
    // The failure may arrive mid-stream, after thinking/assistant deltas have
    // parked the pane in `thinking`/`composing` — drive it back to waiting so
    // the retry label and detail actually render during the backoff.
    this.host.patchLivePane({ mode: 'waiting' });
    this.host.setAppState({
      streamingPhase: 'waiting',
      stepRetry: {
        nextAttempt: event.nextAttempt,
        maxAttempts: event.maxAttempts,
        delayMs: event.delayMs,
        errorName: event.errorName,
        errorMessage: event.errorMessage,
        statusCode: event.statusCode,
        phase: 'backoff',
      },
    });
    // Both engines sleep for `delayMs` before the next attempt runs, but only
    // v2 re-emits `turn.step.started` for it — flip the phase on a timer so the
    // stale countdown drops on the legacy engine too.
    this.clearStepRetryAttemptTimer();
    this.stepRetryAttemptTimer = this.timers.setTimeout(() => {
      this.stepRetryAttemptTimer = undefined;
      const retry = this.host.state.appState.stepRetry;
      if (retry === null) return;
      this.host.setAppState({ stepRetry: { ...retry, phase: 'attempt' } });
    }, event.delayMs);
  }

  private handleStepStreamReset(_event: TurnStepStreamResetEvent): void {
    this.host.streamingUI.discardStepOutput();
    this.currentTurnHasAssistantText = this.turnHadAssistantTextBeforeStep;
    this.host.patchLivePane({ mode: 'waiting' });
    this.host.setAppState({ streamingPhase: 'waiting' });
  }

  private clearStepRetry(): void {
    this.clearStepRetryAttemptTimer();
    if (this.host.state.appState.stepRetry === null) return;
    this.host.setAppState({ stepRetry: null });
  }

  clearStepRetryAttemptTimer(): void {
    if (this.stepRetryAttemptTimer !== undefined) {
      this.timers.clearTimeout(this.stepRetryAttemptTimer);
      this.stepRetryAttemptTimer = undefined;
    }
  }

  private maybeShowDebugTiming(event: TurnStepCompletedEvent): void {
    if (process.env['KIMI_CODE_DEBUG'] !== '1') return;
    const text = formatStepDebugTiming(event);
    if (text === undefined) return;
    this.host.appendTranscriptEntry({
      id: nextTranscriptId(),
      kind: 'status',
      turnId: String(event.turnId),
      renderMode: 'plain',
      content: text,
    });
  }

  private markActiveAgentSwarmsCancelled(): void {
    this.subAgentEventHandler.markActiveAgentSwarmsCancelled();
  }

  private isAnthropicSessionActive(): boolean {
    const { state } = this.host;
    const model = state.appState.availableModels[state.appState.model];
    if (model === undefined) return false;
    if (model.protocol === 'anthropic') return true;
    return state.appState.availableProviders[model.provider]?.type === 'anthropic';
  }

  private handleStepInterrupted(event: TurnStepInterruptedEvent): void {
    this.host.streamingUI.timeline.abandonUnstarted();
    this.host.streamingUI.flushNow();
    this.clearStepRetry();
    this.host.streamingUI.resetToolUi();
    this.host.streamingUI.finalizeLiveTextBuffers('idle');
    const reason = event.reason;
    if (reason === 'error' || reason === 'steered') return;
    if (reason === 'aborted' || reason === undefined || reason === '') {
      this.markActiveAgentSwarmsCancelled();
      if (event.message === undefined || event.message === '') {
        this.host.showStatus(t('tui.statusMessages.interruptedByUser'), 'error');
      } else {
        this.host.showError(event.message);
      }
      return;
    }
    this.host.showError(
      reason === 'max_steps'
        ? t('tui.statusMessages.stepMaxSteps')
        : t('tui.statusMessages.stepInterrupted', { reason }),
    );
  }

  private handleThinkingDelta(event: ThinkingDeltaEvent): void {
    const { state, streamingUI } = this.host;
    // Encrypted / redacted reasoning (e.g. Kimi over the Anthropic-compatible
    // protocol) streams thinking deltas whose visible text is empty — only an
    // opaque signature rides along. Models also occasionally stream whitespace-
    // only thinking (e.g. a single space). Such deltas carry nothing to render,
    // so switching into the `thinking` pane mode here would stop the "waiting"
    // moon spinner while no ThinkingComponent is ever created (it needs visible
    // text), leaving a blank, spinner-less gap until the first real text/tool
    // token arrives. Keep the moon up until actual thinking text shows up.
    if (event.delta.trim().length === 0 && !streamingUI.hasThinkingDraft()) return;
    if (streamingUI.hasStreamingBlock()) streamingUI.finalizeAssistantStream();
    streamingUI.timeline.thinkingDelta(event.delta);
    streamingUI.appendThinkingDelta(event.delta);
    this.host.patchLivePane({ mode: 'idle' });
    if (state.appState.streamingPhase !== 'thinking') {
      streamingUI.resetPendingOutputTokens();
      this.host.setAppState({
        streamingPhase: 'thinking',
        streamingStartTime: Date.now(),
        outputTokens: 0,
      });
    }
    streamingUI.addOutputTokens(estimateTokensFromText(event.delta));
    streamingUI.scheduleFlush();
  }

  private handleAssistantDelta(event: AssistantDeltaEvent): void {
    const { state, streamingUI } = this.host;
    streamingUI.timeline.textDelta();
    if (streamingUI.hasThinkingDraft()) {
      streamingUI.flushThinkingToTranscript('idle');
    }

    if (event.delta.trim().length > 0) {
      this.currentTurnHasAssistantText = true;
      this.pendingModelBlockedFallback = undefined;
    }
    streamingUI.appendAssistantDelta(event.delta);

    this.host.patchLivePane({
      mode: 'idle',
      pendingApproval: null,
      pendingQuestion: null,
    });
    if (state.appState.streamingPhase !== 'composing') {
      streamingUI.resetPendingOutputTokens();
      this.host.setAppState({
        streamingPhase: 'composing',
        streamingStartTime: Date.now(),
        outputTokens: 0,
      });
    }
    streamingUI.addOutputTokens(estimateTokensFromText(event.delta));
    streamingUI.scheduleFlush();
  }

  private handleHookResult(event: HookResultEvent): void {
    this.host.streamingUI.timeline.outputEnded();
    this.host.streamingUI.flushNow();
    if (this.host.streamingUI.hasThinkingDraft()) {
      this.host.streamingUI.flushThinkingToTranscript('idle');
    }
    this.host.streamingUI.finalizeAssistantStream();
    if (event.content.trim().length > 0) {
      this.currentTurnHasAssistantText = true;
      this.pendingModelBlockedFallback = undefined;
    }
    this.host.appendTranscriptEntry({
      id: nextTranscriptId(),
      kind: 'assistant',
      turnId: String(event.turnId),
      renderMode: 'markdown',
      content: formatHookResultMarkdown(event),
    });
    this.host.patchLivePane({
      mode: 'idle',
      pendingApproval: null,
      pendingQuestion: null,
    });
  }

  private handleToolCall(event: ToolCallStartedEvent): void {
    const { streamingUI } = this.host;
    if (isToolCallId(event.toolCallId)) streamingUI.timeline.callStarted(event.toolCallId, event.name);
    this.host.surveyController.notifyToolCallStarted(event.toolCallId, event.name);
    streamingUI.flushNow();
    this.toolStartTimes.set(event.toolCallId, Date.now());
    const { turnId, step } = streamingUI.getTurnContext();
    const toolCall: ToolCallBlockData = {
      id: event.toolCallId,
      name: event.name,
      args: argsRecord(event.args),
      description: event.description,
      display: event.display,
      step,
      turnId,
    };
    streamingUI.registerToolCall(toolCall);
    if (event.name === 'AgentSwarm') {
      this.subAgentEventHandler.handleAgentSwarmToolCallStarted(event.toolCallId, toolCall.args);
    }
    this.host.patchLivePane({
      mode: 'tool',
      pendingApproval: null,
      pendingQuestion: null,
    });
  }

  private handleToolCallDelta(event: ToolCallDeltaEvent): void {
    if (!isToolCallId(event.toolCallId)) return;
    const { state, streamingUI } = this.host;
    streamingUI.timeline.callDelta(event.toolCallId, event.name);
    streamingUI.accumulateToolCallDelta(event.toolCallId, event.name, event.argumentsPart);
    const preview = streamingUI.getStreamingToolCallPreview(event.toolCallId);
    if (
      preview !== undefined &&
      (preview.name === 'AgentSwarm' ||
        this.subAgentEventHandler.hasAgentSwarmProgress(event.toolCallId))
    ) {
      this.subAgentEventHandler.handleAgentSwarmToolCallDelta(event.toolCallId, preview.args, {
        streamingArguments: preview.argumentsText,
      });
    }

    this.host.patchLivePane({
      mode: 'tool',
      pendingApproval: null,
      pendingQuestion: null,
    });
    if (state.appState.streamingPhase !== 'composing') {
      this.host.setAppState({ streamingPhase: 'composing', streamingStartTime: Date.now() });
    }
    streamingUI.scheduleFlush();
  }

  private handleToolProgress(event: ToolProgressEvent): void {
    // Input queued before the wait began would otherwise sit until the wait
    // returns; steering it now ends the wait so the model reads it first.
    if (this.host.streamingUI.markWaitForRunning(event.toolCallId)) {
      this.host.steerQueuedMessagesIntoRunningTurn();
    }
    const text = event.update.text;
    if (text === undefined || text.length === 0) return;
    const tc = this.host.streamingUI.getToolComponent(event.toolCallId);
    if (tc === undefined) return;
    if (event.update.kind === 'status') {
      tc.appendProgress(text, { replace: event.update.replace === true });
      return;
    }
    if (event.update.kind === 'stdout' || event.update.kind === 'stderr') {
      tc.appendLiveOutput(text);
    }
  }

  private handleToolResult(event: ToolResultEvent): void {
    const { streamingUI } = this.host;
    if (isToolCallId(event.toolCallId)) streamingUI.timeline.callResult(event.toolCallId);
    this.host.surveyController.notifyToolCallEnded(event.toolCallId);
    streamingUI.flushNow();
    this.clearStepRetry();
    const startMs = this.toolStartTimes.get(event.toolCallId);
    this.toolStartTimes.delete(event.toolCallId);
    if (startMs !== undefined && event.synthetic !== true) {
      this.host.noteSessionToolCompleted(Date.now() - startMs);
    }
    const resultData: ToolResultBlockData = {
      tool_call_id: event.toolCallId,
      output: serializeToolResultOutput(event.output),
      is_error: event.isError,
      synthetic: event.synthetic,
    };
    const matchedCall = streamingUI.completeToolResult(event.toolCallId, resultData);
    if (matchedCall !== undefined && isPluginMcpToolName(matchedCall.name)) {
      // Buffer plugin MCP usage for the turn; the update notice fires once the
      // whole turn's output has ended (see handleTurnEnd).
      this.pluginMcpToolsUsedInTurn.add(matchedCall.name);
    }
    this.subAgentEventHandler.handleAgentSwarmToolResult(
      event.toolCallId,
      resultData,
      event.isError === true,
    );
    this.host.patchLivePane({ mode: 'waiting' });
  }

  private handleStatusUpdate(event: StatusUpdatedEvent): void {
    const shouldRenderSwarmEnded =
      event.swarmMode === false &&
      this.host.state.appState.swarmMode &&
      this.host.state.swarmModeEntry === 'task';
    const shouldRenderHelloWorldEnded =
      event.helloWorldMode === false &&
      this.host.state.appState.helloWorldMode &&
      this.host.state.helloWorldModeEntry === 'task';
    const shouldRenderTowerGoalExit =
      event.towerMode === false &&
      this.host.state.appState.towerMode &&
      event.towerExitReason === 'mode-mutex';
    const patch: Partial<AppState> = {};
    if (event.contextTokens !== undefined) patch.contextTokens = event.contextTokens;
    if (event.maxContextTokens !== undefined) patch.maxContextTokens = event.maxContextTokens;
    if (event.contextUsage !== undefined) {
      patch.contextUsage = event.contextUsage;
    } else if (event.contextTokens !== undefined || event.maxContextTokens !== undefined) {
      // v2 status events carry contextTokens/maxContextTokens but never
      // contextUsage. Recompute the ratio from the post-patch token counts so
      // it cannot go stale and drift from them — the footer and the /usage
      // panel bar render this ratio while their texts recompute from the
      // counts, so a stale ratio shows as a bar/percentage mismatch.
      const tokens = patch.contextTokens ?? this.host.state.appState.contextTokens;
      const max = patch.maxContextTokens ?? this.host.state.appState.maxContextTokens;
      patch.contextUsage = max > 0 ? tokens / max : 0;
    }
    if (event.planMode !== undefined) patch.planMode = event.planMode;
    if (event.specMode !== undefined) patch.specMode = event.specMode;
    if (event.specGoal !== undefined) patch.specGoal = event.specGoal;
    if (event.specMode === true && event.specGoal === undefined) patch.specGoal = undefined;
    if (event.swarmMode !== undefined) patch.swarmMode = event.swarmMode;
    if (event.helloWorldMode !== undefined) patch.helloWorldMode = event.helloWorldMode;
    if (event.helloWorldStage !== undefined) patch.helloWorldStage = event.helloWorldStage;
    if (event.towerMode !== undefined) patch.towerMode = event.towerMode;
    if (event.specMode === false) {
      // Leaving spec mode invalidates the stage and the spec-goal phase: the
      // footer renders `spec:${stage}` / `spec-goal:${phase}` and a stale
      // value would label the next spec with the previous one's progress.
      patch.specStage = undefined;
      patch.specGoal = undefined;
    }
    if (event.helloWorldMode === false) {
      // Same reasoning as the spec stage: a stale hello-world stage would
      // relabel the next run with the previous one's progress.
      patch.helloWorldStage = undefined;
    }
    if (event.permission !== undefined) {
      patch.permissionMode = event.permission;
    }
    if (event.model !== undefined) patch.model = event.model;
    if (event.thinkingEffort !== undefined) patch.thinkingEffort = event.thinkingEffort;
    if (event.usage?.total !== undefined) {
      patch.cumulativeTokens = sumTokenUsage(event.usage.total);
    }
    const previousHelloWorldStage = this.host.state.appState.helloWorldStage;
    if (Object.keys(patch).length > 0) this.host.setAppState(patch);
    if (event.helloWorldStage !== undefined && event.helloWorldStage !== previousHelloWorldStage) {
      this.renderHelloWorldStageMarker(event.helloWorldStage);
    }
    if (event.swarmMode === false) {
      this.host.state.swarmModeEntry = undefined;
      if (shouldRenderSwarmEnded) {
        this.renderSwarmModeMarker('ended');
      }
    }
    if (event.helloWorldMode === false) {
      this.host.state.helloWorldModeEntry = undefined;
      if (shouldRenderHelloWorldEnded) {
        this.renderHelloWorldModeMarker('ended');
      }
    }
    if (shouldRenderTowerGoalExit) {
      this.host.state.transcriptContainer.addChild(
        new StatusMessageComponent(t('tui.statusMessages.towerGoalExit')),
      );
      this.host.state.ui.requestRender();
    }
  }

  private renderSwarmModeMarker(state: SwarmModeMarkerState): void {
    this.host.appendTranscriptEntry(
      {
        id: nextTranscriptId(),
        kind: 'status',
        turnId: undefined,
        renderMode: 'plain',
        content: state,
      },
      new SwarmModeMarkerComponent(state),
    );
  }

  private renderHelloWorldModeMarker(state: HelloWorldModeMarkerState): void {
    this.host.appendTranscriptEntry(
      {
        id: nextTranscriptId(),
        kind: 'status',
        turnId: undefined,
        renderMode: 'plain',
        content: state,
      },
      new HelloWorldModeMarkerComponent(state),
    );
  }

  private renderHelloWorldStageMarker(stage: string): void {
    this.host.appendTranscriptEntry(
      {
        id: nextTranscriptId(),
        kind: 'status',
        turnId: undefined,
        renderMode: 'plain',
        content: stage,
      },
      new HelloWorldStageMarkerComponent(stage),
    );
  }

  private handleGoalUpdated(event: GoalUpdatedEvent): void {
    this.host.setAppState({ goal: event.snapshot });
    if (event.snapshot === null && this.goalCompletionAwaitingClear) {
      this.goalCompletionAwaitingClear = false;
      this.queuedGoalPromotionPending = true;
      this.scheduleQueuedGoalPromotion();
    }
    if (event.snapshot === null) {
      this.pendingModelBlockedFallback = undefined;
    }
    const change = event.change;
    if (change === undefined) return;
    const { state } = this.host;

    // Completion -> the box disappears (snapshot cleared on the follow-up null
    // update) and a deterministic completion message lands in the transcript.
    // Resume renders the same text from the durable goal completion replay
    // record, so live and replayed completion cards stay identical.
    if (change.kind === 'completion' && event.snapshot !== null) {
      this.pendingModelBlockedFallback = undefined;
      this.goalCompletionAwaitingClear = true;
      this.goalCompletionTurnEnded = false;
      this.host.appendTranscriptEntry({
        id: nextTranscriptId(),
        kind: 'assistant',
        renderMode: 'markdown',
        content: buildGoalCompletionMessage(event.snapshot),
        goalCompletionData: true,
      });
      state.ui.requestRender();
      return;
    }

    // Lifecycle change (pause / resume / blocked) -> a low-profile,
    // ctrl+o-expandable marker.
    if (change.kind === 'lifecycle' && change.status === 'blocked') {
      void this.notifyQueuedGoalWaitingOnBlocked();
      if (change.actor === 'model' || change.reason === undefined) {
        this.pendingModelBlockedFallback = this.currentTurnHasAssistantText ? undefined : change;
        return;
      }
      this.pendingModelBlockedFallback = undefined;
    } else if (change.kind === 'lifecycle') {
      this.pendingModelBlockedFallback = undefined;
    }
    if (buildGoalMarker(change, state.transcriptContainer.toolOutputExpanded, change.actor) === null) return;
    this.host.appendTranscriptEntry({
      id: nextTranscriptId(),
      kind: 'goal',
      turnId: this.host.streamingUI.getTurnContext().turnId,
      renderMode: 'plain',
      content: '',
      goalData: { kind: 'lifecycle', change },
    });
  }

  private renderPendingModelBlockedFallback(): void {
    const change = this.pendingModelBlockedFallback;
    if (change === undefined) return;
    this.pendingModelBlockedFallback = undefined;
    const { state } = this.host;
    const modelChange: GoalChange = { ...change, actor: 'model' };
    if (buildGoalMarker(modelChange, state.transcriptContainer.toolOutputExpanded, 'model') === null) return;
    this.host.appendTranscriptEntry({
      id: nextTranscriptId(),
      kind: 'goal',
      turnId: this.host.streamingUI.getTurnContext().turnId,
      renderMode: 'plain',
      content: '',
      goalData: { kind: 'lifecycle', change: modelChange },
    });
  }

  private scheduleQueuedGoalPromotion(): void {
    if (!this.queuedGoalPromotionPending || !this.goalCompletionTurnEnded) return;
    if (this.queuedGoalPromotionInFlight) return;
    if (this.queuedGoalPromotionTimer !== undefined) return;
    this.queuedGoalPromotionTimer = this.timers.setTimeout(() => {
      this.queuedGoalPromotionTimer = undefined;
      if (!this.queuedGoalPromotionPending || !this.goalCompletionTurnEnded) return;
      if (this.queuedGoalPromotionInFlight) return;
      if (!this.isReadyForQueuedGoalPromotion()) {
        return;
      }
      this.queuedGoalPromotionInFlight = true;
      void this.promoteNextQueuedGoal()
        .then((complete) => {
          if (complete) {
            this.queuedGoalPromotionPending = false;
            this.goalCompletionTurnEnded = false;
            return;
          }
          this.goalCompletionTurnEnded = false;
        })
        .catch((error) => {
          // An unexpected failure must not surface as an unhandled rejection;
          // reset the pending state so a later turn can retry the promotion.
          this.queuedGoalPromotionPending = false;
          this.goalCompletionTurnEnded = false;
          log.error('Failed to promote queued goal', {
            error: error instanceof Error ? error.message : String(error),
          });
        })
        .finally(() => {
          this.queuedGoalPromotionInFlight = false;
          this.scheduleQueuedGoalPromotion();
        });
    }, 0);
  }

  private clearQueuedGoalPromotionTimer(): void {
    if (this.queuedGoalPromotionTimer === undefined) return;
    this.timers.clearTimeout(this.queuedGoalPromotionTimer);
    this.queuedGoalPromotionTimer = undefined;
  }

  requestQueuedGoalPromotion(): void {
    this.queuedGoalPromotionPending = true;
    this.goalCompletionTurnEnded = true;
    this.scheduleQueuedGoalPromotion();
  }

  retryQueuedGoalPromotion(): void {
    this.scheduleQueuedGoalPromotion();
  }

  private isReadyForQueuedGoalPromotion(session?: Session): boolean {
    return (
      (session === undefined || this.host.session === session) &&
      !this.host.aborted &&
      this.host.state.appState.streamingPhase === 'idle' &&
      !this.host.state.appState.isCompacting &&
      this.host.state.queuedMessages.length === 0 &&
      !this.host.state.queuedMessageDispatchPending
    );
  }

  private async promoteNextQueuedGoal(): Promise<boolean> {
    const { host } = this;
    const session = host.session;
    if (session === undefined || host.aborted) return true;

    let queue;
    try {
      queue = await readGoalQueue(session);
    } catch (error) {
      host.showError(
        t('tui.statusMessages.failedToReadUpcomingGoals', { error: formatErrorMessage(error) }),
      );
      return false;
    }
    if (host.session !== session || host.aborted) return true;

    const next = queue.goals[0];
    if (next === undefined) return true;

    if (!this.isReadyForQueuedGoalPromotion(session)) return false;

    const started = await startGoalCommand(
      host,
      { kind: 'create', objective: next.objective, replace: false },
      next.objective,
      {
        beforeSend: async () => {
          if (!this.isReadyForQueuedGoalPromotion(session)) {
            await this.cancelStartedQueuedGoal(session);
            return false;
          }
          try {
            await removeGoalQueueItem(session, { goalId: next.id });
          } catch (error) {
            host.showError(
              t('tui.statusMessages.queuedGoalRemoveFailed', { error: formatErrorMessage(error) }),
            );
            await this.cancelStartedQueuedGoal(session);
            return false;
          }
          if (this.isReadyForQueuedGoalPromotion(session)) {
            return true;
          }
          await this.restoreAndCancelStartedQueuedGoal(session, next);
          return false;
        },
        sendInput: (objective) => {
          host.sendQueuedMessage(session, { text: objective });
        },
      },
    );
    return started || host.session !== session || host.aborted;
  }

  private async restoreAndCancelStartedQueuedGoal(
    session: Session,
    goal: UpcomingGoal,
  ): Promise<void> {
    try {
      await restoreGoalQueueItem(session, goal);
    } catch (error) {
      this.host.showError(
        t('tui.statusMessages.queuedGoalRestoreFailed', { error: formatErrorMessage(error) }),
      );
    }
    await this.cancelStartedQueuedGoal(session);
  }

  private async cancelStartedQueuedGoal(session: Session): Promise<void> {
    try {
      await session.cancelGoal();
    } catch (error) {
      this.host.showError(
        t('tui.statusMessages.queuedGoalCancelFailed', { error: formatErrorMessage(error) }),
      );
    }
  }

  private async notifyQueuedGoalWaitingOnBlocked(): Promise<void> {
    const { host } = this;
    const session = host.session;
    if (session === undefined || host.aborted) return;

    let hasQueuedGoal = false;
    try {
      const queue = await readGoalQueue(session);
      hasQueuedGoal = queue.goals.length > 0;
    } catch (error) {
      log.warn('failed to read goal queue for blocked notice', { error: String(error) });
      return;
    }
    if (!hasQueuedGoal || host.session !== session || host.aborted) return;

    host.showNotice(t('tui.statusMessages.goalBlocked'), t('tui.statusMessages.goalBlockedDetail'));
  }

  private handleSessionMetaChanged(event: SessionMetaUpdatedEvent): void {
    const title = event.title ?? stringValue(event.patch?.['title']);
    if (title !== undefined) {
      this.host.setAppState({ sessionTitle: title });
      this.host.updateTerminalTitle();
    }
  }

  private handleSessionError(event: ErrorEvent): void {
    this.host.streamingUI.flushNow();
    this.host.streamingUI.resetToolUi();
    this.host.streamingUI.finalizeLiveTextBuffers('idle');
    if (
      isBusinessMembershipRevokedCode(event.details?.['providerErrorCode']) ||
      event.message === BUSINESS_MEMBERSHIP_REVOKED_MESSAGE
    ) {
      const message = revokeCliBusinessMembership(this.host, {
        clearFallback: () => {
          this.host.setAppState({ managedWorkspace: null });
          this.host.programStatus?.setAuthRequired(true);
        },
      });
      this.host.showError(message);
      return;
    }
    if (event.code === OAUTH_LOGIN_REQUIRED_CODE) {
      this.host.showError(getOauthLoginRequiredStartupNotice());
      return;
    }
    const formatted = formatLocalizedError(event);
    if (formatted.length > 0) {
      this.host.showError(formatted);
    }
    const sessionId = this.host.state.appState.sessionId;
    if (sessionId.length > 0 && formatted.length > 0) {
      this.host.showStatus(errorReportHintLine());
    }
  }

  private handleSessionWarning(event: WarningEvent): void {
    this.host.showStatus(
      t('tui.statusMessages.warningPrefix', { message: event.message }),
      'warning',
    );
  }

  private renderMcpServerStatus(server: McpServerStatusSnapshot): void {
    const key = mcpServerStatusKey(server);
    if (this.renderedMcpServerStatusKeys.get(server.name) === key) return;
    this.renderedMcpServerStatusKeys.set(server.name, key);
    this.mcpServers.set(server.name, server);
    const summary = formatMcpStartupStatusSummary([...this.mcpServers.values()]);
    this.host.setAppState({ mcpServersSummary: summary || null });

    switch (server.status) {
      case 'connected': {
        const message = t('tui.statusMessages.mcpServerConnected', {
          name: server.name,
          count: server.toolCount,
          transport: server.transport,
        });
        this.finalizeMcpServerStatusRow(server.name, message, 'success');
        return;
      }
      case 'failed': {
        const message =
          server.error !== undefined
            ? t('tui.statusMessages.mcpServerFailedWithError', {
                name: server.name,
                error: server.error,
              })
            : t('tui.statusMessages.mcpServerFailed', { name: server.name });
        this.finalizeMcpServerStatusRow(server.name, message, 'error');
        return;
      }
      case 'needs-auth': {
        const message = t('tui.statusMessages.mcpServerNeedsAuth', { name: server.name });
        this.finalizeMcpServerStatusRow(server.name, message, 'warning');
        return;
      }
      case 'disabled':
        this.finalizeMcpServerStatusRow(
          server.name,
          t('tui.statusMessages.mcpServerDisabled', { name: server.name }),
          'textMuted',
        );
        return;
      case 'removed':
        this.finalizeMcpServerStatusRow(
          server.name,
          t('tui.statusMessages.mcpServerRemoved', { name: server.name }),
          'textMuted',
        );
        return;
      case 'pending':
        this.showMcpServerStatusSpinner(server.name);
        return;
    }
  }

  private showMcpServerStatusSpinner(name: string): void {
    const { state } = this.host;
    const label = t('tui.statusMessages.mcpServerConnecting', { name });
    const existing = this.mcpServerStatusSpinners.get(name);
    if (existing !== undefined) {
      existing.spinner.setLabel(label);
      existing.entry.content = label;
      return;
    }
    const tint = (s: string): string => currentTheme.fg('textMuted', s);
    const spinner = new MoonLoader(state.ui, 'braille', tint, label);
    // Ownership: MoonLoader arms nothing by itself, so this controller starts the
    // frames here and ends them in `finalizeMcpServerStatusRow` — and, when the
    // session switches before a server ever settles, in
    // `stopAllMcpServerStatusSpinners`.
    spinner.start();
    const entry: TranscriptEntry = {
      id: nextTranscriptId(),
      kind: 'status',
      turnId: undefined,
      renderMode: 'plain',
      content: label,
    };
    this.mcpServerStatusSpinners.set(name, { spinner, entry });
    this.host.appendTranscriptEntry(entry, spinner);
  }

  private finalizeMcpServerStatusRow(name: string, message: string, color: ColorToken): void {
    const { state } = this.host;
    const tracked = this.mcpServerStatusSpinners.get(name);
    if (tracked === undefined) {
      this.host.showStatus(message, color);
      return;
    }
    tracked.spinner.stop();
    tracked.entry.content = message;
    tracked.entry.color = color;
    const status = new StatusMessageComponent(message, color);
    if (!this.host.replaceTranscriptChild(tracked.spinner, status, tracked.entry)) {
      this.host.appendTranscriptEntry(tracked.entry, status);
    }
    this.mcpServerStatusSpinners.delete(name);
    state.ui.requestRender();
  }

  private handleSkillActivated(event: SkillActivatedEvent): void {
    if (this.seenSkillActivationIds.has(event.activationId)) return;
    this.seenSkillActivationIds.add(event.activationId);
    if (event.trigger === 'user-slash') return;
    this.host.appendTranscriptEntry({
      id: nextTranscriptId(),
      kind: 'skill_activation',
      turnId: undefined,
      renderMode: 'plain',
      content: t('tui.statusMessages.activatedSkill', { skillName: event.skillName }),
      skillActivationId: event.activationId,
      skillName: event.skillName,
      skillArgs: event.skillArgs,
      // v2 declares `trigger` as a plain string; the engine only ever emits
      // the three `SkillActivationTrigger` values (see SkillActivationOrigin).
      skillTrigger: event.trigger as SkillActivationTrigger,
    });
  }

  private handlePluginCommandActivated(event: PluginCommandActivatedEvent): void {
    if (this.renderedPluginCommandActivationIds.has(event.activationId)) return;
    this.renderedPluginCommandActivationIds.add(event.activationId);
    this.host.appendTranscriptEntry({
      id: nextTranscriptId(),
      kind: 'plugin_command',
      turnId: undefined,
      renderMode: 'plain',
      content: `/${event.pluginId}:${event.commandName}`,
      pluginCommandData: {
        activationId: event.activationId,
        pluginId: event.pluginId,
        commandName: event.commandName,
        args: event.commandArgs,
        trigger: event.trigger,
      },
    });
  }

  private handleCompactionBegin(event: CompactionStartedEvent): void {
    this.host.lastCompactionTrigger = event.trigger;
    this.host.streamingUI.finalizeLiveTextBuffers(this.host.state.livePane.mode);
    this.host.setAppState({ isCompacting: true });
    this.host.streamingUI.beginCompaction(event.instruction);
  }

  private handleCompactionEnd(
    event: CompactionCompletedEvent,
    sendQueued: (item: QueuedMessage) => void,
  ): void {
    // Cancellations do not count: the context was not cut, so a queued
    // /compact must still fire.
    if (this.host.lastCompactionTrigger === 'auto') this.host.autoCompactionSerial += 1;
    this.host.completedCompactionSerial += 1;
    this.host.streamingUI.endCompaction(
      event.result.tokensBefore,
      event.result.tokensAfter,
      event.result.summary,
    );
    // A completed compaction just refreshed and shrank the cached context —
    // count it as activity so the next submit isn't judged against the
    // pre-compaction timestamp, and reset the cache-break baseline (the drop
    // is expected). Cancellations do neither: the context was not cut.
    this.host.recordSessionActivity();
    this.host.noteCompactionFinished();
    this.host.surveyController.notifyCompactionFinished();
    this.finishCompaction(sendQueued);
  }

  private handleCompactionCancel(
    _event: CompactionCancelledEvent,
    sendQueued: (item: QueuedMessage) => void,
  ): void {
    this.host.streamingUI.cancelCompaction();
    this.finishCompaction(sendQueued);
  }

  private finishCompaction(sendQueued: (item: QueuedMessage) => void): void {
    const hasActiveTurn = this.host.streamingUI.hasActiveTurn();
    if (!hasActiveTurn && !this.host.state.queuedMessageDispatchPending) {
      const next = this.host.shiftQueuedMessage();
      if (next !== undefined) {
        this.host.state.queuedMessageDispatchPending = true;
      }
      this.host.setAppState({
        isCompacting: false,
        streamingPhase: 'idle',
      });
      this.host.resetLivePane();
      if (next !== undefined) {
        this.timers.setTimeout(() => {
          this.host.state.queuedMessageDispatchPending = false;
          sendQueued(next);
        }, 0);
      }
    } else {
      this.host.setAppState({ isCompacting: false });
    }
    if (this.host.state.appState.streamingPhase === 'idle' && !this.host.state.queuedMessageDispatchPending) {
      this.host.handlePromptPredictionIdle?.();
    }
  }

  // ---------------------------------------------------------------------------
  // Background task lifecycle
  // ---------------------------------------------------------------------------

  private handleBackgroundTaskEvent(event: BackgroundTaskEvent): void {
    const { state } = this.host;
    const { info } = event;
    const previous = this.backgroundTasks.get(info.taskId);
    this.backgroundTasks.set(info.taskId, info);
    this.host.handleBackgroundTaskStatus?.(info);

    if (state.tasksBrowser?.selectedTaskId === info.taskId) {
      void this.host.tasksBrowserController.refreshOutputViewer({ silent: true });
    }
    if (state.tasksBrowserMini?.selectedTaskId === info.taskId) {
      void this.host.backgroundTasksMiniController?.refreshOutputViewer({ silent: true });
    }

    const isTerminal =
      info.status === 'completed' ||
      info.status === 'failed' ||
      info.status === 'timed_out' ||
      info.status === 'killed' ||
      info.status === 'lost';

    if (event.type === 'background.task.started') {
      if (info.kind === 'agent') {
        // A foreground subagent detached via Ctrl+B: flip its card to
        // `◐ backgrounded` so it doesn't look like it completed.
        this.host.streamingUI.markSubagentBackgrounded(info.agentId);
        this.syncBackgroundTaskBadge();
        this.host.tasksBrowserController.repaint();
        this.host.backgroundTasksMiniController?.repaint();
        return;
      }
      this.appendBackgroundTaskEntry(info);
      this.syncBackgroundTaskBadge();
      this.host.tasksBrowserController.repaint();
      this.host.backgroundTasksMiniController?.repaint();
      return;
    }

    if (event.type === 'background.task.terminated' && isTerminal) {
      if (info.kind === 'agent') {
        // The Agent tool's spawn-success ToolResult is not an error, so the
        // parent toolCall card would otherwise render `✓ Completed` for any
        // terminated bg agent — including `lost` / `failed` / `killed`.
        // Push the actual terminal status so the card matches reality.
        this.host.streamingUI.applyBackgroundTaskTerminalStatus({
          agentId: info.agentId,
          description: info.description,
          status: info.status,
        });
        // Stopped / timed-out agents terminate without a `subagent.failed`
        // event — mark the activity record here so the detail view does not
        // stay "running" forever. `subagent.completed` carries the result
        // summary and may land after this, so only fill still-running records.
        const agentId = info.agentId;
        if (agentId !== undefined) {
          const record = this.subAgentEventHandler.activityStore.get(agentId);
          if (record !== undefined && record.status === 'running') {
            if (info.status === 'completed') {
              this.subAgentEventHandler.activityStore.markCompleted(agentId);
            } else {
              this.subAgentEventHandler.activityStore.markFailed(agentId);
            }
          }
        }
      }
      if (!this.backgroundTaskTranscriptedTerminal.has(info.taskId)) {
        if (info.kind === 'process' || info.kind === 'question') {
          this.backgroundTaskTerminalEntries.set(info.taskId, this.appendBackgroundTaskEntry(info));
        }
        this.backgroundTaskTranscriptedTerminal.add(info.taskId);
      }
      this.syncBackgroundTaskBadge();
      this.host.tasksBrowserController.repaint();
      this.host.backgroundTasksMiniController?.repaint();
      return;
    }

    if (previous?.status !== info.status) {
      this.syncBackgroundTaskBadge();
    }
    this.host.tasksBrowserController.repaint();
    this.host.backgroundTasksMiniController?.repaint();
  }

  private appendBackgroundTaskEntry(info: BackgroundTaskInfo): TranscriptEntry {
    const status = formatBackgroundTaskTranscript(info);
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

  /**
   * Give a task-notification turn its own fold-segment boundary at turn start:
   * move the task's asynchronously mounted terminal card down to the turn,
   * or mount one now when none is mounted (e.g. it was trimmed). Without an
   * anchor the turn's end-of-turn fold would extend into the previous turn's
   * output and collapse its final answer into the step summary.
   */
  private anchorTaskNotificationTurn(taskId: string, status: BackgroundTaskInfo['status']): void {
    const mounted = this.backgroundTaskTerminalEntries.get(taskId);
    if (mounted !== undefined && this.host.moveTranscriptEntryToEnd(mounted)) return;
    const task = this.backgroundTasks.get(taskId);
    if (task === undefined) return;
    // An agent whose terminal lifecycle event landed before its task id was
    // known (e.g. a tower worker that finished before registerTask) mounted
    // its terminal card without registering it under the task id. Reuse that
    // card instead of mounting a duplicate.
    if (task.kind === 'agent') {
      const orphaned = this.findTerminalBackgroundAgentCard(task.agentId, taskId);
      if (orphaned !== undefined && this.host.moveTranscriptEntryToEnd(orphaned)) {
        this.backgroundTaskTerminalEntries.set(taskId, orphaned);
        return;
      }
    }
    const entry = this.appendBackgroundTaskEntry({ ...task, status });
    this.backgroundTaskTerminalEntries.set(taskId, entry);
    this.backgroundTaskTranscriptedTerminal.add(taskId);
  }

  /** The agent's latest mounted terminal (non-`started`) background card. */
  private findTerminalBackgroundAgentCard(
    agentId: string | undefined,
    taskId: string,
  ): TranscriptEntry | undefined {
    if (agentId === undefined) return undefined;
    return this.host.state.transcriptEntries.findLast((entry) => {
      const card = entry.backgroundAgentStatus;
      if (card?.agentId !== agentId || card.phase === 'started') return false;
      // A resumed background agent keeps its previous agentId, so the latest
      // matching card can belong to an earlier run. Never reuse a card that
      // is already registered under another task — mount our own instead.
      for (const [registeredTaskId, registered] of this.backgroundTaskTerminalEntries) {
        if (registered === entry && registeredTaskId !== taskId) return false;
      }
      return true;
    });
  }

  private syncBackgroundTaskBadge(): void {
    const { state } = this.host;
    let bashTasks = 0;
    let agentTasks = 0;
    for (const info of this.backgroundTasks.values()) {
      if (
        info.status === 'completed' ||
        info.status === 'failed' ||
        info.status === 'timed_out' ||
        info.status === 'killed' ||
        info.status === 'lost'
      ) {
        continue;
      }
      if (info.kind === 'agent') {
        agentTasks += 1;
      } else {
        bashTasks += 1;
      }
    }
    state.footer.setBackgroundCounts({ bashTasks, agentTasks });
    state.ui.requestRender();
  }
}
