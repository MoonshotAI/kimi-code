import type { Component, Focusable } from '@moonshot-ai/pi-tui';
import type {
  AgentStatusUpdatedEvent,
  AssistantDeltaEvent,
  BackgroundTaskInfo,
  BackgroundTaskStartedEvent,
  BackgroundTaskTerminatedEvent,
  CompactionCancelledEvent,
  CompactionCompletedEvent,
  CompactionScheduleChangedEvent,
  CompactionStartedEvent,
  CronFiredEvent,
  ErrorEvent,
  Event,
  GoalChange,
  GoalUpdatedEvent,
  HookResultEvent,
  Session,
  SessionMetaUpdatedEvent,
  SkillActivatedEvent,
  PluginCommandActivatedEvent,
  ThinkingDeltaEvent,
  ToolCallDeltaEvent,
  ToolCallStartedEvent,
  ToolUpdatedEvent,
  ToolResultEvent,
  TurnEndedEvent,
  TurnStartedEvent,
  TurnStepCompletedEvent,
  TurnStepInterruptedEvent,
  TurnStepRetryingEvent,
  TurnStepStartedEvent,
  TurnStepStreamResetEvent,
  WarningEvent,
} from '@moonshot-ai/kimi-code-sdk';

import { MoonLoader } from '../components/chrome/moon-loader';
import { buildGoalMarker } from '../components/messages/goal-markers';
import { StatusMessageComponent } from '../components/messages/status-message';
import {
  SwarmModeMarkerComponent,
  type SwarmModeMarkerState,
} from '../components/messages/swarm-markers';
import {
  BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
  isBusinessMembershipRevokedCode,
} from '@moonshot-ai/kimi-code-sdk/lite';

import {
  ERROR_STATUS_PREFIX,
  OAUTH_LOGIN_REQUIRED_CODE,
  OAUTH_LOGIN_REQUIRED_STARTUP_NOTICE,
  PROMPT_HOOK_BLOCKED_TURN_STOPPED_NOTICE,
  PROVIDER_FILTERED_TURN_STOPPED_NOTICE,
  TURN_INTERRUPTED_BY_USER_NOTICE,
} from '../constant/kimi-tui';
import { buildGoalCompletionMessage } from '../utils/goal-completion';
import { revokeCliBusinessMembership } from '../utils/business-membership';
import { isRejectedManagedLoginError } from '../utils/login-rejected';
import {
  argsRecord,
  formatErrorPayload,
  formatErrorMessage,
  serializeToolResultOutput,
  stringValue,
} from '../utils/event-payload';
import { hasDetachableForegroundTaskFields } from '../utils/foreground-task';
import {
  readGoalQueue,
  removeGoalQueueItem,
  restoreGoalQueueItem,
  type UpcomingGoal,
} from '../goal-queue-store';
import { formatBackgroundTaskTranscript } from '../utils/background-task-status';
import { formatHookResultMarkdown } from '../utils/hook-result-format';
import { McpOAuthAuthorizationUrlOpener } from '../utils/mcp-oauth';
import {
  formatMcpStartupStatusSummary,
  mcpServerStatusKey,
  type McpServerStatusSnapshot,
  selectMcpStartupStatusRows,
} from '../utils/mcp-server-status';
import { t } from '#/tui/i18n';
import { openUrl } from '#/utils/open-url';
import { currentTheme } from '#/tui/theme';
import type { ColorToken } from '#/tui/theme';
import { errorReportHintLine } from '../constant/feedback';
import { formatStepDebugTiming } from '#/utils/usage/debug-timing';
import { isTurnPromptEvent, isTurnSteerEvent, isUserSteerOrigin } from '../utils/steer-delivery';
import { toolStatusText } from '../utils/tool-status-text';
import { nextTranscriptId } from '../utils/transcript-id';
import { isToolCallId } from '../utils/turn-timeline';
import type { BtwPanelController } from './btw-panel';
import { isPluginMcpToolName, PluginUpdateNotifier } from './plugin-update-notifier';
import type { StreamingUIController } from './streaming-ui';
import type { ProgramStatusController } from './program-status';
import type { SurveyController } from './survey-controller';
import type { TasksBrowserController } from './tasks-browser';
import { SubAgentEventHandler } from './subagent-event-handler';
import { NotifyController } from './notify';
import {
  sumTokenUsage,
  type AppState,
  type LivePaneState,
  type QueuedMessage,
  type ToolCallBlockData,
  type ToolResultBlockData,
  type TranscriptEntry,
} from '../types';
import type { TUIState } from '../tui-state';
import { createGoal as startGoalCommand } from '../commands/goal';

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
  readonly programStatus?: ProgramStatusController;

  requireSession(): Session;
  setAppState(patch: Partial<AppState>): void;
  patchLivePane(patch: Partial<LivePaneState>): void;
  resetLivePane(): void;
  showError(msg: string): void;
  showStatus(msg: string, color?: ColorToken): void;
  showNotice(title: string, detail?: string): void;
  refreshPluginCommands(session?: Session): Promise<void>;
  refreshEnvironmentSlot(): Promise<void>;
  updateActivityPane(): void;
  updateQueueDisplay?(): void;
  drainQueueIfIdle?(): void;
  track(event: string, props?: Record<string, unknown>): void;
  recordSessionActivity(): void;
  noteCompactionFinished(): void;
  handleCompactionCancelled?(): void;
  handleBackgroundTaskStatus?(info: BackgroundTaskInfo): void;
  mountEditorReplacement(panel: Component & Focusable): void;
  restoreEditor(): void;
  restoreInputText(text: string): void;
  appendTranscriptEntry(entry: TranscriptEntry): void;
  moveTranscriptEntryToEnd(entry: TranscriptEntry): boolean;
  handleShellOutput(event: { commandId: string; update: { kind: string; text?: string } }): void;
  handleShellStarted(event: { commandId: string; taskId: string }): void;
  sendNormalUserInput(text: string): void;
  updateTerminalTitle(): void;
  sendQueuedMessage(session: Session, item: QueuedMessage): void;
  shiftQueuedMessage(): QueuedMessage | undefined;
  steerQueuedMessagesIntoRunningTurn(): void;
  acknowledgePromptQueued?(promptId: string): void;
  acknowledgePromptSubmitted?(promptId: string): void;
  settlePromptBeforeTurn?(promptId: string): boolean;
  withdrawBlockedPrompt?(promptId: string): void;
  notePromptTurnStarted?(promptId?: string): void;
  acknowledgeSteerDelivery?(input: unknown, promptIds?: readonly string[]): void;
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
  readonly surveyController: SurveyController;
}

export class SessionEventHandler {
  readonly notifications: NotifyController;
  readonly subAgentEventHandler: SubAgentEventHandler;
  private readonly pluginUpdateNotifier: PluginUpdateNotifier;

  constructor(
    private readonly host: SessionEventHost,
    pluginUpdateNotifier?: PluginUpdateNotifier,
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
        reloadPlugins: async () => host.session?.reloadPlugins(),
        refreshPluginCommands: async () => host.refreshPluginCommands(host.session),
        notify: (message) => {
          this.host.showStatus(message, 'warning');
        },
      });
  }

  backgroundTasks: Map<string, BackgroundTaskInfo> = new Map();
  backgroundTaskTranscriptedTerminal: Set<string> = new Set();
  private backgroundTaskTerminalEntries: Map<string, TranscriptEntry> = new Map();

  seenSkillActivationIds: Set<string> = new Set();
  renderedPluginCommandActivationIds: Set<string> = new Set();
  renderedMcpServerStatusKeys: Map<string, string> = new Map();
  mcpServerStatusSpinners: Map<string, MoonLoader> = new Map();
  mcpServers: Map<string, McpServerStatusSnapshot> = new Map();
  private goalCompletionAwaitingClear = false;
  private goalCompletionTurnEnded = false;
  private currentTurnHasAssistantText = false;
  private turnHadAssistantTextBeforeStep = false;
  private pluginCommandTurns: Map<string, string> = new Map();
  private pluginMcpToolsUsedInTurn: Set<string> = new Set();
  private pendingModelBlockedFallback: GoalChange | undefined;
  private compactionFailed = false;
  private queuedGoalPromotionPending = false;
  private queuedGoalPromotionInFlight = false;
  private queuedGoalPromotionTimer: ReturnType<typeof setTimeout> | undefined;
  private stepRetryAttemptTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly toolStatuses = new Map<string, string>();

  resetRuntimeState(): void {
    this.backgroundTasks.clear();
    this.backgroundTaskTranscriptedTerminal.clear();
    this.backgroundTaskTerminalEntries.clear();
    this.subAgentEventHandler.resetRuntimeState();
    this.notifications.reset();
    this.toolStatuses.clear();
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
    this.compactionFailed = false;
    this.queuedGoalPromotionPending = false;
    this.queuedGoalPromotionInFlight = false;
    this.clearQueuedGoalPromotionTimer();
    this.clearStepRetryAttemptTimer();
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
      if (event.type === 'tool.updated') {
        mcpOAuthOpener.handleToolUpdated(event);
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
      host.showError(
        t({
          en: `Failed to sync MCP server status: ${message}`,
          zh: `同步 MCP 服务器状态失败：${message}`,
        }),
      );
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
    this.refreshMcpServersSummary();
  }

  refreshMcpServersSummary(): void {
    const summary = formatMcpStartupStatusSummary([...this.mcpServers.values()]);
    this.host.setAppState({ mcpServersSummary: summary || null });
  }

  handleEvent(event: Event, sendQueued: (item: QueuedMessage) => void): void {
    if ('origin' in event && event.origin === 'shellCommand') return;
    this.notifications.handleEvent(event);
    if (event.type === 'background.task.started' || event.type === 'background.task.terminated') {
      this.host.handleBackgroundTaskStatus?.(event.info);
    }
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
      case 'prompt.queued': this.host.acknowledgePromptQueued?.(event.promptId); break;
      case 'prompt.submitted': this.host.acknowledgePromptSubmitted?.(event.promptId); break;
      case 'prompt.aborted': this.handlePromptAborted(event, sendQueued); break;
      case 'turn.started':
        this.host.notePromptTurnStarted?.(event.promptId);
        this.handleTurnBegin(event);
        break;
      case 'turn.ended': this.handleTurnEnd(event, sendQueued); break;
      case 'prompt.completed': this.handlePromptCompleted(event); break;
      case 'turn.step.started': this.handleStepBegin(event); break;
      case 'turn.step.interrupted': this.handleStepInterrupted(event); break;
      case 'turn.step.completed': this.handleStepCompleted(event); break;
      case 'turn.step.retrying': this.handleStepRetrying(event); break;
      case 'turn.step.stream_reset': this.handleStepStreamReset(event); break;
      case 'tool.updated': this.handleToolUpdated(event); break;
      case 'shell.output': this.host.handleShellOutput(event); break;
      case 'shell.started': this.host.handleShellStarted(event); break;
      case 'assistant.delta': this.handleAssistantDelta(event); break;
      case 'hook.result': this.handleHookResult(event); break;
      case 'thinking.delta': this.handleThinkingDelta(event); break;
      case 'tool.call.started': this.handleToolCall(event); break;
      case 'tool.call.delta': this.handleToolCallDelta(event); break;
      case 'tool.result': this.handleToolResult(event); break;
      case 'agent.status.updated': this.handleStatusUpdate(event); break;
      case 'session.meta.updated': this.handleSessionMetaChanged(event); break;
      case 'goal.updated': this.handleGoalUpdated(event); break;
      case 'skill.activated': this.handleSkillActivated(event); break;
      case 'plugin_command.activated': this.handlePluginCommandActivated(event); break;
      case 'error': this.handleSessionError(event); break;
      case 'warning': this.handleSessionWarning(event); break;
      case 'compaction.started': this.handleCompactionBegin(event); break;
      case 'compaction.completed': this.handleCompactionEnd(event, sendQueued); break;
      case 'compaction.blocked': break;
      case 'compaction.schedule_changed': this.handleCompactionScheduleChanged(event, sendQueued); break;
      case 'compaction.cancelled': this.handleCompactionCancel(event, sendQueued); break;
      case 'subagent.spawned':
        this.host.surveyController.notifySubagentSpawned(event);
        this.subAgentEventHandler.handleLifecycleEvent(event); break;
      case 'subagent.started':
      case 'subagent.suspended':
        this.subAgentEventHandler.handleLifecycleEvent(event); break;
      case 'subagent.completed':
      case 'subagent.failed':
      case 'subagent.cancelled': {
        const record = this.subAgentEventHandler.activityStore.get(event.subagentId);
        this.subAgentEventHandler.handleLifecycleEvent(event);
        if (record !== undefined && this.host.state.tasksBrowser !== undefined) {
          this.host.tasksBrowserController.onSubagentSettled(record);
        }
        break;
      }
      case 'background.task.started':
      case 'background.task.terminated':
        this.handleBackgroundTaskEvent(event); break;
      case 'cron.fired': this.handleCronFired(event); break;
      case 'environment.status.changed': void this.host.refreshEnvironmentSlot(); break;
      case 'mcp.server.status': this.renderMcpServerStatus(event.server); break;
      case 'tool.list.updated': break;
      default: break;
    }
  }

  stopAllMcpServerStatusSpinners(): void {
    for (const spinner of this.mcpServerStatusSpinners.values()) {
      spinner.stop();
    }
    this.mcpServerStatusSpinners.clear();
  }

  private handleTurnBegin(event: TurnStartedEvent): void {
    this.host.streamingUI.timeline.turnStarted();
    this.host.acknowledgeSteerTurnStarted?.(event.promptId);
    this.host.handleTurnStarted?.(event);
    this.currentTurnHasAssistantText = false;
    if (event.origin?.kind === 'plugin_command') {
      this.pluginCommandTurns.set(String(event.turnId), event.origin.pluginId);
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

  private handlePromptAborted(
    event: Extract<Event, { type: 'prompt.aborted' }>,
    sendQueued: (item: QueuedMessage) => void,
  ): void {
    if (this.host.settlePromptBeforeTurn?.(event.promptId) !== true) return;
    this.host.releaseSteerDelivery?.(event.promptId);
    this.host.showStatus(t(TURN_INTERRUPTED_BY_USER_NOTICE), 'error');
    this.host.streamingUI.settlePromptWithoutTurn(sendQueued);
  }

  private handlePromptCompleted(event: Extract<Event, { type: 'prompt.completed' }>): void {
    if (event.reason === 'blocked' || event.reason === 'failed') {
      this.host.releaseSteerDelivery?.(event.promptId);
    }
  }

  private settleUnrecordedPrompts(event: TurnEndedEvent): void {
    const promptIds = event.promptIds;
    for (const promptId of promptIds ?? []) this.host.withdrawBlockedPrompt?.(promptId);
    if (event.reason === 'failed' && promptIds !== undefined && promptIds.length > 0) {
      const message =
        event.error?.message ?? t({ en: 'Prompt hook failed', zh: '提示词 Hook 运行失败' });
      this.host.programStatus?.failRequest(message);
      this.host.showStatus(`${t(ERROR_STATUS_PREFIX)}${message}`, 'error');
      return;
    }
    if (event.reason !== 'blocked' || promptIds?.length === 0) return;
    this.host.programStatus?.failRequest(
      event.error?.message ??
        t({ en: 'Turn blocked by a prompt hook', zh: '本轮被提示词 Hook 拦截' }),
    );
    this.host.showStatus(t(PROMPT_HOOK_BLOCKED_TURN_STOPPED_NOTICE), 'error');
  }

  private handleTurnEnd(event: TurnEndedEvent, sendQueued: (item: QueuedMessage) => void): void {
    this.host.streamingUI.timeline.turnEnded(event.reason === 'completed' ? 'completed' : 'stopped');
    this.host.handleTurnEnded?.(event);
    this.host.streamingUI.flushNow();
    this.clearStepRetry();
    if (event.reason === 'cancelled') {
      this.markActiveAgentSwarmsCancelled();
    }
    this.subAgentEventHandler.dropForegroundOnlyActivityRecords();
    if (event.reason === 'failed' && event.error?.code === 'provider.filtered') {
      this.host.showStatus(t(PROVIDER_FILTERED_TURN_STOPPED_NOTICE), 'error');
    }
    this.settleUnrecordedPrompts(event);
    this.host.streamingUI.resetToolUi();
    this.host.streamingUI.finalizeTurn();
    this.host.handlePromptPredictionTurnEnded?.(event);
    this.host.recordSessionActivity();
    this.renderPendingModelBlockedFallback();
    this.currentTurnHasAssistantText = false;
    this.goalCompletionTurnEnded = true;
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
    if (event.continuation !== undefined && event.continuation !== 'turn') {
      this.host.streamingUI.finalizeContinuation(sendQueued, event.continuation, event.turnId);
      this.host.handlePromptPredictionIdle?.();
    }
  }

  private handleStepBegin(event: TurnStepStartedEvent): void {
    this.host.streamingUI.timeline.abandonUnstarted();
    this.host.streamingUI.flushNow();
    this.host.streamingUI.setStep(event.step);
    this.turnHadAssistantTextBeforeStep = this.currentTurnHasAssistantText;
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
    this.host.recordSessionActivity();
    this.maybeShowDebugTiming(event);

    if (event.providerFinishReason === 'filtered') {
      this.host.showNotice(
        t({
          en: 'Provider safety policy blocked the response.',
          zh: '供应商的安全策略拦截了回复。',
        }),
        t({
          en: `The model output was filtered (${event.rawFinishReason ?? 'content_filter'}).`,
          zh: `模型输出被过滤（${event.rawFinishReason ?? 'content_filter'}）。`,
        }),
      );
      return;
    }

    if (event.finishReason !== 'truncated') return;

    const truncatedCount = this.host.streamingUI.markStepTruncated(
      String(event.turnId),
      event.step,
    );

    const title =
      truncatedCount > 0
        ? t({
            en: 'Model hit max_tokens — tool call was truncated before it could run.',
            zh: '模型输出达到 max_tokens 上限，工具调用被截断，没有执行。',
          })
        : t({
            en: 'Model hit max_tokens — no tool call was emitted.',
            zh: '模型输出达到 max_tokens 上限，没有发出工具调用。',
          });
    const detail = this.isAnthropicSessionActive()
      ? t({
          en: 'If this limit is wrong for your model, set `max_output_size` on the model alias in your kimi-code config.',
          zh: '如果这个上限不适合你的模型，在 kimi-code 配置中给该模型别名设置 `max_output_size`。',
        })
      : undefined;
    this.host.showNotice(title, detail);
  }

  private handleStepStreamReset(event: TurnStepStreamResetEvent): void {
    if (event.step !== this.host.streamingUI.getTurnContext().step) return;
    this.host.streamingUI.discardStepOutput();
    this.currentTurnHasAssistantText = this.turnHadAssistantTextBeforeStep;
  }

  private handleStepRetrying(event: TurnStepRetryingEvent): void {
    this.host.streamingUI.timeline.abandonUnstarted();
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
    this.clearStepRetryAttemptTimer();
    this.stepRetryAttemptTimer = setTimeout(() => {
      this.stepRetryAttemptTimer = undefined;
      const retry = this.host.state.appState.stepRetry;
      if (retry === null) return;
      this.host.setAppState({ stepRetry: { ...retry, phase: 'attempt' } });
    }, event.delayMs);
  }

  private clearStepRetry(): void {
    this.clearStepRetryAttemptTimer();
    if (this.host.state.appState.stepRetry === null) return;
    this.host.setAppState({ stepRetry: null });
  }

  clearStepRetryAttemptTimer(): void {
    if (this.stepRetryAttemptTimer !== undefined) {
      clearTimeout(this.stepRetryAttemptTimer);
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
        this.host.showStatus(t(TURN_INTERRUPTED_BY_USER_NOTICE), 'error');
      } else {
        this.host.showError(event.message);
      }
      return;
    }
    this.host.showError(
      reason === 'max_steps'
        ? t({
            en: 'reached per-turn step limit (max_steps)',
            zh: '已达到单轮步数上限（max_steps）',
          })
        : t({ en: `step interrupted (${reason})`, zh: `步骤已中断（${reason}）` }),
    );
  }

  private handleThinkingDelta(event: ThinkingDeltaEvent): void {
    const { state, streamingUI } = this.host;
    if (event.delta.trim().length === 0 && !streamingUI.hasThinkingDraft()) return;
    streamingUI.timeline.thinkingDelta(event.delta);
    streamingUI.appendThinkingDelta(event.delta);
    this.host.patchLivePane({ mode: 'idle' });
    if (state.appState.streamingPhase !== 'thinking') {
      this.host.setAppState({ streamingPhase: 'thinking', streamingStartTime: Date.now() });
    }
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
      this.host.setAppState({ streamingPhase: 'composing', streamingStartTime: Date.now() });
    }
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
      hookResult: true,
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
      (preview.name === 'AgentSwarm' || this.subAgentEventHandler.hasAgentSwarmProgress(event.toolCallId))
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

  private handleToolUpdated(event: ToolUpdatedEvent): void {
    if (event.fields['wait'] !== undefined && this.host.streamingUI.markTaskOutputWaitRunning(event.toolCallId)) {
      this.host.steerQueuedMessagesIntoRunningTurn();
    }
    this.syncForegroundTaskState(event);
    const tc = this.host.streamingUI.getToolComponent(event.toolCallId);
    if (tc === undefined) return;
    if (event.output !== undefined) {
      if (event.output.text.length > 0) tc.appendLiveOutput(event.output.text);
      return;
    }
    const status = toolStatusText(event.fields);
    if (status === undefined || this.toolStatuses.get(event.toolCallId) === status) return;
    this.toolStatuses.set(event.toolCallId, status);
    tc.appendProgress(status, { replace: event.fields['statusReplace'] === true });
  }

  private syncForegroundTaskState(event: ToolUpdatedEvent): void {
    if (
      hasDetachableForegroundTaskFields(event.fields) &&
      event.status === 'running' &&
      !event.detached
    ) {
      if (this.host.streamingUI.markForegroundTaskRunning(event.toolCallId)) {
        this.host.updateActivityPane();
      }
      return;
    }
    if (event.detached || event.status !== 'running') {
      if (this.host.streamingUI.clearForegroundTaskRunning(event.toolCallId)) {
        this.host.updateActivityPane();
      }
    }
  }

  private handleToolResult(event: ToolResultEvent): void {
    const { streamingUI } = this.host;
    if (isToolCallId(event.toolCallId)) streamingUI.timeline.callResult(event.toolCallId);
    this.toolStatuses.delete(event.toolCallId);
    this.host.surveyController.notifyToolCallEnded(event.toolCallId);
    streamingUI.flushNow();
    this.clearStepRetry();
    const resultData: ToolResultBlockData = {
      tool_call_id: event.toolCallId,
      output: serializeToolResultOutput(event.output),
      is_error: event.isError,
      synthetic: event.synthetic,
    };
    const matchedCall = streamingUI.completeToolResult(event.toolCallId, resultData);
    if (matchedCall !== undefined && isPluginMcpToolName(matchedCall.name)) {
      this.pluginMcpToolsUsedInTurn.add(matchedCall.name);
    }
    this.subAgentEventHandler.handleAgentSwarmToolResult(
      event.toolCallId,
      resultData,
      event.isError === true,
    );
    if (this.host.state.appState.streamingPhase !== 'idle') this.host.patchLivePane({ mode: 'waiting' });
  }

  private handleStatusUpdate(event: AgentStatusUpdatedEvent): void {
    const shouldRenderSwarmEnded =
      event.swarmMode === false &&
      this.host.state.appState.swarmMode &&
      this.host.state.swarmModeEntry === 'task';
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
      const tokens = patch.contextTokens ?? this.host.state.appState.contextTokens;
      const max = patch.maxContextTokens ?? this.host.state.appState.maxContextTokens;
      patch.contextUsage = max > 0 ? tokens / max : 0;
    }
    if (event.planMode !== undefined) patch.planMode = event.planMode;
    if (event.swarmMode !== undefined) patch.swarmMode = event.swarmMode;
    if (event.towerMode !== undefined) patch.towerMode = event.towerMode;
    if (event.permission !== undefined) {
      patch.permissionMode = event.permission;
    }
    if (event.model !== undefined) patch.model = event.model;
    if (event.thinkingEffort !== undefined) patch.thinkingEffort = event.thinkingEffort;
    if (event.usage?.total !== undefined) {
      patch.cumulativeTokens = sumTokenUsage(event.usage.total);
    }
    if (Object.keys(patch).length > 0) this.host.setAppState(patch);
    if (event.swarmMode === false) {
      this.host.state.swarmModeEntry = undefined;
      if (shouldRenderSwarmEnded) {
        this.renderSwarmModeMarker('ended');
      }
    }
    if (shouldRenderTowerGoalExit) {
      this.host.state.transcriptContainer.addChild(
        new StatusMessageComponent(
          t({ en: 'Tower mode ended — a goal was activated', zh: '目标已开始，Tower 模式已结束' }),
        ),
      );
      this.host.state.ui.requestRender();
    }
  }

  private renderSwarmModeMarker(state: SwarmModeMarkerState): void {
    this.host.state.transcriptContainer.addChild(
      new SwarmModeMarkerComponent(state),
    );
    this.host.state.ui.requestRender();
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

    if (change.kind === 'completion' && event.snapshot !== null) {
      this.pendingModelBlockedFallback = undefined;
      this.goalCompletionAwaitingClear = true;
      this.goalCompletionTurnEnded = false;
      this.host.appendTranscriptEntry({
        id: nextTranscriptId(),
        kind: 'assistant',
        renderMode: 'markdown',
        content: buildGoalCompletionMessage(event.snapshot),
        goalData: { kind: 'completion' },
      });
      state.ui.requestRender();
      return;
    }

    if (change.kind === 'lifecycle' && change.status === 'blocked') {
      void this.notifyQueuedGoalWaitingOnBlocked();
      if (change.actor === 'model' || change.reason === undefined) {
        this.pendingModelBlockedFallback = this.currentTurnHasAssistantText
          ? undefined
          : change;
        return;
      }
      this.pendingModelBlockedFallback = undefined;
    } else if (change.kind === 'lifecycle') {
      this.pendingModelBlockedFallback = undefined;
    }
    const marker = buildGoalMarker(change, state.transcriptContainer.toolOutputExpanded, change.actor);
    if (marker !== null) {
      state.transcriptContainer.addChild(marker);
      state.ui.requestRender();
    }
  }

  private renderPendingModelBlockedFallback(): void {
    const change = this.pendingModelBlockedFallback;
    if (change === undefined) return;
    this.pendingModelBlockedFallback = undefined;
    const { state } = this.host;
    const marker = buildGoalMarker(change, state.transcriptContainer.toolOutputExpanded, 'model');
    if (marker !== null) {
      state.transcriptContainer.addChild(marker);
      state.ui.requestRender();
    }
  }

  private scheduleQueuedGoalPromotion(): void {
    if (!this.queuedGoalPromotionPending || !this.goalCompletionTurnEnded) return;
    if (this.queuedGoalPromotionInFlight) return;
    if (this.queuedGoalPromotionTimer !== undefined) return;
    this.queuedGoalPromotionTimer = setTimeout(() => {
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
        .finally(() => {
          this.queuedGoalPromotionInFlight = false;
          this.scheduleQueuedGoalPromotion();
        });
    }, 0);
  }

  private clearQueuedGoalPromotionTimer(): void {
    if (this.queuedGoalPromotionTimer === undefined) return;
    clearTimeout(this.queuedGoalPromotionTimer);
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
        t({
          en: `Failed to read upcoming goals: ${formatErrorMessage(error)}`,
          zh: `读取后续目标失败：${formatErrorMessage(error)}`,
        }),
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
              t({
                en: `Queued goal started, but could not be removed from the queue: ${formatErrorMessage(error)}`,
                zh: `后续目标已开始，但无法从队列中移除：${formatErrorMessage(error)}`,
              }),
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
        t({
          en: `Queued goal could not be restored: ${formatErrorMessage(error)}`,
          zh: `无法把后续目标放回队列：${formatErrorMessage(error)}`,
        }),
      );
    }
    await this.cancelStartedQueuedGoal(session);
  }

  private async cancelStartedQueuedGoal(session: Session): Promise<void> {
    try {
      await session.cancelGoal();
    } catch (error) {
      this.host.showError(
        t({
          en: `Queued goal could not be cancelled: ${formatErrorMessage(error)}`,
          zh: `无法取消后续目标：${formatErrorMessage(error)}`,
        }),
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
    } catch {
      return;
    }
    if (!hasQueuedGoal || host.session !== session || host.aborted) return;

    host.showNotice(
      t({ en: 'Goal blocked.', zh: '目标已阻塞。' }),
      t({
        en: 'The next queued goal will start only after this goal is complete.',
        zh: '这个目标完成后，才会开始下一个后续目标。',
      }),
    );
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
    if (event.code === 'compaction.failed') {
      this.compactionFailed = true;
      this.host.setAppState({ isCompacting: false });
      this.host.programStatus?.failRequest(formatErrorPayload(event));
    }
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
    if (
      event.code === OAUTH_LOGIN_REQUIRED_CODE ||
      isRejectedManagedLoginError(event, this.host.state.appState)
    ) {
      this.host.programStatus?.setAuthRequired(true);
      this.host.showError(t(OAUTH_LOGIN_REQUIRED_STARTUP_NOTICE));
      return;
    }
    this.host.showError(formatErrorPayload(event));
    const sessionId = this.host.state.appState.sessionId;
    if (sessionId.length > 0) {
      this.host.showStatus(errorReportHintLine());
    }
  }

  private handleSessionWarning(event: WarningEvent): void {
    if (event.code === 'tower.handover_started') {
      this.host.setAppState({ towerHandoverActive: true });
      this.host.showNotice(t({ en: 'Handover active', zh: '交接状态已开启（Handover active）' }), event.message);
      return;
    }
    if (event.code === 'tower.handover_scheduled') {
      this.host.showNotice(t({ en: 'Handover scheduled', zh: '已预约定时交接（Handover scheduled）' }), event.message);
      return;
    }
    if (event.code === 'tower.handover_schedule_cancelled') {
      this.host.showNotice(t({ en: 'Handover schedule cancelled', zh: '定时交接已取消（Handover schedule cancelled）' }), event.message);
      return;
    }
    if (event.code === 'tower.handover_report' || event.message.includes('<!-- handover-report -->')) {
      this.host.setAppState({ towerHandoverActive: false });
      this.host.streamingUI.timeline.outputEnded();
      this.host.streamingUI.flushNow();
      this.host.streamingUI.finalizeAssistantStream();
      this.host.appendTranscriptEntry({
        id: nextTranscriptId(),
        kind: 'assistant',
        renderMode: 'markdown',
        content: event.message.replace('<!-- handover-report -->', '').trim(),
      });
      this.host.patchLivePane({
        mode: 'idle',
        pendingApproval: null,
        pendingQuestion: null,
      });
      return;
    }
    this.host.showStatus(
      t({ en: `Warning: ${event.message}`, zh: `警告：${event.message}` }),
      'warning',
    );
  }

  private renderMcpServerStatus(server: McpServerStatusSnapshot): void {
    const key = mcpServerStatusKey(server);
    if (this.renderedMcpServerStatusKeys.get(server.name) === key) return;
    this.renderedMcpServerStatusKeys.set(server.name, key);
    this.mcpServers.set(server.name, server);
    this.refreshMcpServersSummary();

    switch (server.status) {
      case 'connected': {
        const toolStr = t({
          en: `${server.toolCount} tool${server.toolCount === 1 ? '' : 's'}`,
          zh: `${server.toolCount} 个工具`,
        });
        const message = t({
          en: `MCP server "${server.name}" connected · ${toolStr} (${server.transport})`,
          zh: `MCP 服务器「${server.name}」已连接 · ${toolStr}（${server.transport}）`,
        });
        this.finalizeMcpServerStatusRow(server.name, message, 'success');
        return;
      }
      case 'failed': {
        const message =
          server.error === undefined
            ? t({
                en: `MCP server "${server.name}" failed`,
                zh: `MCP 服务器「${server.name}」连接失败`,
              })
            : t({
                en: `MCP server "${server.name}" failed: ${server.error}`,
                zh: `MCP 服务器「${server.name}」连接失败：${server.error}`,
              });
        this.finalizeMcpServerStatusRow(server.name, message, 'error');
        return;
      }
      case 'needs-auth': {
        const message = t({
          en: `MCP server "${server.name}" needs OAuth — run /mcp-config login ${server.name}`,
          zh: `MCP 服务器「${server.name}」需要 OAuth 授权，运行 /mcp-config login ${server.name}`,
        });
        this.finalizeMcpServerStatusRow(server.name, message, 'warning');
        return;
      }
      case 'disabled':
        this.finalizeMcpServerStatusRow(
          server.name,
          t({
            en: `MCP server "${server.name}" disabled`,
            zh: `MCP 服务器「${server.name}」已停用`,
          }),
          'textMuted',
        );
        return;
      case 'removed':
        this.finalizeMcpServerStatusRow(
          server.name,
          t({
            en: `MCP server "${server.name}" removed`,
            zh: `MCP 服务器「${server.name}」已移除`,
          }),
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
    const label = t({
      en: `MCP server "${name}" connecting…`,
      zh: `正在连接 MCP 服务器「${name}」…`,
    });
    const existing = this.mcpServerStatusSpinners.get(name);
    if (existing !== undefined) {
      existing.setLabel(label);
      return;
    }
    const tint = (s: string): string => currentTheme.fg('textMuted', s);
    const spinner = new MoonLoader(state.ui, 'braille', tint, label);
    state.transcriptContainer.addChild(spinner);
    this.mcpServerStatusSpinners.set(name, spinner);
    state.ui.requestRender();
  }

  private finalizeMcpServerStatusRow(name: string, message: string, color: ColorToken): void {
    const { state } = this.host;
    const spinner = this.mcpServerStatusSpinners.get(name);
    if (spinner === undefined) {
      this.host.showStatus(message, color);
      return;
    }
    spinner.stop();
    const status = new StatusMessageComponent(message, color);
    const children = state.transcriptContainer.children;
    const idx = children.indexOf(spinner);
    if (idx >= 0) {
      this.host.state.transcriptContainer.replaceChild(spinner, status);
    } else {
      state.transcriptContainer.addChild(status);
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
      content: t({
        en: `Activated skill: ${event.skillName}`,
        zh: `已激活技能：${event.skillName}`,
      }),
      skillActivationId: event.activationId,
      skillName: event.skillName,
      skillArgs: event.skillArgs,
      skillTrigger: event.trigger,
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

  private handleCompactionScheduleChanged(
    event: CompactionScheduleChangedEvent,
    sendQueued: (item: QueuedMessage) => void,
  ): void {
    const hadScheduled = this.host.state.scheduledCompaction !== undefined;
    this.host.state.scheduledCompaction = event.promptId === undefined
      ? undefined
      : {
          promptId: event.promptId,
          ...(event.instruction === undefined ? {} : { instruction: event.instruction }),
        };
    this.host.updateQueueDisplay?.();
    this.host.state.ui.requestRender();
    if (!hadScheduled || event.promptId !== undefined) return;
    if (this.host.state.appState.isCompacting || this.host.streamingUI.hasActiveTurn()) return;
    this.host.streamingUI.resumeContinuation(sendQueued);
    this.host.drainQueueIfIdle?.();
  }

  private handleCompactionBegin(event: CompactionStartedEvent): void {
    this.compactionFailed = false;
    this.host.lastCompactionTrigger = event.trigger;
    this.host.streamingUI.finalizeLiveTextBuffers(this.host.state.livePane.mode);
    this.host.setAppState({ isCompacting: true });
    this.host.streamingUI.beginCompaction(event.instruction);
  }

  private handleCompactionEnd(
    event: CompactionCompletedEvent,
    sendQueued: (item: QueuedMessage) => void,
  ): void {
    if (this.host.lastCompactionTrigger === 'auto') this.host.autoCompactionSerial += 1;
    this.host.completedCompactionSerial += 1;
    this.host.streamingUI.endCompaction(
      event.result.tokensBefore,
      event.result.tokensAfter,
      event.result.summary,
    );
    this.host.recordSessionActivity();
    if (!this.compactionFailed) this.host.noteCompactionFinished();
    this.host.surveyController.notifyCompactionFinished();
    this.finishCompaction(sendQueued);
  }

  private handleCompactionCancel(
    _event: CompactionCancelledEvent,
    sendQueued: (item: QueuedMessage) => void,
  ): void {
    this.host.streamingUI.cancelCompaction();
    if (!this.compactionFailed) this.host.handleCompactionCancelled?.();
    this.finishCompaction(sendQueued);
  }

  private finishCompaction(sendQueued: (item: QueuedMessage) => void): void {
    const hasActiveTurn = this.host.streamingUI.hasActiveTurn();
    this.host.setAppState({ isCompacting: false });
    if (hasActiveTurn) return;
    this.host.streamingUI.resumeContinuation(sendQueued);
    this.host.handlePromptPredictionIdle?.();
  }

  private handleBackgroundTaskEvent(
    event: BackgroundTaskStartedEvent | BackgroundTaskTerminatedEvent,
  ): void {
    const { info } = event;
    const previous = this.backgroundTasks.get(info.taskId);
    this.backgroundTasks.set(info.taskId, info);

    const isTerminal =
      info.status === 'completed' ||
      info.status === 'failed' ||
      info.status === 'timed_out' ||
      info.status === 'killed' ||
      info.status === 'lost';

    if (event.type === 'background.task.started') {
      if (info.kind === 'agent') {
        this.host.streamingUI.markSubagentBackgrounded(info.agentId);
        this.syncBackgroundTaskBadge();
        this.host.tasksBrowserController.repaint(info);
        return;
      }
      this.appendBackgroundTaskEntry(info);
      this.syncBackgroundTaskBadge();
      this.host.tasksBrowserController.repaint(info);
      return;
    }

    if (event.type === 'background.task.terminated' && isTerminal) {
      if (info.kind === 'agent') {
        this.host.streamingUI.applyBackgroundTaskTerminalStatus({
          agentId: info.agentId,
          description: info.description,
          status: info.status,
        });
        const agentId = info.agentId;
        if (agentId !== undefined) {
          const parentToolCallId = 'parentToolCallId' in info && typeof info.parentToolCallId === 'string'
            ? info.parentToolCallId
            : undefined;
          const record = this.subAgentEventHandler.activityStore.get(agentId, parentToolCallId);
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
      this.host.tasksBrowserController.repaint(info);
      return;
    }

    if (previous?.status !== info.status) {
      this.syncBackgroundTaskBadge();
    }
    this.host.tasksBrowserController.repaint(info);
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

  private anchorTaskNotificationTurn(
    taskId: string,
    status: BackgroundTaskInfo['status'],
  ): void {
    const mounted = this.backgroundTaskTerminalEntries.get(taskId);
    if (mounted !== undefined && this.host.moveTranscriptEntryToEnd(mounted)) return;
    const task = this.backgroundTasks.get(taskId);
    if (task === undefined) return;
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

  private findTerminalBackgroundAgentCard(
    agentId: string | undefined,
    taskId: string,
  ): TranscriptEntry | undefined {
    if (agentId === undefined) return undefined;
    return this.host.state.transcriptEntries.findLast((entry) => {
      const card = entry.backgroundAgentStatus;
      if (card?.agentId !== agentId || card.phase === 'started') return false;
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
