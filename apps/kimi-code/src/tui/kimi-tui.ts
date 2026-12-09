import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { join } from 'node:path';

import type { DeviceAuthorization } from '@moonshot-ai/kimi-code-oauth';
import {
  BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
  ErrorCodes,
  isKimiError,
  log,
  sameDir,
} from '@moonshot-ai/kimi-code-sdk';
import type {
  ApprovalRequest,
  ApprovalResponse,
  BackgroundTaskInfo,
  CompactionStartedEvent,
  CreateSessionOptions,
  KimiHarness,
  PermissionMode,
  PluginCommandDef,
  PromptPart,
  Session,
  SessionSummary,
  SkillSummary,
  ThinkingEffort,
  TokenUsage,
  TurnEndedEvent,
  TurnStartedEvent,
  Unsubscribe,
  WorkspaceTrustInfo,
} from '@moonshot-ai/kimi-code-sdk';
import { isTelemetryDisabledByEnv } from '@moonshot-ai/kimi-telemetry';
import type { MigrationPlan } from '@moonshot-ai/migration-legacy';
import {
  deleteAllKittyImages,
  type Component,
  type Focusable,
  getCapabilities,
  Key,
  matchesKey,
  Spacer,
  TuiAltScreen,
} from '@moonshot-ai/pi-tui';

import { resolveAdditionalDirs, resolveLaunchPaths } from '#/cli/launch-paths';
import {
  createMsys2PromptDeps,
  installMsys2,
  markPrompted,
  setUserShellPath,
  shouldPromptMsys2,
} from '#/cli/msys2-prompt';
import type { CLIOptions } from '#/cli/options';
import { CLI_MSH_PLATFORM } from '#/constant/app';
import { getLocale, t } from '#/i18n';
import { MigrationScreenComponent, type MigrationScreenResult } from '#/migration/index';
import { copyTextToClipboard } from '#/utils/clipboard/clipboard-text';
import {
  appendInputHistory,
  inputHistoryEntryEquals,
  loadInputHistory,
  type InputHistoryEntry,
} from '#/utils/history/input-history';
import { refreshModelSwitchConfirmConfig } from '#/utils/model-switch-confirm-config';
import { openUrl } from '#/utils/open-url';
import { getInputHistoryFile } from '#/utils/paths';
import { detectFdPath, ensureFdPath } from '#/utils/process/fd-detect';
import { applyRecommendedEffort } from '#/utils/recommended-effort';
import { getRecommendedEffortConfig } from '#/utils/recommended-effort-config';
import { isDirectoryAsync, resumeElsewhereHint } from '#/utils/session-directory';
import { quoteShellArg } from '#/utils/shell-quote';
import { startupTrace } from '#/utils/startup-trace';
import { migrateLegacySurveySetting } from '#/utils/survey-setting';
import { restoreTerminalModes } from '#/utils/terminal-restore';

import { resolveBannerAudienceContext, type BannerAudienceContext } from './banner/audience';
import { BannerProvider } from './banner/banner-provider';
import { readBannerDisplayState, writeBannerDisplayState } from './banner/state';
import {
  buildPluginSlashCommands,
  buildSkillSlashCommands,
  getVisibleBuiltInSlashCommands,
  goalObjectiveLengthWarning,
  isExperimentalFlagEnabled,
  runQueuedModelSwitch,
  setExperimentalFeatures,
  type KimiSlashCommand,
  type SkillListSession,
  type SuperAgentClient,
  type SuperAgentTicketWire,
} from './commands';
import * as slashCommands from './commands/dispatch';
import { applyTranscriptPresentation } from './commands/config';
import { promptSshPassword } from './commands/prompts';
import { resolveHostUserInput, skillVariantPathsForInput } from './commands/resolve';
import { BannerComponent } from './components/chrome/banner';
import { DeviceCodeBoxComponent } from './components/chrome/device-code-box';
import type { FooterGitBinding } from './components/chrome/footer';
import { MoonLoader, type SpinnerStyle } from './components/chrome/moon-loader';
import type { StatusSurfaceKey } from './components/chrome/status-surface/region';
import { WelcomeComponent } from './components/chrome/welcome';
import { CompactionComponent } from './components/dialogs/compaction';
import { Msys2PromptComponent, type Msys2PromptChoice } from './components/dialogs/msys2-prompt';
import type { SessionRow, SessionsScope } from './components/dialogs/session-picker';
import { SuperAgentAttentionDialogComponent } from './components/dialogs/superagent-attention-dialog';
import { TrustPromptComponent, type TrustPromptChoice } from './components/dialogs/trust-prompt';
import {
  FileMentionProvider,
  type SlashAutocompleteCommand,
} from './components/editor/file-mention-provider';
import { AssistantMessageComponent } from './components/messages/assistant-message';
import { BackgroundAgentStatusComponent } from './components/messages/background-agent-status';
import { CronMessageComponent } from './components/messages/cron-message';
import { buildGoalMarker } from './components/messages/goal-markers';
import {
  GoalCompletionMessageComponent,
  GoalSetMessageComponent,
} from './components/messages/goal-panel';
import { PluginCommandComponent } from './components/messages/plugin-command';
import { ShellRunComponent } from './components/messages/shell-run';
import { SkillActivationComponent } from './components/messages/skill-activation';
import {
  NoticeMessageComponent,
  StatusMessageComponent,
} from './components/messages/status-message';
import { StepSummaryComponent } from './components/messages/step-summary';
import { ThinkingComponent } from './components/messages/thinking';
import { ToolCallComponent } from './components/messages/tool-call';
import {
  ReplayTurnBoundaryComponent,
  UserMessageComponent,
} from './components/messages/user-message';
import { type ActivityPaneMode } from './components/panes/activity-pane';
import { QueuePaneComponent } from './components/panes/queue-pane';
import {
  removeLegacySurveySetting,
  resolveWheelScrollLines,
  transcriptGroupingActive,
  type FollowUpDelivery,
  type TuiConfig,
  type TuiMode,
} from './config';
import {
  DEFAULT_OAUTH_PROVIDER_NAME,
  getLlmNotSetMessage,
  getNoActiveSessionMessage,
  getSessionlessStartupNotice,
  getShuttingDownHint,
  getWorkspaceDirsUnavailableNotice,
  MAIN_AGENT_ID,
  MAX_AUTO_TITLE_ATTEMPTS,
  PRODUCT_NAME,
  SESSION_LIST_PAGE_SIZE,
} from './constant/kimi-tui';
import { MEDIA_INGESTION_SUBMIT_WAIT_MS } from './constant/media';
import {
  ENABLE_TERMINAL_FOCUS_REPORTING,
  MAX_TERMINAL_TITLE_LENGTH,
} from './constant/terminal';
import { ActivityPaneController } from './controllers/activity-pane';
import { AuthFlowController } from './controllers/auth-flow';
import { BackgroundTasksMiniController } from './controllers/background-tasks-mini';
import { BtwPanelController } from './controllers/btw-panel';
import { CacheHintController, type StepCacheBreak } from './controllers/cache-hint-controller';
import { ClipboardImageHintController } from './controllers/clipboard-image-hint';
import { DialogHostController } from './controllers/dialog-host';
import { type ActiveExclusiveMode, type ReviewCycleMode } from './controllers/editor-keyboard';
import { EditorKeyboardController } from './controllers/editor-keyboard';
import { MessageDispatchController } from './controllers/message-dispatch';
import { ModelMigrationController } from './controllers/model-migration';
import { TuiModePromptController } from './controllers/tui-mode-prompt';
import {
  hasResumableTranscriptContent,
  ProgramResumeController,
} from './controllers/program-resume';
import { PromptPredictionController } from './controllers/prompt-prediction';
import { ProgramStatusController } from './controllers/program-status';
import { PromptOptimizerController } from './controllers/prompt-optimizer';
import { DraftReviewActivityController } from './controllers/draft-review-activity';
import { PromptOptimizerActivityController } from './controllers/prompt-optimizer-activity';
import { SessionEventHandler } from './controllers/session-event-handler';
import {
  showSessionOccupancyPrompt,
  type SessionOccupancyPrompt,
} from './controllers/session-occupancy';
import { SessionReplayRenderer } from './controllers/session-replay';
import { StagingLeaseTracker, type StagingLease } from './controllers/staging-leases';
import { StreamingUIController } from './controllers/streaming-ui';
import {
  SuperAgentWatchController,
  type SuperAgentAttentionOutcome,
} from './controllers/superagent-watch';
import { SuperAgentRuntimeHost } from './controllers/superagent-runtime';
import { SurveyController, type SurveyControllerDeps } from './controllers/survey-controller';
import { TasksBrowserController } from './controllers/tasks-browser';
import { TranscriptRendererController } from './controllers/transcript-renderer';
import { WorktreeCreationController } from './controllers/worktree-creation';
import { WorktreeExitController } from './controllers/worktree-exit';
import { WorktreePanelController } from './controllers/worktree-panel';
import { installRainbowDance } from './easter-eggs/dance';
import { revokeCliBusinessMembership } from './utils/business-membership';
import { ApprovalController } from './reverse-rpc/approval/controller';
import { createApprovalRequestHandler } from './reverse-rpc/approval/handler';
import { registerReverseRPCHandlers } from './reverse-rpc/index';
import { QuestionController } from './reverse-rpc/question/controller';
import { createQuestionAskHandler } from './reverse-rpc/question/handler';
import type { ApprovalPanelData, QuestionPanelData } from './reverse-rpc/types';
import type { TUIState } from './state';
import { currentTheme, getColorPalette, getBuiltInPalette, isBuiltInTheme } from './theme';
import type { ColorToken, ResolvedTheme, ThemeName } from './theme';
import type { TuiModeSwitchResult } from './tui-renderer';
import { createTUIState, setEditorSlot } from './tui-state';
import type { EnvironmentSlotState } from './types';
import {
  INITIAL_LIVE_PANE,
  isPromptQueuedMessage,
  isQueuedCompactionBarrier,
  sumTokenUsage,
  type AppState,
  type InlineSkillActivation,
  type PreparedSkillActivations,
  type KimiTUIOptions,
  type LivePaneState,
  type LoginProgressSpinnerHandle,
  type ModelSwitchPersistence,
  type QueuedMessage,
  type QueuedPromptMessage,
  type QueuedSkillActivation,
  type SteerInputItem,
  type SteerOutcome,
  type TranscriptEntry,
  type TUIStartupOptions,
  type TUIStartupState,
  type WorkLocation,
} from './types';
import { hasDispose } from './utils/component-capabilities';
import { isDeadTerminalError } from './utils/dead-terminal';
import { formatErrorMessage } from './utils/event-payload';
import { pickForegroundTasks } from './utils/foreground-task';
import {
  ImageAttachmentStore,
  type ImageAttachment,
  type MediaAttachment,
} from './utils/image-attachment-store';
import {
  extractMediaAttachments,
  omitExpiredVideoFileRefs,
  pendingMediaIngestions,
  refreshExpiringImageFileRefs,
  resolveSessionOriginalCaptions,
  rewriteMediaPlaceholders,
} from './utils/image-placeholder';
import type { ExtractionResult } from './utils/image-placeholder';
import { findInlineSkillTokens, rebaseInlineSkillActivations } from './utils/inline-skill-tokens';
import { installInputLatencyProbe } from './utils/input-latency';
import { REPLAY_TURN_LIMIT } from './utils/message-replay';
import { hasUnavailableSessionModel, lazyModelSelection } from './utils/model-switch';
import { hasPatchChanges } from './utils/object-patch';
import { sessionRowsForPicker } from './utils/session-picker-rows';
import {
  missingWorkdirNotice,
  planResume,
  sessionLocationTags,
  switchedNotice,
  type ResumePlan,
} from './utils/session-location';
import {
  accumulateStepCompleted,
  accumulateToolDuration,
  buildSessionStatGroups,
  bumpTurnCount,
  createEmptySessionStats,
  hasSessionReadout,
  type SessionStatsGroup,
} from './utils/session-stats';
import { hasActiveScreenTakeover } from './utils/screen-takeover';
import { formatBashOutputForDisplay } from './utils/shell-output';
import { combineStartupNotice, isOAuthLoginRequiredError } from './utils/startup';
import { combineSteerInput } from './utils/steer-input';
import { installTerminalFocusTracking } from './utils/terminal-focus';
import { installTerminalThemeTracking } from './utils/terminal-theme';
import { detectTmuxKeyboardWarning } from './utils/tmux-keyboard';
import { TokenSpeedSampler } from './utils/token-speed';
import {
  getTranscriptComponentEntry,
  getTranscriptComponentTurnId,
  markTranscriptComponent,
  markTranscriptComponentTurnId,
} from './utils/transcript-component-metadata';
import { nextTranscriptId } from './utils/transcript-id';
import { isPinnedToolCallComponent } from './utils/transcript-items';
import {
  TRANSCRIPT_HYSTERESIS,
  TRANSCRIPT_KEEP_RECENT_ASSISTANT,
  TRANSCRIPT_KEEP_RECENT_ASSISTANT_COMPLETED,
  TRANSCRIPT_KEEP_RECENT_STEPS,
  TRANSCRIPT_MAX_TURNS,
  TRANSCRIPT_WINDOW_ENABLED,
  groupTurns,
  turnsToTrim,
} from './utils/transcript-window';

export type { TUIState } from './state';
export { createTUIState } from './tui-state';
export type {
  KimiTUIOptions,
  LoginProgressSpinnerHandle,
  TUIStartupOptions,
  TUIStartupState,
} from './types';

export interface KimiTUIStartupInput {
  readonly cliOptions: CLIOptions;
  /** Profile name resolved from cliOptions --agent/--agent-file (see resolveAgentProfileSelection). */
  readonly agentProfile?: string;
  readonly additionalDirs?: readonly string[];
  readonly tuiConfig: TuiConfig;
  readonly resolvedTuiMode?: TuiMode;
  readonly animationFrameRate?: number;
  readonly version: string;
  readonly workDir: string;
  readonly projectRoot?: string;
  readonly isGitRepo?: boolean;
  readonly worktree?: AppState['worktree'];
  readonly startupNotice?: string;
  readonly migrationPlan?: MigrationPlan | null;
  /** When true, run only the migration screen, then exit (the `kimi migrate` command). */
  readonly migrateOnly?: boolean;
  readonly telemetryDisabled?: boolean;
  readonly programResumeToken?: string;
  /** Replaces the survey controller's injected dependencies (an embedder, a test harness). */
  readonly surveyDeps?: SurveyControllerDeps;
  /** Best-effort hook invoked on emergency terminal exit (e.g. restoring stty -ixon). */
  readonly onEmergencyExit?: () => void;
}

type EffectiveActivityPaneMode = ActivityPaneMode | 'idle' | 'session';
type QueuedSteerRequest = {
  readonly promptId: string;
  readonly messages: readonly QueuedMessage[];
  admitted: boolean;
};
type LoadingTipKind = 'moon' | 'braille';

function sameStringArrays(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

export function editorBorderHighlighted(
  appState: Pick<
    AppState,
    'planMode' | 'specMode' | 'swarmMode' | 'helloWorldMode' | 'towerMode' | 'inputMode'
  >,
  isBash: boolean,
  trimmedText: string,
): boolean {
  return (
    appState.planMode ||
    appState.specMode ||
    appState.swarmMode ||
    appState.helloWorldMode ||
    appState.towerMode ||
    isBash ||
    trimmedText.startsWith('/')
  );
}

type MutableCreateSessionOptions = {
  -readonly [P in keyof CreateSessionOptions]: CreateSessionOptions[P];
};

function createInitialAppState(input: KimiTUIStartupInput): AppState {
  const startupPermission: PermissionMode = input.cliOptions.auto
    ? 'auto'
    : input.cliOptions.yolo
      ? 'yolo'
      : 'manual';
  return {
    model: '',
    workDir: input.workDir,
    projectRoot: input.projectRoot,
    isGitRepo: input.isGitRepo,
    worktree: input.worktree,
    additionalDirs: [...(input.additionalDirs ?? [])],
    sessionId: '',
    permissionMode: startupPermission,
    planMode: input.cliOptions.plan,
    specMode: false,
    inputMode: 'prompt',
    swarmMode: false,
    helloWorldMode: false,
    towerMode: false,
    thinkingEffort: 'off',
    contextUsage: 0,
    contextTokens: 0,
    maxContextTokens: 0,
    cacheReadTokens: 0,
    cacheMissTokens: 0,
    cacheOtherTokens: 0,
    tokenSpeed: 0,
    tokenSpeedAverage: 0,
    sessionStats: createEmptySessionStats(),
    outputTokens: 0,
    locale: getLocale(),
    cumulativeTokens: 0,
    isCompacting: false,
    isReplaying: false,
    streamingPhase: 'idle',
    streamingStartTime: 0,
    stepRetry: null,
    theme: input.tuiConfig.theme,
    tuiMode: input.tuiConfig.tuiMode,
    version: input.version,
    editorCommand: input.tuiConfig.editorCommand,
    copyOnSelect: input.tuiConfig.copyOnSelect,
    wheelScrollLines: input.tuiConfig.wheelScrollLines,
    disablePasteBurst: input.tuiConfig.disablePasteBurst,
    renderLatex: input.tuiConfig.renderLatex,
    cacheExpiryHint: input.tuiConfig.cacheExpiryHint,
    disableFeedbackSurvey: input.tuiConfig.disableFeedbackSurvey,
    autoSessionTitle: input.tuiConfig.autoSessionTitle,
    followUpBehavior: input.tuiConfig.followUpBehavior,
    notifications: input.tuiConfig.notifications,
    upgrade: input.tuiConfig.upgrade,
    statusLine: input.tuiConfig.statusLine,
    markdown: input.tuiConfig.markdown,
    transcript: input.tuiConfig.transcript,
    availableModels: {},
    availableProviders: {},
    sessionTitle: null,
    goal: null,
    mcpServersSummary: null,
    banner: undefined,
  };
}

interface SendMessageOptions {
  readonly parts?: readonly PromptPart[];
  readonly imageAttachmentIds?: readonly number[];
  readonly videoAttachmentIds?: readonly number[];
  readonly documentAttachmentIds?: readonly number[];
  readonly mediaSnapshots?: readonly MediaAttachment[];
  readonly hasMedia?: boolean;
  /**
   * Lease pre-created at extraction time by `sendNormalUserInput`. Dispatch
   * reuses it (carrying its exact-binding submission id); enqueueing defers
   * it — the queue item owns the raw ids and re-leases at dequeue.
   */
  readonly lease?: StagingLease;
  readonly occupiedRetry?: boolean;
}

type EnqueueMessageOptions = SendMessageOptions & {
  readonly inlineSkillActivations?: readonly InlineSkillActivation[];
  readonly holdUntilTurnEnds?: boolean;
};

/** How long the one-shot "moved to background" footer hint stays visible. */
const DETACH_HINT_DISPLAY_MS = 4_000;

/** Backoff before a queued compact that lost a race is retried against an idle session. */
const QUEUED_COMPACT_RETRY_DELAY_MS = 1_000;

/** Whether fullscreen transcript grouping currently turns tool/thinking runs into groups. */
function transcriptGroupingActiveIn(state: TUIState): boolean {
  return transcriptGroupingActive({
    ...state.appState.transcript,
    fullscreen: state.ui.mode === 'fullscreen',
  });
}

/**
 * Builds the `cd <dir> && kimi --resume <id>` hint. Returns undefined when a
 * value cannot be quoted for the current shell, so a caller never crashes on
 * a session row whose directory or id contains a double quote.
 */
export function resumeOtherWorkDirCommand(workDir: string, sessionId: string): string | undefined {
  try {
    return `cd ${quoteShellArg(workDir)} && kimi --resume ${quoteShellArg(sessionId)}`;
  } catch {
    return undefined;
  }
}

export class KimiTUI {
  private readonly tokenSpeed = new TokenSpeedSampler();
  readonly activityPaneController: ActivityPaneController;
  readonly dialogController: DialogHostController;
  readonly messageDispatch: MessageDispatchController;
  promptOptimizer!: PromptOptimizerController;
  promptOptimizerActivity!: PromptOptimizerActivityController;
  draftReviewActivity!: DraftReviewActivityController;
  private transcriptRenderer!: TranscriptRendererController;

  readonly harness: KimiHarness;
  readonly options: KimiTUIOptions;
  session: Session | undefined;
  state: TUIState;
  /** In-flight lazy session creation (v2 engine), shared by concurrent first-use triggers. */
  private ensureSessionPromise: Promise<Session | undefined> | null = null;
  /** In-flight `/new` session replacement, shared by concurrent `/new` triggers. */
  private newSessionPromise: Promise<void> | null = null;
  readonly cacheHint = new CacheHintController(this);
  /** Staged prompt media lifecycle (daemon uploads + cache copies) — see StagingLeaseTracker. */
  private readonly staging: StagingLeaseTracker;
  private readonly steeringQueuedMessages = new Set<QueuedMessage>();
  private readonly queuedSteerRequests = new Map<string, QueuedSteerRequest>();
  private readonly autoTitleAttempts = new Map<string, { attempts: number; done: boolean }>();
  private readonly approvalController = new ApprovalController();
  private readonly questionController = new QuestionController();
  private readonly reverseRpcDisposers: Array<() => void> = [];
  private surveySettingSubscription: Unsubscribe | undefined;
  private configDiagnosticsSubscription: Unsubscribe | undefined;
  private shownConfigWarnings: ReadonlySet<string> | undefined;
  private experimentalRefreshGeneration = 0;  private skillCommands: readonly KimiSlashCommand[] = [];
  readonly skillCommandMap = new Map<string, string>();
  private readonly skillCommandDefaultPaths = new Map<string, string>();
  private readonly skillVariantPaths = new Map<number, { commandName: string; path: string }>();
  private pluginCommands: readonly KimiSlashCommand[] = [];
  readonly pluginCommandMap = new Map<string, string>();
  private readonly imageStore = new ImageAttachmentStore();
  // Detected lazily in startBackgroundFdAutocomplete() — detection spawns
  // `fd --version`, which must not happen before the workspace trust gate:
  // on Windows a bare command name resolves into the (untrusted) cwd first.
  private fdPath: string | null = null;
  private fdDownloadStarted = false;
  sessionEventUnsubscribe: (() => void) | undefined;
  cancelInFlight: (() => void) | undefined;
  deferUserMessages = false;
  aborted = false;
  /** Trigger of the most recent compaction.started; paired with its completed. */
  lastCompactionTrigger: CompactionStartedEvent['trigger'] | undefined;
  /** Bumped on every completed auto compaction; queued /compact items snapshot it. */
  autoCompactionSerial = 0;
  /** Bumped on every completed compaction; queued model switches snapshot it. */
  completedCompactionSerial = 0;
  private terminalFocusTrackingDispose: (() => void) | undefined;
  private terminalThemeTrackingDispose: (() => void) | undefined;
  private clipboardImageHintController: ClipboardImageHintController | undefined;
  private uninstallRainbowDance: () => void;
  private signalCleanupHandlers: Array<() => void> = [];
  private isShuttingDown = false;
  private exitInvoked = false;
  private forceExitListenerCleanup: (() => void) | undefined;
  private backgroundRefreshPromise: Promise<void> | undefined;
  private readonly migrationPlan: MigrationPlan | null;
  private readonly migrateOnly: boolean;
  private readonly telemetryDisabled: boolean;
  private readonly onEmergencyExitHandler: (() => void) | undefined;
  private startupNotice: string | undefined;
  private startupResume?: { readonly target: SessionSummary; readonly plan: ResumePlan };
  private resolvedStartupAdditionalDirs?: readonly string[];
  private lastActivityMode: string | undefined;
  private currentLoadingTip: { kind: LoadingTipKind; tip: string | undefined } | undefined =
    undefined;
  private lastHistoryEntry: InputHistoryEntry | undefined;
  private inputHistoryEntries: InputHistoryEntry[] = [];
  private inputHistoryRecallIndex = -1;
  private inputHistoryDraftVariants: Map<number, { commandName: string; path: string }> | undefined;
  // Live `!` shell output entries, keyed by commandId so concurrent commands
  // each update their own card and stale events are dropped. Mutated in place
  // as `shell.output` events arrive; removed when the command completes.
  // `taskId` (from `shell.started`) lets ctrl+b detach the exact task.
  private readonly shellOutputStreams = new Map<
    string,
    { entry: TranscriptEntry; component: ShellRunComponent; taskId?: string }
  >();
  readonly streamingUI: StreamingUIController;
  readonly programStatus: ProgramStatusController;
  readonly programResume: ProgramResumeController;
  readonly authFlow: AuthFlowController;
  readonly btwPanelController: BtwPanelController;
  readonly sessionEventHandler: SessionEventHandler;
  readonly sessionReplay: SessionReplayRenderer;
  readonly tasksBrowserController: TasksBrowserController;
  readonly backgroundTasksMiniController: BackgroundTasksMiniController;
  readonly surveyController: SurveyController;
  readonly editorKeyboard: EditorKeyboardController;
  readonly modelMigration: ModelMigrationController;
  readonly tuiModePrompt: TuiModePromptController;
  readonly promptPredictionController: PromptPredictionController;
  readonly worktreeCreation: WorktreeCreationController;
  readonly worktreePanel: WorktreePanelController;
  readonly worktreeExit: WorktreeExitController;
  private readonly superAgentWatch: SuperAgentWatchController;
  private readonly superAgentRuntime: SuperAgentRuntimeHost;
  private editorReplacementOnDisplaced: (() => void) | undefined;

  /** Timer that auto-clears the one-shot "moved to background" footer hint. */
  private detachHintClearTimer: ReturnType<typeof setTimeout> | undefined;

  /** Single in-flight backoff timer for a queued compact that lost a race. */
  private compactRetryTimer: ReturnType<typeof setTimeout> | undefined;
  /** Session the pending backoff chain belongs to; a chain for another one is replaced. */
  private compactRetrySession: Session | undefined;

  public onExit?: (exitCode?: number) => Promise<void>;

  /** URL opened in the browser just before exit (e.g. by `/web`); printed by onExit. */
  public exitOpenUrl: string | undefined;

  /** Fatal error to print after the TUI has shut down (e.g. a failed worktree creation). */
  public exitError: string | undefined;

  /**
   * Task that takes over the process after the TUI shuts down, instead of
   * exiting (`/web` starting a new server: the server keeps this terminal
   * attached until Ctrl+C). Set via {@link setExitForegroundTask}.
   */
  public exitForegroundTask: ((exitCode: number) => Promise<void>) | undefined;

  track(
    event: string,
    properties?: Parameters<KimiHarness['track']>[1],
    context?: { readonly sessionId?: string },
  ): void {
    if (context === undefined) {
      this.harness.track(event, properties);
      return;
    }
    this.harness.trackWithContext(event, properties, { sessionId: context.sessionId });
  }

  constructor(harness: KimiHarness, startupInput: KimiTUIStartupInput) {
    this.harness = harness;
    this.staging = new StagingLeaseTracker({
      takeFileIds: (ids) => this.imageStore.takeFileIds(ids),
      releaseRetains: (ids) => {
        this.imageStore.releaseRetains(ids);
      },
      deleteFiles: async (fileIds, paths) => {
        await Promise.all([
          ...fileIds.map((fileId) => this.harness.deleteFile(fileId).catch(() => undefined)),
          ...paths.map((path) => unlink(path).catch(() => undefined)),
        ]);
      },
      warn: (message) => {
        this.track('staging_lease_invariant', { message });
      },
    });
    const tuiOptions: KimiTUIOptions = {
      initialAppState: createInitialAppState(startupInput),
      resolvedTuiMode: startupInput.resolvedTuiMode,
      animationFrameRate: startupInput.animationFrameRate,
      startup: {
        sessionFlag: startupInput.cliOptions.session,
        continueLast: startupInput.cliOptions.continue,
        yolo: startupInput.cliOptions.yolo,
        auto: startupInput.cliOptions.auto,
        plan: startupInput.cliOptions.plan,
        model: startupInput.cliOptions.model,
        agentProfile: startupInput.agentProfile,
        agentFiles: startupInput.cliOptions.agentFiles,
        additionalDirs: startupInput.additionalDirs,
        environment:
          startupInput.cliOptions.worktree !== undefined
            ? 'local'
            : startupInput.cliOptions.environment,
        environmentCwd:
          startupInput.cliOptions.worktree !== undefined
            ? undefined
            : startupInput.cliOptions.environmentCwd,
        worktree:
          startupInput.cliOptions.worktree === undefined
            ? undefined
            : {
                name: startupInput.cliOptions.worktree,
                base: startupInput.cliOptions.worktreeBase,
              },
        startupNotice: startupInput.startupNotice,
      },
    };
    this.options = tuiOptions;
    this.migrationPlan = startupInput.migrationPlan ?? null;
    this.migrateOnly = startupInput.migrateOnly ?? false;
    this.telemetryDisabled = startupInput.telemetryDisabled ?? false;
    this.onEmergencyExitHandler = startupInput.onEmergencyExit;
    this.startupNotice = startupInput.startupNotice;
    this.state = createTUIState(tuiOptions);
    this.state.statsRegion.setSegmentsProvider(() => this.sessionStatSegments());
    this.programStatus = new ProgramStatusController(this.state, this.state.terminal);
    this.programResume = new ProgramResumeController(this.state, this.state.terminal, {
      token: startupInput.programResumeToken,
    });
    this.state.footer.setExpandHintProvider(() => this.toolOutputExpandHint());
    this.state.footer.setGitBinding((state) => this.footerGitBinding(state));
    this.state.transcriptContainer.setHost({
      withScrollAnchor: (toggle) => {
        if (this.state.transcriptView === undefined) {
          toggle();
          return;
        }
        this.state.transcriptView.withAnchoredScroll(toggle);
      },
      withBottomAnchor: (toggle, removedLines) => {
        if (this.state.transcriptView === undefined) {
          toggle();
          return;
        }
        this.state.transcriptView.withBottomAnchor(toggle, removedLines);
      },
      viewportRows: () => this.state.transcriptView?.viewportRows,
      track: (event, properties) => {
        this.track(event, properties);
      },
      foldingChanged: () => {
        this.updateActivityPane();
      },
    });
    this.uninstallRainbowDance = installRainbowDance(() => {
      this.state.ui.requestRender();
    });

    this.reverseRpcDisposers.push(
      ...registerReverseRPCHandlers(this.approvalController, this.questionController, {
        showApprovalPanel: (payload) => {
          this.showApprovalPanel(payload);
        },
        hideApprovalPanel: () => {
          this.hideApprovalPanel();
        },
        showQuestionDialog: (payload) => {
          this.showQuestionDialog(payload);
        },
        hideQuestionDialog: () => {
          this.hideQuestionDialog();
        },
      }),
    );
    this.surveySettingSubscription = this.harness.onConfigSectionChanged((change) => {
      if (change.domain === 'disableFeedbackSurvey') {
        this.setAppState({ disableFeedbackSurvey: change.value === true ? true : undefined });
        return;
      }
      if (change.domain === 'experimental') {
        void this.refreshExperimentalFeaturesFromConfig();
      }
    });
    this.configDiagnosticsSubscription = this.harness.onConfigDiagnosticsChanged(({ warnings }) => {
      this.showNewConfigWarnings(warnings);
    });    this.streamingUI = new StreamingUIController(this);
    this.state.transcriptContainer.setTimeline(this.streamingUI.timeline);
    this.authFlow = new AuthFlowController(this);
    this.btwPanelController = new BtwPanelController(this, this.imageStore, this.staging);
    this.sessionEventHandler = new SessionEventHandler(this);
    this.sessionReplay = new SessionReplayRenderer(this);
    this.messageDispatch = new MessageDispatchController(this, this.staging, this.imageStore);
    this.activityPaneController = new ActivityPaneController(this);
    this.dialogController = new DialogHostController(
      this,
      this.approvalController,
      this.questionController,
    );
    this.promptOptimizerActivity = new PromptOptimizerActivityController(this);
    this.draftReviewActivity = new DraftReviewActivityController(this);
    this.promptOptimizer = new PromptOptimizerController(this);
    this.transcriptRenderer = new TranscriptRendererController(this, this.imageStore, this.staging);
    this.tasksBrowserController = new TasksBrowserController(this);
    this.backgroundTasksMiniController = new BackgroundTasksMiniController(this);
    this.state.footer.setBackgroundBadgeClickHandler(() => {
      if (this.state.editorReplacementMounted) return;
      if (this.state.tasksBrowserMini !== undefined) {
        this.backgroundTasksMiniController.close();
      } else {
        void this.backgroundTasksMiniController.show();
      }
    });
    this.state.footer.setModelSlotClickHandler(() => {
      if (this.state.activeDialog !== null) return;
      void slashCommands.handleModelCommand(this, '');
    });
    this.state.footer.setThinkingSlotClickHandler(() => {
      if (this.state.activeDialog !== null) return;
      void slashCommands.handleEffortCommand(this, '');
    });
    this.surveyController = new SurveyController(this, {
      accessToken: this.cachedAccessTokenReader(),
      telemetryDisabled: () => isTelemetryDisabledByEnv() || this.telemetryDisabled,
      ...startupInput.surveyDeps,
    });
    this.modelMigration = new ModelMigrationController(this);
    this.tuiModePrompt = new TuiModePromptController(this);
    this.promptPredictionController = new PromptPredictionController(this);
    this.worktreeCreation = new WorktreeCreationController(this);
    this.worktreePanel = new WorktreePanelController(this);
    this.worktreeExit = new WorktreeExitController(this);
    this.superAgentRuntime = new SuperAgentRuntimeHost({
      harness: this.harness,
      workDir: () => this.state.appState.workDir,
      warmConfig: () => this.harness.getConfig(),
      flagEnabled: () => isExperimentalFlagEnabled('superagent'),
      onProblem: (message) => {
        this.showStatus(message, 'warning');
      },
    });
    this.superAgentWatch = new SuperAgentWatchController({
      state: this.state,
      region: this.state.superagentRegion,
      createClient: () => this.superAgentRuntime.createClient(),
      promptAttention: (ticket, report) => this.promptSuperAgentAttention(ticket, report),
    });
    this.editorKeyboard = new EditorKeyboardController(this, this.imageStore);
    this.editorKeyboard.install();
  }

  private cachedAccessTokenReader(): (() => Promise<string | undefined>) | undefined {
    const auth = this.harness.auth as
      | { getCachedAccessToken?: () => Promise<string | undefined> }
      | undefined;
    const read = auth?.getCachedAccessToken;
    if (read === undefined) return undefined;
    return () => read.call(auth);
  }

  createSuperAgentClient(): Promise<SuperAgentClient> {
    return this.superAgentRuntime.createClient();
  }

  /**
   * Shows a ticket's pending question as a prompt and reports how it ended.
   * Returns `false` while another dialog owns the screen, so the watcher offers
   * it again later instead of displacing what the person is answering now.
   */
  private promptSuperAgentAttention(
    ticket: SuperAgentTicketWire,
    report: (outcome: SuperAgentAttentionOutcome) => void,
  ): boolean {
    if (this.state.activeDialog !== null || this.state.editorReplacementMounted) return false;
    if (this.state.livePane.pendingApproval !== null) return false;
    if (this.state.livePane.pendingQuestion !== null) return false;
    const focused = (
      this.state.ui as { getFocusedComponent?: () => unknown }
    ).getFocusedComponent?.();
    if (focused !== undefined && focused !== null && focused !== this.state.editor) return false;
    const attentionId = ticket.attention?.id;
    const question = ticket.attention?.question;
    if (attentionId === undefined || question === undefined || question.length === 0) return false;
    const draft = this.state.editor.getText();
    this.dialogController.mountEditorReplacement(
      new SuperAgentAttentionDialogComponent({
        ticketTitle: ticket.title,
        question,
        onAnswer: (answer) => {
          this.restoreInputText(draft);
          void this.answerSuperAgentTicket(ticket.id, attentionId, answer).then((applied) => {
            report(applied ? 'answered' : 'failed');
          });
        },
        onDismiss: () => {
          this.restoreInputText(draft);
          report('dismissed');
        },
      }),
      () => {
        report('displaced');
      },
    );
    return true;
  }

  private async answerSuperAgentTicket(
    ticketId: string,
    attentionId: string,
    answer: string,
  ): Promise<boolean> {
    try {
      const client = await this.superAgentRuntime.createClient();
      const applied = await client.answerTicket(ticketId, answer, attentionId);
      this.showStatus(
        applied
          ? t('tui.superagent.answered', { id: ticketId })
          : t('tui.superagent.notApplied'),
      );
      return applied;
    } catch (error) {
      this.showError(
        t('tui.superagent.attentionAnswerFailed', { error: formatErrorMessage(error) }),
      );
      return false;
    }
  }

  private startSuperAgent(): void {
    if (!isExperimentalFlagEnabled('superagent')) return;
    void this.superAgentRuntime.start();
    this.superAgentWatch.start();
  }

  // =========================================================================
  // Autocomplete & Skill Commands
  // =========================================================================

  getSlashCommands(): readonly KimiSlashCommand[] {
    const builtins = getVisibleBuiltInSlashCommands(this.state.ui.mode);
    return [...builtins, ...this.skillCommands, ...this.pluginCommands];
  }

  private setupAutocomplete(): void {
    const slashCommands: SlashAutocompleteCommand[] = this.getSlashCommands().map((cmd) => {
      const completer = cmd.completeArgs;
      return {
        name: cmd.name,
        aliases: cmd.aliases,
        description: cmd.description,
        skillPath: cmd.skillPath,
        skillSource: cmd.skillSource,
        isSkill: cmd.isSkill,
        workspaceDir: cmd.workspaceDir,
        ...(cmd.argumentHint !== undefined ? { argumentHint: cmd.argumentHint } : {}),
        ...(completer !== undefined
          ? { getArgumentCompletions: (prefix: string) => completer(prefix) }
          : {}),
      };
    });
    const skillCommandNames = new Set(this.skillCommandMap.keys());
    const provider = new FileMentionProvider(
      slashCommands,
      this.state.appState.workDir,
      this.fdPath,
      this.state.appState.additionalDirs,
      () => this.state.appState.inputMode,
      skillCommandNames,
      this.environmentIdOf(this.state.appState.environment) === 'local'
        ? undefined
        : async (query: string) => {
            const session = this.session;
            if (session === undefined) return undefined;
            const result = await this.harness.suggestFiles(this.state.appState.workDir, {
              query,
              sessionId: session.id,
              followGitignore: false,
            });
            return result?.items;
          },
      ({ commandName, path, start }) => {
        this.skillVariantPaths.set(start, {
          commandName: commandName.startsWith('skill:') ? commandName : `skill:${commandName}`,
          path,
        });
      },
    );
    this.state.editor.setAutocompleteProvider(provider);

    const argumentHints = new Map<string, string>();
    for (const cmd of slashCommands) {
      if (cmd.argumentHint === undefined) continue;
      argumentHints.set(cmd.name, cmd.argumentHint);
      for (const alias of cmd.aliases ?? []) {
        argumentHints.set(alias, cmd.argumentHint);
      }
    }
    this.state.editor.setArgumentHints(argumentHints);
    this.state.editor.setSkillCommandNames(skillCommandNames);
  }

  refreshSlashCommandAutocomplete(): void {
    this.sessionEventHandler.notifications.setEnabled(isExperimentalFlagEnabled('notify_user'));
    this.setupAutocomplete();
  }

  async refreshSkillCommands(session?: SkillListSession): Promise<void> {
    if (session === undefined) {
      // v2 engine: skills live on the workspace handler, not the session, so
      // they are available before the first (lazy) session is created — the
      // workspace catalog is the same merged view a session would serve.
      try {
        const skills = await this.harness.listWorkspaceSkills(this.state.appState.workDir);
        this.applySkillCommands(skills);
      } catch {}
      return;
    }

    let skills;
    try {
      skills = await session.listSkills();
    } catch {
      return;
    }
    this.applySkillCommands(skills);
  }

  private applySkillCommands(skills: readonly SkillSummary[]): void {
    const skillCommands = buildSkillSlashCommands(skills);
    const pathsBySkillName = new Map<string, Set<string>>();
    for (const command of skillCommands.commands) {
      const skillName = skillCommands.commandMap.get(command.name);
      if (skillName === undefined || command.skillPath === undefined) continue;
      const paths = pathsBySkillName.get(skillName) ?? new Set<string>();
      paths.add(command.skillPath);
      pathsBySkillName.set(skillName, paths);
    }
    this.skillCommands = skillCommands.commands;
    this.skillCommandMap.clear();
    for (const [commandName, skillName] of skillCommands.commandMap) {
      this.skillCommandMap.set(commandName, skillName);
    }
    this.skillCommandDefaultPaths.clear();
    for (const [commandName, path] of skillCommands.defaultPaths) {
      this.skillCommandDefaultPaths.set(commandName, path);
    }
    for (const [start, selection] of this.skillVariantPaths) {
      const skillName =
        this.skillCommandMap.get(selection.commandName) ??
        this.skillCommandMap.get(selection.commandName.replace(/^skill:/, ''));
      if (skillName === undefined || !pathsBySkillName.get(skillName)?.has(selection.path)) {
        this.skillVariantPaths.delete(start);
      }
    }
    this.setupAutocomplete();
  }

  retainSkillVariantSelection(text: string): void {
    if (this.skillVariantPaths.size === 0) return;
    const tokens = findInlineSkillTokens(text, { isKnownSkill: () => true, includeLeading: true });
    for (const [start, selection] of this.skillVariantPaths) {
      const token = tokens.find((candidate) => candidate.start === start);
      const commandName = token?.commandName;
      if (
        commandName !== selection.commandName &&
        `skill:${commandName}` !== selection.commandName
      ) {
        this.skillVariantPaths.delete(start);
      }
    }
  }

  skillVariantPathForCommand(commandName: string, tokenStart: number): string | undefined {
    const selection = this.skillVariantPaths.get(tokenStart);
    if (selection?.commandName !== commandName && selection?.commandName !== `skill:${commandName}`)
      return undefined;
    return selection.path;
  }

  defaultSkillPathForCommand(commandName: string): string | undefined {
    const normalized = commandName.toLowerCase();
    return (
      this.skillCommandDefaultPaths.get(commandName) ??
      this.skillCommandDefaultPaths.get(normalized) ??
      this.skillCommandDefaultPaths.get(`skill:${normalized}`)
    );
  }

  async refreshPluginCommands(session?: Session): Promise<void> {
    if (session === undefined) {
      // v2 engine: the enabled plugin commands are an app-global live view,
      // available before the first (lazy) session is created.
      try {
        const defs = await this.harness.listPluginCommands();
        this.applyPluginCommands(defs);
      } catch {}
      return;
    }

    let defs;
    try {
      defs = await session.listPluginCommands();
    } catch {
      return;
    }
    this.applyPluginCommands(defs);
  }

  private applyPluginCommands(defs: readonly PluginCommandDef[]): void {
    const pluginSlashCommands = buildPluginSlashCommands(defs);
    this.pluginCommands = pluginSlashCommands.commands;
    this.pluginCommandMap.clear();
    for (const [commandName, body] of pluginSlashCommands.commandMap) {
      this.pluginCommandMap.set(commandName, body);
    }
    this.setupAutocomplete();
  }

  // =========================================================================
  // Lifecycle
  // =========================================================================

  async start(): Promise<void> {
    startupTrace('tui:start');
    // Signal handlers must be installed before raw mode to avoid EIO loops.
    this.registerSignalHandlers();
    const releaseResume = this.programResume.hold();
    // Outer try rolls back signal listeners on startup failure.
    try {
      // The workspace trust gate must run before anything else in startup —
      // including the migration branch: a workspace that needs migration is
      // not implicitly trusted, and later startup steps spawn child processes.
      // Resolving the startup session first may move the launch directory
      // (cross-worktree `kimi -S`), so the trust prompt must see the final one.
      startupTrace('trustPrompt:begin');
      await this.locateStartupSession();
      const trustPromptStartedLoop = await this.maybeRunWorkspaceTrustPrompt();
      startupTrace('trustPrompt:end');
      const msys2PromptStartedLoop = await this.maybeRunMsys2Prompt(trustPromptStartedLoop);

      if (this.migrationPlan !== null) {
        // Migration needs the event loop running first (pi-tui component).
        // When the trust prompt already started it, starting it again would
        // re-run pi-tui's terminal.start() — stacking a second Kitty
        // keyboard-protocol push and duplicate stdin listeners.
        if (!trustPromptStartedLoop && !msys2PromptStartedLoop) this.startEventLoop();
        try {
          const migrationResult = await this.runMigrationScreen(this.migrationPlan);
          if (this.migrateOnly) {
            const failed = migrationResult.decision === 'now' && migrationResult.migrated === false;
            this.disposeTerminalTracking();
            this.programResume.clearForExit();
            this.state.ui.stop();
            await this.onExit?.(failed ? 1 : 0);
            return;
          }
          const shouldReplayHistory = await this.initMainTui();
          this.startBackgroundFdAutocomplete();
          await this.finishStartup(shouldReplayHistory);
        } catch (error) {
          this.disposeTerminalTracking();
          this.state.ui.stop();
          throw error;
        }
        return;
      }

      startupTrace('initMainTui:begin');
      const shouldReplayHistory = await this.initMainTui();
      startupTrace('initMainTui:end');
      // Debug-only input→render latency overlay (KIMI_TUI_INPUT_LATENCY=1).
      if (process.env['KIMI_TUI_INPUT_LATENCY']) installInputLatencyProbe(this.state.ui);
      // When the trust prompt already started the event loop, starting it
      // again would re-run pi-tui's terminal.start() — stacking a second
      // Kitty keyboard-protocol push (leaking CSI-u mode past exit) and
      // duplicate stdin listeners.
      if (!trustPromptStartedLoop && !msys2PromptStartedLoop) this.startEventLoop();
      startupTrace('eventLoop:started');
      try {
        this.startBackgroundFdAutocomplete();
        startupTrace('finishStartup:begin');
        await this.finishStartup(shouldReplayHistory);
        startupTrace('finishStartup:end');
      } catch (error) {
        this.disposeTerminalTracking();
        this.state.ui.stop();
        throw error;
      }
    } catch (error) {
      this.programResume.preserveForSignal();
      this.unregisterSignalHandlers();
      throw error;
    } finally {
      releaseResume();
    }
  }

  private async loadBanner(): Promise<void> {
    const provider = new BannerProvider(this.state.appState.version);
    const displayState = await readBannerDisplayState();
    const now = new Date();
    const audience = this.harness.auth.getCachedAccessToken().then(
      (accessToken) => resolveBannerAudienceContext(accessToken),
      (): BannerAudienceContext => ({ login: 'unknown' }),
    );
    const banner = await provider.load({
      state: displayState,
      now,
      audience,
    });
    this.state.appState.banner = banner;
    if (banner === null) return;

    this.renderBanner();
    this.state.ui.requestRender();

    if (banner.display === 'always') return;
    try {
      await writeBannerDisplayState({
        version: 1,
        shown: {
          ...displayState.shown,
          [banner.key]: { lastShownAt: now.toISOString() },
        },
      });
    } catch {
      // Best-effort: banner display state should never block startup.
    }
  }

  private renderBanner(): void {
    if (this.state.appState.banner === null || this.state.appState.banner === undefined) {
      return;
    }
    if (this.state.transcriptContainer.children.some((child) => child instanceof BannerComponent)) {
      return;
    }
    const welcomeIndex = this.state.transcriptContainer.children.findIndex(
      (child) => child instanceof WelcomeComponent,
    );
    const banner = new BannerComponent(this.state.appState.banner);
    if (welcomeIndex >= 0) {
      this.state.transcriptContainer.insertChild(welcomeIndex + 1, banner);
    } else {
      this.state.transcriptContainer.insertChild(0, banner);
    }
    this.state.transcriptContainer.invalidate();
  }

  private async initMainTui(): Promise<boolean> {
    const shouldReplayHistory = await this.init();

    if (this.session === undefined) {
      const workDir = this.state.appState.workDir;
      const workspaceAdditionalDirs = await Promise.resolve()
        .then(() => this.harness.getWorkspaceAdditionalDirs(workDir))
        .catch((error: unknown) => {
          this.appendStartupNotice(getWorkspaceDirsUnavailableNotice(formatErrorMessage(error)));
          return [];
        });
      if (workspaceAdditionalDirs.length > 0) {
        this.setAppState({
          additionalDirs: [
            ...new Set([...workspaceAdditionalDirs, ...this.state.appState.additionalDirs]),
          ],
        });
      }
    }

    // Mount only after init() succeeds; see mountFooter().
    this.mountFooter();
    this.renderWelcome();
    void this.loadBanner();
    void this.authFlow.refreshManagedWorkspaceInBackground();
    this.setupAutocomplete();
    void this.loadPersistedInputHistory();
    setEditorSlot(this.state, this.state.editor);
    this.state.ui.setFocus(this.state.editor);
    this.applyRecommendedEffortInBackground();
    this.refreshModelSwitchConfirmConfigInBackground();
    return shouldReplayHistory;
  }

  private startEventLoop(): void {
    // Dispose any previous focus/clipboard/theme tracking so re-entering the
    // event loop (e.g. a future TUI reconnect) can't stack duplicate listeners.
    this.disposeTerminalTracking();
    this.state.ui.start();
    this.programStatus.refresh();
    this.startClipboardImageHintController();
    this.terminalFocusTrackingDispose = installTerminalFocusTracking(this.state);
    this.refreshTerminalThemeTracking();
  }

  private startClipboardImageHintController(): void {
    this.clipboardImageHintController = new ClipboardImageHintController({
      ui: this.state.ui,
      footer: this.state.footer,
      getModelSupportsImage: () => this.supportsCurrentModelCapability('image_in'),
      requestRender: () => {
        this.state.ui.requestRender();
      },
    });
    this.clipboardImageHintController.start();
  }

  private startBackgroundFdAutocomplete(): void {
    if (this.fdDownloadStarted) return;
    this.fdDownloadStarted = true;

    this.fdPath = detectFdPath();
    if (this.fdPath !== null) {
      this.setupAutocomplete();
      return;
    }

    void ensureFdPath()
      .then((fdPath) => {
        if (fdPath === null) return;
        this.fdPath = fdPath;
        this.setupAutocomplete();
      })
      .catch(() => {
        // Best-effort background bootstrap: autocomplete keeps using the filesystem fallback.
      });
  }

  private applyRecommendedEffortInBackground(): void {
    void this.backgroundRefreshPromise?.then(async () => {
      await applyRecommendedEffort({
        fetchConfig: async () =>
          getRecommendedEffortConfig({
            accessToken: await this.harness.auth.getCachedAccessToken(),
          }),
        getConfig: () => this.harness.getConfig(),
        setConfig: (patch) => this.harness.setConfig(patch),
        track: (event, properties) => {
          this.track(event, properties);
        },
      });
    });
  }

  private refreshModelSwitchConfirmConfigInBackground(): void {
    void (async () => {
      try {
        await refreshModelSwitchConfirmConfig({
          accessToken: await this.harness.auth.getCachedAccessToken(),
        });
      } catch {
        // Best-effort warm-up: a failed token lookup or fetch just leaves the
        // dialog gated off.
      }
    })();
  }

  private async refreshProviderModelsInBackground(): Promise<void> {
    try {
      const result = await this.authFlow.refreshProviderModels();
      for (const c of result.changed) {
        if (c.added <= 0) continue;
        this.showStatus(`${c.provider_name} · +${String(c.added)} model${c.added > 1 ? 's' : ''}.`);
      }
      let membershipRevoked = false;
      for (const f of result.failed) {
        if (
          f.provider === DEFAULT_OAUTH_PROVIDER_NAME &&
          f.reason === BUSINESS_MEMBERSHIP_REVOKED_MESSAGE
        ) {
          const message = revokeCliBusinessMembership(this);
          this.showError(message);
          membershipRevoked = true;
          continue;
        }
        this.showStatus(
          t('tui.statusMessages.skippedRefreshing', { provider: f.provider, reason: f.reason }),
          'warning',
        );
      }
      if (membershipRevoked) {
        await this.authFlow.waitForRevocationLogout();
      }
      if (result.retired_default !== undefined) {
        await this.modelMigration.retire(result.retired_default);
      }
    } catch {
      // Best-effort: startup must not crash on background refresh failures.
    }
  }

  private async migrateLegacySurveySetting(): Promise<void> {
    const legacyValue = this.state.appState.disableFeedbackSurvey;
    try {
      const outcome = await migrateLegacySurveySetting({
        legacyValue,
        getConfig: () => this.harness.getConfig(),
        setConfig: (patch) => this.harness.setConfig(patch),
        dropLegacy: removeLegacySurveySetting,
        warn: (message) => {
          this.showStatus(message, 'warning');
        },
      });
      this.setAppState({ disableFeedbackSurvey: outcome.value });
      if (outcome.action === undefined) return;
      this.track('survey_setting_migration', {
        legacy: legacyValue,
        configured: outcome.configured ?? 'absent',
        action: outcome.action,
      });
    } catch {}
  }

  private async finishStartup(shouldReplayHistory: boolean): Promise<void> {
    if (this.startupNotice !== undefined) {
      this.showStatus(this.startupNotice);
      this.startupNotice = undefined;
    }
    void this.showTmuxKeyboardWarningIfNeeded();
    void this.migrateLegacySurveySetting();
    // Config diagnostics (deprecated keys/env vars, invalid sections) in
    // warning yellow at boot; `run-prompt`/`run-v2-print` print them to
    // stderr for non-interactive runs.
    void this.showConfigWarningsIfAny();
    if (this.state.startupState === 'picker') {
      await this.bootstrapFromPicker();
      void this.tuiModePrompt.run();
      this.startSuperAgent();
      void this.backgroundRefreshPromise?.then(() => {
        this.modelMigration.request();
      });
      return;
    }
    if (shouldReplayHistory) {
      await this.sessionReplay.hydrateFromReplay(this.requireSession());
      this.applyStartupPermissionAndPlanToAppState();
    }
    if (this.startupResume?.plan.kind === 'switch') {
      this.showStatus(switchedNotice(this.startupResume.plan.location.cwd));
      if (this.startupResume.plan.missing) {
        this.showStatus(
          missingWorkdirNotice(this.startupResume.plan.location.cwd),
          'warning',
        );
      }
    } else if (this.startupResume?.plan.kind === 'here' && this.startupResume.plan.missing) {
      this.showStatus(
        missingWorkdirNotice(this.startupResume.target.workDir),
        'warning',
      );
    }
    this.startupResume = undefined;
    const resumeState = this.session?.getResumeState();
    this.surveyController.seedFromResumedAgents(resumeState?.sessionMetadata.agents ?? {});
    if (resumeState?.warning !== undefined) {
      this.showStatus(`Warning: ${resumeState.warning}`, 'warning');
    }
    if (this.session !== undefined) {
      this.sessionEventHandler.startSubscription();
      void this.showSessionWarnings(this.session);
    }
    if (shouldReplayHistory) {
      void this.cacheHint.maybeShowOnResume();
    }
    void this.fetchSessions();
    if (this.session !== undefined) {
      this.updateTerminalTitle();
    }
    void this.refreshSkillCommands(this.session);
    void this.refreshPluginCommands(this.session);
    void this.backgroundRefreshPromise?.then(() => {
      this.modelMigration.request();
    });
    if (this.options.startup.worktree !== undefined) {
      void this.worktreeCreation.run(this.options.startup.worktree, {
        enter: (location) => this.startSessionAt(location),
      });
    }
    void this.tuiModePrompt.run();
  }

  private async refreshExperimentalFeaturesFromConfig(): Promise<void> {
    if (typeof this.harness.getExperimentalFeatures !== 'function') return;
    const generation = ++this.experimentalRefreshGeneration;
    try {
      const features = await this.harness.getExperimentalFeatures();
      if (this.aborted || generation < this.experimentalRefreshGeneration) return;
      setExperimentalFeatures(features);
      this.sessionEventHandler.notifications.setEnabled(isExperimentalFlagEnabled('notify_user'));
      this.refreshSlashCommandAutocomplete();
      if (isExperimentalFlagEnabled('prompt_prediction')) {
        this.promptPredictionController?.handleLoopIdle();
      } else {
        this.promptPredictionController?.reset();
      }
      this.state.ui.requestRender();
    } catch {}
  }

  private async locateStartupSession(): Promise<void> {
    const id = this.options.startup.sessionFlag;
    if (id === undefined || id === '') return;
    const [target] = await this.harness.listSessions({ sessionId: id });
    if (target !== undefined) await this.planStartupResume(target);
  }

  private resolveStartupPathsForLocationChange(launchDir: string): void {
    const additionalDirs = resolveAdditionalDirs(
      this.resolvedStartupAdditionalDirs ?? this.options.startup.additionalDirs,
      launchDir,
    );
    if (additionalDirs !== undefined) this.resolvedStartupAdditionalDirs = additionalDirs;
    const agentFiles =
      this.state.appState.agentFiles !== undefined && this.state.appState.agentFiles.length > 0
        ? resolveLaunchPaths(
            { agentFiles: [...this.state.appState.agentFiles], skillsDirs: [] },
            launchDir,
          ).agentFiles
        : undefined;
    if (additionalDirs !== undefined || agentFiles !== undefined) {
      this.setAppState({
        ...(additionalDirs === undefined ? {} : { additionalDirs }),
        ...(agentFiles === undefined ? {} : { agentFiles }),
      });
    }
  }

  private async planStartupResume(target: SessionSummary): Promise<void> {
    const launchDir = this.state.appState.workDir;
    const plan = await planResume(this.harness, target, this.state.appState);
    this.startupResume = { target, plan };
    if (plan.kind === 'switch') {
      this.resolveStartupPathsForLocationChange(launchDir);
      this.setAppState({
        workDir: plan.location.cwd,
        projectRoot: plan.location.projectRoot,
        isGitRepo: plan.location.isGitRepo,
        worktree: plan.location.worktree,
      });
    }
  }

  private async showSessionWarnings(session: Session): Promise<void> {
    try {
      const warnings = await session.getSessionWarnings();
      if (this.session !== session) return;
      for (const warning of warnings) {
        const severity = warning.severity === 'error' ? 'error' : 'warning';
        this.showStatus(`Warning: ${warning.message}`, severity);
      }
    } catch {
      // Best-effort: startup must not block on warning retrieval.
    }
  }

  private async showTmuxKeyboardWarningIfNeeded(): Promise<void> {
    const warning = await detectTmuxKeyboardWarning();
    if (warning === undefined || this.aborted) return;
    this.showStatus(warning, 'warning');
  }

  private async init(): Promise<boolean> {
    setExperimentalFeatures(await this.harness.getExperimentalFeatures());
    applyTranscriptPresentation(this);
    this.sessionEventHandler.notifications.setEnabled(isExperimentalFlagEnabled('notify_user'));
    if (this.state.ui.mode === 'fullscreen') {
      this.track('transcript_display_settings', {
        tool_call_density: this.state.appState.transcript.toolCallDensity,
        thinking: this.state.appState.transcript.thinking,
        source: 'startup',
      });
    }
    await this.authFlow.refreshAvailableModels();
    this.backgroundRefreshPromise = this.refreshProviderModelsInBackground();

    const { startup } = this.options;
    const { workDir } = this.state.appState;
    let session: Session | undefined;
    let shouldReplayHistory = false;
    const isResumeStartup = startup.sessionFlag !== undefined || startup.continueLast;
    const createSessionOptions: MutableCreateSessionOptions = {
      workDir,
      model: startup.model,
      permission: startup.auto ? 'auto' : startup.yolo ? 'yolo' : undefined,
      planMode: startup.plan ? true : undefined,
      // --agent/--agent-file bind the startup session only; sessions created
      // later in this process fall back to the default profile.
      agentProfile: startup.agentProfile,
      agentFiles: startup.agentFiles?.length ? [...startup.agentFiles] : undefined,
    };
    if (this.state.appState.additionalDirs.length > 0) {
      createSessionOptions.additionalDirs = [...this.state.appState.additionalDirs];
    }
    const startupAdditionalDirs =
      this.resolvedStartupAdditionalDirs ?? this.options.startup.additionalDirs ?? [];
    if (startupAdditionalDirs.length > 0) {
      createSessionOptions.additionalDirs = [...startupAdditionalDirs];
    }

    try {
      if (isResumeStartup) {
        if (startup.sessionFlag === '') {
          this.state.startupState = 'picker';
          return false;
        }

        if (startup.sessionFlag !== undefined) {
          const sessions =
            this.startupResume === undefined
              ? await this.harness.listSessions({ sessionId: startup.sessionFlag })
              : [this.startupResume.target];
          const target = sessions[0];
          if (target === undefined) {
            throw new Error(`Session "${startup.sessionFlag}" not found.`);
          }
          if (
            this.startupResume?.plan.kind === 'other-project' ||
            (this.startupResume === undefined && !sameDir(target.workDir, workDir))
          ) {
            this.state.ui.stop();
            const hint = resumeElsewhereHint(startup.sessionFlag, target.workDir);
            process.stderr.write(
              `${currentTheme.fg('warning', `${hint.summary}\n${hint.detail}`)}\n\n`,
            );
            throw new Error(hint.summary);
          }
          session = await this.harness.resumeSession({
            id: startup.sessionFlag,
            additionalDirs: createSessionOptions.additionalDirs,
            replayTurnLimit: REPLAY_TURN_LIMIT,
          });
          shouldReplayHistory = true;
        } else {
          // Only the most recent session matters here — fetch a one-item page
          // instead of materializing the whole listing.
          const page = await this.harness.listSessionsPage({ workDir, limit: 1 });
          const target = page.items[0];
          if (target !== undefined) {
            await this.planStartupResume(target);
            session = await this.harness.resumeSession({
              id: target.id,
              additionalDirs: createSessionOptions.additionalDirs,
              replayTurnLimit: REPLAY_TURN_LIMIT,
            });
            shouldReplayHistory = true;
          } else {
            session = await this.harness.createSession(createSessionOptions);
            this.startupNotice = combineStartupNotice(
              this.startupNotice,
              `No sessions to continue under "${workDir}"; starting a fresh session.`,
            );
          }
        }
      } else {
        // Lazy session creation (v2 engine): start session-less and create the
        // session on the first message. Startup flags are carried in appState
        // and applied when that session is created; until then the footer
        // shows the config defaults the engine would apply at createSession
        // time (model, permission, plan mode, thinking effort, context cap).
        await this.hydrateLazyConfigDefaults();
        this.appendStartupNotice(getSessionlessStartupNotice());
      }
      if (session !== undefined && shouldReplayHistory) {
        await this.applyStartupModesToResumedSession(session);
        if (startup.model !== undefined) {
          try {
            await session.setModel(startup.model);
          } catch (error) {
            this.showError(formatErrorMessage(error));
          }
        }
      }
    } catch (error) {
      if (!isOAuthLoginRequiredError(error)) throw error;
      this.authFlow.enterLoginRequiredStartupState();
      return false;
    }

    if (session !== undefined) {
      await this.setSession(
        session,
        shouldReplayHistory ? session.getResumeState()?.agents[MAIN_AGENT_ID]?.userTurnCount : 0,
      );
      await this.syncRuntimeState(session);
    }
    this.applyStartupPermissionAndPlanToAppState();
    this.state.startupState = 'ready';
    this.startSuperAgent();
    return shouldReplayHistory;
  }

  requestExit(): Promise<void> {
    return this.worktreeExit.exit();
  }

  async stop(exitCode?: number): Promise<void> {
    if (this.isShuttingDown) return;
    this.isShuttingDown = true;
    this.programResume.clearForExit();
    this.unregisterSignalHandlers();
    this.aborted = true;
    // A Ctrl+C during shutdown means "don't wait for slow hooks": skip the
    // remaining graceful close and get out immediately. Captured at the UI
    // input-listener level so it works no matter which component holds focus
    // (a dialog may have replaced the editor).
    const removeForceExitListener = this.state.ui.addInputListener((data) => {
      if (!matchesKey(data, Key.ctrl('c'))) return undefined;
      this.forceExitDuringShutdown();
      return { consume: true };
    });
    this.forceExitListenerCleanup = removeForceExitListener;
    // Give the startup provider-model refresh a brief chance to finish before
    // the harness closes (and the process exits): its config writes are each
    // atomic, so draining can only ever leave a complete file behind. Bounded
    // so a slow network never delays the exit, and the bound is cleared once
    // the refresh wins so a finished shutdown does not keep the event loop
    // alive for the rest of the window.
    if (this.backgroundRefreshPromise !== undefined) {
      let drainTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          this.backgroundRefreshPromise,
          new Promise((resolve) => {
            drainTimer = setTimeout(resolve, 1500);
          }),
        ]);
      } finally {
        if (drainTimer !== undefined) clearTimeout(drainTimer);
      }
    }
    this.streamingUI.discardPending();
    // Stop background polling, streaming intervals, and per-component timers
    // before tearing the UI down, so they can't keep firing requestRender after
    // stop() returns (or leak when stop() runs without process.exit).
    this.clearCompactRetryTimer();
    this.tasksBrowserController.close();
    this.btwPanelController.clear();
    this.stopActivitySpinner();
    this.streamingUI.disposeActiveCompactionBlock();
    this.streamingUI.resetToolUi();
    this.disposeTranscriptChildren();
    this.promptPredictionController.dispose();
    this.superAgentWatch.stop();
    try {
      await this.superAgentRuntime.stop();
    } catch (error) {
      this.track('superagent_runtime_stop_failed', { message: formatErrorMessage(error) });
    }
    this.editorKeyboard.dispose();
    this.worktreeCreation.dispose();
    this.surveyController.dispose();
    this.surveySettingSubscription?.();
    this.surveySettingSubscription = undefined;
    this.configDiagnosticsSubscription?.();
    this.configDiagnosticsSubscription = undefined;
    this.state.footer.dispose();
    for (const dispose of this.reverseRpcDisposers) {
      dispose();
    }
    this.reverseRpcDisposers.length = 0;
    this.disposeTerminalTracking();
    // closeSession runs SessionEnd hooks, which can take seconds (bounded by
    // the hook timeout) — keep the last frame from looking like a freeze by
    // saying the shutdown is in progress, with a live spinner so a slow hook
    // is visibly still working.
    this.setShutdownHint(getShuttingDownHint());
    // Restore the terminal even if closing the session / harness throws — a
    // SIGTERM during a network or MCP shutdown must not leave the user stuck in
    // raw mode with a hidden cursor.
    try {
      await this.closeSession(t('tui.statusMessages.sessionChangeReasonShuttingDown'));
      this.clearQueuedMessages();
      this.staging.releaseAll();
      this.staging.deleteStaged(this.imageStore.clear());
      await this.staging.drain();
      await this.worktreePanel.waitForPendingDeletes();
      await this.worktreeExit.finishShutdown();
      await this.harness.close();
    } finally {
      this.state.footer.setTransientHint(null);
      this.forceExitListenerCleanup?.();
      this.forceExitListenerCleanup = undefined;
      this.sessionEventHandler.stopAllMcpServerStatusSpinners();
      this.sessionEventHandler.clearStepRetryAttemptTimer();
      this.uninstallRainbowDance();
      try {
        await this.state.terminal.drainInput();
      } catch {
        // best effort — the terminal may already be dead (SIGHUP / EIO).
      }
      try {
        this.stopUiForExit();
      } catch {
        // best effort terminal restore.
      }
    }
    await this.invokeOnExitOnce(exitCode);
  }

  private async invokeOnExitOnce(exitCode?: number): Promise<void> {
    if (this.exitInvoked) return;
    this.exitInvoked = true;
    if (this.onExit) {
      await this.onExit(exitCode);
    }
  }

  private setShutdownHint(hint: string): void {
    this.state.footer.setTransientHint(hint, { spinning: true });
    this.state.ui.requestRender();
  }

  // Ctrl+C while shutdown hooks run → skip the remaining graceful close. The
  // terminal is still alive (unlike the SIGHUP path), so run the full UI
  // teardown — alternate screen, mouse reporting, autowrap — and the CLI's
  // stty restore via onExit, instead of the bare emergency sequences.
  private forceExitDuringShutdown(): void {
    this.forceExitListenerCleanup?.();
    this.forceExitListenerCleanup = undefined;
    this.state.footer.setTransientHint(null);
    this.programResume.clearForExit({ force: true });
    try {
      this.stopUiForExit();
    } catch {
      restoreTerminalModes();
    }
    if (this.onExit) {
      void this.invokeOnExitOnce(130);
    } else if (!this.exitInvoked) {
      this.exitInvoked = true;
      process.exit(130);
    }
  }

  // SIGHUP / dead-terminal EIO → emergencyTerminalExit (no cleanup, avoids
  // EIO write-loop that can pin a CPU core). SIGTERM → normal stop().
  private registerSignalHandlers(): void {
    this.unregisterSignalHandlers();

    const signals: NodeJS.Signals[] = ['SIGTERM'];
    if (process.platform !== 'win32') {
      signals.push('SIGHUP');
    }

    for (const signal of signals) {
      const handler = (): void => {
        this.programResume.preserveForSignal();
        if (signal === 'SIGHUP') {
          this.emergencyTerminalExit();
          return;
        }
        // Registering a SIGTERM listener disables Node's default exit(143),
        // so we must reinstate it after stop() or on failure.
        this.stop(143).then(
          () => {
            process.exit(143);
          },
          () => {
            this.emergencyTerminalExit(143);
          },
        );
      };
      process.prependListener(signal, handler);
      this.signalCleanupHandlers.push(() => {
        process.off(signal, handler);
      });
    }

    if (process.platform !== 'win32') {
      const sigcontHandler = (): void => {
        if (!this.state.externalEditorRunning && !this.isShuttingDown) {
          this.programResume.republish();
        }
      };
      process.prependListener('SIGCONT', sigcontHandler);
      this.signalCleanupHandlers.push(() => {
        process.off('SIGCONT', sigcontHandler);
      });
    }

    const terminalErrorHandler = (error: Error): void => {
      if (isDeadTerminalError(error)) {
        this.emergencyTerminalExit();
      }
    };
    process.stdout.on('error', terminalErrorHandler);
    process.stderr.on('error', terminalErrorHandler);
    this.signalCleanupHandlers.push(() => {
      process.stdout.off('error', terminalErrorHandler);
    });
    this.signalCleanupHandlers.push(() => {
      process.stderr.off('error', terminalErrorHandler);
    });
  }

  private unregisterSignalHandlers(): void {
    const handlers = this.signalCleanupHandlers;
    this.signalCleanupHandlers = [];
    for (const cleanup of handlers) cleanup();
  }

  // Exit codes follow POSIX 128+signum: 129 = SIGHUP, 143 = SIGTERM.
  private emergencyTerminalExit(exitCode = 129): never {
    this.isShuttingDown = true;
    this.unregisterSignalHandlers();
    // Best-effort terminal restore: stop() may not have run (SIGHUP) or may
    // have thrown (SIGTERM cleanup failure), so recover raw mode / cursor /
    // bracketed paste before exiting instead of leaving the user's shell broken.
    restoreTerminalModes();
    try {
      this.onEmergencyExitHandler?.();
    } catch (error) {
      // best effort stty/host cleanup
      void error;
    }
    process.exit(exitCode);
  }

  private disposeTerminalTracking(): void {
    this.stopTerminalThemeTracking();
    this.clipboardImageHintController?.stop();
    this.clipboardImageHintController = undefined;
    this.terminalFocusTrackingDispose?.();
    this.terminalFocusTrackingDispose = undefined;
  }

  switchTuiMode(mode: TuiMode): TuiModeSwitchResult {
    if (this.isShuttingDown) {
      return { status: 'blocked', reason: 'shutting-down' };
    }
    if (this.state.rendererSession.isSwitching) {
      return { status: 'blocked', reason: 'switching' };
    }
    if (mode === this.state.ui.mode) {
      return { status: 'unchanged', mode };
    }
    if (this.state.externalEditorRunning) {
      return { status: 'blocked', reason: 'external-editor' };
    }
    if (hasActiveScreenTakeover(this.state.ui)) {
      return { status: 'blocked', reason: 'screen-takeover' };
    }
    if (this.state.editorReplacementMounted || this.state.activeDialog !== null) {
      return { status: 'blocked', reason: 'editor-replacement' };
    }
    const result = this.state.rendererSession.switchMode(mode, {
      copyOnSelect: this.state.appState.copyOnSelect !== false,
      wheelScrollLines: resolveWheelScrollLines(this.state.appState.wheelScrollLines),
      onBeforeStart: () => {
        this.remountLayout();
        this.editorKeyboard.resetSelectionCopyState();
      },
    });
    if (result.status === 'switched') {
      if (result.from === 'fullscreen' && this.terminalFocusTrackingDispose !== undefined) {
        this.state.ui.terminal.write(ENABLE_TERMINAL_FOCUS_REPORTING);
      }
      this.setupAutocomplete();
      this.state.terminalState.progressActive = false;
      this.updateActivityPane();
    }
    return result;
  }

  private remountLayout(): void {
    this.state.layoutShell.mount(this.state);
    applyTranscriptPresentation(this);
    this.state.transcriptContainer.invalidate();
    this.updateQueueDisplay();
  }

  private mountFooter(): void {
    this.state.layoutShell.mountFooter(this.state);
  }

  private stopUiForExit(): void {
    this.state.rendererSession.exitToMainScreen(() => {
      this.remountLayout();
    });
  }

  // =========================================================================
  // Input Dispatch
  // =========================================================================

  handlePlanToggle(next: boolean): void {
    void slashCommands.handlePlanCommand(this, next ? 'on' : 'off');
  }

  handleInputModeChange(mode: 'prompt' | 'bash'): void {
    this.setAppState({ inputMode: mode });
    this.surveyController.notifyInputModeChanged(mode);
    this.updateEditorBorderHighlight();
  }

  handleUserInput(text: string, delivery: FollowUpDelivery = 'default'): void {
    if (this.worktreeCreation.busy && text.trim().length > 0) {
      this.state.editor.setText(text);
      this.showStatus(t('tui.worktree.status.waitForSetup'));
      return;
    }
    const wasBashMode = this.state.appState.inputMode === 'bash';
    if (wasBashMode) {
      // A submit always exits bash mode (the `!` is consumed by this command).
      this.state.editor.inputMode = 'prompt';
      this.handleInputModeChange('prompt');
    }
    if (text.trim().length === 0) return;
    if (this.state.appState.isReplaying) {
      this.showError(t('tui.statusMessages.cannotSendWhileReplaying'));
      return;
    }
    // Shell commands are stored with a leading `!` so ↑ recall can tell them
    // apart from prompts and restore bash mode (see CustomEditor's mode-aware
    // history navigation). The `!` is stripped again when the entry is recalled.
    const historyText = wasBashMode ? `!${text}` : text;
    void this.persistInputHistory(historyText);
    if (wasBashMode) {
      // Only one foreground action at a time: queue the shell command while
      // another shell command is running or an agent turn is in progress.
      if (this.state.appState.streamingPhase !== 'idle' || this.state.appState.isCompacting) {
        this.enqueueMessage(text, undefined, 'bash');
        this.updateQueueDisplay();
        this.state.ui.requestRender();
        return;
      }
      void this.runShellCommandFromInput(text);
      return;
    }
    slashCommands.dispatchInput(this, text, delivery);
  }

  async runShellCommandFromInput(command: string): Promise<void> {
    let session = this.session;
    if (session === undefined) {
      session = await this.ensureSession();
      if (session === undefined) return;
      // A concurrent first message may have started a prompt while this lazy
      // creation was in flight (both inputs share the same creation promise);
      // honor the busy gate here, like handleUserInput does before the await,
      // instead of running the shell command concurrently with an agent turn.
      if (this.state.appState.streamingPhase !== 'idle' || this.state.appState.isCompacting) {
        this.enqueueMessage(command, undefined, 'bash');
        this.updateQueueDisplay();
        this.state.ui.requestRender();
        return;
      }
    }
    // Echo the command locally (bash-input) with a `$` prompt. The agent also
    // records it for resume; this is the live view.
    this.appendTranscriptEntry({
      id: nextTranscriptId(),
      kind: 'user',
      turnId: undefined,
      renderMode: 'plain',
      content: currentTheme.fg('shellMode', `$ ${command}`),
      bullet: '',
    });
    // Create the live output entry up front. ShellRunComponent owns its own
    // rendering (running card → final view) and is mutated in place as output
    // streams in and on completion.
    const commandId = nextTranscriptId();
    const outputEntry: TranscriptEntry = {
      id: commandId,
      kind: 'status',
      turnId: undefined,
      renderMode: 'plain',
      content: '',
    };
    const outputComponent = new ShellRunComponent(() => this.state.ui.requestRender());
    // Inherit the current ctrl+o state, same as freshly mounted tool calls —
    // the global toggle only reaches components that exist when it fires.
    if (this.state.transcriptContainer.toolOutputExpanded) outputComponent.setExpanded(true);
    this.shellOutputStreams.set(commandId, { entry: outputEntry, component: outputComponent });
    this.state.transcriptEntries.push(outputEntry);
    markTranscriptComponent(outputComponent, outputEntry);
    this.state.transcriptContainer.addChild(outputComponent);
    // Treat command execution as a streaming phase so input queues, the activity
    // pane shows the moon spinner, and ctrl+b is enabled while it runs.
    this.setAppState({ streamingPhase: 'shell' });
    this.state.ui.requestRender();

    this.track('shell_command');

    void session.runShellCommand(command, { commandId }).then(
      ({ stdout, stderr, isError, backgrounded }) => {
        this.finishShellOutput(commandId, stdout, stderr, isError, backgrounded);
      },
      (error: unknown) => {
        const message = formatErrorMessage(error);
        this.finishShellOutput(commandId, '', message, true);
        this.showError(t('tui.statusMessages.shellCommandFailed', { message }));
      },
    );
  }

  handleShellOutput(event: { commandId: string; update: { kind: string; text?: string } }): void {
    const stream = this.shellOutputStreams.get(event.commandId);
    if (stream === undefined) return;
    const text = event.update.text ?? '';
    if (text.length === 0) return;
    stream.component.append(text);
  }

  handleShellStarted(event: { commandId: string; taskId: string }): void {
    const stream = this.shellOutputStreams.get(event.commandId);
    if (stream === undefined) return;
    stream.taskId = event.taskId;
  }

  cancelRunningShellCommand(): void {
    const session = this.session;
    if (session === undefined) return;
    for (const commandId of this.shellOutputStreams.keys()) {
      void session.cancelShellCommand(commandId).catch((error: unknown) => {
        this.showError(
          t('tui.statusMessages.failedToCancelShellCommand', {
            error: formatErrorMessage(error),
          }),
        );
      });
    }
  }

  private finishShellOutput(
    commandId: string,
    stdout: string,
    stderr: string,
    isError?: boolean,
    backgrounded?: boolean,
  ): void {
    const stream = this.shellOutputStreams.get(commandId);
    if (stream === undefined) return;
    if (backgrounded === true) {
      // The command was moved to the background. When detachRunningShellCommand
      // did it, the stream is already gone and this is a no-op. When the engine
      // did it on its own (foreground timeout), nothing else drops the stream,
      // so finalize the card here: otherwise it keeps ticking its timer and
      // Ctrl+B keeps taking the shell branch against a backgrounded task.
      stream.component.finishBackgrounded();
      stream.entry.content = t('tui.statusMessages.movedToBackground');
      this.shellOutputStreams.delete(commandId);
      // The backgrounded command's notification turn owns the streaming phase
      // and drains the queue when it completes, same as the detach path.
      return;
    }
    stream.component.finish(stdout, stderr, isError);
    // Keep the transcript entry's metadata in sync for anything that reads it
    // (export / copy). The component renders itself.
    stream.entry.content = formatBashOutputForDisplay(stdout, stderr, isError);
    this.shellOutputStreams.delete(commandId);
    // When the last shell command finishes, leave the shell streaming phase,
    // release one queued message (if any), and refresh the activity pane.
    if (this.shellOutputStreams.size === 0) {
      this.setAppState({ streamingPhase: 'idle' });
      this.drainOneQueuedMessage();
    }
  }

  private drainOneQueuedMessage(): void {
    const session = this.session;
    if (session === undefined) return;
    const item = this.shiftQueuedMessage();
    if (item === undefined) return;
    if (item.mode === 'bash') {
      this.staging.releaseQueued([item]);
      void this.runShellCommandFromInput(item.text);
    } else {
      this.sendQueuedMessage(session, item);
    }
    this.updateQueueDisplay();
  }

  async sendNormalUserInput(
    text: string,
    preExtracted?: ExtractionResult,
    delivery: FollowUpDelivery = 'default',
  ): Promise<void> {
    if (hasUnavailableSessionModel(this)) return;
    if (this.btwPanelController.sendUserInput(text)) return;
    if (this.state.appState.model.trim().length === 0) {
      this.showError(getLlmNotSetMessage());
      return;
    }
    let extraction: ReturnType<typeof extractMediaAttachments>;
    if (preExtracted === undefined) {
      // A just-pasted image/video may still be finishing its background
      // ingestion (compression/daemon upload): give it a bounded moment so
      // the submit can use the daemon-ref form — a slower image ingestion
      // extracts to the inline fallback instead, a slower video upload
      // refuses the submission below. Undefined when nothing is pending,
      // keeping the media-free send path synchronous.
      const ingestionWait = pendingMediaIngestions(
        text,
        this.imageStore,
        MEDIA_INGESTION_SUBMIT_WAIT_MS,
      );
      if (ingestionWait !== undefined) await ingestionWait;
    }
    try {
      // A cache-hint-swallowed resend passes its pre-dialog extraction back
      // in: the image store may already be cleared (e.g. after "Start a new
      // session"), so re-extracting from the text would lose the media.
      // Bare image paths attach during extraction; their paste-time
      // ingestion (compression/daemon upload) is awaited inside it. A
      // media-free text extracts synchronously, so the submit path only
      // yields when a path actually has to be read.
      const extracted =
        preExtracted ??
        extractMediaAttachments(
          text,
          this.imageStore,
          (attachment, bytes, mime, width, height) =>
            this.editorKeyboard.prepareImageAttachment(attachment, bytes, mime, width, height),
          (attachment, mime, path) =>
            this.editorKeyboard.prepareDocumentAttachment(attachment, mime, path),
        );
      extraction = extracted instanceof Promise ? await extracted : extracted;
      if (preExtracted !== undefined) {
        const parts = refreshExpiringImageFileRefs(
          extraction.parts,
          extraction.imageAttachmentIds,
          this.imageStore,
        );
        if (parts !== extraction.parts) extraction = { ...extraction, parts };
      }
    } catch (error) {
      // A pasted video's daemon upload was unusable (still in flight,
      // failed, expired); nothing was dispatched.
      this.showError(
        t('tui.statusMessages.failedToPrepareMediaAttachment', {
          error: formatErrorMessage(error),
        }),
      );
      return;
    }
    // Create the staging lease right after extraction, so every exit below
    // releases through the tracker instead of open-coding ids — a
    // forgotten exit degrades to an unclaimed lease (swept by `releaseAll`)
    // instead of a permanently retained upload. The lease carries the
    // exact-binding submission id: the consuming turn's `turn.started` echoes
    // it as `promptId`. A goal-active submission is steered and binds its
    // lease explicitly in sendMessageInternal, so it gets no id.
    const stagingLease = this.staging.create(
      // One retain per unique id per extraction: dedupe repeated placeholder
      // occurrences so the lease's id multiplicity matches the retain count.
      [
        ...new Set([
          ...extraction.imageAttachmentIds,
          ...extraction.videoAttachmentIds,
          ...extraction.documentAttachmentIds,
        ]),
      ],
      [],
      'user',
      extraction.hasMedia && this.state.appState.goal?.status !== 'active'
        ? randomUUID()
        : undefined,
    );
    if (!this.validateMediaCapabilities(extraction)) {
      this.staging.release(stagingLease);
      return;
    }
    // Idle cache-hint interception sits before session creation; it is
    // synchronous unless a hint actually fires. Aside from the bounded
    // ingestion wait above, the send path stays await-free up to sendMessage.
    if (this.cacheHint.maybeInterceptOnSubmit(text, extraction)) {
      // The stash owns the extraction from here: its resend re-leases inside
      // the re-entered send path, its restore goes through releaseRecalled
      // (see CacheHintController). Detach so the stash is not double-owned.
      this.staging.defer(stagingLease);
      return;
    }
    let session = this.session;
    if (session === undefined) {
      session = await this.ensureSession();
      if (session === undefined) {
        this.staging.release(stagingLease);
        return;
      }
    }
    if (extraction.hasMedia) {
      this.sendMessage(
        session,
        text,
        {
          hasMedia: true,
          parts: extraction.parts,
          imageAttachmentIds: extraction.imageAttachmentIds,
          videoAttachmentIds: extraction.videoAttachmentIds,
          documentAttachmentIds: extraction.documentAttachmentIds,
          lease: stagingLease,
        },
        delivery,
      );
    } else {
      this.sendMessage(session, text, undefined, delivery);
    }
    this.updateQueueDisplay();
    this.state.ui.requestRender();
  }

  async sendInlineSkillUserInput(
    text: string,
    activations: readonly InlineSkillActivation[],
    preExtracted?: ExtractionResult,
    delivery: FollowUpDelivery = 'default',
  ): Promise<void> {
    if (hasUnavailableSessionModel(this)) return;
    return this.messageDispatch.sendInlineSkillUserInput(text, activations, preExtracted, delivery);
  }

  prepareSkillActivations(
    activations: readonly InlineSkillActivation[],
    mediaSnapshots?: readonly MediaAttachment[],
  ): PreparedSkillActivations {
    const prepared: PreparedSkillActivations = {
      skills: [],
      mediaAttachmentIds: [],
      stagingPaths: [],
      cachedVideos: [],
    };
    try {
      for (const activation of activations) {
        if (activation.args === undefined) {
          prepared.skills.push({ name: activation.skillName, path: activation.path });
          continue;
        }
        const rewrite = rewriteMediaPlaceholders(
          activation.args,
          this.imageStore,
          'plain',
          mediaSnapshots,
        );
        this.imageStore.retainFileIds(rewrite.videoAttachmentIds);
        prepared.skills.push({
          name: activation.skillName,
          path: activation.path,
          args: rewrite.text,
        });
        prepared.mediaAttachmentIds.push(
          ...new Set([
            ...rewrite.imageAttachmentIds,
            ...rewrite.videoAttachmentIds,
            ...rewrite.documentAttachmentIds,
          ]),
        );
        prepared.stagingPaths.push(...rewrite.stagingPaths);
        prepared.cachedVideos.push(...rewrite.cachedVideos);
      }
      return prepared;
    } catch (error) {
      this.releaseSkillArgumentMedia(prepared);
      throw error;
    }
  }

  releaseSkillArgumentMedia(prepared: PreparedSkillActivations): void {
    for (const id of prepared.mediaAttachmentIds) this.staging.releaseRecalled([id]);
    this.staging.releaseMedia([], prepared.stagingPaths);
  }

  private runInlineSkillActivations(
    session: Session,
    text: string,
    activations: readonly InlineSkillActivation[],
    extraction: ExtractionResult,
    occupiedRetry = false,
  ): void {
    let prepared: PreparedSkillActivations | undefined;
    let input: string | readonly PromptPart[] | Promise<PromptPart[]>;
    try {
      prepared = this.prepareSkillActivations(activations, extraction.mediaSnapshots);
      input = extraction.hasMedia
        ? resolveSessionOriginalCaptions(
            omitExpiredVideoFileRefs(extraction.parts, prepared.cachedVideos),
            extraction.imageAttachmentIds,
            this.imageStore,
            session,
          )
        : text;
    } catch (error) {
      if (prepared !== undefined) this.releaseSkillArgumentMedia(prepared);
      this.staging.releaseMedia(
        [
          ...extraction.imageAttachmentIds,
          ...extraction.videoAttachmentIds,
          ...extraction.documentAttachmentIds,
        ],
        [],
      );
      this.failSessionRequest(
        t('tui.statusMessages.failedToPrepareMediaAttachment', {
          error: formatErrorMessage(error),
        }),
      );
      return;
    }
    const stagingLease = this.staging.create(
      [
        ...new Set([
          ...extraction.imageAttachmentIds,
          ...extraction.videoAttachmentIds,
          ...extraction.documentAttachmentIds,
        ]),
        ...prepared.mediaAttachmentIds,
      ],
      prepared.stagingPaths,
      'user',
    );
    const entry: TranscriptEntry = {
      id: nextTranscriptId(),
      kind: 'user',
      turnId: undefined,
      renderMode: 'plain',
      content: text,
      skillNames: activations.map((activation) => activation.skillName),
      inlineSkillActivations: activations.length === 0 ? undefined : activations,
      imageAttachmentIds:
        extraction.imageAttachmentIds.length > 0 ? extraction.imageAttachmentIds : undefined,
    };
    this.appendTranscriptEntry(entry);
    const skills = prepared.skills;
    const request = this.messageDispatch.trackPendingEntries(
      [entry],
      this.dispatchPreparedInput(session, input, (parts) =>
        session.promptWithSkills(parts, skills),
      ),
    );
    this.staging.trackDispatch(stagingLease, request, (error) => {
      const recovered = this.messageDispatch.handlePromptConflict({
        session,
        error,
        entries: [entry],
        retried: occupiedRetry,
        retry: () => this.runInlineSkillActivations(session, text, activations, extraction, true),
        restore: () => {
          this.staging.releaseRecalled([
            ...extraction.imageAttachmentIds,
            ...extraction.videoAttachmentIds,
            ...extraction.documentAttachmentIds,
          ]);
          this.restoreInputText(text, activations);
        },
      });
      if (recovered) {
        this.staging.defer(stagingLease);
        return;
      }
      if (
        this.session === session &&
        stagingLease !== undefined &&
        stagingLease.turnId === undefined
      ) {
        this.staging.defer(stagingLease);
        for (const id of stagingLease.mediaAttachmentIds) this.staging.releaseRecalled([id]);
        this.staging.releaseMedia([], stagingLease.paths);
      }
      this.handleSkillActivationError(session, error);
    });
  }

  private handleSkillActivationError(session: Session, error: unknown): void {
    if (this.session !== session) return;
    const message = t('tui.statusMessages.skillActivationFailed', {
      error: formatErrorMessage(error),
    });
    if (this.streamingUI.getTurnContext().turnId === undefined) this.failSessionRequest(message);
    else this.showError(message);
  }

  validateMediaCapabilities(extraction: {
    hasMedia: boolean;
    imageAttachmentIds: readonly number[];
    videoAttachmentIds: readonly number[];
    documentAttachmentIds?: readonly number[];
    imageSnapshots?: readonly unknown[];
    mediaSnapshots?: readonly MediaAttachment[];
  }): boolean {
    if (!extraction.hasMedia) return true;
    if (
      (extraction.imageAttachmentIds.length > 0 || (extraction.imageSnapshots?.length ?? 0) > 0) &&
      !this.supportsCurrentModelCapability('image_in')
    ) {
      this.showError(t('tui.statusMessages.modelNoImageInput'));
      return false;
    }
    if (
      (extraction.videoAttachmentIds.length > 0 ||
        extraction.mediaSnapshots?.some((snapshot) => snapshot.kind === 'video')) &&
      !this.supportsCurrentModelCapability('video_in')
    ) {
      this.showError(t('tui.statusMessages.modelNoVideoInput'));
      return false;
    }
    if (
      (extraction.documentAttachmentIds?.length ?? 0) > 0 ||
      extraction.mediaSnapshots?.some((snapshot) => snapshot.kind === 'document')
    ) {
      if (!this.supportsCurrentModelCapability('pdf_in')) {
        this.showError(t('tui.statusMessages.modelNoPdfInput'));
        return false;
      }
    }
    return true;
  }

  private supportsCurrentModelCapability(capability: string): boolean {
    const capabilities =
      this.state.appState.availableModels[this.state.appState.model]?.capabilities;
    if (capabilities === undefined) return true;
    return capabilities.includes(capability);
  }

  private async loadPersistedInputHistory(): Promise<void> {
    try {
      const file = getInputHistoryFile(this.state.appState.workDir);
      const entries = await loadInputHistory(file);
      for (const entry of entries) {
        this.state.editor.addToHistory(entry.content);
      }
      this.inputHistoryEntries = entries
        .toReversed()
        .filter(
          (entry, index, all) => index === 0 || !inputHistoryEntryEquals(entry, all[index - 1]),
        );
      this.trimInputHistoryEntries();
      this.lastHistoryEntry = entries.at(-1);
    } catch {
      // best-effort
    }
  }

  private trimInputHistoryEntries(): void {
    const seenContents = new Set<string>();
    const kept: InputHistoryEntry[] = [];
    for (const entry of this.inputHistoryEntries) {
      const content = entry.content.trim();
      if (content.length === 0) continue;
      if (!seenContents.has(content)) {
        if (seenContents.size >= 100) break;
        seenContents.add(content);
      }
      kept.push(entry);
    }
    this.inputHistoryEntries = kept;
  }

  private async persistInputHistory(text: string): Promise<void> {
    const trimmed = text.trim();
    if (trimmed.length === 0) return;
    const activations = text.startsWith('!') ? [] : resolveHostUserInput(this, trimmed).activations;
    const entry: InputHistoryEntry = {
      content: trimmed,
      inlineSkillActivations: activations.length === 0 ? undefined : activations,
    };
    if (inputHistoryEntryEquals(entry, this.lastHistoryEntry)) return;
    if (inputHistoryEntryEquals(entry, this.inputHistoryEntries[0]))
      this.inputHistoryEntries[0] = entry;
    else this.inputHistoryEntries.unshift(entry);
    this.trimInputHistoryEntries();
    this.state.editor.addToHistory(trimmed);
    try {
      const file = getInputHistoryFile(this.state.appState.workDir);
      const written = await appendInputHistory(file, entry, this.lastHistoryEntry);
      if (written) this.lastHistoryEntry = entry;
    } catch {
      this.lastHistoryEntry = entry;
    }
  }

  beginInputHistoryRecall(): void {
    this.inputHistoryRecallIndex = -1;
    this.inputHistoryDraftVariants = new Map(this.skillVariantPaths);
  }

  restoreInputHistoryEntry(direction: 1 | -1, content?: string): void {
    this.skillVariantPaths.clear();
    if (this.inputHistoryEntries.length === 0) return;
    let nextIndex: number;
    if (content === undefined) {
      nextIndex =
        direction === -1
          ? Math.min(this.inputHistoryRecallIndex + 1, this.inputHistoryEntries.length - 1)
          : Math.max(this.inputHistoryRecallIndex - 1, 0);
    } else {
      const target = content.trim();
      const start = direction === -1 ? Math.max(this.inputHistoryRecallIndex + 1, 0) : 0;
      const end =
        direction === -1
          ? this.inputHistoryEntries.length
          : Math.max(this.inputHistoryRecallIndex, 0);
      nextIndex = -1;
      for (let i = start; i < end; i++) {
        const candidate = this.inputHistoryEntries[i];
        if (candidate !== undefined && candidate.content.trim() === target) {
          nextIndex = i;
          break;
        }
      }
      if (nextIndex === -1) return;
    }
    this.inputHistoryRecallIndex = nextIndex;
    const entry = this.inputHistoryEntries[nextIndex];
    if (entry === undefined) return;
    for (const { commandName, path, start } of skillVariantPathsForInput(
      entry.content,
      entry.inlineSkillActivations ?? [],
      this.skillCommandMap,
    )) {
      this.skillVariantPaths.set(start, { commandName, path });
    }
  }

  restoreInputHistoryDraft(): void {
    this.skillVariantPaths.clear();
    if (this.inputHistoryDraftVariants !== undefined) {
      for (const [start, selection] of this.inputHistoryDraftVariants) {
        this.skillVariantPaths.set(start, selection);
      }
    }
    this.inputHistoryDraftVariants = undefined;
  }

  recallLastQueued(): QueuedMessage | undefined {
    if (this.state.queuedMessages.length === 0) return undefined;
    const last = this.state.queuedMessages.at(-1)!;
    if (this.steeringQueuedMessages.has(last)) return undefined;
    this.state.queuedMessages = this.state.queuedMessages.slice(0, -1);
    // A recall restores the draft into the editor — it is not a discard:
    // consumes the retains only, keeping the staged daemon uploads alive
    // (see `releaseRecalled`) so the restored draft resubmits them.
    const prompt = isPromptQueuedMessage(last) ? last : undefined;
    this.staging.releaseRecalled([
      ...(prompt?.imageAttachmentIds ?? []),
      ...(prompt?.videoAttachmentIds ?? []),
      ...(prompt?.documentAttachmentIds ?? []),
    ]);
    if (prompt !== undefined) {
      for (const { commandName, path, start } of skillVariantPathsForInput(
        prompt.text,
        prompt.inlineSkillActivations ?? [],
        this.skillCommandMap,
      )) {
        this.skillVariantPaths.set(start, { commandName, path });
      }
    }
    return last;
  }

  /**
   * Cache-hint restore: a dismissed/hand-back interception returns its draft
   * to the editor — same semantics as a queue recall (consume the stash
   * extraction's retains; the staged daemon uploads stay alive for the
   * restored draft).
   */
  recallStashedMedia(extraction: ExtractionResult | undefined): void {
    if (extraction === undefined) return;
    this.staging.releaseRecalled([
      ...extraction.imageAttachmentIds,
      ...extraction.videoAttachmentIds,
      ...extraction.documentAttachmentIds,
    ]);
  }

  // =========================================================================
  // Session Requests / Queues
  // =========================================================================

  private enqueueMessage(
    text: string,
    options?: EnqueueMessageOptions,
    mode?: 'prompt' | 'bash',
  ): void {
    if (mode === 'bash') {
      this.state.queuedMessages.push({
        text,
        agentId: this.harness.interactiveAgentId,
        mode,
      });
    } else {
      this.state.queuedMessages.push(this.toQueuedMessage(text, options));
    }
    this.track('input_queue');
  }

  private toQueuedMessage(
    text: string,
    options?: EnqueueMessageOptions,
  ): QueuedPromptMessage {
    return {
      text,
      agentId: this.harness.interactiveAgentId,
      parts: options?.parts,
      imageAttachmentIds:
        options?.imageAttachmentIds !== undefined && options.imageAttachmentIds.length > 0
          ? options.imageAttachmentIds
          : undefined,
      videoAttachmentIds:
        options?.videoAttachmentIds !== undefined && options.videoAttachmentIds.length > 0
          ? options.videoAttachmentIds
          : undefined,
      documentAttachmentIds:
        options?.documentAttachmentIds !== undefined && options.documentAttachmentIds.length > 0
          ? options.documentAttachmentIds
          : undefined,
      mode: undefined,
      mediaSnapshots: options?.mediaSnapshots,
      inlineSkillActivations: options?.inlineSkillActivations,
      holdUntilTurnEnds: options?.holdUntilTurnEnds,
    };
  }

  enqueueCompactCommand(args: string): boolean {
    if (this.state.queuedMessages.some((message) => message.mode === 'compact')) return false;
    const instruction = args.trim() || undefined;
    this.state.queuedMessages.push({
      text: '/compact' + (instruction !== undefined ? ` ${instruction}` : ''),
      agentId: this.harness.interactiveAgentId,
      mode: 'compact',
      compactInstruction: instruction,
      queuedAfterAutoSerial: this.autoCompactionSerial,
    });
    this.updateQueueDisplay();
    this.state.ui.requestRender();
    return true;
  }

  enqueueModelSwitch(
    alias: string,
    thinking: ThinkingEffort,
    persist: ModelSwitchPersistence,
  ): void {
    this.state.queuedMessages.push({
      text: `/model ${alias}`,
      mode: 'model-switch',
      alias,
      thinking,
      persist,
      queuedAfterCompactionSerial: this.completedCompactionSerial,
    });
    this.updateQueueDisplay();
    this.state.ui.requestRender();
  }

  beginSessionRequest(): void {
    this.streamingUI.timeline.turnStarted();
    this.cacheHint.onTurnBegin();
    this.streamingUI.setTurnId(undefined);
    this.streamingUI.resetLiveText();
    this.streamingUI.resetToolUi();
    this.streamingUI.resetToolCallState();

    this.patchLivePane({
      mode: 'waiting',
      pendingApproval: null,
      pendingQuestion: null,
    });
    this.setAppState({
      streamingPhase: 'waiting',
      streamingStartTime: Date.now(),
    });
  }

  failSessionRequest(message: string): void {
    this.streamingUI.timeline.turnEnded();
    this.streamingUI.setTurnId(undefined);
    this.programStatus.failRequest(message);
    this.setAppState({ streamingPhase: 'idle' });
    this.resetLivePane();
    this.showError(message);
  }

  sendQueuedMessage(session: Session, item: QueuedMessage): void {
    if (item.mode === 'compact') {
      if (item.queuedAfterAutoSerial !== this.autoCompactionSerial) {
        this.showNotice(t('tui.statusMessages.skippedQueuedCompact'));
        this.drainOneQueuedMessage();
        return;
      }
      // Wait out a competing turn/compaction before refiring: draining while
      // busy would burn the retry budget on the same race. A session switch
      // (/new) clears the queue — do not resurrect the item into it.
      const retryWhenIdle = (): void => {
        // One chain per session. A drain that ran while the previous timer was
        // still pending used to arm a second chain, so one queued compact
        // burned its retry budget twice as fast and two drains could fire in
        // the same tick. A chain left over from a session that is no longer
        // current would only bail out when it fires, so it is replaced instead
        // of being allowed to block this one.
        if (this.compactRetryTimer !== undefined) {
          if (this.compactRetrySession === session) return;
          this.clearCompactRetryTimer();
        }
        this.compactRetrySession = session;
        this.compactRetryTimer = setTimeout(() => {
          this.compactRetryTimer = undefined;
          this.compactRetrySession = undefined;
          if (this.aborted || this.session !== session) return;
          if (
            this.state.appState.streamingPhase !== 'idle' ||
            this.state.appState.isCompacting ||
            this.deferUserMessages ||
            this.steeringQueuedMessages.size > 0
          ) {
            retryWhenIdle();
            return;
          }
          this.drainOneQueuedMessage();
        }, QUEUED_COMPACT_RETRY_DELAY_MS);
      };
      // The fire races other clients holding the engine queue
      // (COMPACTION_UNABLE): requeue at the head with a bounded retry.
      const retryOrDrop = (error: unknown): void => {
        if (this.session !== session) return;
        const retries = (item.compactRetries ?? 0) + 1;
        if (retries >= 3) {
          this.showError(
            t('tui.statusMessages.failedToRunQueuedCompact', {
              error: formatErrorMessage(error),
            }),
          );
          this.drainOneQueuedMessage();
          return;
        }
        this.state.queuedMessages.unshift({ ...item, compactRetries: retries });
        this.updateQueueDisplay();
        this.state.ui.requestRender();
        retryWhenIdle();
      };
      // A compaction from another client may already be running by the time
      // the fire lands: the engine's begin() then silently no-ops (the SDK
      // returns void, so this is undetectable after the fact), dropping the
      // item. Requeue without firing — no attempt was made, no retry spent.
      // A stale session must not requeue into the live queue or replace the
      // live session's pending chain, so it stops here like `retryOrDrop`.
      if (this.state.appState.isCompacting) {
        if (this.session !== session) return;
        this.state.queuedMessages.unshift(item);
        this.updateQueueDisplay();
        this.state.ui.requestRender();
        retryWhenIdle();
        return;
      }
      void session.compact({ instruction: item.compactInstruction }).catch(retryOrDrop);
      return;
    }
    if (item.mode === 'model-switch') {
      if (this.session !== session) return;
      void runQueuedModelSwitch(this, item);
      return;
    }
    if (item.mode === 'bash') {
      this.staging.releaseQueued([item]);
      void this.runShellCommandFromInput(item.text);
      return;
    }
    const prompt = isPromptQueuedMessage(item) ? item : undefined;
    if (prompt?.inlineSkillActivations !== undefined && prompt.inlineSkillActivations.length > 0) {
      // Media was extracted and validated at enqueue time; reuse the queued
      // parts rather than re-extracting from a possibly-cleared image store.
      // Expiring daemon refs refresh at dispatch, same as the plain tail below.
      const refreshed =
        prompt.parts === undefined
          ? []
          : [
              ...refreshExpiringImageFileRefs(
                prompt.parts,
                prompt.imageAttachmentIds ?? [],
                this.imageStore,
              ),
            ];
      const extraction: ExtractionResult = {
        parts: refreshed,
        hasMedia: refreshed.length > 0,
        imageAttachmentIds:
          prompt.imageAttachmentIds !== undefined ? [...prompt.imageAttachmentIds] : [],
        videoAttachmentIds:
          prompt.videoAttachmentIds !== undefined ? [...prompt.videoAttachmentIds] : [],
        documentAttachmentIds:
          prompt.documentAttachmentIds !== undefined ? [...prompt.documentAttachmentIds] : [],
        imageSnapshots: [],
        mediaSnapshots: prompt.mediaSnapshots,
      };
      this.beginSessionRequest();
      this.runInlineSkillActivations(
        session,
        prompt.text,
        prompt.inlineSkillActivations,
        extraction,
      );
      return;
    }
    const parts =
      prompt?.parts === undefined
        ? undefined
        : refreshExpiringImageFileRefs(
            prompt.parts,
            prompt.imageAttachmentIds ?? [],
            this.imageStore,
          );
    this.harness.withInteractiveAgent(item.agentId ?? MAIN_AGENT_ID, () => {
      this.sendMessageInternal(session, item.text, {
        parts,
        imageAttachmentIds: prompt?.imageAttachmentIds,
        videoAttachmentIds: prompt?.videoAttachmentIds,
        documentAttachmentIds: prompt?.documentAttachmentIds,
        occupiedRetry: prompt?.occupiedRetry,
      });
    });
  }

  handleTurnStarted(event: TurnStartedEvent & { agentId: string; sessionId: string }): void {
    this.promptPredictionController.handleTurnStarted();
    this.staging.handleTurnStarted(event);
    this.surveyController.notifyTurnStarted(event.origin);
    this.programStatus.beginTurn(event.origin);
  }

  handleTurnEnded(event: TurnEndedEvent & { agentId: string; sessionId: string }): void {
    this.staging.handleTurnEnded(event);
    this.surveyController.notifyTurnEnded(event.traceId);
    this.programStatus.finishTurn(event);
    this.state.footer.refreshGitStatus();
    if (event.reason === 'completed') void this.maybeAutoGenerateSessionTitle();
  }

  handlePromptPredictionTurnEnded(event: TurnEndedEvent): void {
    this.promptPredictionController.handleTurnEnded(event);
  }

  handlePromptPredictionIdle(): void {
    this.promptPredictionController.handleLoopIdle();
  }

  private async maybeAutoGenerateSessionTitle(): Promise<void> {
    const sessionId = this.state.appState.sessionId;
    if (sessionId.length === 0) return;
    if (this.state.appState.autoSessionTitle === false) return;
    const record = this.autoTitleAttempts.get(sessionId);
    if (record !== undefined && (record.done || record.attempts >= MAX_AUTO_TITLE_ATTEMPTS)) {
      return;
    }
    try {
      const config = await this.harness.getConfig();
      if (config.autoSessionTitle === false) return;
      this.autoTitleAttempts.set(sessionId, {
        attempts: (record?.attempts ?? 0) + 1,
        done: false,
      });
      const title = await this.harness.generateSessionTitle({
        id: sessionId,
        source: 'first_turn',
      });
      if (title !== undefined) {
        this.autoTitleAttempts.set(sessionId, { attempts: 0, done: true });
      }
    } catch {
      /* title generation is best-effort; the session keeps its current title */
    }
  }

  releaseStagingMedia(mediaAttachmentIds: readonly number[]): void {
    this.staging.releaseMedia(mediaAttachmentIds, []);
  }

  requestQueuedGoalPromotion(): void {
    this.sessionEventHandler.requestQueuedGoalPromotion();
  }

  dispatchPreparedInput<T, R>(
    session: Session,
    input: T | Promise<T>,
    dispatch: (input: T) => Promise<R>,
  ): Promise<R> {
    if (!(input instanceof Promise)) return dispatch(input);
    let rejectPreparation!: (error: Error) => void;
    const interrupted = new Promise<never>((_resolve, reject) => {
      rejectPreparation = reject;
    });
    const cancel = () => {
      rejectPreparation(new Error(t('tui.statusMessages.btwInterrupted')));
      void session.cancel().catch(() => {});
    };
    this.cancelInFlight = cancel;
    return Promise.race([input, interrupted])
      .then((parts) => {
        if (this.cancelInFlight === cancel) this.cancelInFlight = undefined;
        if (this.session !== session) {
          throw new Error(t('tui.statusMessages.sessionChangedWhilePreparingMedia'));
        }
        return dispatch(parts);
      })
      .finally(() => {
        if (this.cancelInFlight === cancel) this.cancelInFlight = undefined;
      });
  }

  private sendMessageInternal(session: Session, input: string, options?: SendMessageOptions): void {
    const imageAttachmentIds =
      options?.imageAttachmentIds !== undefined && options.imageAttachmentIds.length > 0
        ? options.imageAttachmentIds
        : undefined;
    const goalActive = this.state.appState.goal?.status === 'active';
    const goalSteerIntoRunningTurn =
      goalActive &&
      this.state.appState.streamingPhase !== 'idle' &&
      this.state.appState.streamingPhase !== 'shell';
    const entry: TranscriptEntry = {
      id: nextTranscriptId(),
      kind: 'user',
      turnId: undefined,
      renderMode: 'plain',
      content: input,
      imageAttachmentIds,
      steerPending: goalSteerIntoRunningTurn ? true : undefined,
    };
    this.appendTranscriptEntry(entry);
    // A goal-active steer is buffered into the running goal turn — no new
    // turn.started will fire for handleTurnStarted to claim the lease — so
    // bind it to that turn here. The turn context must be read BEFORE
    // beginSessionRequest resets it, and only while a turn is actually live
    // (finalizeTurn clears the id at turn end; a queued dispatch can land
    // while the goal driver's next continuation turn is already streaming).
    const runningTurnId =
      this.state.appState.streamingPhase === 'idle' ||
      this.state.appState.streamingPhase === 'shell'
        ? undefined
        : this.streamingUI.getTurnContext().turnId;
    this.beginSessionRequest();

    // Compression captions for pasted images are authored here — not at
    // extraction — because only now is the session (and its media-originals
    // dir) known: extraction runs before a first session exists.
    const sdkInput =
      options?.parts !== undefined
        ? resolveSessionOriginalCaptions(
            options.parts,
            options.imageAttachmentIds ?? [],
            this.imageStore,
            session,
          )
        : input;
    // The lease normally arrives pre-created by sendNormalUserInput (carrying
    // its exact-binding submission id). Queued dispatches and steer batches
    // arrive with raw ids instead: a prompt submission carrying staged
    // media gets a client-chosen prompt id minted here — the engine echoes it
    // on the consuming turn's `turn.started` (`promptId`), so the lease binds
    // exactly instead of through the origin heuristic. The goal-steer path
    // binds its lease explicitly below, so it gets no id.
    const stagingIds = [
      ...(options?.imageAttachmentIds ?? []),
      ...(options?.videoAttachmentIds ?? []),
      ...(options?.documentAttachmentIds ?? []),
    ];
    const stagingLease =
      options?.lease ??
      this.staging.create(
        // One retain per unique id per extraction: dedupe repeated placeholder
        // occurrences so the lease's id multiplicity matches the retain count.
        [...new Set(stagingIds)],
        [],
        'user',
        !goalActive && stagingIds.length > 0 ? randomUUID() : undefined,
      );
    const submissionId = stagingLease?.submissionId;
    const resend = (): void => {
      this.state.queuedMessages.unshift({
        ...this.toQueuedMessage(input, options),
        occupiedRetry: true,
      });
      this.updateQueueDisplay();
      this.drainQueueIfIdle();
    };
    const restoreInput = (): void => {
      this.staging.releaseRecalled(stagingIds);
      this.restoreInputText(input);
    };
    // While a goal is being pursued the engine holds its active turn across the
    // whole continuation loop, so a fresh prompt races the goal driver at every
    // continuation boundary and is rejected with `turn.agent_busy`, dropping
    // the message. Steer instead: the engine buffers it into the running goal
    // turn, or launches a turn of its own if the loop just ended.
    if (goalActive) {
      if (runningTurnId !== undefined) this.staging.bindToTurn(stagingLease, runningTurnId);
      const request = this.messageDispatch.trackPendingEntries(
        [entry],
        this.dispatchPreparedInput(session, sdkInput, (parts) =>
          this.messageDispatch.trackSteerSubmission(
            [entry],
            parts,
            randomUUID(),
            () => {
              const goalPromptId = randomUUID();
              return session.steer(parts, { promptId: goalPromptId });
            },
          ),
        ),
      );
      this.staging.trackDispatch(stagingLease, request, (error) => {
        this.messageDispatch.releaseSteerEntries([entry]);
        const recovered = this.messageDispatch.handlePromptConflict({
          session,
          error,
          entries: [entry],
          retried: options?.occupiedRetry === true,
          retry: resend,
          restore: restoreInput,
        });
        if (recovered) {
          this.staging.defer(stagingLease);
          return;
        }
        this.failSessionRequest(
          t('tui.statusMessages.failedToSteer', { error: formatErrorMessage(error) }),
        );
      });
      return;
    }
    const request = this.messageDispatch.trackPendingEntries(
      [entry],
      this.dispatchPreparedInput(session, sdkInput, (parts) =>
        session.prompt(parts, { promptId: submissionId }),
      ),
    );
    this.staging.trackDispatch(stagingLease, request, (error) => {
      const recovered = this.messageDispatch.handlePromptConflict({
        session,
        error,
        entries: [entry],
        retried: options?.occupiedRetry === true,
        retry: resend,
        restore: restoreInput,
      });
      if (recovered) {
        this.staging.defer(stagingLease);
        return;
      }
      this.failSessionRequest(
        t('tui.statusMessages.failedToSend', { error: formatErrorMessage(error) }),
      );
    });
  }

  // The SDK reloads a stale session and retries the rejected call once this
  // resolves; the request stays in flight meanwhile, so input submitted during
  // the reload queues against the reloaded session.
  private async refreshAfterStaleReload(session: Session): Promise<void> {
    if (this.session !== session) return;
    const pending = this.state.transcriptEntries.filter((entry) =>
      this.messageDispatch.hasPendingPromptEntry(entry),
    );
    if (
      this.environmentIdOf(this.state.appState.environment) === 'local' &&
      !sameDir(session.workDir, this.state.appState.workDir)
    ) {
      const exists = await isDirectoryAsync(session.workDir);
      const fallback: WorkLocation = {
        cwd: session.workDir,
        projectRoot: this.state.appState.projectRoot ?? session.workDir,
        isGitRepo: this.state.appState.isGitRepo ?? false,
      };
      const location = exists
        ? ((await this.harness.resolveWorkLocation(session.workDir).catch(() => {})) ??
          fallback)
        : fallback;
      if (this.session === session) {
        await this.applyWorkLocation(location);
      }
    }
    await this.reloadCurrentSessionView(
      session,
      t('tui.statusMessages.loadedUpdatesFromAnotherClient'),
      { replayHistory: true },
    );
    this.syncAdditionalDirs(session);
    for (const entry of pending) this.appendTranscriptEntry(entry);
    this.track('session_stale_reload');
  }

  showSessionOccupancyPrompt(prompt: SessionOccupancyPrompt): void {
    showSessionOccupancyPrompt(
      {
        track: (event, properties) => {
          this.track(event, properties);
        },
        showError: (message) => {
          this.showError(message);
        },
        mountEditorReplacement: (panel) => {
          this.mountEditorReplacement(panel);
        },
        restoreEditor: () => {
          this.restoreEditor();
        },
      },
      prompt,
      CLI_MSH_PLATFORM,
    );
  }

  activatePluginCommand(
    session: Session,
    pluginId: string,
    commandName: string,
    args: string,
    occupiedRetry = false,
  ): void {
    let rewrite: ReturnType<typeof rewriteMediaPlaceholders>;
    try {
      rewrite = rewriteMediaPlaceholders(args, this.imageStore, 'tag');
    } catch (error) {
      this.showError(
        t('tui.statusMessages.failedToPrepareMediaAttachment', {
          error: formatErrorMessage(error),
        }),
      );
      return;
    }
    const stagingLease = this.staging.create(
      [...new Set(rewrite.imageAttachmentIds)],
      rewrite.stagingPaths,
      'plugin_command',
    );
    if (!this.validateMediaCapabilities(rewrite)) {
      this.staging.release(stagingLease);
      return;
    }
    this.beginSessionRequest();
    this.staging.trackDispatch(
      stagingLease,
      session.activatePluginCommand(pluginId, commandName, rewrite.text),
      (error) => {
        const recovered = this.messageDispatch.handlePromptConflict({
          session,
          error,
          retried: occupiedRetry,
          retry: () => this.activatePluginCommand(session, pluginId, commandName, args, true),
          restore: () => {
            this.staging.releaseRecalled(rewrite.imageAttachmentIds);
            this.restoreInputText(
              `/${pluginId}:${commandName}${args.length > 0 ? ` ${args}` : ''}`,
            );
          },
        });
        if (recovered) {
          this.staging.defer(stagingLease);
          return;
        }
        this.failSessionRequest(
          `Command "${pluginId}:${commandName}" failed: ${formatErrorMessage(error)}`,
        );
      },
    );
  }

  private sendMessage(
    session: Session,
    input: string,
    options?: EnqueueMessageOptions,
    delivery: FollowUpDelivery = 'default',
  ): void {
    if (delivery === 'steer-draft' && this.trySteerDraft(session, input, options)) return;
    // Submission order must survive a mid-turn compaction: objectives queued
    // while compacting stay queued when the turn outlives the compaction, so
    // steering this input ahead of them would reorder the conversation.
    // Prompt-only backlog rides along in the same steer batch, ahead of the
    // new input; a non-steerable backlog (bash, slash-skill, inline-skill
    // bundle) cannot, and then this input queues behind it instead.
    if (
      delivery !== 'queue' &&
      this.canSteerQueueIntoRunningTurn() &&
      this.state.queuedMessages.every(isSteerableQueuedMessage)
    ) {
      // Same lease hand-off as the queue path below: the pre-dispatch lease
      // defers to the raw ids on the queue item, which re-leases inside
      // steerMessage and binds to the running turn.
      this.staging.defer(options?.lease);
      this.state.queuedMessages.push(this.toQueuedMessage(input, options));
      this.updateQueueDisplay();
      this.steerQueuedMessagesIntoRunningTurn();
      return;
    }
    if (
      this.deferUserMessages ||
      this.steeringQueuedMessages.size > 0 ||
      this.state.appState.streamingPhase !== 'idle' ||
      this.state.appState.isCompacting
    ) {
      // A queued message re-leases its staged media at dequeue dispatch; the
      // pre-dispatch lease defers to the queue item's raw ids.
      this.staging.defer(options?.lease);
      this.enqueueMessage(
        input,
        delivery === 'queue' ? { ...options, holdUntilTurnEnds: true } : options,
      );
      return;
    }
    this.sendMessageInternal(session, input, options);
  }

  trySteerDraft(
    session: Session,
    input: string,
    options: EnqueueMessageOptions | undefined,
  ): boolean {
    if (this.state.queuedMessageDispatchPending || !this.canManuallySteer()) return false;
    this.staging.defer(options?.lease);
    const draft = this.toQueuedMessage(input, options);
    const queuedBefore = new Set(this.state.queuedMessages);
    this.steeringQueuedMessages.add(draft);
    this.updateQueueDisplay();
    this.steerMessage(session, [toSteerInputItem(draft)], (outcome) => {
      this.steeringQueuedMessages.delete(draft);
      if (this.session !== session) return;
      if (outcome === 'steered') this.programStatus.markUserSteer();
      if (outcome === 'failed') {
        const queuedLater = this.state.queuedMessages.findIndex(
          (message) => !queuedBefore.has(message),
        );
        this.state.queuedMessages.splice(
          queuedLater === -1 ? this.state.queuedMessages.length : queuedLater,
          0,
          draft,
        );
        this.track('input_queue');
      }
      this.updateQueueDisplay();
      const queuedDuringSteer = this.state.queuedMessages.some(
        (message) => !queuedBefore.has(message),
      );
      if (outcome === 'steered' && queuedDuringSteer && this.canSteerQueueIntoRunningTurn()) {
        this.steerQueuedMessagesIntoRunningTurn();
      } else {
        this.drainQueueIfIdle();
      }
    });
    return true;
  }

  // Tower mode keeps the main agent as a long-lived coordinator: while its
  // turn is live, input steers into that turn instead of queueing behind it,
  // so consecutive /tower objectives are accepted immediately rather than
  // serialized one turn at a time. A running WaitFor steers the same way: the
  // steer ends the wait at once and the model reads the new input, instead of
  // the input queueing until the wait times out. A foreground shell command
  // ('shell') has no turn to steer into and keeps queue semantics, as do
  // input deferral and compaction.
  private canSteerQueueIntoRunningTurn(): boolean {
    const phase = this.state.appState.streamingPhase;
    return (
      (this.state.appState.towerMode || this.streamingUI.isWaitForRunning()) &&
      phase !== 'idle' &&
      phase !== 'shell' &&
      !this.deferUserMessages &&
      !this.state.appState.isCompacting
    );
  }

  acknowledgeSteerDelivery(input: unknown, promptIds?: readonly string[]): void {
    this.messageDispatch.acknowledgeSteerDelivery(input, promptIds);
  }

  acknowledgeSteerTurnPrompt(promptId: string | undefined, input: unknown, origin: unknown): void {
    this.messageDispatch.acknowledgeSteerTurnPrompt(promptId, input, origin);
  }

  acknowledgeSteerTurnStarted(promptId?: string): void {
    this.messageDispatch.acknowledgeSteerTurnStarted(promptId);
  }

  releaseSteerDelivery(promptId: string): void {
    this.messageDispatch.releaseSteerDelivery(promptId);
  }

  steerQueuedMessagesIntoRunningTurn(manual = false): void {
    const session = this.session;
    if (session === undefined || this.steeringQueuedMessages.size > 0) return;
    if (this.state.queuedMessageDispatchPending) return;
    if (manual ? !this.canManuallySteer() : !this.canSteerQueueIntoRunningTurn()) return;
    // Compaction and model-switch items are FIFO barriers for steering:
    // messages behind them must not jump into the pre-compaction context.
    const firstBarrier = this.state.queuedMessages.findIndex(isQueuedCompactionBarrier);
    const beforeBarrier = this.state.queuedMessages.slice(
      0,
      firstBarrier === -1 ? this.state.queuedMessages.length : firstBarrier,
    );
    const batch: SteerableQueuedMessage[] = beforeBarrier.filter(
      (message): message is SteerableQueuedMessage =>
        message.mode !== 'bash' && message.mode !== 'compact' && message.mode !== 'model-switch',
    );
    if (
      batch.length === 0 ||
      (!manual && (batch.length !== beforeBarrier.length || !batch.every(isSteerableQueuedMessage)))
    ) {
      return;
    }
    const pending = [...batch];
    const sendNext = (): void => {
      if (this.deferUserMessages || this.state.appState.isCompacting) return;
      let first = pending.shift();
      while (first !== undefined && !this.state.queuedMessages.includes(first))
        first = pending.shift();
      if (first === undefined) {
        this.updateQueueDisplay();
        if (!manual && this.canSteerQueueIntoRunningTurn()) {
          this.steerQueuedMessagesIntoRunningTurn();
        } else {
          this.drainQueueIfIdle();
        }
        return;
      }
      const group: SteerableQueuedMessage[] = [first];
      if (!hasInlineSkillActivations(first)) {
        while (pending[0] !== undefined && !hasInlineSkillActivations(pending[0])) {
          const next = pending.shift()!;
          if (this.state.queuedMessages.includes(next)) group.push(next);
        }
      }
      for (const message of group) this.steeringQueuedMessages.add(message);
      const queuedRequest: QueuedSteerRequest = {
        promptId: randomUUID(),
        messages: group,
        admitted: false,
      };
      this.queuedSteerRequests.set(queuedRequest.promptId, queuedRequest);
      this.updateQueueDisplay();
      const items = group.map((message) => {
        const item = toSteerInputItem(message);
        if (!isPromptQueuedMessage(message) || message.parts === undefined) return item;
        return {
          ...item,
          parts: refreshExpiringImageFileRefs(
            message.parts,
            message.imageAttachmentIds ?? [],
            this.imageStore,
          ),
        };
      });
      this.steerMessage(
        session,
        items,
        (outcome) => {
          const steered = outcome === 'steered';
          this.queuedSteerRequests.delete(queuedRequest.promptId);
          for (const message of group) this.steeringQueuedMessages.delete(message);
          if (this.session !== session) return;
          if (steered || manual) {
            const done = new Set<QueuedMessage>(group);
            this.state.queuedMessages = this.state.queuedMessages.filter(
              (message) => !done.has(message),
            );
          }
          if (!steered && !queuedRequest.admitted) {
            this.staging.releaseQueued(
              group.filter((message) => !this.state.queuedMessages.includes(message)),
            );
          }
          this.updateQueueDisplay();
          if (steered || manual) sendNext();
          else this.drainQueueIfIdle();
        },
        manual,
        false,
        queuedRequest,
      );
    };
    sendNext();
  }

  acknowledgePromptQueued(promptId: string): void {
    const request = this.queuedSteerRequests.get(promptId);
    if (request === undefined || request.admitted) return;
    request.admitted = true;
    const admitted = new Set<QueuedMessage>(request.messages);
    this.state.queuedMessages = this.state.queuedMessages.filter((message) => !admitted.has(message));
    this.updateQueueDisplay();
    this.state.ui.requestRender();
  }

  canManuallySteer(): boolean {
    const phase = this.state.appState.streamingPhase;
    return (
      !this.deferUserMessages &&
      !this.state.appState.isCompacting &&
      phase !== 'idle' &&
      phase !== 'shell' &&
      this.steeringQueuedMessages.size === 0
    );
  }

  isSteeringQueuedMessages(): boolean {
    return this.steeringQueuedMessages.size > 0;
  }

  drainQueueIfIdle(): void {
    if (
      this.state.appState.streamingPhase !== 'idle' ||
      this.deferUserMessages ||
      this.state.appState.isCompacting ||
      this.state.queuedMessageDispatchPending
    ) {
      return;
    }
    this.drainOneQueuedMessage();
  }

  steerMessage(
    session: Session,
    input: readonly SteerInputItem[],
    onSettled?: (outcome: SteerOutcome) => void,
    manual = false,
    occupiedRetry = false,
    queuedRequest?: QueuedSteerRequest,
  ): void {
    if (this.deferUserMessages || this.state.appState.isCompacting) {
      if (onSettled !== undefined) {
        onSettled('failed');
      } else {
        for (const item of input) this.enqueueMessage(item.text, item);
      }
      return;
    }
    const activations = input.flatMap((item) => item.inlineSkillActivations ?? []);
    let prepared: PreparedSkillActivations | undefined;
    let resolvedInput: readonly (SteerInputItem | Promise<SteerInputItem>)[];
    try {
      if (activations.length > 0) {
        prepared = this.prepareSkillActivations(
          activations,
          input.some((item) => item.mediaSnapshots !== undefined)
            ? input.flatMap((item) => item.mediaSnapshots ?? [])
            : undefined,
        );
      }
      resolvedInput = input.map((item) => {
        if (item.parts === undefined) return item;
        const parts = resolveSessionOriginalCaptions(
          prepared === undefined
            ? item.parts
            : omitExpiredVideoFileRefs(item.parts, prepared.cachedVideos),
          item.imageAttachmentIds ?? [],
          this.imageStore,
          session,
        );
        return parts instanceof Promise
          ? parts.then((resolvedParts) => ({ ...item, parts: resolvedParts }))
          : { ...item, parts };
      });
    } catch (error) {
      if (prepared !== undefined) this.releaseSkillArgumentMedia(prepared);
      this.showError(
        t('tui.statusMessages.failedToPrepareMediaAttachment', {
          error: formatErrorMessage(error),
        }),
      );
      onSettled?.('failed');
      return;
    }
    const startsNewTurn = this.state.appState.streamingPhase === 'idle';
    if (startsNewTurn) this.beginSessionRequest();
    const steeredEntries: TranscriptEntry[] = input.map((item) => ({
      id: nextTranscriptId(),
      kind: 'user',
      turnId: this.streamingUI.getTurnContext().turnId,
      renderMode: 'plain',
      content: item.text,
      skillNames: item.inlineSkillActivations?.map((activation) => activation.skillName),
      inlineSkillActivations: item.inlineSkillActivations,
      imageAttachmentIds:
        item.imageAttachmentIds !== undefined && item.imageAttachmentIds.length > 0
          ? item.imageAttachmentIds
          : undefined,
      steerPending: startsNewTurn ? undefined : true,
    }));
    for (const entry of steeredEntries) this.appendTranscriptEntry(entry);
    const mediaAttachmentIds = input.flatMap((item) => [
      ...new Set([
        ...(item.imageAttachmentIds ?? []),
        ...(item.videoAttachmentIds ?? []),
        ...(item.documentAttachmentIds ?? []),
      ]),
    ]);
    const stagingLease = this.staging.create(
      [...mediaAttachmentIds, ...(prepared?.mediaAttachmentIds ?? [])],
      prepared?.stagingPaths ?? [],
      'user',
    );
    const currentTurnId = this.streamingUI.getTurnContext().turnId;
    // Skill steers may not merge into the current turn: an untracked active
    // turn (e.g. a goal continuation) has no steerable prompt, so the engine
    // queues the submission — and binding the lease here would release its
    // media when that unrelated turn ends. Leave skill leases unclaimed so
    // the submission's own turn.started claims them; a merged steer simply
    // retires its media at session close instead.
    if (currentTurnId !== undefined && prepared === undefined)
      this.staging.bindToTurn(stagingLease, currentTurnId);
    const steerPromptId = queuedRequest?.promptId ?? randomUUID();
    const dispatch = (items: readonly SteerInputItem[]) => {
      const payload = combineSteerInput(items);
      return this.messageDispatch.trackSteerSubmission(
        steeredEntries,
        payload,
        steerPromptId,
        () =>
          prepared === undefined
            ? session.steer(payload, { promptId: steerPromptId })
            : session.promptWithSkills(payload, prepared.skills, {
                steerIfActive: true,
                promptId: steerPromptId,
              }),
      );
    };
    const request = this.messageDispatch.trackPendingEntries(
      steeredEntries,
      this.dispatchPreparedInput(
        session,
        resolvedInput.some((item) => item instanceof Promise)
          ? Promise.all(resolvedInput.map((item) => Promise.resolve(item)))
          : (resolvedInput as readonly SteerInputItem[]),
        dispatch,
      ),
    );
    if (onSettled !== undefined) {
      void request.then(
        () => onSettled('steered'),
        () => {},
      );
    }
    this.staging.trackDispatch(stagingLease, request, (error) => {
      this.messageDispatch.releaseSteerEntries(steeredEntries);
      if (this.session !== session) {
        onSettled?.('failed');
        return;
      }
      const recovered = this.messageDispatch.handlePromptConflict({
        session,
        error,
        entries: manual ? undefined : steeredEntries,
        retried: occupiedRetry,
        retry: () => this.steerMessage(session, input, onSettled, manual, true),
        restore: () => {
          this.staging.releaseRecalled(mediaAttachmentIds);
          const activations: InlineSkillActivation[] = [];
          let offset = 0;
          for (const item of input) {
            activations.push(
              ...rebaseInlineSkillActivations(item.inlineSkillActivations ?? [], offset),
            );
            offset += item.text.length + 1;
          }
          this.restoreInputText(
            input.map((item) => item.text).join('\n'),
            activations.length === 0 ? undefined : activations,
          );
          onSettled?.('restored');
        },
      });
      if (recovered) {
        this.staging.defer(stagingLease);
        return;
      }
      const message = t('tui.statusMessages.failedToSteer', {
        error: formatErrorMessage(error),
      });
      if (startsNewTurn && this.streamingUI.getTurnContext().turnId === undefined) {
        this.failSessionRequest(message);
      } else {
        this.showError(message);
      }
      if (onSettled !== undefined) {
        this.staging.defer(stagingLease);
        if (prepared !== undefined) this.releaseSkillArgumentMedia(prepared);
        if (!manual) this.removeTranscriptEntries(steeredEntries);
        onSettled('failed');
      }
    });
  }

  removeTranscriptEntries(entries: readonly TranscriptEntry[]): void {
    const doomed = new Set(entries);
    const componentsToRemove = this.state.transcriptContainer.children.filter((child) => {
      const entry = getTranscriptComponentEntry(child);
      return entry !== undefined && doomed.has(entry);
    });
    for (const child of componentsToRemove) {
      // pi-tui Container.removeChild (not a DOM node); `child.remove()` does not exist.
      // oxlint-disable-next-line unicorn/prefer-dom-node-remove
      this.state.transcriptContainer.removeChild(child);
      if (hasDispose(child)) child.dispose();
    }
    this.streamingUI.timeline.forget(
      componentsToRemove.flatMap((child) => (child instanceof ToolCallComponent ? [child.toolCallView.id] : [])),
    );
    this.state.transcriptEntries = this.state.transcriptEntries.filter((e) => !doomed.has(e));
    this.state.ui.requestRender();
    this.programResume.refresh();
  }

  // =========================================================================
  // State & Accessors
  // =========================================================================

  setStartupReady(): void {
    this.state.startupState = 'ready';
  }

  clearQueuedMessages(): void {
    const queued = this.state.queuedMessages;
    this.state.queuedMessages = [];
    this.staging.releaseQueued(
      queued.filter((message) => !this.steeringQueuedMessages.has(message)),
    );
    // Nothing queued means nothing for the queued-compact backoff to retry.
    this.clearCompactRetryTimer();
  }

  private clearCompactRetryTimer(): void {
    if (this.compactRetryTimer === undefined) return;
    clearTimeout(this.compactRetryTimer);
    this.compactRetryTimer = undefined;
    this.compactRetrySession = undefined;
  }

  shiftQueuedMessage(): QueuedMessage | undefined {
    if (this.steeringQueuedMessages.size > 0) return undefined;
    return this.state.queuedMessages.shift();
  }

  pushTranscriptEntry(entry: TranscriptEntry): void {
    this.state.transcriptEntries.push(entry);
    this.trimTranscriptWindow();
    this.programResume.refresh();
  }

  setExternalEditorRunning(running: boolean): void {
    const wasRunning = this.state.externalEditorRunning;
    this.state.externalEditorRunning = running;
    if (wasRunning && !running) this.programResume.republish();
    if (!running) {
      this.modelMigration.retry();
      this.tuiModePrompt.retry();
    }
  }

  setTasksBrowser(value: TUIState['tasksBrowser']): void {
    this.state.tasksBrowser = value;
  }

  setTasksBrowserMini(value: TUIState['tasksBrowserMini']): void {
    this.state.tasksBrowserMini = value;
  }

  appendStartupNotice(extra: string): void {
    this.startupNotice = combineStartupNotice(this.startupNotice, extra);
  }

  get backgroundTasks(): ReadonlyMap<string, BackgroundTaskInfo> {
    return this.sessionEventHandler.backgroundTasks;
  }

  getCurrentSessionId(): string {
    return this.state.appState.sessionId;
  }

  hasSessionContent(): boolean {
    return hasResumableTranscriptContent(this.state.transcriptEntries);
  }

  setExitOpenUrl(url: string): void {
    this.exitOpenUrl = url;
  }

  setExitForegroundTask(task: (exitCode: number) => Promise<void>): void {
    this.exitForegroundTask = task;
  }

  async getStartupMcpMs(): Promise<number> {
    const session = this.session;
    if (session === undefined) return 0;
    try {
      const metrics = await session.getMcpStartupMetrics();
      return metrics.durationMs;
    } catch {
      return 0;
    }
  }

  handleBackgroundTaskStatus(info: BackgroundTaskInfo): void {
    this.programStatus.updateBackgroundTask(info);
  }

  /**
   * The environment the current or next session runs on: the live binding,
   * else the one the TUI was started for.
   */
  private environmentIdOf(environment: AppState['environment']): string {
    return environment?.environmentId ?? this.options.startup.environment ?? 'local';
  }

  /**
   * The footer reads git state through the engine: a live session's own
   * environment, or the local work dir before the lazy session exists. A
   * remote binding has nothing to read until its session does. The key
   * ignores the connection status so a transient disconnect keeps the last
   * badge; the footer re-reads when the environment turns ready.
   */
  private footerGitBinding(state: AppState): FooterGitBinding | null {
    const local = this.environmentIdOf(state.environment) === 'local';
    const sessionId = state.sessionId === '' ? undefined : state.sessionId;
    if (sessionId === undefined && !local) return null;
    const { workDir } = state;
    return {
      key: [sessionId ?? '', workDir, local ? 'local' : 'remote'].join('\0'),
      source: {
        status: () => this.harness.getGitStatus(workDir, { sessionId }),
        pullRequest: () => this.harness.getGitPullRequest(workDir, { sessionId }),
        localWorkDir: local ? workDir : undefined,
      },
    };
  }

  /**
   * The stats column's segments, assembled from state in one pure step so the
   * strip and the footer cannot disagree about what the session has reported.
   */
  private sessionStatSegments(): SessionStatsGroup[] {
    const state = this.state.appState;
    const groups = buildSessionStatGroups({
      stats: state.sessionStats,
      cacheReadTokens: state.cacheReadTokens,
      cacheMissTokens: state.cacheMissTokens,
      cacheOtherTokens: state.cacheOtherTokens,
      tokenSpeed: state.tokenSpeed ?? 0,
      tokenSpeedAverage: state.tokenSpeedAverage ?? 0,
      contextUsage: state.contextUsage,
      contextTokens: state.contextTokens,
      maxContextTokens: state.maxContextTokens,
    });
    return hasSessionReadout(groups) ? groups : [];
  }

  setAppState(patch: Partial<AppState>): void {
    if (!hasPatchChanges(this.state.appState, patch)) return;
    const additionalDirsChanged =
      'additionalDirs' in patch &&
      !sameStringArrays(this.state.appState.additionalDirs, patch.additionalDirs ?? []);
    const busyChanged = 'streamingPhase' in patch || 'isCompacting' in patch;
    const sessionTitleChanged = 'sessionTitle' in patch;
    Object.assign(this.state.appState, patch);
    if ('sessionId' in patch || 'workDir' in patch || 'isReplaying' in patch) {
      this.programResume.refresh();
    }
    if ('planMode' in patch) this.updateEditorBorderHighlight();
    this.state.footer.setState(this.state.appState);
    this.updateActivityPane();
    if (busyChanged) {
      this.updateQueueDisplay();
      this.sessionEventHandler.retryQueuedGoalPromotion();
    }
    if (sessionTitleChanged) this.programStatus.refresh();
    if (additionalDirsChanged) this.setupAutocomplete();
    this.modelMigration.retry();
    this.tuiModePrompt.retry();
    this.state.ui.requestRender();
  }

  async applyWorkLocation(location: WorkLocation): Promise<void> {
    const workDirChanged = !sameDir(location.cwd, this.state.appState.workDir);
    this.setAppState({
      workDir: location.cwd,
      projectRoot: location.projectRoot,
      isGitRepo: location.isGitRepo,
      worktree: location.worktree,
    });
    this.setupAutocomplete();
    await this.refreshSkillCommands(this.session);
    if (workDirChanged) {
      this.inputHistoryEntries = [];
      this.lastHistoryEntry = undefined;
      await this.loadPersistedInputHistory();
    }
  }

  private currentWorkLocation(): WorkLocation {
    return {
      cwd: this.state.appState.workDir,
      projectRoot: this.state.appState.projectRoot ?? this.state.appState.workDir,
      isGitRepo: this.state.appState.isGitRepo ?? false,
      worktree: this.state.appState.worktree,
    };
  }

  private async applyWorkLocationOrRollback(location: WorkLocation): Promise<boolean> {
    const previous = this.currentWorkLocation();
    try {
      await this.applyWorkLocation(location);
      return true;
    } catch (error) {
      await this.applyWorkLocation(previous).catch(() => {});
      this.showError(formatErrorMessage(error));
      return false;
    }
  }

  async startSessionAt(location: WorkLocation): Promise<boolean> {
    await this.waitForSessionAssembly();
    const previous = this.currentWorkLocation();
    const replaced = this.session;
    if (replaced === undefined && !sameDir(previous.cwd, location.cwd)) {
      this.resolveStartupPathsForLocationChange(previous.cwd);
    }
    if (!(await this.applyWorkLocationOrRollback(location))) return false;
    if (replaced === undefined) return true;
    await this.createNewSession({ environmentId: 'local' });
    if (this.session !== replaced) return true;
    await this.applyWorkLocation(previous).catch(() => {});
    return false;
  }

  canMoveSessionToWorktree(): boolean {
    return (
      this.session !== undefined &&
      !this.session.isClosed &&
      this.hasSessionContent() &&
      this.environmentIdOf(this.state.appState.environment) === 'local'
    );
  }

  async precheckMoveSession(): Promise<void> {
    const { isReplaying, streamingPhase, isCompacting } = this.state.appState;
    if (isReplaying) {
      throw new Error(t('tui.worktree.move.whileReplaying'));
    }
    if (streamingPhase !== 'idle' || isCompacting || this.sessionReplacementInFlight) {
      throw new Error(t('tui.worktree.move.whileBusy'));
    }
    if (this.state.queuedMessages.length > 0) {
      throw new Error(t('tui.worktree.move.whileQueued'));
    }
    for (const info of this.backgroundTasks.values()) {
      if (info.status === 'running') {
        throw new Error(t('tui.worktree.move.whileBackgroundTasks'));
      }
    }
    const active = this.session;
    if (active !== undefined && !active.isClosed && (await active.getCronTasks()).tasks.length > 0) {
      throw new Error(t('tui.worktree.move.whileCronTasks'));
    }
  }

  moveSessionTo(location: WorkLocation): Promise<boolean> {
    return this.programResume.runHeld(async () => {
      await this.waitForSessionAssembly();
      const active = this.session;
      if (active === undefined || active.isClosed) {
        return this.startSessionAt(location);
      }
      await this.precheckMoveSession();
      const moved = await this.harness.moveSession({
        id: active.id,
        workDir: location.cwd,
      });
      try {
        await this.applyWorkLocation(location);
        await this.reloadCurrentSessionView(moved);
        this.syncAdditionalDirs(moved);
      } catch (error) {
        this.session = moved;
        this.registerSessionHandlers(moved);
        if (this.sessionEventUnsubscribe === undefined) {
          this.sessionEventHandler.startSubscription();
        }
        this.showError(
          t('tui.worktree.move.refreshFailed', { error: formatErrorMessage(error) }),
        );
      }
      return true;
    });
  }

  patchLivePane(patch: Partial<LivePaneState>): void {
    if (!hasPatchChanges(this.state.livePane, patch)) return;
    Object.assign(this.state.livePane, patch);
    this.updateActivityPane();
    this.state.ui.requestRender();
  }

  resetLivePane(): void {
    this.state.livePane = { ...INITIAL_LIVE_PANE };
    this.updateActivityPane();
    this.state.ui.requestRender();
  }

  private syncAdditionalDirs(session: Session): void {
    const additionalDirs = session.summary?.additionalDirs ?? [];
    if (sameStringArrays(this.state.appState.additionalDirs, additionalDirs)) return;
    this.setAppState({ additionalDirs: [...additionalDirs] });
  }

  // =========================================================================
  // Session Runtime
  // =========================================================================

  requireSession(): Session {
    if (this.session === undefined) {
      throw new Error(getNoActiveSessionMessage());
    }
    return this.session;
  }

  /**
   * Seed appState with the config defaults the v2 engine would apply at
   * createSession time (model, permission, plan mode, thinking effort,
   * context cap), so the footer and the lazy create path reflect them while
   * no session exists. Runs at session-less startup and again on /reload
   * while still session-less, so externally edited defaults take effect
   * before the first lazy-created session.
   */
  async hydrateLazyConfigDefaults(): Promise<void> {
    const { startup } = this.options;
    const config = await this.harness.getConfig({ reload: true });
    const patch: Partial<AppState> = lazyModelSelection(
      config,
      startup.model ?? config.defaultModel,
    );
    // CLI --auto/--yolo/--plan win over config defaults; the flags are
    // re-applied by applyStartupPermissionAndPlanToAppState at startup.
    if (!startup.auto && !startup.yolo) {
      // Reset to manual when the default was removed from config — a stale
      // elevated mode must not be passed to the first lazy-created session.
      patch.permissionMode = config.defaultPermissionMode ?? 'manual';
    }
    // Track the config default itself (vs an explicit CLI --plan) so the lazy
    // create path can tell which one would activate plan mode; a removed
    // default also clears the hydrated footer value.
    patch.configDefaultPlanMode = config.defaultPlanMode === true;
    if (!startup.plan) {
      patch.planMode = config.defaultPlanMode === true;
    }
    if (startup.agentProfile !== undefined || startup.agentFiles !== undefined) {
      patch.agentProfile = startup.agentProfile;
      patch.agentFiles = startup.agentFiles?.length ? [...startup.agentFiles] : undefined;
    }
    this.setAppState(patch);
  }

  async environmentForNewSession(): Promise<
    { readonly environmentId: string; readonly environmentCwd?: string } | undefined
  > {
    const session = this.session;
    if (session !== undefined) {
      const binding = await session.getEnvironment();
      if (binding.environmentId === 'local') {
        const explicitCwd = binding.cwd !== undefined && !sameDir(binding.cwd, this.state.appState.workDir);
        return { environmentId: 'local', environmentCwd: explicitCwd ? binding.cwd : undefined };
      }
      if (binding.cwd === undefined) {
        throw new Error(
          t('tui.session.noWorkingDirectory', { environment: binding.environmentId }),
        );
      }
      return {
        environmentId: binding.environmentId,
        environmentCwd: binding.cwd,
      };
    }
    const startupEnvironment = this.options.startup.environment;
    if (startupEnvironment === undefined) return undefined;
    return {
      environmentId: startupEnvironment,
      environmentCwd: this.options.startup.environmentCwd,
    };
  }

  private async createSessionFromCurrentState(
    bindStartupAgent = false,
    inherited?: { readonly environmentId: string; readonly environmentCwd?: string },
  ): Promise<Session> {
    // Background warm-up of the cache-hint config on every new session.
    this.cacheHint.refreshConfigInBackground();
    const model = this.state.appState.model.trim();
    if (model.length === 0) {
      throw new Error(getLlmNotSetMessage());
    }
    // With an active session, carry the live plan state. Session-less (lazy
    // creation / `/new` before the first session) on v2, pass only the
    // explicit CLI --plan intent — and only when the engine is not already
    // applying `defaultPlanMode` at create time (sessionLifecycleService),
    // since re-entering an active plan mode throws.
    const explicitPlanMode =
      this.session !== undefined
        ? this.state.appState.planMode
        : this.options.startup.plan && this.state.appState.configDefaultPlanMode !== true;
    const options: MutableCreateSessionOptions = {
      workDir: this.state.appState.workDir,
      model,
      // With an active session, carry the live effort. Session-less (lazy
      // creation / `/new` before the first session), carry the session-only
      // thinking override chosen via Alt+S if any — never the initial 'off'
      // default, which would force thinking off where the engine's config or
      // model default would apply.
      thinking:
        this.session === undefined
          ? this.state.appState.lazySessionThinking
          : this.state.appState.thinkingEffort,
      permission: this.state.appState.permissionMode,
      planMode: explicitPlanMode ? true : undefined,
    };
    if (this.state.appState.additionalDirs.length > 0) {
      options.additionalDirs = [...this.state.appState.additionalDirs];
    }
    if (bindStartupAgent) {
      // The --agent/--agent-file startup binding is consumed by the first
      // lazy-created session; `/new` sessions fall back to the default profile.
      if (this.state.appState.agentProfile !== undefined) {
        options.agentProfile = this.state.appState.agentProfile;
      }
      if (this.state.appState.agentFiles !== undefined) {
        options.agentFiles = [...this.state.appState.agentFiles];
      }
      if (this.options.startup.environment !== undefined) {
        options.environmentId = this.options.startup.environment;
        options.environmentCwd = this.options.startup.environmentCwd;
      }
    } else if (inherited !== undefined) {
      options.environmentId = inherited.environmentId;
      options.environmentCwd = inherited.environmentCwd;
    }
    return this.harness.createSession(options);
  }

  /**
   * Lazy-create the session on first use (v2 engine, session-less startup).
   * Returns the existing session, or creates one from the current state and
   * runs the same assembly `createNewSession` performs. Returns undefined and
   * shows the error when creation fails; callers must still guard on
   * `appState.model`.
   *
   * Concurrent first-use triggers (a double Enter, or a slash command right
   * after a prompt) both observe `session === undefined`, so the first caller
   * owns the creation and the rest share the in-flight promise — otherwise
   * two sessions would be created and the later `setSession` would close the
   * first one mid-dispatch.
   */
  async ensureSession(): Promise<Session | undefined> {
    if (this.session === undefined && this.worktreeCreation.busy) {
      this.showStatus(t('tui.worktree.status.waitForSetup'));
      return undefined;
    }
    // Even when a session is already assigned, a previous lazy creation may
    // still be finishing its assembly (runtime sync, command refresh,
    // subscription). Wait for it so callers never dispatch against a
    // partially initialized session.
    if (this.ensureSessionPromise !== null) return this.ensureSessionPromise;
    if (this.session !== undefined) return this.session;
    this.ensureSessionPromise = this.lazyCreateSession().finally(() => {
      this.ensureSessionPromise = null;
    });
    return this.ensureSessionPromise;
  }

  /** Await in-flight session assembly — lazy creation or a `/new` replacement — if any; no-op otherwise. */
  async waitForSessionAssembly(): Promise<void> {
    await this.ensureSessionPromise;
    await this.newSessionPromise;
  }

  /** True while a `/new` replacement is assembling; idle checks must treat it as busy. */
  get sessionReplacementInFlight(): boolean {
    return this.newSessionPromise !== null;
  }

  private async lazyCreateSession(): Promise<Session | undefined> {
    const releaseResume = this.programResume.hold();
    try {
      let session: Session;
      try {
        session = await this.createSessionFromCurrentState(true);
      } catch (error) {
        const msg = formatErrorMessage(error);
        this.showError(t('tui.statusMessages.failedToStartSession', { message: msg }));
        return undefined;
      }
      this.resetSessionRuntime();
      await this.setSession(session, 0);
      this.setAppState({ sessionId: session.id });
      try {
        await this.activateRuntime();
        await this.syncRuntimeState(session);
      } catch (error) {
        this.sessionEventHandler.startSubscription();
        const msg = formatErrorMessage(error);
        this.showError(`Post-create setup failed: ${msg}`);
        return undefined;
      }
      try {
        await this.refreshSkillCommands(session);
        await this.refreshPluginCommands(session);
      } catch {
        /* keep the new session usable even if dynamic skills fail */
      }
      this.sessionEventHandler.startSubscription();
      void this.showSessionWarnings(session);
      // The session-only thinking override was consumed by this session; the
      // runtime status now owns the displayed effort.
      if (this.state.appState.lazySessionThinking !== undefined) {
        this.setAppState({ lazySessionThinking: undefined });
      }
      return session;
    } finally {
      releaseResume();
    }
  }

  async setSession(
    session: Session,
    initialUserTurnCount = session.getResumeState()?.agents[MAIN_AGENT_ID]?.userTurnCount,
  ): Promise<void> {
    const previous = this.unloadCurrentSession(
      t('tui.statusMessages.sessionChangeReasonSwitching'),
    );
    if (previous !== undefined && previous !== session) await previous.close();
    // A session switch abandons the previous session's in-flight staging
    // leases and retires its history-owned cache copies. Do this at the
    // boundary so retired paths cannot accumulate until process shutdown.
    // Only when actually replacing a live session, though: on lazy first
    // creation the outstanding lease belongs to the new session's first
    // prompt, whose dispatch continues right after this — releasing it here
    // would delete the staged media (e.g. a pasted image's daemon upload)
    // before the engine's intake can read it.
    if (previous !== undefined) this.staging.releaseAll();
    this.session = session;
    this.surveyController.seedUserTurnCount(initialUserTurnCount);
    this.harness.setTelemetryContext({ sessionId: session.id });
    this.registerSessionHandlers(session);
    this.syncAdditionalDirs(session);
  }

  async syncRuntimeState(session: Session = this.requireSession()): Promise<void> {
    const [status, goalResult] = await Promise.all([session.getStatus(), session.getGoal()]);
    this.setAppState({
      sessionId: session.id,
      model: status.model ?? '',
      thinkingEffort: status.thinkingEffort,
      permissionMode: status.permission,
      planMode: status.planMode,
      swarmMode: status.swarmMode ?? false,
      helloWorldMode: status.helloWorldMode ?? false,
      helloWorldStage: status.helloWorldRun?.stage,
      towerMode: status.towerMode ?? false,
      contextTokens: status.contextTokens,
      maxContextTokens: status.maxContextTokens,
      contextUsage: status.contextUsage,
      cumulativeTokens: status.usage?.total === undefined ? 0 : sumTokenUsage(status.usage.total),
      sessionTitle: session.summary?.title ?? null,
      goal: goalResult.goal,
    });
    this.syncAdditionalDirs(session);
    await this.refreshEnvironmentSlot(session);
  }

  async refreshEnvironmentSlot(session: Session | undefined = this.session): Promise<void> {
    if (session === undefined) return;
    let next: EnvironmentSlotState;
    try {
      next = await session.getEnvironmentState();
    } catch {
      return;
    }
    if (this.session !== session) return;
    const previous = this.state.appState.environment;
    if (
      previous !== undefined &&
      previous.environmentId === next.environmentId &&
      previous.type === next.type &&
      previous.status === next.status &&
      previous.cwd === next.cwd &&
      previous.connectError === next.connectError
    ) {
      return;
    }
    this.setAppState({ environment: next });
    if (
      previous?.environmentId !== next.environmentId ||
      previous?.type !== next.type ||
      previous?.cwd !== next.cwd
    ) {
      this.setupAutocomplete();
    }
  }

  private resolveApprovalEnvironment(): string | undefined {
    const environment = this.state.appState.environment;
    if (environment === undefined || environment.environmentId === 'local') return undefined;
    return `${environment.type}:${environment.environmentId}`;
  }

  private readonly rejectedStartupModes = { permission: false, plan: false };

  // Apply --auto/--yolo/--plan startup flags to a resumed session. The resumed
  // session may already be in plan mode from its persisted records, and
  // re-entering plan mode throws, so only enable it when it is not active yet.
  // A flag the session refuses is recorded so the footer does not claim it.
  async applyStartupModesToResumedSession(session: Session): Promise<void> {
    const { startup } = this.options;
    if (startup.auto || startup.yolo) {
      try {
        await session.setPermission(startup.auto ? 'auto' : 'yolo');
      } catch (error) {
        this.rejectedStartupModes.permission = true;
        this.showError(formatErrorMessage(error));
      }
    }
    if (!startup.plan) return;
    try {
      const status = await session.getStatus();
      if (!status.planMode) {
        await session.setPlanMode(true);
      }
    } catch (error) {
      this.rejectedStartupModes.plan = true;
      this.showError(formatErrorMessage(error));
    }
  }

  // Re-apply startup flags that the user explicitly passed on the command line.
  // syncRuntimeState and session-replay hydration can both read stale persisted
  // values, so this guarantees the footer reflects the CLI intent.
  applyStartupPermissionAndPlanToAppState(): void {
    const { startup } = this.options;
    if (!this.rejectedStartupModes.permission) {
      if (startup.auto) {
        this.setAppState({ permissionMode: 'auto' });
      } else if (startup.yolo) {
        this.setAppState({ permissionMode: 'yolo' });
      }
    }
    if (startup.plan && !this.rejectedStartupModes.plan) {
      this.setAppState({ planMode: true });
    }
  }

  // Plan mode is set by createSession — do not re-enter it here.
  private async activateRuntime(): Promise<void> {
    const session = this.requireSession();
    await session.setPermission(this.state.appState.permissionMode);
    await this.syncRuntimeState(session);
  }

  async closeSession(reason: string): Promise<void> {
    const previous = this.unloadCurrentSession(reason);
    await previous?.close();
    this.staging.releaseAll();
  }

  private unloadCurrentSession(reason: string): Session | undefined {
    const previous = this.session;
    this.sessionEventUnsubscribe?.();
    this.sessionEventUnsubscribe = undefined;
    this.clearReverseRpcPanels();
    previous?.setStaleReloadHandler?.(undefined);
    previous?.setApprovalHandler(undefined);
    previous?.setQuestionHandler(undefined);
    this.approvalController.cancelAll(reason);
    this.questionController.cancelAll(reason);
    this.messageDispatch.resetSteerDeliveries();
    this.session = undefined;
    this.state.swarmModeEntry = undefined;
    this.state.helloWorldModeEntry = undefined;
    this.harness.setTelemetryContext({ sessionId: null });
    this.setAppState({ goal: null });
    return previous;
  }

  private clearReverseRpcPanels(): void {
    for (const dispose of this.reverseRpcDisposers) {
      dispose();
    }
    this.reverseRpcDisposers.length = 0;
  }

  private registerSessionHandlers(session: Session): void {
    session.setStaleReloadHandler?.(() => this.refreshAfterStaleReload(session));
    session.setApprovalHandler(
      createApprovalRequestHandler(
        this.approvalController,
        (request, response) => {
          this.appendApprovalTranscriptEntry(request, response);
        },
        () => this.resolveApprovalEnvironment(),
        this.programStatus,
        this.streamingUI.timeline,
      ),
    );
    session.setQuestionHandler(
      createQuestionAskHandler(this.questionController, this.programStatus),
    );
  }

  private async loadSessionPickerPage(
    scope: SessionsScope,
    requestToken: number,
    before?: string,
  ): Promise<{ readonly rows: SessionRow[]; readonly nextCursor?: string } | undefined> {
    const projectQueryDir =
      scope !== 'project' ||
      this.state.appState.projectRoot === undefined ||
      (await isDirectoryAsync(this.state.appState.workDir))
        ? this.state.appState.workDir
        : this.state.appState.projectRoot;
    if (requestToken !== this.dialogController.sessionPickerRequestToken) return undefined;
    const query =
      scope === 'archived'
        ? {
            includeArchived: true,
            archivedOnly: true,
            limit: SESSION_LIST_PAGE_SIZE,
            ...(before === undefined ? {} : { before }),
          }
        : scope === 'project'
          ? {
              workDir: projectQueryDir,
              scope: 'project' as const,
              limit: SESSION_LIST_PAGE_SIZE,
              ...(before === undefined ? {} : { before }),
            }
          : {
              workDir: scope === 'all' ? undefined : this.state.appState.workDir,
              limit: SESSION_LIST_PAGE_SIZE,
              ...(before === undefined ? {} : { before }),
            };
    const page = await this.harness.listSessionsPage(query);
    if (requestToken !== this.dialogController.sessionPickerRequestToken) return undefined;
    const locations = await sessionLocationTags(this.harness, page.items, {
      isCancelled: () => requestToken !== this.dialogController.sessionPickerRequestToken,
    });
    if (requestToken !== this.dialogController.sessionPickerRequestToken) return undefined;
    return {
      nextCursor: page.nextCursor,
      rows: sessionRowsForPicker(
        page.items,
        this.state.appState.sessionId,
        this.hasSessionContent(),
        locations,
      ),
    };
  }

  planResumeForSession(session: SessionRow): Promise<ResumePlan> {
    return planResume(
      this.harness,
      {
        workDir: session.work_dir,
        projectWorkDir: session.project_work_dir,
      },
      this.state.appState,
    );
  }

  async fetchSessions(
    scope: SessionsScope = this.state.sessionsScope,
    requestToken: number = this.dialogController.sessionPickerRequestToken,
  ): Promise<boolean> {
    this.state.loadingSessions = true;
    try {
      const result = await this.loadSessionPickerPage(scope, requestToken);
      if (result === undefined) return false;
      this.state.sessionsScope = scope;
      this.state.sessionsNextCursor = result.nextCursor;
      this.state.sessionsLoadingMore = false;
      this.state.sessions = result.rows;
      return true;
    } catch (error) {
      log.warn(t('tui.statusMessages.failedToFetchSessions'), { error: String(error) });
      return false;
    } finally {
      if (requestToken === this.dialogController.sessionPickerRequestToken) {
        this.state.loadingSessions = false;
      }
    }
  }

  /**
   * Pulls the next keyset page into the session picker (scroll-bottom paging).
   * A scope switch or picker close bumps the dialog controller's picker request
   * token, which makes an in-flight append discard its result. Returns whether a
   * page was appended — callers draining pages stop on the first `false`.
   * Scroll triggers pass no argument and are dropped while a fetch is running;
   * the search drain passes `waitForInFlight` to join the running fetch and
   * continue with the next page, so a query typed mid-fetch still ends up
   * covering every session.
   */
  async fetchMoreSessions(
    waitForInFlight = false,
    expectedScope: SessionsScope = this.state.sessionsScope,
    expectedToken: number = this.dialogController.sessionPickerRequestToken,
  ): Promise<boolean> {
    while (this.sessionsPageFetchInFlight !== undefined) {
      if (!waitForInFlight) return false;
      await this.sessionsPageFetchInFlight;
    }
    if (
      this.state.loadingSessions ||
      expectedToken !== this.dialogController.sessionPickerRequestToken ||
      expectedScope !== this.state.sessionsScope
    ) {
      return false;
    }
    const cursor = this.state.sessionsNextCursor;
    if (cursor === undefined) return false;
    this.state.sessionsLoadingMore = true;
    this.dialogController.setSessionPickerPaging(true, true);
    this.state.ui.requestRender();
    const run = this.appendNextSessionPage(cursor, expectedScope, expectedToken);
    this.sessionsPageFetchInFlight = run;
    try {
      return await run;
    } finally {
      if (this.sessionsPageFetchInFlight === run) this.sessionsPageFetchInFlight = undefined;
    }
  }

  private async appendNextSessionPage(
    cursor: string,
    scope: SessionsScope,
    requestToken: number,
  ): Promise<boolean> {
    try {
      const result = await this.loadSessionPickerPage(scope, requestToken, cursor);
      if (result === undefined || scope !== this.state.sessionsScope) return false;
      this.state.sessionsNextCursor = result.nextCursor;
      this.state.sessions = [...this.state.sessions, ...result.rows];
      this.dialogController.appendSessionPickerRows(result.rows);
      this.dialogController.setSessionPickerPaging(result.nextCursor !== undefined, false);
      return true;
    } catch (error) {
      log.warn(t('tui.statusMessages.failedToFetchMoreSessions'), { error: String(error) });
      return false;
    } finally {
      if (
        requestToken === this.dialogController.sessionPickerRequestToken &&
        scope === this.state.sessionsScope
      ) {
        this.state.sessionsLoadingMore = false;
        this.dialogController.setSessionPickerPaging(
          this.state.sessionsNextCursor !== undefined,
          false,
        );
        this.state.ui.requestRender();
      }
    }
  }

  /**
   * Search covers every session: while a query is active the picker asks for
   * all remaining pages, drained one at a time in the background. A failed or
   * superseded fetch stops the drain (the next fresh query re-triggers it).
   */
  async drainSessionsForSearch(
    scope: SessionsScope = this.state.sessionsScope,
    requestToken: number = this.dialogController.sessionPickerRequestToken,
  ): Promise<void> {
    while (
      this.state.sessionsNextCursor !== undefined &&
      !this.state.loadingSessions &&
      requestToken === this.dialogController.sessionPickerRequestToken &&
      scope === this.state.sessionsScope
    ) {
      if (!(await this.fetchMoreSessions(true, scope, requestToken))) return;
    }
  }

  updateTerminalTitle(): void {
    const trimmed = this.state.appState.sessionTitle?.trim() ?? '';
    const label = trimmed.length > 0 ? trimmed.slice(0, MAX_TERMINAL_TITLE_LENGTH) : PRODUCT_NAME;
    this.state.terminal.setTitle(label);
  }

  resetSessionRuntime(options?: { readonly keepQueuedMessages?: boolean }): void {
    this.aborted = false;
    this.cacheHint.resetRuntime();
    this.resetTokenSpeed();
    this.promptPredictionController.reset();
    this.surveyController.reset();
    this.streamingUI.discardPending();
    this.messageDispatch.resetSteerDeliveries();
    if (options?.keepQueuedMessages !== true) this.clearQueuedMessages();
    this.programStatus.resetSession();
    this.state.swarmModeEntry = undefined;
    this.state.helloWorldModeEntry = undefined;
    this.streamingUI.resetToolCallState();
    this.streamingUI.resetToolUi();
    this.sessionEventHandler.resetRuntimeState();
    this.tasksBrowserController.close();
    this.backgroundTasksMiniController.close();
    this.btwPanelController.clear();
    this.state.footer.setBackgroundCounts({ bashTasks: 0, agentTasks: 0 });
    this.sessionEventHandler.notifications.clear();
    this.streamingUI.setTurnId(undefined);
    this.setAppState({
      mcpServersSummary: null,
      cacheReadTokens: 0,
      cacheMissTokens: 0,
      cacheOtherTokens: 0,
      sessionStats: createEmptySessionStats(),
    });
    this.streamingUI.setStep(0);
    this.streamingUI.resetLiveText();
    this.updateQueueDisplay();
  }

  async showResumeOtherWorkDirHint(session: SessionRow): Promise<void> {
    this.hideSessionPicker();
    if (!(await isDirectoryAsync(session.work_dir))) {
      this.showStatus(`Selected session's working directory no longer exists:\n  ${session.work_dir}`, 'warning');
      return;
    }
    const command = resumeOtherWorkDirCommand(session.work_dir, session.id);
    if (command === undefined) {
      this.showStatus(
        t('tui.statusMessages.resumeOtherWorkDirUnquotable', {
          workDir: session.work_dir,
          sessionId: session.id,
        }),
        'warning',
      );
      return;
    }
    try {
      await copyTextToClipboard(command);
      this.showStatus(t('tui.statusMessages.resumeOtherWorkDirCopied', { command }), 'warning');
    } catch {
      this.showStatus(t('tui.statusMessages.resumeOtherWorkDirCopyFailed', { command }), 'warning');
    }
  }

  resumeSession(targetSessionId: string, plan?: ResumePlan): Promise<boolean> {
    return this.programResume.runHeld(async () => {
      // A first-use lazy creation may still be in flight: wait it out so the
      // checks below see settled state — the pending prompt would otherwise
      // replace the resumed session when creation completes.
      await this.waitForSessionAssembly();
      if (targetSessionId === this.state.appState.sessionId) {
        this.showStatus(t('tui.statusMessages.alreadyOnSession'));
        return true;
      }
      if (this.state.appState.streamingPhase !== 'idle') {
        this.showError(t('tui.statusMessages.cannotSwitchWhileStreaming'));
        return false;
      }
      if (this.state.appState.isReplaying) {
        this.showError(t('tui.statusMessages.cannotSwitchWhileReplaying'));
        return false;
      }

      let session: Session;
      try {
        session = await this.harness.resumeSession({
          id: targetSessionId,
          replayTurnLimit: REPLAY_TURN_LIMIT,
        });
      } catch (error) {
        log.error('resume_session_failed', {
          sessionId: targetSessionId,
          error,
          details:
            isKimiError(error) && error.code === ErrorCodes.WIRE_VERSION_TOO_LOW
              ? error.details
              : undefined,
        });
        const msg = formatErrorMessage(error);
        this.showError(
          t('tui.statusMessages.failedToResumeSession', {
            sessionId: targetSessionId,
            message: msg,
          }),
        );
        return false;
      }

      if (plan?.kind === 'switch') {
        if (!(await this.applyWorkLocationOrRollback(plan.location))) {
          await Promise.resolve(session.close?.()).catch(() => {});
          return false;
        }
        await this.switchToSession(session, switchedNotice(plan.location.cwd));
        if (plan.missing) {
          this.showStatus(missingWorkdirNotice(plan.location.cwd), 'warning');
        }
        return true;
      }
      await this.switchToSession(
        session,
        t('tui.statusMessages.resumedSession', { sessionId: session.id }),
      );
      if (plan?.kind === 'here' && plan.missing) {
        this.showStatus(missingWorkdirNotice(this.state.appState.workDir), 'warning');
      }
      return true;
    });
  }

  switchToSession(session: Session, statusMessage: string): Promise<void> {
    return this.programResume.runHeld(async () => {
      this.resetSessionRuntime();
      await this.setSession(session);
      await this.syncRuntimeState(session);
      this.updateTerminalTitle();
      try {
        await this.refreshSkillCommands(this.session);
        await this.refreshPluginCommands(this.session);
      } catch {
        /* keep the switched session usable even if dynamic skills fail */
      }
      this.clearTranscriptAndRedraw();
      try {
        await this.sessionReplay.hydrateFromReplay(session);
      } catch (error) {
        const msg = formatErrorMessage(error);
        this.showError(t('tui.statusMessages.replayFailed', { message: msg }));
      } finally {
        this.sessionEventHandler.startSubscription();
      }
      const resumeState = session.getResumeState();
      this.surveyController.seedFromResumedAgents(resumeState?.sessionMetadata.agents ?? {});
      if (resumeState?.warning !== undefined) {
        this.showStatus(`Warning: ${resumeState.warning}`, 'warning');
      }
      this.showStatus(statusMessage);
      void this.showSessionWarnings(session);
      void this.cacheHint.maybeShowOnResume();
    });
  }

  reloadCurrentSessionView(
    session: Session,
    statusMessage?: string,
    options?: { readonly replayHistory?: boolean },
  ): Promise<void> {
    return this.programResume.runHeld(async () => {
      this.sessionEventUnsubscribe?.();
      this.sessionEventUnsubscribe = undefined;
      this.clearReverseRpcPanels();
      session.setApprovalHandler(undefined);
      session.setQuestionHandler(undefined);
      const reloadReason = t('tui.statusMessages.sessionChangeReasonReloading');
      this.approvalController.cancelAll(reloadReason);
      this.questionController.cancelAll(reloadReason);

      // The same session reloads in place, so its queued messages stay queued.
      this.resetSessionRuntime({ keepQueuedMessages: true });
      this.session = session;
      this.surveyController.seedUserTurnCount(
        session.getResumeState()?.agents[MAIN_AGENT_ID]?.userTurnCount,
      );
      this.harness.setTelemetryContext({ sessionId: session.id });
      this.registerSessionHandlers(session);
      try {
        await this.syncRuntimeState(session);
        this.updateTerminalTitle();
        try {
          await this.refreshSkillCommands(session);
          await this.refreshPluginCommands(session);
        } catch {
          /* keep the reloaded session usable even if dynamic skills fail */
        }
        if (options?.replayHistory === true) {
          this.clearTranscriptView();
          try {
            await this.sessionReplay.hydrateFromReplay(session);
          } catch (error) {
            this.showError(
              t('tui.statusMessages.replayFailed', { message: formatErrorMessage(error) }),
            );
          }
        }
      } finally {
        this.sessionEventHandler.startSubscription();
      }
      const resumeState = session.getResumeState();
      this.surveyController.seedFromResumedAgents(resumeState?.sessionMetadata.agents ?? {});
      if (resumeState?.warning !== undefined) {
        this.showStatus(`Warning: ${resumeState.warning}`, 'warning');
      }
      if (statusMessage !== undefined && statusMessage !== '') {
        this.showStatus(statusMessage);
      }
      void this.showSessionWarnings(session);
    });
  }

  async createNewSession(inherited?: {
    readonly environmentId: string;
    readonly environmentCwd?: string;
  }): Promise<void> {
    if (this.state.appState.isReplaying) {
      this.showError(t('tui.statusMessages.cannotStartNewWhileReplaying'));
      return;
    }
    const releaseResume = this.programResume.hold();
    try {
      // Track the replacement like `ensureSession` tracks lazy creation: a
      // second `/new` shares the in-flight assembly instead of racing a second
      // createSession, and idle checks (the model-migration prompt) treat the
      // switch as busy until it has fully settled.
      if (this.newSessionPromise !== null) return await this.newSessionPromise;
      this.newSessionPromise = this.assembleNewSession(inherited).finally(() => {
        this.newSessionPromise = null;
        this.modelMigration.retry();
        this.tuiModePrompt.retry();
      });
      return await this.newSessionPromise;
    } finally {
      releaseResume();
    }
  }

  private async fallbackToExistingProjectRootIfMissing(
    environmentId?: string,
  ): Promise<boolean> {
    const resolvedEnvironmentId =
      environmentId ?? this.environmentIdOf(this.state.appState.environment);
    if (resolvedEnvironmentId !== 'local') return false;
    const { workDir, projectRoot } = this.state.appState;
    if (
      projectRoot === undefined ||
      sameDir(workDir, projectRoot) ||
      (await isDirectoryAsync(workDir)) ||
      !(await isDirectoryAsync(projectRoot))
    ) {
      return false;
    }
    let resolved: WorkLocation | undefined;
    try {
      resolved = await this.harness.resolveWorkLocation(projectRoot);
    } catch {
      resolved = undefined;
    }
    await this.applyWorkLocation(
      resolved ?? {
        cwd: projectRoot,
        projectRoot,
        isGitRepo: this.state.appState.isGitRepo ?? false,
      },
    );
    return true;
  }

  private async assembleNewSession(inherited?: {
    readonly environmentId: string;
    readonly environmentCwd?: string;
  }): Promise<void> {
    let session: Session;
    try {
      const environment = inherited ?? (await this.environmentForNewSession());
      const fellBack = await this.fallbackToExistingProjectRootIfMissing(
        environment?.environmentId,
      );
      session = await this.createSessionFromCurrentState(
        false,
        fellBack ? { environmentId: 'local' } : environment,
      );
    } catch (error) {
      const msg = formatErrorMessage(error);
      this.showError(t('tui.statusMessages.failedToStartNewSession', { message: msg }));
      return;
    }

    this.resetSessionRuntime();
    await this.setSession(session, 0);
    this.setAppState({ sessionId: session.id });
    try {
      await this.activateRuntime();
      await this.syncRuntimeState(session);
    } catch (error) {
      this.sessionEventHandler.startSubscription();
      const msg = formatErrorMessage(error);
      this.showError(`Post-create setup failed: ${msg}`);
      return;
    }
    try {
      await this.refreshSkillCommands(this.session);
      await this.refreshPluginCommands(this.session);
    } catch {
      /* keep the new session usable even if dynamic skills fail */
    }
    this.sessionEventHandler.startSubscription();
    this.clearTranscriptAndRedraw();
    this.showStatus(t('tui.statusMessages.startedNewSession', { sessionId: session.id }));
    void this.showSessionWarnings(session);
    void this.showConfigWarningsIfAny();
  }

  /** Surface config.toml load warnings (degraded or kept-previous config) in the status bar. */
  private async showConfigWarningsIfAny(): Promise<void> {
    this.shownConfigWarnings = new Set();
    try {
      const { warnings } = await this.harness.getConfigDiagnostics();
      this.showNewConfigWarnings(warnings);
    } catch {}
  }


  private showNewConfigWarnings(warnings: readonly string[]): void {
    const shown = this.shownConfigWarnings;
    if (shown === undefined) return;
    this.shownConfigWarnings = new Set(warnings);
    for (const warning of warnings) {
      if (!shown.has(warning)) this.showStatus(warning, 'warning');
    }
  }
  private createTranscriptComponent(entry: TranscriptEntry): Component | null {
    if (entry.compactionData !== undefined) {
      const data = entry.compactionData;
      const block = new CompactionComponent(this.state.ui, data.instruction);
      if (data.result === 'cancelled') {
        block.markCanceled();
      } else {
        block.markDone(data.tokensBefore, data.tokensAfter, data.summary);
        if (this.state.transcriptContainer.toolOutputExpanded) {
          block.setExpanded(true);
        }
      }
      return block;
    }

    switch (entry.kind) {
      case 'user': {
        const images = entry.imageAttachmentIds
          ?.map((id) => this.imageStore.get(id))
          .filter((a): a is ImageAttachment => a?.kind === 'image');
        const skillNames = new Set(entry.skillNames);
        for (const [command, skillName] of this.skillCommandMap) {
          if (entry.skillNames?.includes(skillName)) skillNames.add(command.replace(/^skill:/, ''));
        }
        return new UserMessageComponent(
          entry.content,
          images,
          entry.bullet,
          [...skillNames],
          entry.steerPending === true,
        );
      }
      case 'skill_activation':
        return new SkillActivationComponent(
          entry.skillName ?? entry.content,
          entry.skillArgs,
          entry.skillTrigger,
        );
      case 'plugin_command': {
        const data = entry.pluginCommandData;
        if (data === undefined) return null;
        return new PluginCommandComponent(data.pluginId, data.commandName, data.args);
      }
      case 'cron':
        return new CronMessageComponent(entry.content, entry.cronData ?? {});
      case 'goal':
        if (entry.goalData?.kind === 'created') {
          return new GoalSetMessageComponent();
        }
        if (entry.goalData?.kind === 'lifecycle') {
          return buildGoalMarker(entry.goalData.change, this.state.transcriptContainer.toolOutputExpanded);
        }
        return null;
      case 'assistant': {
        if (entry.goalCompletionData === true) {
          return new GoalCompletionMessageComponent(entry.content);
        }
        const component = new AssistantMessageComponent();
        component.updateContent(entry.content);
        return component;
      }
      case 'thinking': {
        const thinking = new ThinkingComponent(entry.content, true);
        if (this.state.transcriptContainer.toolOutputExpanded) thinking.setExpanded(true);
        return thinking;
      }
      case 'tool_call':
        if (entry.toolCallData) {
          const tc = new ToolCallComponent(
            entry.toolCallData,
            entry.toolCallData.result,
            this.state.ui,
            this.state.appState.workDir,
          );
          if (this.state.transcriptContainer.toolOutputExpanded) tc.setExpanded(true);
          return tc;
        }
        if (entry.backgroundAgentStatus !== undefined) {
          return new BackgroundAgentStatusComponent(entry.backgroundAgentStatus);
        }
        return entry.renderMode === 'notice'
          ? new NoticeMessageComponent(entry.content, entry.detail)
          : new StatusMessageComponent(entry.content, entry.color);
      case 'status':
        if (entry.backgroundAgentStatus !== undefined) {
          return new BackgroundAgentStatusComponent(entry.backgroundAgentStatus);
        }
        return entry.renderMode === 'notice'
          ? new NoticeMessageComponent(entry.content, entry.detail)
          : new StatusMessageComponent(entry.content, entry.color);
      case 'welcome':
        return null;
      default:
        return null;
    }
  }

  appendTranscriptEntry(entry: TranscriptEntry, provided?: Component): void {
    this.state.transcriptEntries.push(entry);
    const component = provided ?? this.createTranscriptComponent(entry);
    if (component) {
      markTranscriptComponent(component, entry);
      this.state.transcriptContainer.addChild(component);
    }
    const trimmed = this.trimTranscriptWindow();
    const merged = this.mergeCurrentTurnSteps();
    if (component || trimmed || merged) {
      this.state.ui.requestRender();
    }
    this.programResume.refresh();
  }

  replaceTranscriptEntries(entries: readonly TranscriptEntry[]): void {
    this.state.transcriptEntries.splice(0, this.state.transcriptEntries.length, ...entries);
    this.programResume.refresh();
  }

  /**
   * Relocate an already-mounted transcript entry (and its component) to the
   * end of the transcript. Used to re-anchor an asynchronously mounted
   * background-task terminal card to the start of its notification turn, so
   * the card's fold-segment boundary guards that turn's output instead of
   * splitting whatever turn happened to be live when the task terminated.
   * Returns false when the entry is no longer mounted (e.g. trimmed).
   */
  moveTranscriptEntryToEnd(entry: TranscriptEntry): boolean {
    const entries = this.state.transcriptEntries;
    const entryIndex = entries.indexOf(entry);
    if (entryIndex < 0) return false;
    entry.turnId = this.streamingUI.getTurnContext().turnId;
    entries.splice(entryIndex, 1);
    entries.push(entry);
    const component = this.state.transcriptContainer.children.find(
      (child) => getTranscriptComponentEntry(child) === entry,
    );
    if (component !== undefined) this.state.transcriptContainer.moveChildToEnd(component);
    this.trimTranscriptWindow();
    this.state.ui.requestRender();
    return true;
  }

  private appendApprovalTranscriptEntry(
    request: ApprovalRequest,
    response: ApprovalResponse,
  ): void {
    if (
      request.toolName === 'ExitPlanMode' ||
      request.display.kind === 'plan_review' ||
      request.display.kind === 'goal_start'
    )
      return;
    const parts: string[] = [];
    switch (response.decision) {
      case 'approved':
        parts.push(
          response.scope === 'session'
            ? t('tui.statusMessages.approvedForSession')
            : t('tui.statusMessages.approved'),
        );
        break;
      case 'rejected':
        parts.push('Rejected');
        break;
      case 'cancelled':
        parts.push('Cancelled');
        break;
    }
    parts.push(`: ${request.action}`);
    if (response.feedback !== undefined && response.feedback.length > 0) {
      parts.push(` — "${response.feedback}"`);
    }
    this.appendTranscriptEntry({
      id: nextTranscriptId(),
      kind: 'status',
      turnId: request.turnId === undefined ? undefined : String(request.turnId),
      renderMode: 'notice',
      content: parts.join(''),
    });
  }

  private renderWelcome(): void {
    if (
      this.state.transcriptContainer.children.some((child) => child instanceof WelcomeComponent)
    ) {
      return;
    }
    const welcome = new WelcomeComponent(this.state.appState);
    this.state.transcriptContainer.addChild(welcome);
  }

  private clearTerminalInlineImages(): void {
    if (getCapabilities().images !== 'kitty') return;
    this.state.terminal.write(deleteAllKittyImages());
  }

  private disposeTranscriptChildren(): void {
    // Dispose disposable children (e.g. ShellRunComponent's 1s timer,
    // ThinkingComponent's spinner) before dropping them, so a /clear, session
    // switch, or shutdown can't leak intervals that keep firing requestRender
    // on a removed component.
    for (const child of this.state.transcriptContainer.children) {
      if (hasDispose(child)) child.dispose();
    }
  }

  private clearTranscriptAndRedraw(): void {
    this.staging.deleteStaged(this.imageStore.clear());
    this.clearTranscriptView();
  }

  private clearTranscriptView(): void {
    this.streamingUI.discardPending();
    this.state.transcriptEntries = [];
    this.streamingUI.disposeActiveCompactionBlock();
    this.streamingUI.resetLiveText();
    this.streamingUI.resetToolUi();
    this.sessionEventHandler.stopAllMcpServerStatusSpinners();
    this.disposeTranscriptChildren();
    this.state.transcriptContainer.dispose();
    this.state.transcriptContainer.clear();
    this.streamingUI.timeline.reset();
    this.streamingUI.backgroundNotificationTurnIds.clear();
    this.btwPanelController.clear();
    this.clearTerminalInlineImages();
    this.sessionEventHandler.notifications.clear();
    this.renderWelcome();
    // No forced full render on session reset: let the differential renderer
    // converge on its own (a mass change above the viewport still makes the
    // engine repaint everything, but nothing is forced destructively here).
    this.state.ui.requestRender();
    this.programResume.refresh();
  }

  private isTurnBoundaryComponent(child: Component): boolean {
    if (
      !(child instanceof UserMessageComponent) &&
      !(child instanceof SkillActivationComponent) &&
      !(child instanceof PluginCommandComponent) &&
      !(child instanceof ReplayTurnBoundaryComponent)
    ) {
      return false;
    }
    const entry = getTranscriptComponentEntry(child);
    if (entry === undefined) return false;
    // Live user messages / slash activations have an undefined turnId; replayed
    // ones get a `replay:N` turnId. Both start a new turn. Steer messages carry
    // a defined non-replay turnId and are not boundaries.
    return entry.turnId === undefined || entry.turnId.startsWith('replay:');
  }

  /**
   * Fold-segment boundary: everything {@link isTurnBoundaryComponent} counts,
   * plus the cron card and terminal background-task cards. Cron-fired and
   * task-notification turns mount no user message, so without one of these
   * cards as a boundary their output would share the previous user turn's
   * fold segment — and the completed-turn assistant cap would fold that turn's
   * final answer into the step summary. A task-notification turn re-anchors
   * its terminal card to the turn's start (see SessionEventHandler), because
   * the card's asynchronous mount point may sit inside an unrelated turn;
   * cards that never get a notification turn (resumed sessions, missed
   * drains) still bound whatever segment they landed in.
   */
  private isFoldSegmentBoundaryComponent(child: Component): boolean {
    return (
      this.isTurnBoundaryComponent(child) ||
      child instanceof CronMessageComponent ||
      (child instanceof BackgroundAgentStatusComponent && child.phase !== 'started')
    );
  }

  private trimTranscriptWindow(): boolean {
    if (!TRANSCRIPT_WINDOW_ENABLED || TRANSCRIPT_MAX_TURNS <= 0) return false;
    // Session replay already caps history to its own turn limit; trimming during
    // replay would shrink it further and fight that limit.
    if (this.state.appState.isReplaying) return false;

    const children = this.state.transcriptContainer.children;

    const backgroundTurnIds = this.streamingUI.backgroundNotificationTurnIds;
    const turns = groupTurns(this.state.transcriptEntries, backgroundTurnIds);

    const toRemove = turnsToTrim(turns, TRANSCRIPT_MAX_TURNS, TRANSCRIPT_HYSTERESIS);
    if (toRemove.size === 0) return false;

    // Reclaim image bytes referenced by trimmed user messages. The transcript
    // renders historical thumbnails via imageStore.get(id), so an attachment can
    // only be dropped once its owning user message leaves the transcript.
    for (const entry of toRemove) {
      if (entry.kind === 'user' && entry.imageAttachmentIds !== undefined) {
        const stagingFileIds = this.imageStore.removeMany(entry.imageAttachmentIds);
        this.staging.deleteStaged(stagingFileIds);
      }
    }

    const retainedTurnIds = new Set<string>();
    const trimmedTurnIds = new Set<string>();
    for (const turn of turns) {
      const target = turn.entries.some((entry) => toRemove.has(entry))
        ? trimmedTurnIds
        : retainedTurnIds;
      for (const entry of turn.entries) {
        if (entry.turnId !== undefined) target.add(entry.turnId);
      }
    }
    for (const turnId of retainedTurnIds) trimmedTurnIds.delete(turnId);
    for (const turnId of trimmedTurnIds) backgroundTurnIds.delete(turnId);

    const firstRetainedIndex = children.findIndex((child) => {
      const entry = getTranscriptComponentEntry(child);
      if (entry !== undefined) return !toRemove.has(entry);
      const turnId = getTranscriptComponentTurnId(child);
      return turnId !== undefined && retainedTurnIds.has(turnId);
    });
    const unmarkedCutoff = firstRetainedIndex < 0 ? children.length : firstRetainedIndex;
    const componentsToRemove = children.filter((child, index) => {
      if (child instanceof WelcomeComponent) return false;
      const entry = getTranscriptComponentEntry(child);
      if (entry !== undefined) return toRemove.has(entry);
      const turnId = getTranscriptComponentTurnId(child);
      if (turnId !== undefined) {
        if (retainedTurnIds.has(turnId)) return false;
        if (trimmedTurnIds.has(turnId)) return true;
      }
      return index < unmarkedCutoff;
    });
    for (const child of componentsToRemove) {
      // pi-tui Container.removeChild (not a DOM node); `child.remove()` does not exist.
      // oxlint-disable-next-line unicorn/prefer-dom-node-remove
      this.state.transcriptContainer.removeChild(child);
      if (hasDispose(child)) child.dispose();
    }

    this.state.transcriptEntries = this.state.transcriptEntries.filter((e) => !toRemove.has(e));
    return true;
  }

  mergeCurrentTurnSteps(): boolean {
    return this.foldCurrentTurnContent(
      TRANSCRIPT_KEEP_RECENT_STEPS,
      TRANSCRIPT_KEEP_RECENT_ASSISTANT,
    );
  }

  /**
   * Fold the just-finished turn's assistant messages down to the completed-turn
   * cap: while a turn is live it may keep TRANSCRIPT_KEEP_RECENT_ASSISTANT
   * messages mounted, but once it ends only the conclusion-bearing tail stays.
   * Called when a turn finishes; the finished turn is still the current one at
   * that point (no newer boundary exists yet).
   */
  mergeCompletedTurnAssistants(): boolean {
    return this.foldCurrentTurnContent(
      TRANSCRIPT_KEEP_RECENT_STEPS,
      TRANSCRIPT_KEEP_RECENT_ASSISTANT_COMPLETED,
    );
  }

  private foldCurrentTurnContent(keepSteps: number, keepAssistants: number): boolean {
    if (transcriptGroupingActiveIn(this.state)) return false;
    if (keepSteps <= 0 && keepAssistants <= 0) return false;
    const children = this.state.transcriptContainer.children;

    // Find the start of the current fold segment.
    let turnStart = -1;
    for (let i = children.length - 1; i >= 0; i--) {
      if (this.isFoldSegmentBoundaryComponent(children[i]!)) {
        turnStart = i;
        break;
      }
    }
    if (turnStart < 0) return false;

    // Locate an existing summary, the assistant messages, and the mergeable steps.
    let summaryIndex = -1;
    const stepIndices: number[] = [];
    const assistantIndices: number[] = [];
    for (let i = turnStart + 1; i < children.length; i++) {
      const child = children[i]!;
      if (child instanceof StepSummaryComponent) {
        summaryIndex = i;
        continue;
      }
      if (child instanceof AssistantMessageComponent) {
        assistantIndices.push(i);
        continue;
      }
      if (!isPinnedToolCallComponent(child)) stepIndices.push(i);
    }

    // Fold the oldest steps / assistant messages beyond their respective caps;
    // the most recent ones stay mounted. Children are chronological, so the
    // oldest of each kind sit at the front of their index lists.
    const stepMergeCount = keepSteps > 0 ? Math.max(0, stepIndices.length - keepSteps) : 0;
    const assistantMergeCount =
      keepAssistants > 0 ? Math.max(0, assistantIndices.length - keepAssistants) : 0;
    if (stepMergeCount === 0 && assistantMergeCount === 0) return false;
    const toMergeIndices = [
      ...stepIndices.slice(0, stepMergeCount),
      ...assistantIndices.slice(0, assistantMergeCount),
    ];

    let thinkingCount = 0;
    let toolCount = 0;
    for (const idx of toMergeIndices) {
      const child = children[idx]!;
      if (child instanceof ThinkingComponent) thinkingCount++;
      else if (child instanceof ToolCallComponent) toolCount++;
    }
    if (thinkingCount === 0 && toolCount === 0 && assistantMergeCount === 0) return false;

    let summary: StepSummaryComponent;
    if (summaryIndex >= 0) {
      summary = children[summaryIndex] as StepSummaryComponent;
      summary.addCounts(thinkingCount, toolCount, assistantMergeCount);
    } else {
      summary = new StepSummaryComponent();
      summary.addCounts(thinkingCount, toolCount, assistantMergeCount);
    }
    markTranscriptComponentTurnId(
      summary,
      this.streamingUI.getTurnContext().turnId ??
        getTranscriptComponentTurnId(children[turnStart]!),
    );

    // Rebuild children: keep everything except the merged steps, with the summary
    // sitting right after the user message.
    const toMergeSet = new Set(toMergeIndices);
    const newChildren: Component[] = [];
    for (let i = 0; i <= turnStart; i++) newChildren.push(children[i]!);
    newChildren.push(summary);
    for (let i = turnStart + 1; i < children.length; i++) {
      if (i === summaryIndex) continue;
      if (toMergeSet.has(i)) continue;
      newChildren.push(children[i]!);
    }

    for (const idx of toMergeIndices) {
      const child = children[idx]!;
      if (hasDispose(child)) child.dispose();
    }

    this.state.transcriptContainer.replaceChildren(newChildren);
    return true;
  }

  mergeAllTurnSteps(): void {
    if (transcriptGroupingActiveIn(this.state)) return;
    if (TRANSCRIPT_KEEP_RECENT_STEPS <= 0 && TRANSCRIPT_KEEP_RECENT_ASSISTANT_COMPLETED <= 0)
      return;
    const children = this.state.transcriptContainer.children;

    const boundaries: number[] = [];
    for (let i = 0; i < children.length; i++) {
      if (this.isFoldSegmentBoundaryComponent(children[i]!)) boundaries.push(i);
    }
    if (boundaries.length === 0) return;

    const newChildren: Component[] = [];
    const toDispose: Component[] = [];
    for (let i = 0; i < boundaries[0]!; i++) newChildren.push(children[i]!);

    for (let t = 0; t < boundaries.length; t++) {
      const turnStart = boundaries[t]!;
      const turnEnd = t + 1 < boundaries.length ? boundaries[t + 1]! : children.length;
      newChildren.push(children[turnStart]!);

      let summaryIndex = -1;
      const stepIndices: number[] = [];
      const assistantIndices: number[] = [];
      for (let i = turnStart + 1; i < turnEnd; i++) {
        const child = children[i]!;
        if (child instanceof StepSummaryComponent) summaryIndex = i;
        else if (child instanceof AssistantMessageComponent) assistantIndices.push(i);
        else if (!isPinnedToolCallComponent(child)) stepIndices.push(i);
      }

      const stepMergeCount =
        TRANSCRIPT_KEEP_RECENT_STEPS > 0
          ? Math.max(0, stepIndices.length - TRANSCRIPT_KEEP_RECENT_STEPS)
          : 0;
      // Replayed turns are all completed turns, so the stricter completed-turn
      // assistant cap applies (matching what live turns fold to on turn end).
      const assistantMergeCount =
        TRANSCRIPT_KEEP_RECENT_ASSISTANT_COMPLETED > 0
          ? Math.max(0, assistantIndices.length - TRANSCRIPT_KEEP_RECENT_ASSISTANT_COMPLETED)
          : 0;
      if (stepMergeCount > 0 || assistantMergeCount > 0) {
        const toMergeIndices = [
          ...stepIndices.slice(0, stepMergeCount),
          ...assistantIndices.slice(0, assistantMergeCount),
        ];
        let thinkingCount = 0;
        let toolCount = 0;
        for (const idx of toMergeIndices) {
          const child = children[idx]!;
          if (child instanceof ThinkingComponent) thinkingCount++;
          else if (child instanceof ToolCallComponent) toolCount++;
        }
        let summary: StepSummaryComponent;
        if (summaryIndex >= 0) {
          summary = children[summaryIndex] as StepSummaryComponent;
          summary.addCounts(thinkingCount, toolCount, assistantMergeCount);
        } else {
          summary = new StepSummaryComponent();
          summary.addCounts(thinkingCount, toolCount, assistantMergeCount);
        }
        markTranscriptComponentTurnId(summary, getTranscriptComponentTurnId(children[turnStart]!));
        newChildren.push(summary);
        for (const idx of toMergeIndices) toDispose.push(children[idx]!);
        const toMergeSet = new Set(toMergeIndices);
        for (let i = turnStart + 1; i < turnEnd; i++) {
          if (i === summaryIndex) continue;
          if (toMergeSet.has(i)) continue;
          newChildren.push(children[i]!);
        }
      } else {
        for (let i = turnStart + 1; i < turnEnd; i++) newChildren.push(children[i]!);
      }
    }

    for (const child of toDispose) {
      if (hasDispose(child)) child.dispose();
    }
    this.state.transcriptContainer.replaceChildren(newChildren);
  }

  exitWithError(message: string): void {
    this.exitError = message;
    void this.stop(1);
  }

  showStatus(message: string, color?: ColorToken): void {
    this.state.transcriptContainer.addChild(new StatusMessageComponent(message, color));
    this.state.ui.requestRender();
  }

  showNotice(title: string, detail?: string): void {
    this.state.transcriptContainer.addChild(new NoticeMessageComponent(title, detail));
    this.state.ui.requestRender();
  }

  showError(message: string): void {
    this.showStatus(`Error: ${message}`, 'error');
  }

  showInfo(message: string): void {
    this.showStatus(message);
  }

  mediaPlaceholderIds(): ReadonlySet<number> {
    return this.imageStore.ids();
  }

  promptOptimizerEnabled(): boolean {
    return isExperimentalFlagEnabled('prompt_optimizer');
  }

  showLoginProgressSpinner(label: string): LoginProgressSpinnerHandle {
    return this.showProgressSpinner(label);
  }

  showProgressSpinner(label: string): LoginProgressSpinnerHandle {
    const tint = (s: string): string => currentTheme.fg('primary', s);
    const spinner = new MoonLoader(this.state.ui, 'braille', tint, label);
    this.state.transcriptContainer.addChild(new Spacer(1));
    this.state.transcriptContainer.addChild(spinner);
    this.state.ui.requestRender();
    return {
      stop: ({ ok, label: finalLabel }) => {
        spinner.stop();
        const tone = ok ? 'success' : 'error';
        const symbol = ok ? '✓' : '✗';
        spinner.setText(currentTheme.fg(tone, `${symbol} ${finalLabel}`));
        this.state.ui.requestRender();
      },
      setLabel: (nextLabel) => {
        spinner.setLabel(nextLabel);
      },
    };
  }

  showLoginAuthorizationPrompt(auth: DeviceAuthorization): LoginProgressSpinnerHandle {
    openUrl(auth.verificationUriComplete);
    this.state.transcriptContainer.addChild(
      new DeviceCodeBoxComponent({
        title: t('tui.chrome.deviceCodeBox.title'),
        url: auth.verificationUriComplete,
        code: auth.userCode,
        hint: t('tui.chrome.deviceCodeBox.hint'),
      }),
    );
    this.state.ui.requestRender();
    return this.showLoginProgressSpinner(t('tui.statusMessages.waitingForAuthorization'));
  }

  // =========================================================================
  // Panes / Presentation State
  // =========================================================================

  updateActivityPane(): void {
    this.activityPaneController.updateActivityPane();
  }

  updateActivityPaneForTranscriptGrouping(): void {
    if (transcriptGroupingActiveIn(this.state)) this.updateActivityPane();
  }

  private resolveActivityPaneMode(): EffectiveActivityPaneMode {
    if (this.state.activeDialog === 'session-picker') return 'hidden';
    if (this.state.livePane.pendingApproval !== null) return 'hidden';
    if (this.state.appState.isCompacting) return 'hidden';
    if (this.state.livePane.pendingQuestion !== null) return 'hidden';

    const streamingPhase = this.state.appState.streamingPhase;

    // A running `!` shell command shows the moon spinner (same as `waiting`)
    // until it finishes, signalling that input is busy / queued.
    if (streamingPhase === 'shell') return 'waiting';

    if (this.state.livePane.mode === 'idle') {
      if (streamingPhase === 'thinking' || streamingPhase === 'composing') {
        return streamingPhase;
      }
    }

    return this.state.livePane.mode;
  }

  updateQueueDisplay(): void {
    this.state.queueContainer.clear();
    const queued = this.state.queuedMessages;
    if (queued.length === 0) return;

    this.state.queueContainer.addChild(
      new QueuePaneComponent({
        messages: queued,
        isCompacting: this.state.appState.isCompacting,
        isStreaming: this.state.appState.streamingPhase !== 'idle',
        canSteerImmediately: !this.deferUserMessages && !this.isSteeringQueuedMessages(),
        availableModels: this.state.appState.availableModels,
      }),
    );
  }

  /**
   * What the footer's ctrl+o hint should offer: `expand` while a card in the
   * expandable window keeps content out of its collapsed form, `collapse`
   * once the toggle shows it, `null` when ctrl+o would change nothing.
   */
  private toolOutputExpandHint(): 'expand' | 'collapse' | null {
    if (transcriptGroupingActiveIn(this.state)) return null;
    return this.state.transcriptContainer.toolOutputExpandHint();
  }

  toggleTranscriptFold(component: Component): boolean {
    return this.state.transcriptContainer.toggleSourceComponent(component);
  }

  toggleToolOutputExpansion(): void {
    // While a helper run is active its own row is the thing the user is
    // watching, so Ctrl+O unfolds that instead of reaching past it to the
    // transcript. The draft review outlives the optimizer, so it goes first.
    if (this.draftReviewActivity.toggleExpanded()) {
      this.track('shortcut_expand_draft_review');
      return;
    }
    if (this.promptOptimizerActivity.toggleExpanded()) {
      this.track('shortcut_expand_prompt_optimizer');
      return;
    }
    this.state.transcriptContainer.toggleToolOutputExpansion();
  }

  toggleStatusSurfaceFold(): boolean {
    if (!this.state.statusSurface.handleKey('toggle')) return false;
    this.state.ui.requestRender();
    return true;
  }

  toggleNotifyPanelFocus(): boolean {
    return this.sessionEventHandler.notifications.toggleFocus();
  }

  handleNotifyPanelKey(key: 'left' | 'right' | 'up' | 'down' | 'escape'): boolean {
    return this.sessionEventHandler.notifications.handlePanelKey(key);
  }

  private async detachRunningShellCommand(): Promise<void> {
    // Only one `!` command runs at a time (input is queued while busy).
    const next = this.shellOutputStreams.entries().next();
    if (next.done) {
      this.showDetachHint(t('tui.statusMessages.noShellCommandRunning'));
      return;
    }
    const [commandId, stream] = next.value;
    if (stream.taskId === undefined) {
      this.showDetachHint(t('tui.statusMessages.commandStillStarting'));
      return;
    }
    const session = this.session;
    if (session === undefined) return;
    try {
      const info = await session.detachBackgroundTask(stream.taskId);
      if (info === undefined) {
        this.showDetachHint(t('tui.statusMessages.commandAlreadyFinished'));
        return;
      }
    } catch (error) {
      this.showError(
        t('tui.statusMessages.failedToMoveToBackground', { error: formatErrorMessage(error) }),
      );
      return;
    }
    // Finalize the card as backgrounded and drop the stream so the eventual
    // runShellCommand resolution (which carries background metadata) is a no-op
    // instead of overwriting this view.
    stream.component.finishBackgrounded();
    stream.entry.content = t('tui.statusMessages.movedToBackground');
    this.shellOutputStreams.delete(commandId);
    // The backgrounded command's notification turn (started by the engine via
    // appendSystemReminderAndNotify) owns the streaming phase and drains the
    // queue when it completes, so we intentionally leave both untouched here.
    this.showDetachHint(t('tui.statusMessages.movedToBackgroundTasksHint'));
  }

  async detachCurrentForegroundTask(): Promise<void> {
    // A running `!` shell command takes priority over agent foreground tasks.
    if (this.shellOutputStreams.size > 0) {
      await this.detachRunningShellCommand();
      return;
    }

    const session = this.session;
    if (session === undefined) {
      this.showError(getNoActiveSessionMessage());
      return;
    }

    let tasks: readonly BackgroundTaskInfo[];
    try {
      // activeOnly defaults to true; foreground running tasks are non-terminal
      // and therefore included. We filter to `detached === false` ourselves.
      tasks = await session.listBackgroundTasks();
    } catch (error) {
      this.showError(
        t('tui.statusMessages.failedToListTasks', { error: formatErrorMessage(error) }),
      );
      return;
    }

    const targets = pickForegroundTasks(tasks);
    if (targets.length === 0) {
      this.showDetachHint(t('tui.statusMessages.noForegroundTaskRunning'));
      return;
    }

    let detached = 0;
    let alreadyFinished = 0;
    for (const target of targets) {
      try {
        const info = await session.detachBackgroundTask(target.taskId);
        if (info === undefined) alreadyFinished++;
        else detached++;
      } catch (error) {
        this.showError(
          t('tui.statusMessages.failedToDetachTask', {
            taskId: target.taskId,
            error: formatErrorMessage(error),
          }),
        );
      }
    }

    let hint: string;
    if (detached === 0 && alreadyFinished > 0) {
      hint =
        alreadyFinished === 1
          ? t('tui.statusMessages.taskAlreadyFinished_one')
          : t('tui.statusMessages.taskAlreadyFinished_other');
    } else if (detached === targets.length) {
      hint =
        detached === 1
          ? t('tui.statusMessages.movedOneTaskToBackground')
          : t('tui.statusMessages.movedTasksToBackground_other', { count: detached });
    } else {
      hint = t('tui.statusMessages.movedTasksToBackgroundPartial_other', {
        detached,
        count: targets.length,
      });
    }
    if (detached > 0) {
      hint = `${hint} ${t('tui.statusMessages.tasksToViewHint')}`;
    }
    this.showDetachHint(hint);
  }

  /** Show a one-shot footer hint that auto-clears after DETACH_HINT_DISPLAY_MS. */
  private showDetachHint(hint: string): void {
    if (this.detachHintClearTimer !== undefined) {
      clearTimeout(this.detachHintClearTimer);
      this.detachHintClearTimer = undefined;
    }
    this.state.footer.setTransientHint(hint);
    this.detachHintClearTimer = setTimeout(() => {
      this.detachHintClearTimer = undefined;
      // Don't clobber a newer transient hint (e.g. the exit-confirmation
      // prompt) that took over while this timer was pending.
      if (this.state.footer.getTransientHint() !== hint) return;
      this.state.footer.setTransientHint(null);
      this.state.ui.requestRender();
    }, DETACH_HINT_DISPLAY_MS);
    this.state.ui.requestRender();
  }

  updateEditorBorderHighlight(text?: string): void {
    const trimmed = (text ?? this.state.editor.getText()).trimStart();
    const isBash = this.state.appState.inputMode === 'bash';
    const highlighted = this.state.appState.planMode || isBash || trimmed.startsWith('/');
    this.state.editor.borderHighlighted = highlighted;
    // Shell mode gets its own hue; plan-mode and slash context stay primary.
    const borderToken = isBash ? 'shellMode' : highlighted ? 'primary' : 'border';
    this.state.editor.borderColor = (s: string) => currentTheme.fg(borderToken, s);
    this.state.ui.requestRender();
  }

  /**
   * Live pre-send warning in the footer while the typed `/goal` objective
   * exceeds the length limit, so the user can trim it (or move it into a
   * file) before submitting instead of losing the input to a rejection.
   * `undefined` input means the text cannot be a `/goal` command and is not
   * measured at all. The footer keeps this warning in its own slot, so
   * transient hints (exit confirm, detach, image paste) only displace it
   * temporarily.
   */
  updateGoalLengthWarning(text: string | undefined): void {
    const warning = text === undefined ? undefined : goalObjectiveLengthWarning(text);
    this.state.footer.setWarningHint(warning ?? null);
    this.state.ui.requestRender();
  }

  async applyTheme(themeName: ThemeName, resolved?: ResolvedTheme): Promise<void> {
    const { palette, resolved: applied } = await getColorPalette(
      themeName === 'auto' ? (resolved ?? 'dark') : themeName,
    );
    currentTheme.setPalette(palette, applied);
    this.setAppState({ theme: themeName });
    this.updateEditorBorderHighlight();
    // Force every historical message to re-render so Markdown/Text caches
    // (which hold old ANSI colour codes) are cleared.
    this.state.transcriptContainer.invalidate();
    this.state.ui.requestRender(true);
  }

  refreshTerminalThemeTracking(): void {
    this.stopTerminalThemeTracking();
    if (!isBuiltInTheme(this.state.appState.theme) || this.state.appState.theme !== 'auto') return;

    this.terminalThemeTrackingDispose = installTerminalThemeTracking(
      this.state,
      (resolved) => {
        void this.applyResolvedAutoTheme(resolved);
      },
      (background) => {
        currentTheme.setTerminalBackground(background);
      },
    );
  }

  private stopTerminalThemeTracking(): void {
    this.terminalThemeTrackingDispose?.();
    this.terminalThemeTrackingDispose = undefined;
  }

  private async applyResolvedAutoTheme(resolved: ResolvedTheme): Promise<void> {
    if (this.state.appState.theme !== 'auto') return;
    const palette = getBuiltInPalette(resolved);
    if (currentTheme.palette === palette) return;
    currentTheme.setPalette(palette, resolved);
    this.updateEditorBorderHighlight();
    // Repaint already-rendered transcript entries (status/markdown caches hold
    // old ANSI codes), matching applyTheme()'s behaviour.
    this.state.transcriptContainer.invalidate();
    this.state.ui.requestRender(true);
  }

  private shouldShowTerminalProgress(effectiveMode: EffectiveActivityPaneMode): boolean {
    if (this.state.appState.isCompacting) return true;
    return (
      effectiveMode === 'waiting' ||
      effectiveMode === 'thinking' ||
      effectiveMode === 'composing' ||
      effectiveMode === 'tool'
    );
  }

  private shouldPlaceActivitySpinnerInAgentSwarm(
    effectiveMode: EffectiveActivityPaneMode,
  ): boolean {
    return (
      this.sessionEventHandler.hasActiveAgentSwarmToolCall() &&
      (effectiveMode === 'waiting' || effectiveMode === 'tool')
    );
  }

  private syncAgentSwarmActivitySpinner(spinner: MoonLoader | undefined): void {
    this.sessionEventHandler.syncAgentSwarmActivitySpinner(spinner);
  }

  private syncTerminalProgress(active: boolean): void {
    if (!this.state.terminalState.supportsProgress) return;
    if (this.state.terminalState.progressActive === active) return;
    this.state.terminal.setProgress(active);
    this.state.terminalState.progressActive = active;
  }

  private ensureActivitySpinner(
    style: SpinnerStyle,
    label = '',
    colorFn?: (s: string) => string,
  ): MoonLoader {
    if (this.state.activitySpinner?.style !== style) {
      this.stopActivitySpinner();
    }

    if (this.state.activitySpinner === null) {
      const instance = new MoonLoader(this.state.ui, style, colorFn, label);
      this.state.activitySpinner = { instance, style };
      return instance;
    }

    this.state.activitySpinner.instance.setLabel(label);
    if (colorFn !== undefined) {
      this.state.activitySpinner.instance.setColorFn(colorFn);
    }
    return this.state.activitySpinner.instance;
  }

  private stopActivitySpinner(): void {
    if (this.state.activitySpinner !== null) {
      this.state.activitySpinner.instance.stop();
      this.state.activitySpinner = null;
    }
  }

  // =========================================================================
  // Dialogs / Selectors
  // =========================================================================

  mountEditorReplacement(panel: Component & Focusable, onDisplaced?: () => void): void {
    this.surveyController.notifyDisplaced();
    this.dialogController.mountEditorReplacement(panel, onDisplaced);
  }

  beginAuthBlock(): () => void {
    return this.programStatus.beginAuthBlock();
  }

  promptSshPassword(environmentId: string): Promise<string | undefined> {
    return promptSshPassword(this, environmentId);
  }

  restoreEditor(): void {
    this.dialogController.restoreEditor();
    this.modelMigration.retry();
    this.tuiModePrompt.retry();
  }

  restoreInputText(text: string, inlineSkillActivations?: readonly InlineSkillActivation[]): void {
    this.skillVariantPaths.clear();
    this.dialogController.restoreInputText(text);
    for (const { commandName, path, start } of skillVariantPathsForInput(
      text,
      inlineSkillActivations ?? [],
      this.skillCommandMap,
    )) {
      this.skillVariantPaths.set(start, { commandName, path });
    }
  }

  /** Latest in-process LLM round-trip; feeds the idle cache-hint scenario. */
  recordSessionActivity(): void {
    this.cacheHint.recordActivity();
  }

  /** Per-step usage plus the engine's cache observation for the detector. */
  noteStepUsage(usage: TokenUsage | undefined, cacheBreak?: StepCacheBreak): void {
    this.cacheHint.noteStepUsage(usage, cacheBreak);
  }

  /** Compaction shrinks the cached prefix — reset the switch-loss estimate. */
  noteCompactionFinished(): void {
    this.cacheHint.resetSwitchLossBaseline();
  }

  /** /undo cut the context — the next step's cache drop is expected, and the
   *  speed readout restarts rather than blending the pre-undo rate in. */
  noteContextCut(): void {
    this.cacheHint.resetSwitchLossBaseline();
    this.resetTokenSpeed();
  }

  private async runMigrationScreen(plan: MigrationPlan): Promise<MigrationScreenResult> {
    const result = await new Promise<MigrationScreenResult>((resolve) => {
      const screen = new MigrationScreenComponent({
        plan,
        sourceHome: plan.sourceHome,
        targetHome: this.harness.homeDir,
        skipDecisionStep: this.migrateOnly,
        requestRender: () => {
          this.state.ui.requestRender();
        },
        onComplete: (r) => {
          resolve(r);
        },
      });
      this.mountEditorReplacement(screen);
    });
    this.restoreEditor();
    if (result.decision === 'never') {
      // Persist the skip marker `detectPendingMigration` checks, so "Never ask
      // again" actually stops the prompt from reappearing every launch.
      try {
        writeFileSync(join(this.harness.homeDir, '.skip-migration-from-kimi-cli'), '', 'utf-8');
      } catch {
        // Non-blocking: a failed marker write must never crash startup.
      }
    }
    return result;
  }

  /**
   * agent-core-v2 startup gate: before any session is created, ask whether to
   * trust this folder when the workspace is not trusted yet (project-level MCP
   * servers stay disabled while untrusted). A failed trust-info read is treated
   * as untrusted and still prompts. Choosing "don't trust" (or Esc) exits the
   * program before any session is created. A failed trust write still enters
   * the TUI for this process and re-asks on the next launch. Returns true when
   * the prompt started the event loop (the caller must not start it again).
   */
  private async maybeRunWorkspaceTrustPrompt(): Promise<boolean> {
    const workDir = this.state.appState.workDir;
    let info: WorkspaceTrustInfo;
    try {
      info = await this.harness.getWorkspaceTrustInfo(workDir, {
        additionalDirs: this.state.appState.additionalDirs,
      });
    } catch {
      info = {
        trusted: false,
        gatedMcpServers: [],
        gatedAdditionalDirs: [],
        additionalDirSources: [],
        warnings: [t('tui.statusMessages.couldNotInspectProjectSettings')],
        instructionSources: { agentsMdPaths: [], skills: [], agentProfiles: [], paths: [] },
      };
    }
    if (info.trusted) {
      return false;
    }
    this.startEventLoop();
    const choice = await new Promise<TrustPromptChoice>((resolve) => {
      this.state.activeDialog = 'trust-prompt';
      this.mountEditorReplacement(
        new TrustPromptComponent({
          workDir,
          info,
          getAvailableRows: () =>
            this.state.terminal.rows - (this.state.ui instanceof TuiAltScreen ? 1 : 0),
          onSelect: (c) => {
            resolve(c);
          },
        }),
      );
    });
    this.state.activeDialog = null;
    if (choice !== 'trust') {
      // Declining trust exits the program (Claude Code's "No, exit" semantics):
      // stop() runs the standard shutdown path and ends in process.exit. The
      // editor is NOT restored first — its frame would linger as an orphaned
      // input box above the exit message; the prompt stays as the last frame.
      await this.stop();
      return true;
    }
    this.restoreEditor();
    try {
      await this.harness.trustWorkspace(workDir);
    } catch {}
    return true;
  }

  showHelpPanel(): void {
    this.dialogController.showHelpPanel();
  }

  private sessionsPageFetchInFlight: Promise<boolean> | undefined;

  async showWorktreePanel(): Promise<void> {
    if (this.environmentIdOf(this.state.appState.environment) !== 'local') {
      this.showStatus(t('tui.worktree.status.notAvailableRemote'), 'warning');
      return;
    }
    await this.worktreePanel.open();
  }

  showSessionPicker(): Promise<void> {
    return this.dialogController.showSessionPicker();
  }

  private bootstrapFromPicker(): Promise<void> {
    return this.dialogController.bootstrapFromPicker();
  }

  hideSessionPicker(): void {
    this.dialogController.hideSessionPicker();
  }

  async deleteSessionFromPicker(session: SessionRow): Promise<void> {
    // Invalidate any pending scope-toggle remount: it would replace the picker
    // that is about to lock itself for the delete.
    this.dialogController.invalidateSessionPickerRequests();
    try {
      await this.waitForSessionAssembly();
      if (session.id === this.state.appState.sessionId && this.session !== undefined) {
        await this.deleteCurrentSessionFromPicker(session);
        return;
      }
      await this.harness.deleteSession(session.id);
      // fetchSessions swallows refetch errors, so drop the row locally first —
      // a failed refetch must not resurrect it in the remounted list.
      this.state.sessions = this.state.sessions.filter((row) => row.id !== session.id);
      const requestToken = this.dialogController.sessionPickerRequestToken;
      await this.fetchSessions(this.state.sessionsScope);
      if (requestToken !== this.dialogController.sessionPickerRequestToken) return;
      if (this.state.activeDialog !== 'session-picker') return;
      this.dialogController.remountSessionPicker();
      this.showStatus(t('tui.statusMessages.sessionDeleted'));
    } catch (error) {
      this.showError(
        t('tui.statusMessages.failedToDeleteSession', {
          sessionId: session.id,
          error: formatErrorMessage(error),
        }),
      );
    }
  }

  async archiveSessionFromPicker(session: SessionRow, archived: boolean): Promise<void> {
    if (archived && session.id === this.state.appState.sessionId) {
      this.showError(t('tui.dialogs.sessionPicker.archiveCurrent'));
      return;
    }
    this.dialogController.invalidateSessionPickerRequests();
    try {
      await this.harness.setSessionArchived(session.id, archived);
      this.state.sessions = this.state.sessions.filter((row) => row.id !== session.id);
      const requestToken = this.dialogController.sessionPickerRequestToken;
      await this.fetchSessions(this.state.sessionsScope);
      if (requestToken !== this.dialogController.sessionPickerRequestToken) return;
      if (this.state.activeDialog !== 'session-picker') return;
      this.dialogController.remountSessionPicker();
      this.showStatus(
        t(
          archived
            ? 'tui.dialogs.sessionPicker.archiveDone'
            : 'tui.dialogs.sessionPicker.restoreDone',
          { sessionId: session.id },
        ),
      );
    } catch (error) {
      this.showError(
        formatErrorMessage(error),
      );
    }
  }

  private deleteCurrentSessionFromPicker(session: SessionRow): Promise<void> {
    return this.programResume.runHeld(async () => {
      let inherited: { readonly environmentId: string; readonly environmentCwd?: string } | undefined;
      let inheritError: unknown;
      try {
        inherited = await this.environmentForNewSession();
      } catch (error) {
        inheritError = error;
      }
      const startReplacement = async (): Promise<void> => {
        this.setAppState({ sessionId: '' });
        this.clearTranscriptAndRedraw();
        if (inheritError !== undefined) {
          this.showError(
            t('tui.statusMessages.failedToStartNewSession', {
              message: formatErrorMessage(inheritError),
            }),
          );
          return;
        }
        await this.createNewSession(inherited);
      };
      // The picker stays mounted (locking input) until the replacement session
      // is ready — restoring the editor mid-flight would let a prompt race the swap.
      try {
        // Tear down before deleting so no events from the dying session reach the UI.
        await this.closeSession(t('tui.statusMessages.sessionChangeReasonDeleting'));
        await this.harness.deleteSession(session.id);
      } catch (error) {
        // The engine aborts a failed delete and keeps the session: reattach,
        // falling back to a fresh session if it is gone. showError runs after
        // the switch because switchToSession clears the transcript.
        const message = t('tui.statusMessages.failedToDeleteSession', {
          sessionId: session.id,
          error: formatErrorMessage(error),
        });
        try {
          const resumed = await this.harness.resumeSession({
            id: session.id,
            replayTurnLimit: REPLAY_TURN_LIMIT,
          });
          await this.switchToSession(
            resumed,
            t('tui.statusMessages.resumedSession', { sessionId: resumed.id }),
          );
        } catch {
          // Reattach failed and the session is already unloaded: detach before
          // the fallback create so a failed create leaves no ghost UI behind.
          await startReplacement();
        }
        this.showError(message);
        this.hideSessionPicker();
        return;
      }
      // The session is gone whether or not replacement creation succeeds: detach
      // first so a failed create leaves no ghost (stale id + transcript) behind.
      await startReplacement();
      this.hideSessionPicker();
    });
  }

  openUndoSelector(): void {
    void slashCommands.handleUndoCommand(this, '');
  }

  private showApprovalPanel(payload: ApprovalPanelData): void {
    this.dialogController.showApprovalPanel(payload);
  }

  private hideApprovalPanel(): void {
    this.dialogController.hideApprovalPanel();
  }

  private showQuestionDialog(payload: QuestionPanelData): void {
    this.dialogController.showQuestionDialog(payload);
  }

  private hideQuestionDialog(): void {
    this.dialogController.hideQuestionDialog();
  }

  noteStepCacheStats(
    usage: TokenUsage | undefined,
    window: { llmFirstTokenOffsetMs?: number; llmLastTokenOffsetMs?: number },
  ): void {
    const patch: Partial<AppState> = {};
    if (usage !== undefined) {
      const read = usage.inputCacheRead ?? 0;
      // Cache miss = tokens written into the cache (cache_creation). Plain
      // input (input_other) is not part of the cache system, so it must not
      // dilute the hit rate: read/(read+creation) is the exact hit rate.
      // OpenAI-compatible endpoints (Kimi/DeepSeek/OpenAI) report no cache
      // writes — their miss lands in input_other — so the gate also admits
      // plain input to keep the footer's fallback readout populated.
      const miss = usage.inputCacheCreation ?? 0;
      if (read > 0 || miss > 0 || (usage.inputOther ?? 0) > 0) {
        patch.cacheReadTokens = this.state.appState.cacheReadTokens + read;
        patch.cacheMissTokens = this.state.appState.cacheMissTokens + miss;
        // Keep plain input alongside so the footer can fall back to the
        // share of total input when the provider never reports cache writes
        // (otherwise read/(read+0) would always read 100%).
        patch.cacheOtherTokens = this.state.appState.cacheOtherTokens + (usage.inputOther ?? 0);
      }
    }
    const readout = this.tokenSpeed.addStep(
      window.llmFirstTokenOffsetMs,
      window.llmLastTokenOffsetMs,
      usage?.output ?? 0,
    );
    // Patched unconditionally so a step that could not be measured leaves both
    // figures where they were, rather than blanking one of them.
    patch.tokenSpeed = readout.step ?? 0;
    patch.tokenSpeedAverage = readout.average ?? 0;
    if (Object.keys(patch).length > 0) {
      this.setAppState(patch);
    }
  }

  noteSessionTurnStarted(): void {
    this.setAppState({
      sessionStats: bumpTurnCount(this.state.appState.sessionStats),
    });
  }

  noteSessionStepCompleted(
    usage: TokenUsage | undefined,
    llmStreamDurationMs: number | undefined,
    llmFirstTokenLatencyMs: number | undefined,
  ): void {
    this.setAppState({
      sessionStats: accumulateStepCompleted(
        this.state.appState.sessionStats,
        usage,
        llmStreamDurationMs,
        llmFirstTokenLatencyMs,
      ),
    });
  }

  noteSessionToolCompleted(deltaMs: number): void {
    this.setAppState({
      sessionStats: accumulateToolDuration(this.state.appState.sessionStats, deltaMs),
    });
  }

  resetTokenSpeed(): void {
    this.tokenSpeed.reset();
    this.setAppState({ tokenSpeed: 0, tokenSpeedAverage: 0 });
  }

  mountTranscriptComponent(entry: TranscriptEntry, component: Component): void {
    this.transcriptRenderer.mountTranscriptComponent(entry, component);
  }

  replaceTranscriptChild(previous: Component, next: Component, entry?: TranscriptEntry): boolean {
    return this.transcriptRenderer.replaceTranscriptChild(previous, next, entry);
  }

  setEditorOptimizing(optimizing: boolean): void {
    if (this.state.editor.optimizing === optimizing) return;
    this.state.editor.optimizing = optimizing;
    this.state.ui.requestRender();
  }

  toggleStatusSurfaceFocus(): boolean {
    return this.sessionEventHandler.notifications.toggleFocus();
  }

  isStatusSurfaceFocused(): boolean {
    return this.state.statusSurface.focusedRegion() !== null;
  }

  handleStatusSurfaceKey(key: StatusSurfaceKey): boolean {
    if (key === 'focus') return this.toggleStatusSurfaceFocus();
    return this.state.statusSurface.handleStatusSurfaceKey(key);
  }

  handleStatusSurfaceRawInput(data: string): boolean {
    return this.state.statusSurface.handleRawInput(data);
  }

  handleExclusiveModeLeave(mode: ActiveExclusiveMode): void {
    // Route through the same slash-command surface the mode was entered by, so
    // Shift-Tab and `/spec off` cannot drift apart. Swarm and tower are absent
    // by type: the cycle never leaves them, `/swarm off` and `/tower off` do.
    switch (mode) {
      case 'plan':
        void slashCommands.handlePlanCommand(this, 'off');
        return;
      case 'spec':
        void slashCommands.handleSpecCommand(this, 'off');
        return;
    }
  }

  handleExclusiveModeSwitch(mode: ReviewCycleMode): void {
    // Same routing rule as the leave path: the cycle reuses the slash-command
    // surface, so the engine keeps the final say on whether the mode is entered.
    switch (mode) {
      case 'plan':
        void slashCommands.handlePlanCommand(this, 'on');
        return;
      case 'spec':
        void slashCommands.handleSpecCommand(this, 'on');
        return;
    }
  }

  private async maybeRunMsys2Prompt(eventLoopStarted: boolean): Promise<boolean> {
    const deps = createMsys2PromptDeps();
    if (!(await shouldPromptMsys2(deps))) return false;
    if (!eventLoopStarted) this.startEventLoop();
    const choice = await new Promise<Msys2PromptChoice>((resolve) => {
      this.state.activeDialog = 'msys2-prompt';
      this.mountEditorReplacement(
        new Msys2PromptComponent({
          onSelect: (c) => {
            resolve(c);
          },
          onCancel: () => {
            resolve('skip');
          },
        }),
      );
    });
    this.state.activeDialog = null;
    if (choice === 'install') {
      const spinner = this.showProgressSpinner(t('tui.dialogs.msys2Prompt.installing'));
      const result = await installMsys2(deps);
      if (result.ok && result.bashPath !== undefined) {
        const switched = setUserShellPath(result.bashPath, deps);
        spinner.stop({ ok: true, label: t('tui.dialogs.msys2Prompt.installSuccess') });
        this.showStatus(
          switched
            ? t('tui.dialogs.msys2Prompt.restartHint')
            : t('tui.dialogs.msys2Prompt.installSuccessNoSwitch'),
        );
        await markPrompted(deps);
      } else {
        spinner.stop({ ok: false, label: t('tui.dialogs.msys2Prompt.installFailed') });
        this.showError(result.error ?? t('tui.dialogs.msys2Prompt.installFailed'));
        this.showStatus(t('tui.dialogs.msys2Prompt.manualInstallHint'));
      }
    } else {
      await markPrompted(deps);
    }
    this.restoreEditor();
    return true;
  }
}

type SteerableQueuedMessage = QueuedPromptMessage | QueuedSkillActivation;

function hasInlineSkillActivations(message: SteerableQueuedMessage): boolean {
  return isPromptQueuedMessage(message) && message.inlineSkillActivations !== undefined;
}

function isSteerableQueuedMessage(message: QueuedMessage): boolean {
  if (message.mode === 'bash' || message.mode === 'compact' || message.mode === 'model-switch') {
    return false;
  }
  const prompt = isPromptQueuedMessage(message) ? message : undefined;
  if (prompt === undefined) return true;
  return prompt.inlineSkillActivations === undefined && prompt.holdUntilTurnEnds !== true;
}

function toSteerInputItem(message: SteerableQueuedMessage): SteerInputItem {
  const prompt = isPromptQueuedMessage(message) ? message : undefined;
  return {
    text: message.text,
    parts: prompt?.parts,
    imageAttachmentIds: prompt?.imageAttachmentIds,
    videoAttachmentIds: prompt?.videoAttachmentIds,
    documentAttachmentIds: prompt?.documentAttachmentIds,
    mediaSnapshots: prompt?.mediaSnapshots,
    inlineSkillActivations: prompt?.inlineSkillActivations,
  };
}
