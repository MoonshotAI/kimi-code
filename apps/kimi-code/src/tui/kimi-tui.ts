import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import type { DeviceAuthorization } from '@moonshot-ai/kimi-code-account';
import {
  ErrorCodes,
  isKimiError,
  log,
  sameDir,
} from '@moonshot-ai/kimi-code-sdk/lite';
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
  PromptSubmissionResult,
  Session,
  SessionSummary,
  SkillSummary,
  ThinkingEffort,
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
  isKeyRelease,
  isKittyProtocolActive,
  isViewportTUI,
  Key,
  matchesKey,
  setKittyProtocolActive,
  Spacer,
} from '@moonshot-ai/pi-tui';

import { resolveAdditionalDirs } from '#/cli/launch-paths';
import type { CLIOptions } from '#/cli/options';
import { raceWithTimeout, signalExitCode } from '#/cli/run-prompt';
import { getEarlyInput } from '#/early-input/slot';
import { MigrationScreenComponent, type MigrationScreenResult } from '#/migration/index';
import { TuiModePromptController } from '#/tui/controllers/tui-mode-prompt';
import { DEFAULT_LOCALE, setLocale, t, type Locale, type LocalizedText } from '#/tui/i18n';
import { copyTextToClipboard } from '#/utils/clipboard/clipboard-text';
import { appendInputHistory, inputHistoryEntryEquals, loadInputHistory, type InputHistoryEntry } from '#/utils/history/input-history';
import { openUrl } from '#/utils/open-url';
import { getInputHistoryFile } from '#/utils/paths';
import { applyRecommendedEffort } from '#/utils/recommended-effort';
import { getRecommendedEffortConfig } from '#/utils/recommended-effort-config';
import {
  refreshClientConfigs,
  SWITCH_CONFIRM_CONFIG_NAMES,
} from '#/utils/switch-confirm-configs';
import { migrateLegacySurveySetting } from '#/utils/survey-setting';
import { detectFdPath, ensureFdPath } from '#/utils/process/fd-detect';
import { resumeInDirectoryCommand } from '#/utils/resume-command';
import { isDirectoryAsync, resumeElsewhereHint } from '#/utils/session-directory';
import { restoreTerminalModes } from '#/utils/terminal-restore';

import { ClientBannerLoader } from './banner/client-banner';
import {
  buildPluginSlashCommands,
  buildSkillSlashCommands,
  getVisibleBuiltInSlashCommands,
  goalObjectiveLengthWarning,
  isExperimentalFlagEnabled,
  setExperimentalFeatures,
  type KimiSlashCommand,
  type SkillListSession,
} from './commands';
import * as slashCommands from './commands/dispatch';
import { parseSlashInput } from './commands/parse';
import { resolveHostUserInput, skillVariantPathsForInput } from './commands/resolve';
import { applyTranscriptPresentation, runQueuedModelSwitch } from './commands/config';
import { promptSshPassword } from './commands/prompts';
import { CacheHintController } from './controllers/cache-hint-controller';
import { BannerComponent } from './components/chrome/banner';
import { DeviceCodeBoxComponent } from './components/chrome/device-code-box';
import type { FooterGitBinding } from './components/chrome/footer';
import { MoonLoader, type SpinnerLabel, type SpinnerStyle } from './components/chrome/moon-loader';
import { WelcomeComponent } from './components/chrome/welcome';
import { pickRandomWorkingTip } from './components/chrome/working-tips';
import {
  ApprovalPanelComponent,
  type ApprovalPanelResponse,
} from './components/dialogs/approval-panel';
import {
  ApprovalPreviewViewer,
  type ApprovalPreviewBlock,
} from './components/dialogs/approval-preview';
import { CompactionComponent } from './components/dialogs/compaction';
import { HelpPanelComponent, keyboardShortcuts } from './components/dialogs/help-panel';
import { QuestionDialogComponent } from './components/dialogs/question-dialog';
import { SessionPickerComponent, type SessionRow, type SessionsScope } from './components/dialogs/session-picker';
import { TrustPromptComponent, type TrustPromptChoice } from './components/dialogs/trust-prompt';
import {
  FileMentionProvider,
  resolveMentionDirectory,
  type MentionFileSuggest,
  type SlashAutocompleteCommand,
} from './components/editor/file-mention-provider';
import { AssistantMessageComponent } from './components/messages/assistant-message';
import { BackgroundAgentStatusComponent } from './components/messages/background-agent-status';
import { BlankLineComponent } from './components/messages/blank-line';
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
  type StatusPart,
} from './components/messages/status-message';
import { StepSummaryComponent } from './components/messages/step-summary';
import { ThinkingComponent } from './components/messages/thinking';
import { ToolCallComponent } from './components/messages/tool-call';
import { UserMessageComponent } from './components/messages/user-message';
import {
  ActivityPaneComponent,
  type ActivityPaneMode,
  type ActivityPaneOptions,
  LastTurnSummary,
} from './components/panes/activity-pane';
import {
  DEFAULT_TUI_CONFIG,
  removeLegacySurveySetting,
  resolveFollowUpBehavior,
  resolveWheelScrollLines,
  transcriptGroupingActive,
  type FollowUpDelivery,
  type TuiConfig,
  type TuiMode,
} from './config';
import {
  ERROR_STATUS_PREFIX,
  LLM_NOT_SET_MESSAGE,
  MAIN_AGENT_ID,
  EARLY_COMMANDS_TIMEOUT_MS,
  MAX_AUTO_TITLE_ATTEMPTS,
  NO_ACTIVE_SESSION_MESSAGE,
  PRODUCT_NAME,
  PROMPT_HOOK_BLOCKED_TURN_STOPPED_NOTICE,
  SESSION_LIST_PAGE_SIZE,
  SESSIONLESS_STARTUP_NOTICE,
  SHUTTING_DOWN_HINT,
  TURN_INTERRUPTED_BY_USER_NOTICE,
} from './constant/kimi-tui';
import { MEDIA_INGESTION_SUBMIT_WAIT_MS } from './constant/media';
import {
  DETACH_HINT_TEXT,
  DOCK_APPROVAL_ROWS,
  DOCK_QUESTION_ROWS,
  DOCK_SESSION_PICKER_ROWS,
} from './constant/rendering';
import { ENABLE_TERMINAL_FOCUS_REPORTING, MAX_TERMINAL_TITLE_LENGTH } from './constant/terminal';
import { AuthFlowController } from './controllers/auth-flow';
import { BtwPanelController } from './controllers/btw-panel';
import { ClipboardImageHintController } from './controllers/clipboard-image-hint';
import { EditorKeyboardController } from './controllers/editor-keyboard';
import { ModelMigrationController } from './controllers/model-migration';
import {
  hasResumableTranscriptContent,
  ProgramResumeController,
} from './controllers/program-resume';
import { ProgramStatusController } from './controllers/program-status';
import { PromptPredictionController } from './controllers/prompt-prediction';
import { SessionEventHandler } from './controllers/session-event-handler';
import { showSessionOccupancyPrompt } from './controllers/session-occupancy';
import { SessionReplayRenderer } from './controllers/session-replay';
import { StagingLeaseTracker, type StagingLease } from './controllers/staging-leases';
import { StreamingUIController } from './controllers/streaming-ui';
import { SurveyController } from './controllers/survey-controller';
import { TasksBrowserController } from './controllers/tasks-browser';
import { WorktreeCreationController } from './controllers/worktree-creation';
import { WorktreeExitController } from './controllers/worktree-exit';
import { WorktreePanelController } from './controllers/worktree-panel';
import { installRainbowDance } from './easter-eggs/dance';
import { showProviderRefreshFailures } from './utils/login-rejected';
import { adaptPanelResponse } from './reverse-rpc/approval/adapter';
import { ApprovalController } from './reverse-rpc/approval/controller';
import { createApprovalRequestHandler } from './reverse-rpc/approval/handler';
import { registerReverseRPCHandlers } from './reverse-rpc/index';
import type { ReverseRpcModalOwner } from './reverse-rpc/modal-coordinator';
import { QuestionController } from './reverse-rpc/question/controller';
import { createQuestionAskHandler } from './reverse-rpc/question/handler';
import type { ApprovalPanelData, QuestionPanelData } from './reverse-rpc/types';
import { currentTheme, getColorPalette, getBuiltInPalette } from './theme';
import type { ColorToken, ResolvedTheme, ThemeName } from './theme';
import type { TuiModeSwitchResult } from './tui-renderer';
import { createTUIState, editorSlotComponent, invalidateThemedContent, mountFooter, setEditorSlot, type TUIState } from './tui-state';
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
  type EnvironmentSlotState,
  type SteerInputItem,
  type SteerOutcome,
  type StepRetryState,
  type TranscriptEntry,
  type WorkLocation,
} from './types';
import { workingLabel } from './utils/activity-label';
import { approvalResultText } from './utils/approval-result-text';
import { hasDispose } from './utils/component-capabilities';
import { copyWithToast } from './utils/copy-selection';
import { isDeadTerminalError } from './utils/dead-terminal';
import { formatErrorMessage } from './utils/event-payload';
import { isGitBashMissingError } from './utils/git-bash-error';
import { pickForegroundTasks } from './utils/foreground-task';
import { findInlineSkillTokens, rebaseInlineSkillActivations } from './utils/inline-skill-tokens';
import type { ImageAttachment, ImageAttachmentStore, MediaAttachment } from './utils/image-attachment-store';
import {
  extractMediaAttachments,
  omitExpiredVideoFileRefs,
  pendingMediaIngestions,
  refreshExpiringImageFileRefs,
  rewriteMediaPlaceholders,
} from './utils/image-placeholder';
import type { ExtractionResult } from './utils/image-placeholder';
import { installInputLatencyProbe, type InputLatencyProbe } from './utils/input-latency';
import {
  isInTurnUserOrigin,
  steerEventParts,
  steerMatchTexts,
  steerPayloadText,
  takeDeliveredSteerBatches,
  type SteerDeliveryBatch,
} from './utils/steer-delivery';
import { combineSteerInput } from './utils/steer-input';
import { startupTrace } from '#/utils/startup-trace';
import { isTerminalBackgroundTask, REPLAY_FETCH_TURN_LIMIT } from './utils/message-replay';
import { hasPatchChanges } from './utils/object-patch';
import {
  beginScreenTakeover,
  endScreenTakeover,
  hasActiveScreenTakeover,
  type ScreenTakeover,
} from './utils/screen-takeover';
import { sessionRowsForPicker } from './utils/session-picker-rows';
import {
  missingWorkdirNotice,
  planResume,
  sessionLocationTags,
  switchedNotice,
  type ResumePlan,
} from './utils/session-location';
import { isSessionOccupiedError } from './utils/session-lock-errors';
import { formatSessionWarning } from './utils/session-warning';
import { formatStepRetryDetail, formatStepRetryError, formatStepRetryLabel } from './utils/step-retry';
import { formatBashOutputForDisplay } from './utils/shell-output';
import { hasUnavailableSessionModel, lazyModelSelection } from './utils/model-switch';
import { combineStartupNotice, isOAuthLoginRequiredError } from './utils/startup';
import { installTerminalFocusTracking } from './utils/terminal-focus';
import { notifyTerminalOnce } from './utils/terminal-notification';
import { installTerminalThemeTracking } from './utils/terminal-theme';
import { detectTmuxKeyboardWarning } from './utils/tmux-keyboard';
import {
  getTranscriptComponentEntry,
  getTranscriptComponentTurnId,
  markTranscriptComponent,
  markTranscriptComponentTurnId,
} from './utils/transcript-component-metadata';
import { isTurnBoundaryComponent } from './utils/transcript-turns';
import { isPinnedToolCallComponent } from './utils/transcript-items';
import { nextTranscriptId } from './utils/transcript-id';
import { instant } from './utils/turn-timeline';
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

export type { TUIState } from './tui-state';
export { createTUIState } from './tui-state';
export type {
  KimiTUIOptions,
  LoginProgressSpinnerHandle,
  TUIStartupOptions,
  TUIStartupState,
} from './types';

export interface KimiTUIStartupInput {
  readonly cliOptions: CLIOptions;
  readonly agentProfile?: string;
  readonly additionalDirs?: readonly string[];
  readonly tuiConfig: TuiConfig;
  readonly resolvedTuiMode?: TuiMode;
  readonly animationFrameRate?: number;
  readonly tuiDom?: boolean;
  readonly version: string;
  readonly workDir: string;
  readonly projectRoot?: string;
  readonly isGitRepo?: boolean;
  readonly worktree?: AppState['worktree'];
  readonly startupNotice?: string;
  readonly migrationPlan?: MigrationPlan | null;
  readonly migrateOnly?: boolean;
  readonly telemetryDisabled?: boolean;
  readonly programResumeToken?: string;
}

type EffectiveActivityPaneMode = ActivityPaneMode | 'idle' | 'session';

type PendingSteerDelivery = SteerDeliveryBatch<TranscriptEntry> & {
  readonly mediaOnly: boolean;
  readonly promptId?: string;
};
type QueuedSteerRequest = {
  readonly promptId: string;
  readonly messages: readonly QueuedMessage[];
  admitted: boolean;
};
type LoadingTipKind = 'moon' | 'braille';

function loadingTipKind(mode: EffectiveActivityPaneMode): LoadingTipKind | undefined {
  if (mode === 'waiting' || mode === 'tool') return 'moon';
  if (mode === 'composing' || mode === 'thinking' || mode === 'compacting') return 'braille';
  return undefined;
}

function waitingSpinnerLabel(retry: StepRetryState | null): string {
  return retry === null ? '' : formatStepRetryLabel(retry);
}

function sameStringArrays(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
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
    inputMode: 'prompt',
    swarmMode: false,
    towerMode: false,
    thinkingEffort: 'off',
    contextUsage: 0,
    contextTokens: 0,
    maxContextTokens: 0,
    cumulativeTokens: 0,
    isCompacting: false,
    isReplaying: false,
    streamingPhase: 'idle',
    streamingStartTime: 0,
    stepRetry: null,
    theme: input.tuiConfig.theme,
    language: input.tuiConfig.language,
    tuiMode: input.tuiConfig.tuiMode,
    version: input.version,
    editorCommand: input.tuiConfig.editorCommand,
    disablePasteBurst: input.tuiConfig.disablePasteBurst,
    copyOnSelect: input.tuiConfig.copyOnSelect,
    wheelScrollLines: input.tuiConfig.wheelScrollLines,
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
  readonly mediaSnapshots?: readonly MediaAttachment[];
  readonly hasMedia?: boolean;
  readonly lease?: StagingLease;
  readonly occupiedRetry?: boolean;
}

type EnqueueMessageOptions = SendMessageOptions & {
  readonly inlineSkillActivations?: readonly InlineSkillActivation[];
  readonly holdUntilTurnEnds?: boolean;
};

const DETACH_HINT_DISPLAY_MS = 4_000;

function transcriptGroupingActiveIn(state: TUIState): boolean {
  return transcriptGroupingActive({
    ...state.appState.transcript,
    fullscreen: isViewportTUI(state.ui),
  });
}

export class KimiTUI {
  readonly harness: KimiHarness;
  readonly options: KimiTUIOptions;
  session: Session | undefined;
  state: TUIState;
  private hasSessionHistory = false;
  private ensureSessionPromise: Promise<Session | undefined> | null = null;
  private newSessionPromise: Promise<void> | null = null;
  private readonly cacheHint = new CacheHintController(this);
  private readonly staging: StagingLeaseTracker;
  private readonly steeringQueuedMessages = new Set<QueuedMessage>();
  private readonly queuedSteerRequests = new Map<string, QueuedSteerRequest>();
  private readonly pendingPromptEntries = new Set<TranscriptEntry>();
  private pendingSteerDeliveries: PendingSteerDelivery[] = [];
  private readonly consumedSteerPromptIds = new Set<string>();
  private readonly autoTitleAttempts = new Map<string, { attempts: number; done: boolean }>();
  private readonly approvalController = new ApprovalController();
  private readonly questionController = new QuestionController();
  private readonly reverseRpcDisposers: Array<() => void> = [];
  private surveySettingSubscription: Unsubscribe | undefined;
  private configDiagnosticsSubscription: Unsubscribe | undefined;
  private shownConfigWarnings: ReadonlySet<string> | undefined;
  private experimentalRefreshGeneration = 0;
  private skillCommands: readonly KimiSlashCommand[] = [];
  readonly skillCommandMap = new Map<string, string>();
  private readonly skillCommandDefaultPaths = new Map<string, string>();
  private readonly skillVariantPaths = new Map<number, { commandName: string; path: string }>();
  private pluginCommands: readonly KimiSlashCommand[] = [];
  readonly pluginCommandMap = new Map<string, string>();
  private fdPath: string | null = null;
  private fdDownloadStarted = false;
  sessionEventUnsubscribe: (() => void) | undefined;
  cancelInFlight: (() => void) | undefined;
  private promptBeforeTurn: { readonly promptId: string; cancelRequested: boolean } | undefined;
  private latestPromptEntries: { readonly promptId: string; readonly entries: readonly TranscriptEntry[] } | undefined;
  deferUserMessages = false;
  aborted = false;
  lastCompactionTrigger: CompactionStartedEvent['trigger'] | undefined;
  autoCompactionSerial = 0;
  completedCompactionSerial = 0;
  private terminalFocusTrackingDispose: (() => void) | undefined;
  private terminalThemeTrackingDispose: (() => void) | undefined;
  private clipboardImageHintController: ClipboardImageHintController | undefined;
  private uninstallRainbowDance: () => void;
  private signalCleanupHandlers: Array<() => void> = [];
  private isShuttingDown = false;
  private backgroundRefreshPromise: Promise<void> | undefined;
  private startupCommands: Promise<unknown> | undefined;
  private startupInputHistory: Promise<void> | undefined;
  private readonly migrationPlan: MigrationPlan | null;
  private readonly migrateOnly: boolean;
  private readonly telemetryDisabled: boolean;
  private startupNotice: string | undefined;
  private startupResume?: { readonly target: SessionSummary; readonly plan: ResumePlan };
  private resolvedStartupAdditionalDirs?: readonly string[];
  private lastSessionAdditionalDirs: readonly string[] = [];
  private lastActivityMode: string | undefined;
  private activityPane: ActivityPaneComponent | undefined;
  private lastTurnRows: readonly Component[] | undefined;
  private currentLoadingTip: { kind: LoadingTipKind; tip: LocalizedText | undefined } | undefined =
    undefined;
  private activityHintTimer: ReturnType<typeof setTimeout> | undefined;
  private lastHistoryEntry: InputHistoryEntry | undefined;
  private inputHistoryEntries: InputHistoryEntry[] = [];
  private inputHistoryRecallIndex = -1;
  private inputHistoryDraftVariants: Map<number, { commandName: string; path: string }> | undefined;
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
  readonly surveyController: SurveyController;
  readonly editorKeyboard: EditorKeyboardController;
  readonly modelMigration: ModelMigrationController;
  readonly tuiModePrompt: TuiModePromptController;
  readonly promptPredictionController: PromptPredictionController;
  readonly worktreeCreation: WorktreeCreationController;
  readonly worktreePanel: WorktreePanelController;
  readonly worktreeExit: WorktreeExitController;
  private promptPredictionConfigEnabled = true;
  private promptPredictionConfigTouched = false;
  private inputLatencyProbe: InputLatencyProbe | undefined;
  private editorReplacementOnDisplaced: (() => void) | undefined;
  private editorReplacementOnReplaced: (() => void) | undefined;
  private editorReplacementOwner: ReverseRpcModalOwner | undefined;

  private detachHintClearTimer: ReturnType<typeof setTimeout> | undefined;

  private activeApprovalPanel: ApprovalPanelComponent | undefined;
  private approvalPreview:
    | {
        component: ApprovalPreviewViewer;
        takeover: ScreenTakeover;
        panel: ApprovalPanelComponent;
      }
    | undefined;

  public onExit?: (exitCode?: number) => Promise<void>;

  public exitOpenUrl: string | undefined;

  public exitError: string | undefined;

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

  private get imageStore(): ImageAttachmentStore {
    return this.state.imageStore;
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
      tuiDom: startupInput.tuiDom,
      startup: {
        sessionFlag: startupInput.cliOptions.session,
        continueLast: startupInput.cliOptions.continue,
        yolo: startupInput.cliOptions.yolo,
        auto: startupInput.cliOptions.auto,
        plan: startupInput.cliOptions.plan,
        model: startupInput.cliOptions.model,
        additionalDirs: startupInput.additionalDirs,
        agentProfile: startupInput.agentProfile,
        environment:
          startupInput.cliOptions.worktree !== undefined ? 'local' : startupInput.cliOptions.environment,
        environmentCwd:
          startupInput.cliOptions.worktree !== undefined ? undefined : startupInput.cliOptions.environmentCwd,
        worktree:
          startupInput.cliOptions.worktree === undefined
            ? undefined
            : { name: startupInput.cliOptions.worktree, base: startupInput.cliOptions.worktreeBase },
        startupNotice: startupInput.startupNotice,
      },
    };
    this.options = tuiOptions;
    this.migrationPlan = startupInput.migrationPlan ?? null;
    this.migrateOnly = startupInput.migrateOnly ?? false;
    this.telemetryDisabled = startupInput.telemetryDisabled ?? false;
    this.startupNotice = startupInput.startupNotice;
    this.state = createTUIState(tuiOptions);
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
      this.refreshWelcome();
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
      if (change.domain === 'promptPrediction') {
        this.promptPredictionConfigTouched = true;
        this.applyPromptPredictionConfig(change.value);
        return;
      }
      if (change.domain === 'experimental') {
        void this.refreshExperimentalFeaturesFromConfig();
      }
    });
    this.configDiagnosticsSubscription = this.harness.onConfigDiagnosticsChanged(({ warnings }) => {
      this.showNewConfigWarnings(warnings);
    });
    this.streamingUI = new StreamingUIController(this);
    this.state.transcriptContainer.setTimeline(this.streamingUI.timeline);
    this.authFlow = new AuthFlowController(this);
    this.btwPanelController = new BtwPanelController(this, this.imageStore, this.staging);
    this.sessionEventHandler = new SessionEventHandler(this);
    this.sessionReplay = new SessionReplayRenderer(this);
    this.tasksBrowserController = new TasksBrowserController(this);
    this.surveyController = new SurveyController(this, {
      accessToken: () => this.harness.auth.getCachedAccessToken(),
      telemetryDisabled: () => isTelemetryDisabledByEnv() || this.telemetryDisabled,
    });
    this.modelMigration = new ModelMigrationController(this);
    this.tuiModePrompt = new TuiModePromptController(this);
    this.promptPredictionController = new PromptPredictionController(this);
    this.worktreeCreation = new WorktreeCreationController(this);
    this.worktreePanel = new WorktreePanelController(this);
    this.worktreeExit = new WorktreeExitController(this);
    this.editorKeyboard = new EditorKeyboardController(this, this.imageStore);
    this.editorKeyboard.install();
  }

  private getSlashCommands(): readonly KimiSlashCommand[] {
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
    const mentionSuggest: MentionFileSuggest = (query, { signal }) => {
      const workDir = this.state.appState.workDir;
      const session = this.session;
      if (session !== undefined) {
        return this.harness.suggestFilesStream(workDir, {
          query,
          limit: 20,
          sessionId: session.id,
          followGitignore: false,
          signal,
        });
      }
      if (this.environmentIdOf(this.state.appState.environment) !== 'local') {
        return (async function* () {
          yield* [];
        })();
      }
      return this.harness.suggestFilesStream(workDir, {
        query,
        limit: 20,
        additionalDirs: this.state.appState.additionalDirs,
        followGitignore: false,
        signal,
      });
    };
    const provider = new FileMentionProvider(
      slashCommands,
      this.state.appState.workDir,
      this.fdPath,
      this.state.appState.additionalDirs,
      () => this.state.appState.inputMode,
      skillCommandNames,
      mentionSuggest,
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

  private environmentIdOf(environment: AppState['environment']): string {
    return (environment ?? this.creationEnvironment)?.environmentId ?? this.options.startup.environment ?? 'local';
  }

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

  refreshSlashCommandAutocomplete(): void {
    this.sessionEventHandler.notifications.setEnabled(isExperimentalFlagEnabled('notify_user'));
    this.setupAutocomplete();
  }

  async refreshSkillCommands(session?: SkillListSession): Promise<void> {
    if (session === undefined) {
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
      const skillName = this.skillCommandMap.get(selection.commandName) ??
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
      if (commandName !== selection.commandName && `skill:${commandName}` !== selection.commandName) {
        this.skillVariantPaths.delete(start);
      }
    }
  }

  skillVariantPathForCommand(commandName: string, tokenStart: number): string | undefined {
    const selection = this.skillVariantPaths.get(tokenStart);
    if (selection?.commandName !== commandName && selection?.commandName !== `skill:${commandName}`) return undefined;
    return selection.path;
  }

  defaultSkillPathForCommand(commandName: string): string | undefined {
    const normalized = commandName.toLowerCase();
    return this.skillCommandDefaultPaths.get(commandName) ?? this.skillCommandDefaultPaths.get(normalized) ??
      this.skillCommandDefaultPaths.get(`skill:${normalized}`);
  }

  async refreshPluginCommands(session?: Session): Promise<void> {
    if (session === undefined) {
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

  async start(): Promise<void> {
    startupTrace('tui:start');
    this.registerSignalHandlers();
    getEarlyInput()?.stopWith(() => {
      void this.stop();
    });
    const releaseResume = this.programResume.hold();
    let trustPromptStartedLoop = false;
    try {
      startupTrace('trustPrompt:begin');
      await this.locateStartupSession();
      trustPromptStartedLoop = await this.maybeRunWorkspaceTrustPrompt();
      startupTrace('trustPrompt:end');
      if (this.isShuttingDown) return;

      if (this.migrationPlan !== null) {
        if (!trustPromptStartedLoop) this.startEventLoop();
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
          const startupSpinner = this.showProgressSpinner(this.startupProgressLabel());
          const shouldReplayHistory = await this.initMainTui().then(
            (result) => {
              startupSpinner.dismiss();
              return result;
            },
            (error: unknown) => {
              startupSpinner.stop({
                ok: false,
                label: t({ en: 'Startup failed.', zh: '启动失败。' }),
              });
              throw error;
            },
          );
          this.startBackgroundFdAutocomplete();
          await this.finishStartup(shouldReplayHistory);
          void this.replayEarlyKeys();
        } catch (error) {
          if (!trustPromptStartedLoop) {
            this.disposeTerminalTracking();
            this.state.ui.stop();
          }
          throw error;
        }
        return;
      }

      startupTrace('initMainTui:begin');
      const early = getEarlyInput();
      const earlyInputShown = early?.isShown === true;
      if (!trustPromptStartedLoop && !earlyInputShown) this.startEventLoop();
      const startupSpinner = this.showProgressSpinner(this.startupProgressLabel());
      let shouldReplayHistory: boolean;
      try {
        shouldReplayHistory = await this.initMainTui();
      } catch (error) {
        startupSpinner.stop({ ok: false, label: t({ en: 'Startup failed.', zh: '启动失败。' }) });
        if (earlyInputShown && !this.isShuttingDown) early.withdraw();
        else if (!trustPromptStartedLoop) {
          this.disposeTerminalTracking();
          this.state.ui.stop();
        }
        throw error;
      }
      startupSpinner.dismiss();
      if (earlyInputShown && !this.isShuttingDown) this.startEventLoop();
      startupTrace('initMainTui:end');
      if (process.env['KIMI_TUI_INPUT_LATENCY']) this.inputLatencyProbe = installInputLatencyProbe(this.state.ui);
      startupTrace('eventLoop:started');
      try {
        this.startBackgroundFdAutocomplete();
        startupTrace('finishStartup:begin');
        await this.finishStartup(shouldReplayHistory);
        startupTrace('finishStartup:end');
        void this.replayEarlyKeys();
      } catch (error) {
        if (!trustPromptStartedLoop) {
          this.disposeTerminalTracking();
          this.state.ui.stop();
        }
        throw error;
      }
    } catch (error) {
      this.programResume.preserveForSignal();
      if (trustPromptStartedLoop) {
        this.disposeTerminalTracking();
        this.state.ui.stop();
      }
      this.unregisterSignalHandlers();
      throw error;
    } finally {
      releaseResume();
    }
  }

  private async loadBanner(): Promise<void> {
    const loader = new ClientBannerLoader(this.state.appState.version, this.harness.auth);
    const item = await loader.load();
    this.state.appState.banner = item?.content ?? null;
    if (item === null) return;

    this.renderBanner();
    this.state.ui.requestRender();

    if (item.content.display === 'always') return;
    try {
      await loader.markShown(item.id);
    } catch {}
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
      const pendingAdditionalDirs = this.state.appState.additionalDirs;
      const workspaceAdditionalDirs = await this.harness
        .getWorkspaceAdditionalDirs(workDir)
        .catch((error: unknown) => {
          if (!isGitBashMissingError(error)) throw error;
          this.appendStartupNotice(
            t({
              en: `Additional workspace directories could not be loaded: ${formatErrorMessage(error)}`,
              zh: `无法加载工作区的额外目录：${formatErrorMessage(error)}`,
            }),
          );
          return [];
        });
      this.setAppState({
        additionalDirs: [
          ...new Set(
            [...workspaceAdditionalDirs, ...pendingAdditionalDirs].map((dir) =>
              resolveMentionDirectory(workDir, dir),
            ),
          ),
        ],
      });
    }

    mountFooter(this.state);
    this.renderWelcome();
    void this.loadBanner();
    void this.authFlow.refreshManagedWorkspaceInBackground();
    this.setupAutocomplete();
    this.startupInputHistory = this.loadPersistedInputHistory();
    setEditorSlot(this.state, this.state.editor);
    this.state.ui.setFocus(this.state.editor);
    this.applyRecommendedEffortInBackground();
    this.prefetchClientConfigsInBackground();
    return shouldReplayHistory;
  }

  private startEventLoop(): void {
    this.disposeTerminalTracking();
    getEarlyInput()?.handOver(setKittyProtocolActive);
    this.state.ui.start();
    this.programStatus.refresh();
    this.startClipboardImageHintController();
    this.terminalFocusTrackingDispose = installTerminalFocusTracking(this.state, () => {
      this.programStatus.acknowledgeResults();
      this.clipboardImageHintController?.recoverTerminalFocus();
    });
    getEarlyInput()?.terminal.repeatFocusLoss();
    this.refreshTerminalThemeTracking();
  }

  private letStartupPromptAnswer(): void {
    const early = getEarlyInput();
    if (early === undefined) return;
    this.state.ui.renderNow();
    early.letPromptAnswer();
  }

  private async replayEarlyKeys(): Promise<void> {
    const early = getEarlyInput();
    if (early === undefined) return;
    if (early.mayNeedCommandsOrHistory) {
      const loaded = Promise.all([this.startupCommands, this.startupInputHistory]).then(() => {});
      await raceWithTimeout(loaded, EARLY_COMMANDS_TIMEOUT_MS);
    }
    if (this.isShuttingDown) return;
    const { editor } = this.state;
    early.replay(editor, {
      canSubmit: () =>
        editorSlotComponent(this.state) === editor && this.state.ui.getFocusedComponent() === editor,
      disablePasteBurst: this.state.appState.disablePasteBurst ?? DEFAULT_TUI_CONFIG.disablePasteBurst,
    });
    this.state.ui.requestRender();
  }

  private startupProgressLabel(): string {
    const { startup } = this.options;
    if (startup.sessionFlag !== undefined || startup.continueLast) {
      return t({ en: 'Restoring session…', zh: '正在恢复会话…' });
    }
    const environmentId = this.creationEnvironment?.environmentId ?? startup.environment;
    if (environmentId !== undefined && environmentId !== 'local') {
      return t({ en: `Connecting to ${environmentId}…`, zh: `正在连接 ${environmentId}…` });
    }
    return t({ en: 'Preparing Kimi Code…', zh: '正在启动 Kimi Code…' });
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
      .catch(() => {});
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

  private prefetchClientConfigsInBackground(): void {
    void (async () => {
      try {
        await refreshClientConfigs(SWITCH_CONFIRM_CONFIG_NAMES, {
          accessToken: await this.harness.auth.getCachedAccessToken(),
        });
      } catch {}
    })();
  }

  private async refreshProviderModelsInBackground(): Promise<void> {
    try {
      const result = await this.authFlow.refreshProviderModels();
      for (const c of result.changed) {
        if (c.added <= 0) continue;
        this.showStatus(
          t({
            en: `${c.provider_name} · +${String(c.added)} model${c.added > 1 ? 's' : ''}.`,
            zh: `${c.provider_name} · 新增 ${String(c.added)} 个模型。`,
          }),
        );
      }
      await showProviderRefreshFailures(this, result.failed);
      if (result.retired_default !== undefined) {
        await this.modelMigration.retire(result.retired_default);
      }
    } catch {}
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
    void this.showConfigWarningsIfAny();
    if (this.state.startupState === 'picker') {
      await this.bootstrapFromPicker();
      void this.tuiModePrompt.run();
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
        this.showStatus(missingWorkdirNotice(this.startupResume.plan.location.cwd), 'warning');
      }
    } else if (this.startupResume?.plan.kind === 'here' && this.startupResume.plan.missing) {
      this.showStatus(missingWorkdirNotice(this.startupResume.target.workDir), 'warning');
    }
    this.startupResume = undefined;
    this.applyResumedSessionState(this.session);
    if (this.session !== undefined) {
      this.sessionEventHandler.startSubscription();
      void this.refreshEnvironmentSlot(this.session);
      void this.showSessionWarnings(this.session);
    }
    if (shouldReplayHistory) {
      void this.cacheHint.maybeShowOnResume();
    }
    void this.fetchSessions();
    if (this.session !== undefined) {
      this.updateTerminalTitle();
    }
    this.startupCommands = Promise.all([
      this.refreshSkillCommands(this.session),
      this.refreshPluginCommands(this.session),
    ]);
    void this.backgroundRefreshPromise?.then(() => {
      this.modelMigration.request();
    });
    if (this.options.startup.worktree !== undefined) {
      this.track('worktree_entry_selected', {
        source: 'cli_flag',
        available:
          this.state.appState.isGitRepo === true &&
          this.environmentIdOf(this.state.appState.environment) === 'local',
      });
      void this.worktreeCreation.run(this.options.startup.worktree, {
        enter: (location) => this.startSessionAt(location),
      });
    }
    void this.tuiModePrompt.run();
  }

  private async showSessionWarnings(session: Session): Promise<void> {
    try {
      const warnings = await session.getSessionWarnings();
      if (this.session !== session) return;
      for (const warning of warnings) {
        const severity = warning.severity === 'error' ? 'error' : 'warning';
        this.showStatus(formatSessionWarning(warning), severity);
      }
    } catch {}
  }

  private async showTmuxKeyboardWarningIfNeeded(): Promise<void> {
    const warning = await detectTmuxKeyboardWarning();
    if (warning === undefined || this.aborted) return;
    this.showStatus(warning, 'warning');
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
      this.state.ui.requestRender();
    } catch {}
  }

  isPromptPredictionEnabled(): boolean {
    return this.promptPredictionConfigEnabled;
  }

  private applyPromptPredictionConfig(value: unknown): void {
    const enabled =
      typeof value === 'object' && value !== null && 'enabled' in value
        ? (value as { readonly enabled?: unknown }).enabled !== false
        : true;
    this.promptPredictionConfigEnabled = enabled;
    if (enabled) {
      this.promptPredictionController.handleLoopIdle();
    } else {
      this.promptPredictionController.reset();
    }
  }

  private async refreshPromptPredictionConfigFromHarness(): Promise<void> {
    try {
      const config = await this.harness.getConfig();
      if (this.aborted || this.promptPredictionConfigTouched) return;
      this.promptPredictionConfigEnabled = config.promptPrediction?.enabled !== false;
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
    if (additionalDirs === undefined) return;
    this.resolvedStartupAdditionalDirs = additionalDirs;
    this.setAppState({ additionalDirs });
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

  private async init(): Promise<boolean> {
    ++this.experimentalRefreshGeneration;
    setExperimentalFeatures(await this.harness.getExperimentalFeatures());
    void this.refreshPromptPredictionConfigFromHarness();
    applyTranscriptPresentation(this);
    this.sessionEventHandler.notifications.setEnabled(isExperimentalFlagEnabled('notify_user'));
    if (isViewportTUI(this.state.ui)) {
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
      agentProfile: startup.agentProfile,
    };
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
            throw new Error(
              t({
                en: `Session "${startup.sessionFlag}" not found.`,
                zh: `没有找到会话「${startup.sessionFlag}」。`,
              }),
            );
          }
          if (
            this.startupResume?.plan.kind === 'other-project' ||
            (this.startupResume === undefined && !sameDir(target.workDir, workDir))
          ) {
            this.state.ui.stop();
            const hint = resumeElsewhereHint(startup.sessionFlag, target.workDir);
            process.stderr.write(`${currentTheme.fg('warning', `${hint.summary}\n${hint.detail}`)}\n\n`);
            throw new Error(hint.summary);
          }
          session = await this.harness.resumeSession({
            id: startup.sessionFlag,
            additionalDirs: createSessionOptions.additionalDirs,
            replayTurnLimit: REPLAY_FETCH_TURN_LIMIT,
          });
          shouldReplayHistory = true;
        } else {
          const page = await this.harness.listSessionsPage({ workDir, limit: 1 });
          const target = page.items[0];
          if (target !== undefined) {
            await this.planStartupResume(target);
            session = await this.harness.resumeSession({
              id: target.id,
              additionalDirs: createSessionOptions.additionalDirs,
              replayTurnLimit: REPLAY_FETCH_TURN_LIMIT,
            });
            shouldReplayHistory = true;
          } else {
            session = await this.harness.createSession(createSessionOptions);
            this.startupNotice = combineStartupNotice(
              this.startupNotice,
              t({
                en: `No sessions to continue under "${workDir}"; starting a fresh session.`,
                zh: `「${workDir}」下没有可以继续的会话，已开始新会话。`,
              }),
            );
          }
        }
      } else {
        await this.hydrateLazyConfigDefaults();
        if (this.creationEnvironment?.environmentId !== undefined && this.creationEnvironment.environmentId !== 'local') {
          void this.ensureSession();
        } else {
          this.appendStartupNotice(t(SESSIONLESS_STARTUP_NOTICE));
        }
      }
      if (session !== undefined && shouldReplayHistory) {
        await this.applyStartupOverridesToResumedSession(session);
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
    return shouldReplayHistory;
  }

  requestExit(): Promise<void> {
    return this.worktreeExit.exit();
  }

  async stop(exitCode?: number): Promise<void> {
    if (this.isShuttingDown) return;
    this.isShuttingDown = true;
    this.programResume.clearForExit();
    this.aborted = true;
    if (getEarlyInput()?.isShown === true) this.startEventLoop();
    const removeForceExitListener = this.state.ui.addInputListener((data) => {
      if (isKeyRelease(data) || !matchesKey(data, Key.ctrl('c'))) return undefined;
      this.forceExitDuringShutdown();
      return { consume: true };
    });
    if (this.backgroundRefreshPromise !== undefined) {
      await raceWithTimeout(this.backgroundRefreshPromise, 1500);
    }
    this.streamingUI.discardPending();
    this.tasksBrowserController.close();
    this.btwPanelController.clear();
    this.stopActivitySpinner();
    this.streamingUI.clearActiveCompaction();
    this.streamingUI.resetToolUi();
    this.disposeTranscriptChildren();
    this.promptPredictionController.dispose();
    this.worktreeCreation.dispose();
    this.editorKeyboard.dispose();
    this.surveyController.dispose();
    this.surveySettingSubscription?.();
    this.surveySettingSubscription = undefined;
    this.configDiagnosticsSubscription?.();
    this.configDiagnosticsSubscription = undefined;
    this.state.footer.dispose();
    this.disposeEditorReplacement();
    for (const dispose of this.reverseRpcDisposers) {
      dispose();
    }
    this.reverseRpcDisposers.length = 0;
    this.disposeTerminalTracking();
    this.setShutdownHint(t(SHUTTING_DOWN_HINT));
    try {
      await this.closeSession('shutting down');
      this.clearQueuedMessages();
      this.staging.releaseAll();
      this.staging.deleteStaged(this.imageStore.clear());
      await this.staging.drain();
      const panelDeleteLabel = this.worktreePanel.pendingDeleteLabel;
      if (panelDeleteLabel !== undefined) {
        this.setShutdownHint(
          t({
            en: `${panelDeleteLabel} (Ctrl+C to force quit)`,
            zh: `${panelDeleteLabel}（Ctrl+C 强制退出）`,
          }),
        );
      }
      await this.worktreePanel.waitForPendingDeletes();
      const exitDeleteName = this.worktreeExit.pendingDeleteName;
      if (exitDeleteName !== undefined) {
        this.setShutdownHint(
          t({
            en: `Deleting worktree ${exitDeleteName}… (Ctrl+C to force quit)`,
            zh: `正在删除工作树 ${exitDeleteName}…（Ctrl+C 强制退出）`,
          }),
        );
      }
      await this.worktreeExit.finishShutdown();
      if (panelDeleteLabel !== undefined || exitDeleteName !== undefined) {
        this.setShutdownHint(t({ en: 'Shutting down…', zh: '正在退出…' }));
      }
      await this.harness.close();
    } finally {
      this.state.footer.setTransientHint(null);
      removeForceExitListener();
      this.sessionEventHandler.stopAllMcpServerStatusSpinners();
      this.sessionEventHandler.clearStepRetryAttemptTimer();
      this.uninstallRainbowDance();
      try {
        await this.state.terminal.drainInput();
      } catch {}
      try {
        this.stopUiForExit();
      } catch {}
      this.unregisterSignalHandlers();
    }
    if (this.onExit) {
      await this.onExit(exitCode);
    }
  }

  private setShutdownHint(hint: string): void {
    this.state.footer.setTransientHint(hint, { spinning: true });
    this.state.ui.requestRender();
  }

  private forceExitDuringShutdown(): void {
    this.state.footer.setTransientHint(null);
    this.programResume.clearForExit({ force: true });
    try {
      this.stopUiForExit();
    } catch {
      restoreTerminalModes();
    }
    this.unregisterSignalHandlers();
    if (this.onExit) {
      void this.onExit(130);
    } else {
      process.exit(130);
    }
  }

  private registerSignalHandlers(): void {
    this.unregisterSignalHandlers();

    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
      const exitCode = signalExitCode(signal);
      const handler = (): void => {
        if (this.isShuttingDown) {
          this.emergencyTerminalExit(exitCode);
          return;
        }
        if (signal === 'SIGINT' && this.state.externalEditorRunning) return;
        this.programResume.preserveForSignal();
        if (signal === 'SIGHUP') {
          this.emergencyTerminalExit(exitCode);
          return;
        }
        this.stop(exitCode).then(
          () => {
            process.exit(exitCode);
          },
          () => {
            this.emergencyTerminalExit(exitCode);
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

  private emergencyTerminalExit(exitCode = 129): never {
    this.isShuttingDown = true;
    this.unregisterSignalHandlers();
    restoreTerminalModes();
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
    const { editor } = this.state;
    const result = this.state.rendererSession.switchMode(mode, {
      copyOnSelect: this.state.appState.copyOnSelect !== false,
      wheelScrollLines: resolveWheelScrollLines(this.state.appState.wheelScrollLines),
      onBeforeStart: () => {
        this.remountLayout();
        this.inputLatencyProbe?.mount(this.state.ui);
        this.editorKeyboard.resetSelectionCopyState();
      },
    });
    if (result.status === 'switched') {
      if (this.state.editor !== editor && this.state.ui.getFocusedComponent() === editor) {
        this.state.ui.setFocus(this.state.editor);
      }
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

  private stopUiForExit(): void {
    this.state.rendererSession.exitToMainScreen(() => {
      this.remountLayout();
    });
  }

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
      this.showStatus(
        t({ en: 'Wait for the worktree to finish setting up.', zh: '工作树还在创建，稍后再试。' }),
      );
      return;
    }
    const wasBashMode = this.state.appState.inputMode === 'bash';
    if (wasBashMode) {
      this.state.editor.inputMode = 'prompt';
      this.handleInputModeChange('prompt');
    }
    if (text.trim().length === 0) return;
    if (this.state.appState.isReplaying) {
      this.showError(
        t({
          en: 'Cannot send input while session history is replaying.',
          zh: '回放会话历史时无法发送消息。',
        }),
      );
      return;
    }
    const historyText = wasBashMode ? `!${text}` : text;
    void this.persistInputHistory(historyText);
    if (wasBashMode) {
      this.returnToLatest();
      if (this.state.appState.streamingPhase !== 'idle' || this.state.appState.isCompacting) {
        this.enqueueMessage(text, undefined, 'bash');
        this.updateQueueDisplay();
        this.state.ui.requestRender();
        return;
      }
      void this.runShellCommandFromInput(text);
      return;
    }
    // The /btw panel shows its own messages, and /find searches from the place on the screen.
    const command = parseSlashInput(text)?.name;
    if (command !== 'btw' && command !== 'find' && !this.btwPanelController.isActive()) this.returnToLatest();
    slashCommands.dispatchInput(this, text, delivery);
  }

  /** Only for what the user sends: output that arrives by itself must leave a reader where they are. */
  private returnToLatest(): void {
    this.state.transcriptView?.scrollToEnd();
  }

  private async runShellCommandFromInput(command: string): Promise<void> {
    let session = this.session;
    if (session === undefined) {
      session = await this.ensureSession();
      if (session === undefined) return;
      if (this.state.appState.streamingPhase !== 'idle' || this.state.appState.isCompacting) {
        this.enqueueMessage(command, undefined, 'bash');
        this.updateQueueDisplay();
        this.state.ui.requestRender();
        return;
      }
    }
    this.appendTranscriptEntry({
      id: nextTranscriptId(),
      kind: 'user',
      turnId: undefined,
      renderMode: 'plain',
      content: currentTheme.fg('shellMode', `$ ${command}`),
      color: 'shellMode',
      bullet: '',
      shellCommand: true,
    });
    const commandId = nextTranscriptId();
    const outputEntry: TranscriptEntry = {
      id: commandId,
      kind: 'status',
      turnId: undefined,
      renderMode: 'plain',
      content: '',
      shellCommand: true,
    };
    const outputComponent = new ShellRunComponent(() => {
      this.state.ui.requestRender();
    });
    if (this.state.transcriptContainer.toolOutputExpanded) outputComponent.setExpanded(true);
    this.shellOutputStreams.set(commandId, { entry: outputEntry, component: outputComponent });
    this.state.transcriptEntries.push(outputEntry);
    markTranscriptComponent(outputComponent, outputEntry);
    this.state.transcriptContainer.addChild(outputComponent);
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
        this.programStatus.failRequest(message);
        this.showError(
          t({ en: `Shell command failed: ${message}`, zh: `Shell 命令执行失败：${message}` }),
        );
      },
    );
  }

  handleShellOutput(event: { commandId: string; update: { kind: string; text?: string } }): void {
    const stream = this.shellOutputStreams.get(event.commandId);
    if (stream === undefined) return;
    const text = event.update.text ?? '';
    if (text.length === 0) return;
    stream.component.appendOutput(text);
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
          t({
            en: `Failed to cancel shell command: ${formatErrorMessage(error)}`,
            zh: `取消 Shell 命令失败：${formatErrorMessage(error)}`,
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
      return;
    }
    stream.component.finish(stdout, stderr, isError);
    stream.entry.content = formatBashOutputForDisplay(stdout, stderr, isError);
    this.shellOutputStreams.delete(commandId);
    if (this.shellOutputStreams.size === 0) {
      this.programStatus.finishShell();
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
      this.showError(t(LLM_NOT_SET_MESSAGE));
      return;
    }
    let extraction: ReturnType<typeof extractMediaAttachments>;
    if (preExtracted === undefined) {
      const ingestionWait = pendingMediaIngestions(
        text,
        this.imageStore,
        MEDIA_INGESTION_SUBMIT_WAIT_MS,
      );
      if (ingestionWait !== undefined) await ingestionWait;
    }
    try {
      extraction = preExtracted ?? extractMediaAttachments(text, this.imageStore);
      if (preExtracted !== undefined) {
        const parts = refreshExpiringImageFileRefs(
          extraction.parts,
          extraction.imageAttachmentIds,
          this.imageStore,
        );
        if (parts !== extraction.parts) extraction = { ...extraction, parts };
      }
    } catch (error) {
      this.showError(
        t({
          en: `Failed to prepare media attachment: ${formatErrorMessage(error)}`,
          zh: `处理媒体附件失败：${formatErrorMessage(error)}`,
        }),
      );
      return;
    }
    const stagingLease = this.staging.create(
      [...new Set([...extraction.imageAttachmentIds, ...extraction.videoAttachmentIds])],
      [],
      'user',
      extraction.hasMedia ? randomUUID() : undefined,
    );
    if (!this.validateMediaCapabilities(extraction)) {
      this.staging.recall(stagingLease);
      return;
    }
    if (this.cacheHint.maybeInterceptOnSubmit(text, extraction)) {
      this.staging.defer(stagingLease);
      return;
    }
    let session = this.session;
    if (session === undefined) {
      session = await this.ensureSession();
      if (session === undefined) {
        this.staging.recall(stagingLease);
        return;
      }
    }
    if (extraction.hasMedia) {
      this.sendMessage(session, text, {
        hasMedia: true,
        parts: extraction.parts,
        imageAttachmentIds: extraction.imageAttachmentIds,
        videoAttachmentIds: extraction.videoAttachmentIds,
        lease: stagingLease,
      }, delivery);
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
    if (this.btwPanelController.sendUserInput(text, activations)) return;
    if (this.state.appState.model.trim().length === 0) {
      this.showError(t(LLM_NOT_SET_MESSAGE));
      return;
    }
    const originatingSession = this.session;
    const mediaGeneration = this.imageStore.generation;
    let extraction: ExtractionResult;
    if (preExtracted === undefined) {
      const ingestionWait = pendingMediaIngestions(
        text,
        this.imageStore,
        MEDIA_INGESTION_SUBMIT_WAIT_MS,
      );
      if (ingestionWait !== undefined) await ingestionWait;
      if (
        (originatingSession !== undefined && this.session !== originatingSession) ||
        this.imageStore.generation !== mediaGeneration
      ) {
        this.showError(
          t({
            en: 'Session changed while preparing media attachment; skill prompt not sent.',
            zh: '处理媒体附件时会话已切换，技能提示词没有发送。',
          }),
        );
        return;
      }
    }
    try {
      extraction = preExtracted ?? extractMediaAttachments(text, this.imageStore);
      if (
        preExtracted?.mediaGeneration !== undefined &&
        preExtracted.mediaGeneration !== this.imageStore.generation
      ) {
        extraction = { ...preExtracted, imageAttachmentIds: [], videoAttachmentIds: [] };
      }
    } catch (error) {
      this.showError(
        t({
          en: `Failed to prepare media attachment: ${formatErrorMessage(error)}`,
          zh: `处理媒体附件失败：${formatErrorMessage(error)}`,
        }),
      );
      return;
    }
    if (!this.validateMediaCapabilities(extraction)) {
      this.staging.releaseRecalled([
        ...extraction.imageAttachmentIds, ...extraction.videoAttachmentIds,
      ]);
      return;
    }
    if (this.cacheHint.maybeInterceptOnSubmit(text, extraction, activations)) return;
    let session = this.session;
    if (session === undefined) {
      session = await this.ensureSession();
      if (session === undefined) {
        this.staging.releaseRecalled([
          ...extraction.imageAttachmentIds, ...extraction.videoAttachmentIds,
        ]);
        return;
      }
    }
    const enqueueOptions: EnqueueMessageOptions = {
      parts: extraction.hasMedia ? extraction.parts : undefined,
      imageAttachmentIds: extraction.imageAttachmentIds,
      videoAttachmentIds: extraction.videoAttachmentIds,
      mediaSnapshots: extraction.mediaSnapshots,
      inlineSkillActivations: activations,
    };
    if (delivery === 'steer-draft' && this.trySteerDraft(session, text, enqueueOptions)) {
      this.state.ui.requestRender();
      return;
    }
    if (
      this.deferUserMessages ||
      this.steeringQueuedMessages.size > 0 ||
      this.state.appState.streamingPhase !== 'idle' ||
      this.state.appState.isCompacting
    ) {
      this.enqueueMessage(text, enqueueOptions);
      this.updateQueueDisplay();
      this.state.ui.requestRender();
      return;
    }
    this.beginSessionRequest();
    this.runInlineSkillActivations(session, text, activations, extraction);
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
          activation.args, this.imageStore, 'plain', mediaSnapshots,
        );
        this.imageStore.retainFileIds(rewrite.videoAttachmentIds);
        prepared.skills.push({ name: activation.skillName, path: activation.path, args: rewrite.text });
        prepared.mediaAttachmentIds.push(
          ...new Set([...rewrite.imageAttachmentIds, ...rewrite.videoAttachmentIds]),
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
    extraction: ReturnType<typeof extractMediaAttachments>,
    occupiedRetry = false,
  ): void {
    let prepared: PreparedSkillActivations | undefined;
    let input: string | readonly PromptPart[];
    try {
      prepared = this.prepareSkillActivations(activations, extraction.mediaSnapshots);
      input = extraction.hasMedia
        ? omitExpiredVideoFileRefs(extraction.parts, prepared.cachedVideos)
        : text;
    } catch (error) {
      if (prepared !== undefined) this.releaseSkillArgumentMedia(prepared);
      this.staging.releaseMedia([
        ...extraction.imageAttachmentIds, ...extraction.videoAttachmentIds,
      ], []);
      this.failSessionRequest(t({
        en: `Failed to prepare media attachment: ${formatErrorMessage(error)}`,
        zh: `处理媒体附件失败：${formatErrorMessage(error)}`,
      }));
      return;
    }
    const stagingLease = this.staging.create(
      [
        ...new Set([...extraction.imageAttachmentIds, ...extraction.videoAttachmentIds]),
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
    const promptId = randomUUID();
    this.promptBeforeTurn = { promptId, cancelRequested: false };
    this.latestPromptEntries = { promptId, entries: [entry] };
    const request = this.trackPendingEntries(
      [entry],
      session.promptWithSkills(input, skills, { promptId }),
    );
    this.staging.trackDispatch(stagingLease, request, (error) => {
      const recovered = this.handlePromptConflict({
        session,
        error,
        entries: [entry],
        retried: occupiedRetry,
        retry: () => {
          this.runInlineSkillActivations(session, text, activations, extraction, true);
        },
        restore: () => {
          this.staging.releaseRecalled([
            ...extraction.imageAttachmentIds,
            ...extraction.videoAttachmentIds,
          ]);
          this.restoreInputText(text, activations);
        },
      });
      if (recovered) {
        this.staging.defer(stagingLease);
        return;
      }
      if (this.handlePreAdmissionRejection(error, promptId, [entry])) return;
      if (this.session === session && stagingLease !== undefined && stagingLease.turnId === undefined) {
        this.staging.defer(stagingLease);
        for (const id of stagingLease.mediaAttachmentIds) this.staging.releaseRecalled([id]);
        this.staging.releaseMedia([], stagingLease.paths);
      }
      this.handleSkillActivationError(session, error);
    });
  }

  private handleSkillActivationError(session: Session, error: unknown): void {
    if (this.session !== session) return;
    const message = t({
      en: `Skill activation failed: ${formatErrorMessage(error)}`,
      zh: `激活技能失败：${formatErrorMessage(error)}`,
    });
    if (this.streamingUI.getTurnContext().turnId === undefined) this.failSessionRequest(message);
    else this.showError(message);
  }

  validateMediaCapabilities(extraction: {
    hasMedia: boolean;
    imageAttachmentIds: readonly number[];
    videoAttachmentIds: readonly number[];
    imageSnapshots?: readonly unknown[];
    mediaSnapshots?: readonly MediaAttachment[];
  }): boolean {
    if (!extraction.hasMedia) return true;
    if (
      (extraction.imageAttachmentIds.length > 0 || (extraction.imageSnapshots?.length ?? 0) > 0) &&
      !this.supportsCurrentModelCapability('image_in')
    ) {
      this.showError(
        t({ en: 'Current model does not support image input.', zh: '当前模型不支持图片输入。' }),
      );
      return false;
    }
    if (
      (extraction.videoAttachmentIds.length > 0 ||
        extraction.mediaSnapshots?.some((snapshot) => snapshot.kind === 'video')) &&
      !this.supportsCurrentModelCapability('video_in')
    ) {
      this.showError(
        t({ en: 'Current model does not support video input.', zh: '当前模型不支持视频输入。' }),
      );
      return false;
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
      this.inputHistoryEntries = entries.toReversed().filter((entry, index, all) =>
        index === 0 || !inputHistoryEntryEquals(entry, all[index - 1])
      );
      this.trimInputHistoryEntries();
      this.lastHistoryEntry = entries.at(-1);
    } catch {}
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
    if (inputHistoryEntryEquals(entry, this.inputHistoryEntries[0])) this.inputHistoryEntries[0] = entry;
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
      nextIndex = direction === -1
        ? Math.min(this.inputHistoryRecallIndex + 1, this.inputHistoryEntries.length - 1)
        : Math.max(this.inputHistoryRecallIndex - 1, 0);
    } else {
      const target = content.trim();
      const start = direction === -1 ? Math.max(this.inputHistoryRecallIndex + 1, 0) : 0;
      const end = direction === -1
        ? this.inputHistoryEntries.length
        : Math.max(this.inputHistoryRecallIndex, 0);
      nextIndex = -1;
      for (let i = start; i < end; i++) {
        if (this.inputHistoryEntries[i]!.content.trim() === target) {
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
    if (this.state.queuedMessages.length === 0) {
      const scheduled = this.state.scheduledCompaction;
      if (scheduled === undefined) return undefined;
      this.state.scheduledCompaction = undefined;
      void this.session?.cancelCompaction().catch(() => {});
      return {
        text: '/compact' + (scheduled.instruction !== undefined ? ` ${scheduled.instruction}` : ''),
        agentId: this.harness.interactiveAgentId,
      };
    }
    const last = this.state.queuedMessages.at(-1)!;
    if (this.steeringQueuedMessages.has(last)) return undefined;
    this.state.queuedMessages = this.state.queuedMessages.slice(0, -1);
    this.staging.releaseRecalled(
      isPromptQueuedMessage(last)
        ? [...(last.imageAttachmentIds ?? []), ...(last.videoAttachmentIds ?? [])]
        : [],
    );
    if (isPromptQueuedMessage(last)) {
      for (const { commandName, path, start } of skillVariantPathsForInput(last.text, last.inlineSkillActivations ?? [], this.skillCommandMap)) {
        this.skillVariantPaths.set(start, { commandName, path });
      }
    }
    return last;
  }

  recallStashedMedia(extraction: ExtractionResult | undefined): void {
    if (extraction === undefined) return;
    this.staging.releaseRecalled([
      ...extraction.imageAttachmentIds,
      ...extraction.videoAttachmentIds,
    ]);
  }

  private enqueueMessage(
    text: string,
    options?: EnqueueMessageOptions,
    mode?: 'prompt' | 'bash',
  ): void {
    const item =
      mode === 'bash'
        ? { text, agentId: this.harness.interactiveAgentId, mode }
        : this.toQueuedMessage(text, options);
    this.state.queuedMessages.push(item);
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
      mode: undefined,
      mediaSnapshots: options?.mediaSnapshots,
      inlineSkillActivations: options?.inlineSkillActivations,
      holdUntilTurnEnds: options?.holdUntilTurnEnds,
    };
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

  private handlePreAdmissionRejection(
    error: unknown,
    promptId: string | undefined,
    entries: readonly TranscriptEntry[],
  ): boolean {
    const blocked = isPromptBlockedRejection(error);
    const aborted = error instanceof Error && error.name === 'AbortError';
    if (!blocked && !aborted) return false;
    if (promptId !== undefined && this.promptBeforeTurn?.promptId === promptId) {
      this.promptBeforeTurn = undefined;
    }
    if (promptId !== undefined && this.latestPromptEntries?.promptId === promptId) {
      this.latestPromptEntries = undefined;
    }
    this.removeTranscriptEntries(entries);
    if (this.streamingUI.getTurnContext().turnId === undefined) {
      this.streamingUI.timeline.turnEnded();
      this.streamingUI.setTurnId(undefined);
      this.programStatus.failRequest(blocked ? formatErrorMessage(error) : t(TURN_INTERRUPTED_BY_USER_NOTICE));
      this.setAppState({ streamingPhase: 'idle' });
      this.resetLivePane();
    }
    if (blocked) this.showStatus(t(PROMPT_HOOK_BLOCKED_TURN_STOPPED_NOTICE), 'error');
    if (aborted) this.showStatus(t(TURN_INTERRUPTED_BY_USER_NOTICE), 'error');
    return true;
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
    if (item.inlineSkillActivations !== undefined && item.inlineSkillActivations.length > 0) {
      const refreshed =
        item.parts === undefined
          ? []
          : [
              ...refreshExpiringImageFileRefs(
                item.parts,
                item.imageAttachmentIds ?? [],
                this.imageStore,
              ),
            ];
      const extraction: ExtractionResult = {
        parts: refreshed,
        hasMedia: refreshed.length > 0,
        imageAttachmentIds: item.imageAttachmentIds !== undefined ? [...item.imageAttachmentIds] : [],
        videoAttachmentIds: item.videoAttachmentIds !== undefined ? [...item.videoAttachmentIds] : [],
        imageSnapshots: [],
        mediaSnapshots: item.mediaSnapshots,
      };
      this.beginSessionRequest();
      this.runInlineSkillActivations(session, item.text, item.inlineSkillActivations, extraction);
      return;
    }
    const parts =
      item.parts === undefined
        ? undefined
        : refreshExpiringImageFileRefs(
            item.parts,
            item.imageAttachmentIds ?? [],
            this.imageStore,
          );
    this.harness.withInteractiveAgent(item.agentId ?? MAIN_AGENT_ID, () => {
      this.sendMessageInternal(session, item.text, {
        parts,
        imageAttachmentIds: item.imageAttachmentIds,
        videoAttachmentIds: item.videoAttachmentIds,
        occupiedRetry: item.occupiedRetry,
      });
    });
  }

  handleTurnStarted(event: TurnStartedEvent): void {
    this.promptPredictionController.handleTurnStarted();
    this.staging.handleTurnStarted(event);
    this.surveyController.notifyTurnStarted(event.origin);
    this.programStatus.beginTurn(event.origin);
  }

  handleTurnEnded(event: TurnEndedEvent): void {
    this.staging.handleTurnEnded(event);
    this.surveyController.notifyTurnEnded(event.requestId);
    this.programStatus.finishTurn(event);
    this.state.footer.refreshGitStatus();
    void this.refreshContextUsage();
    if (event.reason === 'completed') void this.maybeAutoGenerateSessionTitle();
  }

  private async refreshContextUsage(): Promise<void> {
    const session = this.session;
    if (session === undefined) return;
    const status = await session.getStatus().catch(() => undefined);
    if (status === undefined || this.session !== session) return;
    this.setAppState({
      contextTokens: status.contextTokens,
      maxContextTokens: status.maxContextTokens,
      contextUsage: status.contextUsage,
    });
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
    } catch {}
  }

  recallStagingMedia(mediaAttachmentIds: readonly number[]): void {
    this.staging.releaseRecalled(mediaAttachmentIds);
  }

  requestQueuedGoalPromotion(): void {
    this.sessionEventHandler.requestQueuedGoalPromotion();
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
    this.beginSessionRequest();

    const sdkInput = options?.parts ?? input;
    const stagingIds = [
      ...(options?.imageAttachmentIds ?? []),
      ...(options?.videoAttachmentIds ?? []),
    ];
    const stagingLease =
      options?.lease ??
      this.staging.create(
        [...new Set(stagingIds)],
        [],
        'user',
        stagingIds.length > 0 ? randomUUID() : undefined,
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
    const recoverFromConflict = (error: unknown): boolean => {
      const recovered = this.handlePromptConflict({
        session,
        error,
        entries: [entry],
        retried: options?.occupiedRetry === true,
        retry: resend,
        restore: restoreInput,
      });
      if (recovered) this.staging.defer(stagingLease);
      return recovered;
    };
    if (goalActive) {
      const request = this.trackPendingEntries(
        [entry],
        (() => {
          this.notePendingSteer([entry], sdkInput, submissionId);
          if (!this.turnCanAcceptSteer()) this.setSteerEntriesPending([entry], false);
          const steered = submissionId === undefined
            ? session.steer(sdkInput)
            : session.steer(sdkInput, { promptId: submissionId });
          return steered.then((result) => {
            this.applySteerSubmission([entry], result);
          });
        })(),
      );
      void request.then(
        () => {
          if (this.session === session) this.programStatus.markUserSteer();
        },
        () => {},
      );
      this.staging.trackDispatch(stagingLease, request, (error) => {
        this.releaseSteerEntries([entry]);
        if (recoverFromConflict(error)) return;
        if (this.handlePreAdmissionRejection(error, submissionId, [entry])) return;
        if (this.session === session) {
          this.failSessionRequest(
            t({
              en: `Failed to steer: ${formatErrorMessage(error)}`,
              zh: `插入当前回合失败：${formatErrorMessage(error)}`,
            }),
          );
        }
      });
      return;
    }
    const promptId = submissionId ?? randomUUID();
    this.promptBeforeTurn = { promptId, cancelRequested: false };
    this.latestPromptEntries = { promptId, entries: [entry] };
    const request = this.trackPendingEntries(
      [entry],
      session.prompt(sdkInput, { promptId }),
    );
    this.staging.trackDispatch(stagingLease, request, (error) => {
      if (recoverFromConflict(error)) return;
      if (this.handlePreAdmissionRejection(error, promptId, [entry])) return;
      if (this.session === session) {
        if (this.promptBeforeTurn?.promptId === promptId) this.promptBeforeTurn = undefined;
        this.removeTranscriptEntries([entry]);
        this.failSessionRequest(
          t({
            en: `Failed to send: ${formatErrorMessage(error)}`,
            zh: `发送失败：${formatErrorMessage(error)}`,
          }),
        );
      }
    });
  }

  private trackPendingEntries<T>(
    entries: readonly TranscriptEntry[],
    request: Promise<T>,
  ): Promise<T> {
    for (const entry of entries) this.pendingPromptEntries.add(entry);
    const settle = (): void => {
      for (const entry of entries) this.pendingPromptEntries.delete(entry);
    };
    void request.then(settle, settle);
    return request;
  }

  private handlePromptConflict(args: {
    session: Session;
    error: unknown;
    entries?: readonly TranscriptEntry[];
    retried: boolean;
    retry: () => void;
    restore: () => void;
  }): boolean {
    const { session, error, entries, retried, retry, restore } = args;
    if (this.session?.id !== session.id || !isSessionOccupiedError(error)) return false;
    this.streamingUI.timeline.turnEnded();
    this.streamingUI.setTurnId(undefined);
    if (entries !== undefined) this.removeTranscriptEntries(entries);
    this.setAppState({ streamingPhase: 'idle' });
    this.resetLivePane();
    showSessionOccupancyPrompt(this, { session, error, retried, retry, restore });
    return true;
  }

  private async refreshAfterStaleReload(session: Session): Promise<void> {
    if (this.session !== session) return;
    const pending = this.state.transcriptEntries.filter((entry) =>
      this.pendingPromptEntries.has(entry),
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
        ? ((await this.harness.resolveWorkLocation(session.workDir).catch(() => undefined)) ??
          fallback)
        : fallback;
      if (this.session === session) {
        await this.applyWorkLocation(location, {
          resolveEnvironment: exists,
          environmentId: 'local',
        });
      }
    }
    await this.reloadCurrentSessionView(
      session,
      t({ en: 'Loaded updates from another client.', zh: '已加载其他客户端的更新。' }),
      { replayHistory: true },
    );
    this.syncAdditionalDirs(session);
    for (const entry of pending) this.appendTranscriptEntry(entry);
    this.track('session_stale_reload');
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
        t({
          en: `Failed to prepare media attachment: ${formatErrorMessage(error)}`,
          zh: `处理媒体附件失败：${formatErrorMessage(error)}`,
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
        const recovered = this.handlePromptConflict({
          session,
          error,
          retried: occupiedRetry,
          retry: () => {
            this.activatePluginCommand(session, pluginId, commandName, args, true);
          },
          restore: () => {
            this.staging.releaseRecalled(rewrite.imageAttachmentIds);
            this.restoreInputText(`/${pluginId}:${commandName}${args.length > 0 ? ` ${args}` : ''}`);
          },
        });
        if (recovered) {
          this.staging.defer(stagingLease);
          return;
        }
        this.failSessionRequest(
          t({
            en: `Command "${pluginId}:${commandName}" failed: ${formatErrorMessage(error)}`,
            zh: `命令「${pluginId}:${commandName}」执行失败：${formatErrorMessage(error)}`,
          }),
        );
      },
    );
  }

  private sendMessage(
    session: Session,
    input: string,
    options?: SendMessageOptions,
    delivery: FollowUpDelivery = 'default',
  ): void {
    if (delivery === 'steer-draft' && this.trySteerDraft(session, input, options)) return;
    if (
      delivery !== 'queue' &&
      this.canSteerQueueIntoRunningTurn() &&
      this.state.queuedMessages.every(isSteerableQueuedMessage)
    ) {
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
      this.staging.defer(options?.lease);
      this.enqueueMessage(input, delivery === 'queue' ? { ...options, holdUntilTurnEnds: true } : options);
      return;
    }
    this.sendMessageInternal(session, input, options);
  }

  private canSteerQueueIntoRunningTurn(): boolean {
    const phase = this.state.appState.streamingPhase;
    return (
      (this.state.appState.towerMode || this.streamingUI.isTaskOutputWaitRunning()) &&
      phase !== 'idle' &&
      phase !== 'shell' &&
      !this.deferUserMessages &&
      !this.state.appState.isCompacting
    );
  }

  private trySteerDraft(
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
        const queuedLater = this.state.queuedMessages.findIndex((message) => !queuedBefore.has(message));
        this.state.queuedMessages.splice(
          queuedLater === -1 ? this.state.queuedMessages.length : queuedLater,
          0,
          draft,
        );
        this.track('input_queue');
      }
      this.updateQueueDisplay();
      const queuedDuringSteer = this.state.queuedMessages.some((message) => !queuedBefore.has(message));
      if (outcome === 'steered' && queuedDuringSteer && this.canSteerQueueIntoRunningTurn()) {
        this.steerQueuedMessagesIntoRunningTurn();
      } else {
        this.drainQueueIfIdle();
      }
    });
    return true;
  }

  steerQueuedMessagesIntoRunningTurn(manual = false): void {
    const session = this.session;
    if (session === undefined || this.steeringQueuedMessages.size > 0) return;
    if (this.state.queuedMessageDispatchPending) return;
    if (manual ? !this.canManuallySteer() : !this.canSteerQueueIntoRunningTurn()) return;
    const firstBarrier = this.state.queuedMessages.findIndex(isQueuedCompactionBarrier);
    const beforeBarrier = this.state.queuedMessages.slice(
      0,
      firstBarrier === -1 ? this.state.queuedMessages.length : firstBarrier,
    );
    const batch = beforeBarrier.filter(isPromptQueuedMessage);
    if (
      batch.length === 0 ||
      (!manual && (batch.length !== beforeBarrier.length || !batch.every(isSteerableQueuedMessage)))
    ) {
      return;
    }
    if (manual) this.returnToLatest();
    const pending = [...batch];
    const sendNext = (): void => {
      if (this.deferUserMessages || this.state.appState.isCompacting) return;
      let first = pending.shift();
      while (first !== undefined && !this.state.queuedMessages.includes(first)) first = pending.shift();
      if (first === undefined) {
        this.updateQueueDisplay();
        if (!manual && this.canSteerQueueIntoRunningTurn()) {
          this.steerQueuedMessagesIntoRunningTurn();
        } else {
          this.drainQueueIfIdle();
        }
        return;
      }
      const group = [first];
      if (first.inlineSkillActivations === undefined) {
        while (pending[0] !== undefined && pending[0].inlineSkillActivations === undefined) {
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
        if (message.parts === undefined) return item;
        return {
          ...item,
          parts: refreshExpiringImageFileRefs(
            message.parts,
            message.imageAttachmentIds ?? [],
            this.imageStore,
          ),
        };
      });
      this.steerMessage(session, items, (outcome) => {
        const steered = outcome === 'steered';
        this.queuedSteerRequests.delete(queuedRequest.promptId);
        for (const message of group) this.steeringQueuedMessages.delete(message);
        if (this.session !== session) return;
        if (steered) this.programStatus.markUserSteer();
        if (steered || manual) {
          const done = new Set<QueuedMessage>(group);
          this.state.queuedMessages = this.state.queuedMessages.filter((message) => !done.has(message));
        }
        if (!steered && !queuedRequest.admitted) {
          this.staging.releaseQueued(group.filter((message) => !this.state.queuedMessages.includes(message)));
        }
        this.updateQueueDisplay();
        if (steered || manual) sendNext();
        else this.drainQueueIfIdle();
      }, manual, false, queuedRequest);
    };
    sendNext();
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
      this.state.scheduledCompaction !== undefined ||
      this.state.queuedMessageDispatchPending
    ) {
      return;
    }
    this.drainOneQueuedMessage();
  }

  private turnCanAcceptSteer(): boolean {
    const phase = this.state.appState.streamingPhase;
    return phase !== 'idle' && phase !== 'shell' && !this.state.appState.isCompacting;
  }

  requestCancelBeforeTurn(): void {
    if (this.promptBeforeTurn !== undefined) this.promptBeforeTurn.cancelRequested = true;
  }

  acknowledgePromptSubmitted(promptId: string): void {
    const pending = this.promptBeforeTurn;
    if (pending?.promptId !== promptId || !pending.cancelRequested) return;
    void this.session?.cancel({ promptId }).catch(() => {});
  }

  settlePromptBeforeTurn(promptId: string): boolean {
    if (this.promptBeforeTurn?.promptId !== promptId) return false;
    this.promptBeforeTurn = undefined;
    return true;
  }

  withdrawBlockedPrompt(promptId: string): void {
    const latest = this.latestPromptEntries;
    if (latest?.promptId !== promptId) return;
    this.latestPromptEntries = undefined;
    this.removeTranscriptEntries(latest.entries);
  }

  notePromptTurnStarted(promptId?: string): void {
    if (this.promptBeforeTurn?.promptId !== promptId) return;
    this.promptBeforeTurn = undefined;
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

  acknowledgeSteerDelivery(input: unknown, promptIds?: readonly string[]): void {
    if (promptIds !== undefined && promptIds.length > 0) {
      this.acknowledgeSteerPromptIds(promptIds);
      return;
    }
    this.acknowledgeLegacySteerDelivery(input);
  }

  acknowledgeSteerTurnPrompt(promptId: string | undefined, input: unknown, origin: unknown): void {
    const delivered = promptId === undefined ? false : this.acknowledgeSteerPromptIds([promptId]);
    if (!delivered && isInTurnUserOrigin(origin)) this.acknowledgeLegacySteerDelivery(input);
  }

  acknowledgeSteerTurnStarted(promptId?: string): void {
    if (promptId !== undefined) this.acknowledgeSteerPromptIds([promptId]);
  }

  releaseSteerDelivery(promptId: string): void {
    const batch = this.pendingSteerDeliveries.find((batch) => batch.promptId === promptId);
    if (batch !== undefined) this.releaseSteerEntries(batch.entries);
  }

  private acknowledgeSteerPromptIds(promptIds: readonly string[]): boolean {
    const ids = new Set(promptIds);
    const delivered = this.pendingSteerDeliveries.filter(
      (batch) => batch.promptId !== undefined && ids.has(batch.promptId),
    );
    this.pendingSteerDeliveries = this.pendingSteerDeliveries.filter(
      (batch) => !delivered.includes(batch),
    );
    if (this.pendingSteerDeliveries.length > 0) {
      const deliveredIds = new Set(delivered.map((batch) => batch.promptId));
      for (const id of promptIds) {
        if (!deliveredIds.has(id)) this.consumedSteerPromptIds.add(id);
      }
    }
    for (const batch of delivered) this.setSteerEntriesPending(batch.entries, false);
    if (this.pendingSteerDeliveries.length === 0) this.consumedSteerPromptIds.clear();
    return delivered.length > 0;
  }

  private acknowledgeLegacySteerDelivery(input: unknown): void {
    const { texts, hasMedia } = steerEventParts(input);
    let pending = this.pendingSteerDeliveries;
    const delivered: PendingSteerDelivery[] = [];
    const candidates = steerMatchTexts(texts);
    for (const text of candidates) {
      const step = takeDeliveredSteerBatches(pending, text);
      delivered.push(...step.delivered);
      pending = pending.filter((batch) => !step.delivered.includes(batch));
    }
    if (texts.length === 0 && hasMedia) {
      const index = pending.findIndex((batch) => batch.mediaOnly);
      if (index >= 0) {
        delivered.push(pending[index]!);
        pending = pending.filter((_, item) => item !== index);
      }
    }
    if (delivered.length === 0) return;
    this.pendingSteerDeliveries = pending;
    for (const batch of delivered) this.setSteerEntriesPending(batch.entries, false);
    if (this.pendingSteerDeliveries.length === 0) this.consumedSteerPromptIds.clear();
  }

  private notePendingSteer(
    entries: readonly TranscriptEntry[],
    payload: string | readonly { readonly type: string; readonly text?: string }[],
    promptId?: string,
  ): void {
    const payloadText = steerPayloadText(payload);
    const displayText = entries.map((entry) => entry.content).join('\n\n');
    this.pendingSteerDeliveries.push({
      entries,
      text: payloadText.length > 0 ? payloadText : displayText,
      mediaOnly: payloadText.length === 0,
      ...(promptId === undefined ? {} : { promptId }),
    });
  }

  private applySteerSubmission(
    entries: readonly TranscriptEntry[],
    result: PromptSubmissionResult | undefined,
  ): void {
    if (result === undefined) return;
    const index = this.pendingSteerDeliveries.findIndex(
      (batch) => batch.entries.some((entry) => entries.includes(entry)),
    );
    if (index < 0) return;
    if (result.state === 'blocked' || (result.state === 'running' && !result.steered)) {
      this.releaseSteerEntries(entries);
      return;
    }
    const batch = this.pendingSteerDeliveries[index]!;
    this.pendingSteerDeliveries[index] = { ...batch, promptId: result.promptId };
    if (this.consumedSteerPromptIds.delete(result.promptId)) {
      this.releaseSteerEntries(entries);
      return;
    }
    this.setSteerEntriesPending(entries, true);
  }

  private releaseSteerEntries(entries: readonly TranscriptEntry[]): void {
    const doomed = new Set(entries);
    this.pendingSteerDeliveries = this.pendingSteerDeliveries.filter(
      (batch) => !batch.entries.some((entry) => doomed.has(entry)),
    );
    this.setSteerEntriesPending(entries, false);
    if (this.pendingSteerDeliveries.length === 0) this.consumedSteerPromptIds.clear();
  }

  private resetSteerDeliveries(): void {
    const entries = this.pendingSteerDeliveries.flatMap((batch) => batch.entries);
    this.pendingSteerDeliveries = [];
    this.queuedSteerRequests.clear();
    this.consumedSteerPromptIds.clear();
    this.setSteerEntriesPending(entries, false);
  }

  private setSteerEntriesPending(entries: readonly TranscriptEntry[], pending: boolean): void {
    const targets = new Set(entries);
    for (const entry of entries) {
      if (pending) entry.steerPending = true;
      else delete entry.steerPending;
    }
    for (const child of this.state.transcriptContainer.children) {
      const entry = getTranscriptComponentEntry(child);
      if (entry === undefined || !targets.has(entry)) continue;
      if (child instanceof UserMessageComponent) child.setSteerPending(pending);
    }
    this.state.transcriptView?.syncSteerPending();
    this.state.ui.requestRender();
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
    let resolvedInput: readonly SteerInputItem[];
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
        const parts =
          prepared === undefined ? item.parts : omitExpiredVideoFileRefs(item.parts, prepared.cachedVideos);
        return { ...item, parts };
      });
    } catch (error) {
      if (prepared !== undefined) this.releaseSkillArgumentMedia(prepared);
      this.showError(
        t({
          en: `Failed to prepare media attachment: ${formatErrorMessage(error)}`,
          zh: `处理媒体附件失败：${formatErrorMessage(error)}`,
        }),
      );
      onSettled?.('failed');
      return;
    }
    const startsNewTurn = this.state.appState.streamingPhase === 'idle';
    if (startsNewTurn) this.beginSessionRequest();
    const skillPromptId =
      prepared === undefined || queuedRequest !== undefined ? queuedRequest?.promptId : randomUUID();
    if (startsNewTurn && skillPromptId !== undefined) {
      this.promptBeforeTurn = { promptId: skillPromptId, cancelRequested: false };
    }
    const steeredEntries: TranscriptEntry[] = input.map((item, index) => ({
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
      sentWithPrevious: index === 0 ? undefined : true,
    }));
    for (const entry of steeredEntries) this.appendTranscriptEntry(entry);
    if (startsNewTurn && skillPromptId !== undefined) {
      this.latestPromptEntries = { promptId: skillPromptId, entries: steeredEntries };
    }
    const mediaAttachmentIds = input.flatMap((item) => [
      ...new Set([...(item.imageAttachmentIds ?? []), ...(item.videoAttachmentIds ?? [])]),
    ]);
    const steerPromptId = skillPromptId ?? (mediaAttachmentIds.length > 0 ? randomUUID() : undefined);
    const stagingLease = this.staging.create(
      [...mediaAttachmentIds, ...(prepared?.mediaAttachmentIds ?? [])],
      prepared?.stagingPaths ?? [],
      'user',
      steerPromptId,
    );
    const dispatch = (items: readonly SteerInputItem[]) => {
      const payload = combineSteerInput(items);
      this.notePendingSteer(steeredEntries, payload, steerPromptId);
      if (!this.turnCanAcceptSteer()) this.setSteerEntriesPending(steeredEntries, false);
      const request = prepared === undefined
        ? steerPromptId === undefined
          ? session.steer(payload)
          : session.steer(payload, { promptId: steerPromptId })
        : session.promptWithSkills(payload, prepared.skills, {
            steerIfActive: true,
            ...(steerPromptId === undefined ? {} : { promptId: steerPromptId }),
          });
      return request.then((result) => {
        this.applySteerSubmission(steeredEntries, result);
      });
    };
    const request = this.trackPendingEntries(
      steeredEntries,
      dispatch(resolvedInput),
    );
    if (onSettled !== undefined) {
      void request.then(
        () => {
          onSettled('steered');
        },
        () => {},
      );
    }
    this.staging.trackDispatch(stagingLease, request, (error) => {
      this.releaseSteerEntries(steeredEntries);
      if (this.session !== session) {
        onSettled?.('failed');
        return;
      }
      const recovered = this.handlePromptConflict({
        session,
        error,
        entries: manual ? undefined : steeredEntries,
        retried: occupiedRetry,
        retry: () => {
          this.steerMessage(session, input, onSettled, manual, true, queuedRequest);
        },
        restore: () => {
          this.staging.releaseRecalled(mediaAttachmentIds);
          const activations: InlineSkillActivation[] = [];
          let offset = 0;
          for (const item of input) {
            activations.push(...rebaseInlineSkillActivations(item.inlineSkillActivations ?? [], offset));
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
      if (this.handlePreAdmissionRejection(error, steerPromptId, steeredEntries)) {
        onSettled?.('failed');
        return;
      }
      const message = t({
        en: `Failed to steer: ${formatErrorMessage(error)}`,
        zh: `插入当前回合失败：${formatErrorMessage(error)}`,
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
      this.state.transcriptContainer.removeChild(child);
      if (hasDispose(child)) child.dispose();
    }
    this.state.transcriptEntries = this.state.transcriptEntries.filter((e) => !doomed.has(e));
    this.state.ui.requestRender();
    this.programResume.refresh();
  }

  setStartupReady(): void {
    this.state.startupState = 'ready';
  }

  clearQueuedMessages(): void {
    const queued = this.state.queuedMessages;
    this.state.queuedMessages = [];
    this.state.scheduledCompaction = undefined;
    this.staging.releaseQueued(queued.filter((message) => !this.steeringQueuedMessages.has(message)));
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

  appendStartupNotice(extra: string): void {
    this.startupNotice = combineStartupNotice(this.startupNotice, extra);
  }

  get backgroundTasks(): ReadonlyMap<string, BackgroundTaskInfo> {
    return this.sessionEventHandler.backgroundTasks;
  }

  handleBackgroundTaskStatus(info: BackgroundTaskInfo): void {
    this.programStatus.updateBackgroundTask(info);
  }

  restoreProgramStatusBackground(tasks: readonly BackgroundTaskInfo[]): void {
    this.programStatus.restoreBackgroundTasks(tasks);
  }

  handleCompactionCancelled(): void {
    this.programStatus.finishCompaction();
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

  setAppState(patch: Partial<AppState>): void {
    if (!hasPatchChanges(this.state.appState, patch)) return;
    const additionalDirsChanged =
      'additionalDirs' in patch &&
      !sameStringArrays(this.state.appState.additionalDirs, patch.additionalDirs ?? []);
    const busyChanged = 'streamingPhase' in patch || 'isCompacting' in patch;
    Object.assign(this.state.appState, patch);
    this.refreshWelcome();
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
    if (busyChanged || 'sessionTitle' in patch) this.programStatus.refresh();
    if (additionalDirsChanged) this.setupAutocomplete();
    this.modelMigration.retry();
    this.tuiModePrompt.retry();
    this.state.ui.requestRender();
  }

  async applyWorkLocation(
    location: WorkLocation,
    options: { readonly resolveEnvironment?: boolean; readonly environmentId?: string } = {},
  ): Promise<void> {
    const workDirChanged = !sameDir(location.cwd, this.state.appState.workDir);
    this.setAppState({
      workDir: location.cwd,
      projectRoot: location.projectRoot,
      isGitRepo: location.isGitRepo,
      worktree: location.worktree,
    });
    if (options.resolveEnvironment !== false) {
      await this.resolveCreationEnvironment(options.environmentId);
    }
    this.setupAutocomplete();
    await this.refreshSkillCommands(this.session);
    if (workDirChanged) {
      this.state.editor.clearHistory();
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

  private async applyWorkLocationOrRollback(
    location: WorkLocation,
    options?: { readonly resolveEnvironment?: boolean; readonly environmentId?: string },
  ): Promise<boolean> {
    const previous = this.currentWorkLocation();
    try {
      await this.applyWorkLocation(location, options);
      return true;
    } catch (error) {
      await this.applyWorkLocation(previous, {
        resolveEnvironment:
          options?.resolveEnvironment === false ? false : await isDirectoryAsync(previous.cwd),
        environmentId: options?.environmentId,
      }).catch(() => {});
      this.showError(formatErrorMessage(error));
      return false;
    }
  }

  startSessionAt(location: WorkLocation): Promise<boolean> {
    return this.programResume.runHeld(async () => {
      await this.waitForSessionAssembly();
      const previous = this.currentWorkLocation();
      const replaced = this.session;
      if (replaced === undefined && !sameDir(previous.cwd, location.cwd)) {
        this.resolveStartupPathsForLocationChange(previous.cwd);
      }
      if (!(await this.applyWorkLocationOrRollback(location, { environmentId: 'local' }))) return false;
      if (replaced === undefined) return true;
      await this.createNewSession({ environmentId: 'local' });
      if (this.session !== replaced) return true;
      await this.applyWorkLocation(previous, {
        resolveEnvironment: await isDirectoryAsync(previous.cwd),
        environmentId: 'local',
      }).catch(() => {});
      return false;
    });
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
      throw new Error(
        t({
          en: 'Cannot move the session while history is replaying.',
          zh: '回放会话历史时无法移动会话。',
        }),
      );
    }
    if (streamingPhase !== 'idle' || isCompacting || this.sessionReplacementInFlight) {
      throw new Error(
        t({
          en: 'Cannot move the session while a turn or compaction is running.',
          zh: '生成回复或压缩上下文时无法移动会话。',
        }),
      );
    }
    if (this.state.queuedMessages.length > 0) {
      throw new Error(
        t({
          en: 'Cannot move the session while queued messages are waiting.',
          zh: '还有排队的消息时无法移动会话。',
        }),
      );
    }
    for (const info of this.backgroundTasks.values()) {
      if (info.status === 'running') {
        throw new Error(
          t({
            en: 'Cannot move the session while background tasks are running. Wait for them to finish or choose Start new.',
            zh: '后台任务运行时无法移动会话。等任务结束，或选择「新建会话」。',
          }),
        );
      }
    }
    const active = this.session;
    if (active !== undefined && !active.isClosed && (await active.getCronTasks()).tasks.length > 0) {
      throw new Error(
        t({
          en: 'Cannot move the session while scheduled tasks are active. Cancel them first or choose Start new.',
          zh: '还有定时任务时无法移动会话。先取消定时任务，或选择「新建会话」。',
        }),
      );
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
        await this.applyWorkLocation(location, { environmentId: 'local' });
        await this.reloadCurrentSessionView(moved);
        this.syncAdditionalDirs(moved);
      } catch (error) {
        this.session = moved;
        this.registerSessionHandlers(moved);
        if (this.sessionEventUnsubscribe === undefined) {
          this.sessionEventHandler.startSubscription();
        }
        this.showError(
          t({
            en: `Moved session, but failed to refresh view: ${formatErrorMessage(error)}`,
            zh: `会话已移动，但刷新界面失败：${formatErrorMessage(error)}`,
          }),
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

  requireSession(): Session {
    if (this.session === undefined) {
      throw new Error(t(NO_ACTIVE_SESSION_MESSAGE));
    }
    return this.session;
  }

  async hydrateLazyConfigDefaults(includeModel = true): Promise<void> {
    const { startup } = this.options;
    const config = await this.harness.getConfig({ reload: true });
    await this.resolveCreationEnvironment();
    this.refreshSlashCommandAutocomplete();
    const patch: Partial<AppState> = includeModel
      ? lazyModelSelection(config, startup.model ?? config.defaultModel)
      : {};
    if (!startup.auto && !startup.yolo) {
      patch.permissionMode = config.defaultPermissionMode ?? 'manual';
    }
    patch.configDefaultPlanMode = config.defaultPlanMode === true;
    if (!startup.plan) {
      patch.planMode = config.defaultPlanMode === true;
    }
    if (startup.agentProfile !== undefined) patch.agentProfile = startup.agentProfile;
    this.setAppState(patch);
  }

  private creationEnvironment?: { readonly environmentId: string; readonly cwd?: string };

  private async resolveCreationEnvironment(environmentId?: string): Promise<void> {
    const { startup } = this.options;
    const resolvedEnvironmentId = environmentId ?? startup.environment;
    this.creationEnvironment = await this.harness.resolveSessionEnvironment({
      workDir: this.state.appState.workDir,
      environmentId: resolvedEnvironmentId,
      environmentCwd: resolvedEnvironmentId === 'local' ? undefined : startup.environmentCwd,
    });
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
          t({
            en: `Cannot start a new session on ${binding.environmentId}: the current binding has no working directory`,
            zh: `无法在 ${binding.environmentId} 上开始新会话：当前环境没有绑定工作目录`,
          }),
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
    this.cacheHint.refreshConfigInBackground();
    const model = this.state.appState.model.trim();
    if (model.length === 0) {
      throw new Error(t(LLM_NOT_SET_MESSAGE));
    }
    const explicitPlanMode =
      this.session !== undefined
        ? this.state.appState.planMode
        : this.options.startup.plan && this.state.appState.configDefaultPlanMode !== true;
    const options: MutableCreateSessionOptions = {
      workDir: this.state.appState.workDir,
      model,
      thinking:
        this.session === undefined
          ? this.state.appState.lazySessionThinking
          : this.state.appState.thinkingEffort,
      permission: this.state.appState.permissionMode,
      planMode: explicitPlanMode ? true : undefined,
    };
    const additionalDirs =
      this.session === undefined && this.state.appState.sessionId === '' && !this.hasSessionHistory
        ? (this.resolvedStartupAdditionalDirs ?? this.options.startup.additionalDirs ?? [])
        : (this.session?.summary?.sessionAdditionalDirs ?? this.lastSessionAdditionalDirs);
    if (additionalDirs.length > 0) {
      options.additionalDirs = [...additionalDirs];
    }
    if (bindStartupAgent) {
      if (this.state.appState.agentProfile !== undefined) {
        options.agentProfile = this.state.appState.agentProfile;
      }
      if (this.options.startup.environment !== undefined) {
        options.environmentId = this.options.startup.environment;
        options.environmentCwd = this.options.startup.environmentCwd;
      }
    } else if (inherited !== undefined) {
      options.environmentId = inherited.environmentId;
      options.environmentCwd = inherited.environmentCwd;
    }
    const session = await this.harness.createSession(options);
    return session;
  }

  promptSshPassword(environmentId: string): Promise<string | undefined> {
    return promptSshPassword(this, environmentId);
  }

  async ensureSession(): Promise<Session | undefined> {
    if (this.session === undefined && this.worktreeCreation.busy) {
      this.showStatus(
        t({ en: 'Wait for the worktree to finish setting up.', zh: '工作树还在创建，稍后再试。' }),
      );
      return undefined;
    }
    if (this.ensureSessionPromise !== null) return this.ensureSessionPromise;
    if (this.session !== undefined) return this.session;
    this.ensureSessionPromise = this.lazyCreateSession().finally(() => {
      this.ensureSessionPromise = null;
    });
    return this.ensureSessionPromise;
  }

  async waitForSessionAssembly(): Promise<void> {
    await this.ensureSessionPromise;
    await this.newSessionPromise;
  }

  get sessionReplacementInFlight(): boolean {
    return this.newSessionPromise !== null;
  }

  private async startSessionRuntime(session: Session): Promise<boolean> {
    try {
      await this.activateRuntime();
      await this.syncRuntimeState(session);
      return true;
    } catch (error) {
      this.sessionEventHandler.startSubscription();
      const msg = formatErrorMessage(error);
      this.showError(
        t({ en: `Post-create setup failed: ${msg}`, zh: `会话已创建，但初始化失败：${msg}` }),
      );
      return false;
    }
  }

  private async lazyCreateSession(): Promise<Session | undefined> {
    const releaseResume = this.programResume.hold();
    const environmentId = this.creationEnvironment?.environmentId ?? this.options.startup.environment;
    const progress = environmentId !== undefined && environmentId !== 'local'
      ? this.showProgressSpinner(t({
        en: `Connecting to ${environmentId}…`,
        zh: `正在连接 ${environmentId}…`,
      }))
      : undefined;
    let ready = false;
    try {
      let session: Session;
      try {
        session = await this.createSessionFromCurrentState(true);
      } catch (error) {
        const msg = formatErrorMessage(error);
        this.showError(t({ en: `Failed to start a session: ${msg}`, zh: `开始会话失败：${msg}` }));
        return undefined;
      }
      this.resetSessionRuntime({ keepQueuedMessages: true });
      await this.setSession(session, 0);
      this.setAppState({ sessionId: session.id });
      if (!(await this.startSessionRuntime(session))) return undefined;
      try {
        await this.refreshSkillCommands(session);
        await this.refreshPluginCommands(session);
      } catch {}
      this.sessionEventHandler.startSubscription();
      void this.showSessionWarnings(session);
      if (this.state.appState.lazySessionThinking !== undefined) {
        this.setAppState({ lazySessionThinking: undefined });
      }
      ready = true;
      return session;
    } finally {
      progress?.stop({
        ok: ready,
        label: ready
          ? t({ en: 'Session ready.', zh: '会话已就绪。' })
          : t({ en: 'Session setup failed.', zh: '会话初始化失败。' }),
      });
      releaseResume();
    }
  }

  async setSession(
    session: Session,
    initialUserTurnCount = session.getResumeState()?.agents[MAIN_AGENT_ID]?.userTurnCount,
  ): Promise<void> {
    const previous = this.unloadCurrentSession('switching session');
    if (previous !== undefined && previous !== session) await previous.close();
    if (previous !== undefined) this.staging.releaseAll();
    this.session = session;
    this.hasSessionHistory = true;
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
      towerMode: status.towerMode ?? false,
      contextTokens: status.contextTokens,
      maxContextTokens: status.maxContextTokens,
      contextUsage: status.contextUsage,
      cumulativeTokens:
        status.usage?.total === undefined ? 0 : sumTokenUsage(status.usage.total),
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

  private readonly rejectedStartupModes = { permission: false, plan: false };

  private async applyStartupOverridesToResumedSession(
    session: Session,
    report: (message: string) => void = (message) => this.showError(message),
  ): Promise<void> {
    await this.applyStartupModesToResumedSession(session, report);
    const { model } = this.options.startup;
    if (model === undefined) return;
    try {
      await session.setModel(model);
    } catch (error) {
      report(formatErrorMessage(error));
    }
  }

  private async applyStartupModesToResumedSession(session: Session, report: (message: string) => void): Promise<void> {
    const { startup } = this.options;
    if (startup.auto || startup.yolo) {
      try {
        await session.setPermission(startup.auto ? 'auto' : 'yolo');
      } catch (error) {
        this.rejectedStartupModes.permission = true;
        report(formatErrorMessage(error));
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
      report(formatErrorMessage(error));
    }
  }

  private applyStartupPermissionAndPlanToAppState(): void {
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
    if (previous !== undefined) {
      this.lastSessionAdditionalDirs = previous.summary?.sessionAdditionalDirs ?? [];
    }
    this.sessionEventUnsubscribe?.();
    this.sessionEventUnsubscribe = undefined;
    this.clearReverseRpcPanels();
    previous?.setStaleReloadHandler(undefined);
    previous?.setApprovalHandler(undefined);
    previous?.setQuestionHandler(undefined);
    this.approvalController.cancelAll(reason);
    this.questionController.cancelAll(reason);
    this.resetSteerDeliveries();
    this.session = undefined;
    this.state.swarmModeEntry = undefined;
    this.harness.setTelemetryContext({ sessionId: null });
    this.setAppState({ goal: null, environment: undefined });
    return previous;
  }

  private clearReverseRpcPanels(): void {
    for (const dispose of this.reverseRpcDisposers) {
      dispose();
    }
    this.reverseRpcDisposers.length = 0;
  }

  private registerSessionHandlers(session: Session): void {
    session.setStaleReloadHandler(() => this.refreshAfterStaleReload(session));
    session.setApprovalHandler(
      createApprovalRequestHandler(
        this.approvalController,
        (request, response) => {
          this.appendApprovalTranscriptEntry(request, response);
        },
        () => this.resolveApprovalEnvironment(),
        this.programStatus,
        this.streamingUI.timeline,
        (agentId) => this.sessionEventHandler.subAgentEventHandler.descriptionOf(agentId),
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
    if (requestToken !== this.sessionPickerScopeRequestToken) return undefined;
    const query =
      scope === 'project'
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
    if (requestToken !== this.sessionPickerScopeRequestToken) return undefined;
    const locations = await sessionLocationTags(this.harness, page.items, {
      isCancelled: () => requestToken !== this.sessionPickerScopeRequestToken,
    });
    if (requestToken !== this.sessionPickerScopeRequestToken) return undefined;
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

  async fetchSessions(
    scope: SessionsScope = this.state.sessionsScope,
    requestToken: number = ++this.sessionPickerScopeRequestToken,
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
      log.warn('failed to fetch sessions for picker', { error: String(error) });
      return false;
    } finally {
      if (requestToken === this.sessionPickerScopeRequestToken) {
        this.state.loadingSessions = false;
      }
    }
  }

  private async fetchMoreSessions(
    waitForInFlight = false,
    expectedScope: SessionsScope = this.state.sessionsScope,
    expectedToken: number = this.sessionPickerScopeRequestToken,
  ): Promise<boolean> {
    while (this.sessionsPageFetchInFlight !== undefined) {
      if (!waitForInFlight) return false;
      await this.sessionsPageFetchInFlight;
    }
    if (
      this.state.loadingSessions ||
      expectedToken !== this.sessionPickerScopeRequestToken ||
      expectedScope !== this.state.sessionsScope
    ) {
      return false;
    }
    const cursor = this.state.sessionsNextCursor;
    if (cursor === undefined) return false;
    this.state.sessionsLoadingMore = true;
    this.sessionPickerComponent?.setPaging(true, true);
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
      this.sessionPickerComponent?.appendSessions(result.rows);
      this.sessionPickerComponent?.setPaging(result.nextCursor !== undefined, false);
      return true;
    } catch (error) {
      log.warn('failed to fetch more sessions for picker', { error: String(error) });
      return false;
    } finally {
      if (requestToken === this.sessionPickerScopeRequestToken && scope === this.state.sessionsScope) {
        this.state.sessionsLoadingMore = false;
        this.sessionPickerComponent?.setPaging(this.state.sessionsNextCursor !== undefined, false);
        this.state.ui.requestRender();
      }
    }
  }

  private async drainSessionsForSearch(
    scope: SessionsScope = this.state.sessionsScope,
    requestToken: number = this.sessionPickerScopeRequestToken,
  ): Promise<void> {
    while (
      this.state.sessionsNextCursor !== undefined &&
      !this.state.loadingSessions &&
      requestToken === this.sessionPickerScopeRequestToken &&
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
    this.promptPredictionController.reset();
    this.surveyController.reset();
    this.streamingUI.discardPending();
    this.streamingUI.resetContinuation();
    this.state.terminalState.notificationKeys.clear();
    this.resetSteerDeliveries();
    if (options?.keepQueuedMessages !== true) this.clearQueuedMessages();
    this.programStatus.resetSession();
    this.state.swarmModeEntry = undefined;
    this.streamingUI.resetToolCallState();
    this.streamingUI.resetToolUi();
    this.sessionEventHandler.resetRuntimeState();
    this.tasksBrowserController.close();
    this.btwPanelController.clear();
    this.state.footer.setBackgroundCounts({ bashTasks: 0, agentTasks: 0 });
    this.sessionEventHandler.notifications.clear();
    this.streamingUI.setTurnId(undefined);
    this.setAppState({ mcpServersSummary: null });
    this.streamingUI.setStep(0);
    this.streamingUI.resetLiveText();
    this.updateQueueDisplay();
  }

  private async showResumeOtherWorkDirHint(session: SessionRow): Promise<void> {
    this.hideSessionPicker();
    if (!(await isDirectoryAsync(session.work_dir))) {
      this.showStatus(
        t({
          en: `Selected session's working directory no longer exists:\n  ${session.work_dir}`,
          zh: `所选会话的工作目录已不存在：\n  ${session.work_dir}`,
        }),
        'warning',
      );
      return;
    }
    const command = resumeInDirectoryCommand(session.work_dir, session.id);
    const message =
      t({
        en: 'Current session is in a different working directory.\n  To resume, run:',
        zh: '所选会话在另一个工作目录中。\n  要恢复它，运行',
      }) + command.shown;
    try {
      await copyTextToClipboard(command.clipboard);
      this.showStatus(
        `${message}\n  ${t({ en: 'Command copied to clipboard', zh: '命令已复制到剪贴板' })}`,
        'warning',
      );
    } catch {
      this.showStatus(
        `${message}\n  ${t({ en: 'Failed to copy command to clipboard', zh: '复制命令到剪贴板失败' })}`,
        'warning',
      );
    }
  }

  private resumeSession(
    targetSessionId: string,
    plan?: ResumePlan,
    beforeSwitch?: (session: Session) => Promise<void>,
    additionalDirs?: readonly string[],
  ): Promise<boolean> {
    return this.programResume.runHeld(async () => {
      await this.waitForSessionAssembly();
      if (targetSessionId === this.state.appState.sessionId) {
        this.showStatus(t({ en: 'Already on this session.', zh: '已经在这个会话中。' }));
        return true;
      }
      if (this.state.appState.streamingPhase !== 'idle') {
        this.showError(
          t({
            en: 'Cannot switch sessions while streaming — press Esc or Ctrl-C first.',
            zh: '正在生成回复，无法切换会话。先按 Esc 或 Ctrl-C 中断。',
          }),
        );
        return false;
      }
      if (this.state.appState.isReplaying) {
        this.showError(
          t({
            en: 'Cannot switch sessions while history is replaying.',
            zh: '回放会话历史时无法切换会话。',
          }),
        );
        return false;
      }

      let session: Session;
      try {
        this.showStatus(
          t({ en: `Resuming session ${targetSessionId}…`, zh: `正在恢复会话 ${targetSessionId}…` }),
        );
        session = await this.harness.resumeSession({
          id: targetSessionId,
          additionalDirs,
          replayTurnLimit: REPLAY_FETCH_TURN_LIMIT,
        });
        if (plan?.kind === 'switch') {
          if (
            !(await this.applyWorkLocationOrRollback(plan.location, {
              resolveEnvironment: false,
            }))
          ) {
            await Promise.resolve(session.close?.()).catch(() => {});
            return false;
          }
          await beforeSwitch?.(session);
          await this.switchToSession(session, switchedNotice(plan.location.cwd));
          if (plan.missing) {
            this.showStatus(missingWorkdirNotice(plan.location.cwd), 'warning');
          }
          return true;
        }
        await beforeSwitch?.(session);
        await this.switchToSession(
          session,
          t({ en: `Resumed session (${session.id}).`, zh: `已恢复会话（${session.id}）。` }),
        );
        if (plan?.kind === 'here' && plan.missing) {
          this.showStatus(missingWorkdirNotice(this.state.appState.workDir), 'warning');
        }
      } catch (error) {
        log.error('failed to resume session', {
          sessionId: targetSessionId,
          error,
          details:
            isKimiError(error) && error.code === ErrorCodes.WIRE_VERSION_TOO_LOW
              ? error.details
              : undefined,
        });
        const msg = formatErrorMessage(error);
        this.showError(
          t({
            en: `Failed to resume session ${targetSessionId}: ${msg}`,
            zh: `恢复会话 ${targetSessionId} 失败：${msg}`,
          }),
        );
        return false;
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
      } catch {}
      this.clearTranscriptAndRedraw();
      try {
        await this.sessionReplay.hydrateFromReplay(session);
      } catch (error) {
        const msg = formatErrorMessage(error);
        this.showError(
          t({ en: `Failed to replay session history: ${msg}`, zh: `回放会话历史失败：${msg}` }),
        );
      } finally {
        this.sessionEventHandler.startSubscription();
        void this.refreshEnvironmentSlot(session);
      }
      this.applyResumedSessionState(session);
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
      this.approvalController.cancelAll('reloading session');
      this.questionController.cancelAll('reloading session');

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
        } catch {}
        if (options?.replayHistory === true) {
          this.clearTranscriptView();
          try {
            await this.sessionReplay.hydrateFromReplay(session);
          } catch (error) {
            this.showError(
              t({
                en: `Failed to replay session history: ${formatErrorMessage(error)}`,
                zh: `回放会话历史失败：${formatErrorMessage(error)}`,
              }),
            );
          }
        }
      } finally {
        this.sessionEventHandler.startSubscription();
      }
      this.applyResumedSessionState(session);
      if (statusMessage !== undefined && statusMessage !== '') {
        this.showStatus(statusMessage);
      }
      void this.showSessionWarnings(session);
    });
  }

  private applyResumedSessionState(session: Session | undefined): void {
    const resumeState = session?.getResumeState();
    this.surveyController.seedFromResumedAgents(resumeState?.sessionMetadata.agents ?? {});
    if (resumeState?.warning !== undefined) {
      this.showStatus(
        t({ en: `Warning: ${resumeState.warning}`, zh: `警告：${resumeState.warning}` }),
        'warning',
      );
    }
  }

  async createNewSession(inherited?: {
    readonly environmentId: string;
    readonly environmentCwd?: string;
  }): Promise<void> {
    if (this.state.appState.isReplaying) {
      this.showError(
        t({
          en: 'Cannot start a new session while history is replaying.',
          zh: '回放会话历史时无法开始新会话。',
        }),
      );
      return;
    }
    if (this.newSessionPromise !== null) return this.newSessionPromise;
    this.newSessionPromise = this.assembleNewSession(inherited).finally(() => {
      this.newSessionPromise = null;
      this.modelMigration.retry();
      this.tuiModePrompt.retry();
    });
    return this.newSessionPromise;
  }

  private async fallbackToExistingProjectRootIfMissing(environmentId?: string): Promise<boolean> {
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
    const location =
      (await this.harness.resolveWorkLocation(projectRoot).catch(() => undefined)) ?? {
        cwd: projectRoot,
        projectRoot,
        isGitRepo: this.state.appState.isGitRepo ?? false,
      };
    await this.applyWorkLocation(location, { environmentId: 'local' });
    return true;
  }

  private async assembleNewSession(inherited?: {
    readonly environmentId: string;
    readonly environmentCwd?: string;
  }): Promise<void> {
    const releaseResume = this.programResume.hold();
    const progress = this.showProgressSpinner(
      t({ en: 'Starting a new session…', zh: '正在开始新会话…' }),
    );
    let ready = false;
    try {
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
        this.showError(
          t({ en: `Failed to start a new session: ${msg}`, zh: `开始新会话失败：${msg}` }),
        );
        return;
      }

      this.resetSessionRuntime();
      await this.setSession(session, 0);
      this.setAppState({ sessionId: session.id });
      if (!(await this.startSessionRuntime(session))) return;
      try {
        await this.refreshSkillCommands(this.session);
        await this.refreshPluginCommands(this.session);
      } catch {}
      this.sessionEventHandler.startSubscription();
      this.clearTranscriptAndRedraw();
      this.showStatus(
        t({ en: `Started a new session (${session.id}).`, zh: `已开始新会话（${session.id}）。` }),
      );
      void this.showSessionWarnings(session);
      void this.showConfigWarningsIfAny();
      ready = true;
    } finally {
      progress.stop({
        ok: ready,
        label: ready
          ? t({ en: 'New session ready.', zh: '新会话已就绪。' })
          : t({ en: 'New session setup failed.', zh: '新会话初始化失败。' }),
      });
      releaseResume();
    }
  }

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
          entry.color,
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
        if (entry.goalData?.kind === 'completion') {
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

  appendTranscriptEntry(entry: TranscriptEntry): void {
    this.state.transcriptEntries.push(entry);
    const component = this.createTranscriptComponent(entry);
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
    this.appendTranscriptEntry({
      id: nextTranscriptId(),
      kind: 'status',
      turnId: request.turnId === undefined ? undefined : String(request.turnId),
      renderMode: 'notice',
      content: approvalResultText(request.action, response),
    });
  }

  private refreshWelcome(): void {
    this.state.transcriptContainer.children
      .find((child): child is WelcomeComponent => child instanceof WelcomeComponent)
      ?.refresh();
  }

  private renderWelcome(): void {
    if (
      this.state.transcriptContainer.children.some((child) => child instanceof WelcomeComponent)
    ) {
      return;
    }
    const welcome = new WelcomeComponent(this.state.appState);
    this.state.transcriptContainer.insertChild(0, welcome);
    this.state.transcriptContainer.invalidate();
  }

  private clearTerminalInlineImages(): void {
    if (getCapabilities().images !== 'kitty') return;
    this.state.terminal.write(deleteAllKittyImages());
  }

  private disposeTranscriptChildren(): void {
    for (const child of this.state.transcriptContainer.children) {
      if (hasDispose(child)) child.dispose();
    }
    this.state.transcriptContainer.dispose();
  }

  private clearTranscriptAndRedraw(): void {
    this.staging.deleteStaged(this.imageStore.clear());
    this.clearTranscriptView();
  }

  private clearTranscriptView(): void {
    this.streamingUI.discardPending();
    this.state.transcriptEntries = [];
    this.streamingUI.clearActiveCompaction();
    this.streamingUI.resetLiveText();
    this.streamingUI.resetToolUi();
    this.sessionEventHandler.stopAllMcpServerStatusSpinners();
    this.disposeTranscriptChildren();
    this.state.transcriptContainer.clear();
    this.streamingUI.timeline.reset();
    this.streamingUI.backgroundNotificationTurnIds.clear();
    this.btwPanelController.clear();
    this.clearTerminalInlineImages();
    this.sessionEventHandler.notifications.clear();
    this.renderWelcome();
    this.state.ui.requestRender();
    this.programResume.refresh();
  }

  private isFoldSegmentBoundaryComponent(child: Component): boolean {
    return (
      isTurnBoundaryComponent(child) ||
      child instanceof CronMessageComponent ||
      (child instanceof BackgroundAgentStatusComponent && child.phase !== 'started')
    );
  }

  private trimTranscriptWindow(): boolean {
    if (!TRANSCRIPT_WINDOW_ENABLED || TRANSCRIPT_MAX_TURNS <= 0) return false;
    if (this.state.appState.isReplaying) return false;

    const children = this.state.transcriptContainer.children;
    const backgroundTurnIds = this.streamingUI.backgroundNotificationTurnIds;
    const turns = groupTurns(this.state.transcriptEntries, backgroundTurnIds);

    const toRemove = turnsToTrim(turns, TRANSCRIPT_MAX_TURNS, TRANSCRIPT_HYSTERESIS);
    if (toRemove.size === 0) return false;

    for (const entry of toRemove) {
      if (entry.kind === 'user' && entry.imageAttachmentIds !== undefined) {
        const stagingFileIds = this.imageStore.removeMany(entry.imageAttachmentIds);
        this.staging.deleteStaged(stagingFileIds);
      }
    }

    const retainedTurnIds = new Set<string>();
    const trimmedTurnIds = new Set<string>();
    for (const turn of turns) {
      const target = turn.entries.some((entry) => toRemove.has(entry)) ? trimmedTurnIds : retainedTurnIds;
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
      this.state.transcriptContainer.removeChild(child);
      if (hasDispose(child)) child.dispose();
    }
    this.streamingUI.timeline.forget(
      componentsToRemove.flatMap((child) => (child instanceof ToolCallComponent ? [child.toolCallView.id] : [])),
    );

    this.state.transcriptEntries = this.state.transcriptEntries.filter((e) => !toRemove.has(e));
    return true;
  }

  mergeCurrentTurnSteps(): boolean {
    return this.foldCurrentTurnContent(
      TRANSCRIPT_KEEP_RECENT_STEPS,
      TRANSCRIPT_KEEP_RECENT_ASSISTANT,
    );
  }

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

    let turnStart = -1;
    for (let i = children.length - 1; i >= 0; i--) {
      if (this.isFoldSegmentBoundaryComponent(children[i]!)) {
        turnStart = i;
        break;
      }
    }
    if (turnStart < 0) return false;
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

    const stepMergeCount = keepSteps > 0
      ? Math.max(0, stepIndices.length - keepSteps)
      : 0;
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
      this.streamingUI.getTurnContext().turnId ?? getTranscriptComponentTurnId(children[turnStart]!),
    );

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
    if (TRANSCRIPT_KEEP_RECENT_STEPS <= 0 && TRANSCRIPT_KEEP_RECENT_ASSISTANT_COMPLETED <= 0) return;
    const children = this.state.transcriptContainer.children;

    const boundaries: number[] = [];
    for (let i = 0; i < children.length; i++) {
      if (this.isFoldSegmentBoundaryComponent(children[i]!)) boundaries.push(i);
    }
    if (boundaries.length === 0) return;

    const newChildren: Component[] = [];
    const toDispose: Component[] = [];
    for (let i = 0; i < boundaries[0]!; i++) newChildren.push(children[i]!);

    for (let turn = 0; turn < boundaries.length; turn++) {
      const turnStart = boundaries[turn]!;
      const turnEnd = turn + 1 < boundaries.length ? boundaries[turn + 1]! : children.length;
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

  showStatus(message: string | readonly StatusPart[], color?: ColorToken): void {
    this.state.transcriptContainer.addChild(new StatusMessageComponent(message, color));
    this.state.ui.requestRender();
  }

  showNotice(title: string, detail?: string, detailHref?: string): void {
    this.state.transcriptContainer.addChild(new NoticeMessageComponent(title, detail, detailHref));
    this.state.ui.requestRender();
  }

  exitWithError(message: string): void {
    this.exitError = message;
    void this.stop(1);
  }

  showError(message: string): void {
    this.showStatus(`${t(ERROR_STATUS_PREFIX)}${message}`, 'error');
  }

  showLoginProgressSpinner(label: string): LoginProgressSpinnerHandle {
    return this.showProgressSpinner(label);
  }

  showProgressSpinner(label: string): LoginProgressSpinnerHandle & { dismiss(): void } {
    const tint = (s: string): string => currentTheme.fg('primary', s);
    const spinner = new MoonLoader(this.state.ui, 'braille', tint, label);
    const spacer = new BlankLineComponent();
    this.state.transcriptContainer.addChild(spacer);
    this.state.transcriptContainer.addChild(spinner);
    this.state.ui.requestRender();
    return {
      dismiss: () => {
        spinner.stop();
        this.state.transcriptContainer.removeChild(spacer);
        this.state.transcriptContainer.removeChild(spinner);
        this.state.transcriptContainer.invalidate();
        this.state.ui.requestRender();
      },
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

  beginAuthBlock(): () => void {
    return this.programStatus.beginAuthBlock();
  }

  setAuthRequired(required: boolean): void {
    this.programStatus.setAuthRequired(required);
  }

  showLoginAuthorizationPrompt(auth: DeviceAuthorization): LoginProgressSpinnerHandle {
    openUrl(auth.verificationUriComplete);
    this.state.transcriptContainer.addChild(
      new DeviceCodeBoxComponent({
        title: t({ en: 'Sign in to Kimi Code', zh: '登录 Kimi Code' }),
        url: auth.verificationUriComplete,
        code: auth.userCode,
        hint: t({ en: 'Press Ctrl-C to cancel', zh: '按 Ctrl-C 取消' }),
      }),
    );
    this.state.ui.requestRender();
    const spinner = this.showLoginProgressSpinner(
      t({ en: 'Waiting for authorization…', zh: '正在等待授权…' }),
    );
    return {
      stop: (result) => {
        spinner.stop(result);
      },
      setLabel: (label) => {
        spinner.setLabel(label);
      },
    };
  }

  updateActivityPaneForTranscriptGrouping(): void {
    if (transcriptGroupingActiveIn(this.state)) this.updateActivityPane();
  }

  updateActivityPane(): void {
    const effectiveMode = this.resolveActivityPaneMode();
    const tipKind = loadingTipKind(effectiveMode);
    if (effectiveMode === 'idle' || effectiveMode === 'session' || effectiveMode === 'hidden') {
      this.currentLoadingTip = undefined;
    } else if (
      tipKind !== undefined &&
      (this.currentLoadingTip === undefined || this.currentLoadingTip.kind !== tipKind)
    ) {
      const previousTip = this.currentLoadingTip?.tip;
      this.currentLoadingTip = {
        kind: tipKind,
        tip: pickRandomWorkingTip(previousTip)?.text,
      };
    }
    this.syncTerminalProgress(this.shouldShowTerminalProgress(effectiveMode));
    const placeSpinnerInAgentSwarm = this.shouldPlaceActivitySpinnerInAgentSwarm(effectiveMode);
    const retry = effectiveMode === 'waiting' ? this.state.appState.stepRetry : null;
    const retryKey =
      retry === null ? '' : `${formatStepRetryLabel(retry)}|${formatStepRetryError(retry)}`;
    const hintAt = this.state.transcriptContainer.foldedBashHintAt();
    const showBackgroundHint = hintAt !== undefined && Date.now() >= hintAt;
    const activityModeKey = `${effectiveMode}:${placeSpinnerInAgentSwarm ? 'swarm' : 'pane'}:${retryKey}:${String(showBackgroundHint)}`;

    if (
      activityModeKey === this.lastActivityMode &&
      (effectiveMode === 'waiting' ||
        effectiveMode === 'thinking' ||
        effectiveMode === 'tool' ||
        effectiveMode === 'compacting')
    ) {
      if (placeSpinnerInAgentSwarm) {
        this.syncAgentSwarmActivitySpinner(this.state.activitySpinner?.instance);
      }
      this.syncActivityBackgroundHintTimer(hintAt);
      return;
    }

    this.lastActivityMode = activityModeKey;
    this.state.activityContainer.clear();
    const { timeline } = this.streamingUI;
    const working: SpinnerLabel = (now) => workingLabel(timeline.turn(), instant(now));
    const tip = this.currentLoadingTip?.tip;
    const loadingTip = tip === undefined ? undefined : t(tip);

    switch (effectiveMode) {
      case 'hidden':
        this.activityPane = undefined;
        this.stopActivitySpinner();
        this.syncAgentSwarmActivitySpinner(undefined);
        this.state.ui.requestRender();
        return;
      case 'compacting': {
        const spinner = this.ensureActivitySpinner(
          'braille',
          t({ en: 'Compacting…', zh: '正在压缩上下文…' }),
          (s) => currentTheme.fg('primary', s),
        );
        this.syncAgentSwarmActivitySpinner(undefined);
        this.showActivityPane({
          mode: 'compacting',
          spinner,
          tip: loadingTip,
        });
        break;
      }
      case 'waiting': {
        const stepRetry = this.state.appState.stepRetry;
        const spinner = this.ensureActivitySpinner('moon', waitingSpinnerLabel(stepRetry));
        this.syncAgentSwarmActivitySpinner(placeSpinnerInAgentSwarm ? spinner : undefined);
        if (placeSpinnerInAgentSwarm) {
          this.activityPane = undefined;
          break;
        }
        this.showActivityPane({
          mode: 'waiting',
          spinner,
          tip: stepRetry === null ? loadingTip : undefined,
          detail: stepRetry === null ? undefined : formatStepRetryDetail(stepRetry),
          copyDetail:
            stepRetry === null
              ? undefined
              : () =>
                  copyWithToast(
                    this.state.ui,
                    stripVTControlCharacters(formatStepRetryError(stepRetry)),
                  ),
        });
        break;
      }
      case 'thinking': {
        const spinner = this.ensureActivitySpinner('braille', working, (s) =>
          currentTheme.fg('primary', s),
        );
        this.syncAgentSwarmActivitySpinner(undefined);
        this.showActivityPane({
          mode: 'thinking',
          spinner,
          tip: loadingTip,
        });
        break;
      }
      case 'composing': {
        const spinner = this.ensureActivitySpinner('braille', working, (s) =>
          currentTheme.fg('primary', s),
        );
        this.syncAgentSwarmActivitySpinner(undefined);
        this.showActivityPane({
          mode: 'composing',
          spinner,
          tip: loadingTip,
        });
        break;
      }
      case 'tool': {
        const spinner = this.ensureActivitySpinner('moon');
        this.syncAgentSwarmActivitySpinner(placeSpinnerInAgentSwarm ? spinner : undefined);
        if (placeSpinnerInAgentSwarm) {
          this.activityPane = undefined;
          break;
        }
        this.showActivityPane({
          mode: 'tool',
          spinner,
          tip: loadingTip,
        });
        break;
      }
      case 'idle':
      case 'session': {
        this.activityPane = undefined;
        this.stopActivitySpinner();
        this.syncAgentSwarmActivitySpinner(undefined);
        this.lastTurnRows ??= [new Spacer(1), new LastTurnSummary(timeline)];
        for (const row of this.lastTurnRows) this.state.activityContainer.addChild(row);
        break;
      }
    }
    if (showBackgroundHint && !placeSpinnerInAgentSwarm) {
      const spinner = this.state.activitySpinner?.instance;
      if (spinner?.currentLabel === '') spinner.setLabel(t({ en: 'Working…', zh: '工作中…' }));
      spinner?.setTip(` · ${t(DETACH_HINT_TEXT)}`);
    }
    this.syncActivityBackgroundHintTimer(hintAt);
    this.state.ui.requestRender();
  }

  private showActivityPane(options: ActivityPaneOptions): void {
    if (this.activityPane === undefined) this.activityPane = new ActivityPaneComponent(options);
    else this.activityPane.update(options);
    this.state.activityContainer.addChild(this.activityPane);
  }

  private resolveActivityPaneMode(): EffectiveActivityPaneMode {
    if (this.state.activeDialog === 'session-picker') return 'hidden';
    if (this.state.livePane.pendingApproval !== null) return 'hidden';
    if (this.state.livePane.pendingQuestion !== null) return 'hidden';
    if (this.state.appState.isCompacting) return 'compacting';

    const streamingPhase = this.state.appState.streamingPhase;

    if (streamingPhase === 'shell') return 'waiting';

    if (this.state.livePane.mode === 'idle') {
      if (streamingPhase === 'thinking' || streamingPhase === 'composing') {
        return streamingPhase;
      }
    }

    return this.state.livePane.mode;
  }

  updateQueueDisplay(): void {
    this.programStatus?.refresh();
    const { queueContainer, queuePane, queuedMessages, scheduledCompaction } = this.state;
    if (queuedMessages.length === 0 && scheduledCompaction === undefined) {
      queuePane.scrollBodyToTop();
      queueContainer.clear();
      return;
    }
    queuePane.setOptions({
      messages: queuedMessages,
      scheduledCompaction,
      isCompacting: this.state.appState.isCompacting,
      isStreaming: this.state.appState.streamingPhase !== 'idle',
      canSteerImmediately: !this.deferUserMessages && !this.isSteeringQueuedMessages(),
      availableModels: this.state.appState.availableModels,
    });
    if (queueContainer.children.length === 0) queueContainer.addChild(queuePane);
  }

  private toolOutputExpandHint(): 'expand' | 'collapse' | null {
    if (transcriptGroupingActiveIn(this.state)) return null;
    return this.state.transcriptContainer.toolOutputExpandHint();
  }

  toggleToolOutputExpansion(): void {
    this.state.transcriptContainer.toggleToolOutputExpansion();
  }

  focusNotifyPanel(): boolean {
    return this.sessionEventHandler.notifications.focusPanel();
  }

  private async detachRunningShellCommand(): Promise<void> {
    const next = this.shellOutputStreams.entries().next();
    if (next.done) {
      this.showDetachHint(t({ en: 'No shell command running.', zh: '没有运行中的 Shell 命令。' }));
      return;
    }
    const [commandId, stream] = next.value;
    if (stream.taskId === undefined) {
      this.showDetachHint(
        t({ en: 'Command is still starting — try again.', zh: '命令还在启动，稍后再试。' }),
      );
      return;
    }
    const session = this.session;
    if (session === undefined) return;
    try {
      const info = await session.detachBackgroundTask(stream.taskId);
      if (info === undefined) {
        this.showDetachHint(t({ en: 'Command already finished.', zh: '命令已经结束。' }));
        return;
      }
    } catch (error) {
      this.showError(
        t({
          en: `Failed to move to background: ${formatErrorMessage(error)}`,
          zh: `转到后台失败：${formatErrorMessage(error)}`,
        }),
      );
      return;
    }
    stream.component.finishBackgrounded();
    stream.entry.content = t({ en: 'Moved to background.', zh: '已转到后台。' });
    this.shellOutputStreams.delete(commandId);
    this.showDetachHint(
      t({ en: 'Moved to background. /tasks to view.', zh: '已转到后台。运行 /tasks 查看。' }),
    );
  }

  async detachCurrentForegroundTask(): Promise<void> {
    if (this.shellOutputStreams.size > 0) {
      await this.detachRunningShellCommand();
      return;
    }

    const session = this.session;
    if (session === undefined) {
      this.showError(t(NO_ACTIVE_SESSION_MESSAGE));
      return;
    }

    let tasks: readonly BackgroundTaskInfo[];
    try {
      tasks = await session.listBackgroundTasks();
    } catch (error) {
      this.showError(
        t({
          en: `Failed to list tasks: ${formatErrorMessage(error)}`,
          zh: `获取任务列表失败：${formatErrorMessage(error)}`,
        }),
      );
      return;
    }

    const targets = pickForegroundTasks(tasks);
    if (targets.length === 0) {
      const starting = this.streamingUI.startingForegroundTaskKind();
      if (starting !== undefined) {
        this.showDetachHint(
          starting === 'Agent'
            ? t({ en: 'Task is still starting — try again.', zh: '任务还在启动，稍后再试。' })
            : t({ en: 'Command is still starting — try again.', zh: '命令还在启动，稍后再试。' }),
        );
        return;
      }
      this.showDetachHint(t({ en: 'No foreground task running.', zh: '没有运行中的前台任务。' }));
      return;
    }

    let detached = 0;
    let alreadyFinished = 0;
    let notDetached = 0;
    const missing: string[] = [];
    for (const target of targets) {
      try {
        const info = await session.detachBackgroundTask(target.taskId);
        if (info === undefined) {
          missing.push(target.taskId);
        } else if (info.detached === true) {
          detached++;
        } else if (isTerminalBackgroundTask(info)) {
          alreadyFinished++;
        } else {
          notDetached++;
        }
      } catch (error) {
        this.showError(
          t({
            en: `Failed to detach ${target.taskId}: ${formatErrorMessage(error)}`,
            zh: `将 ${target.taskId} 转到后台失败：${formatErrorMessage(error)}`,
          }),
        );
      }
    }
    if (missing.length > 0) {
      try {
        const latest = await session.listBackgroundTasks();
        const byId = new Map(latest.map((task) => [task.taskId, task]));
        for (const taskId of missing) {
          const task = byId.get(taskId);
          if (task !== undefined && !isTerminalBackgroundTask(task) && task.detached !== true) {
            notDetached++;
          } else {
            alreadyFinished++;
          }
        }
      } catch (error) {
        this.showError(
          t({
            en: `Failed to list tasks: ${formatErrorMessage(error)}`,
            zh: `获取任务列表失败：${formatErrorMessage(error)}`,
          }),
        );
        return;
      }
    }

    let hint: string;
    if (detached === targets.length) {
      hint =
        detached === 1
          ? t({ en: 'Moved 1 task to background.', zh: '已将 1 个任务转到后台。' })
          : t({
              en: `Moved ${detached} tasks to background.`,
              zh: `已将 ${detached} 个任务转到后台。`,
            });
    } else if (detached > 0) {
      hint = t({
        en: `Moved ${detached} of ${targets.length} tasks to background.`,
        zh: `${targets.length} 个任务中有 ${detached} 个已转到后台。`,
      });
    } else if (notDetached > 0) {
      hint =
        notDetached === 1
          ? t({ en: 'Task cannot be moved to background.', zh: '任务无法转到后台。' })
          : t({ en: 'Tasks cannot be moved to background.', zh: '任务无法转到后台。' });
    } else if (alreadyFinished > 0) {
      hint =
        alreadyFinished === 1
          ? t({ en: 'Task already finished.', zh: '任务已经结束。' })
          : t({ en: 'Tasks already finished.', zh: '任务已经结束。' });
    } else {
      return;
    }
    if (detached > 0) hint += t({ en: ' /tasks to view.', zh: '运行 /tasks 查看。' });
    this.showDetachHint(hint);
  }

  private showDetachHint(hint: string): void {
    if (this.detachHintClearTimer !== undefined) {
      clearTimeout(this.detachHintClearTimer);
      this.detachHintClearTimer = undefined;
    }
    this.state.footer.setTransientHint(hint);
    this.detachHintClearTimer = setTimeout(() => {
      this.detachHintClearTimer = undefined;
      if (this.state.footer.getTransientHint() !== hint) return;
      this.state.footer.setTransientHint(null);
      this.state.ui.requestRender();
    }, DETACH_HINT_DISPLAY_MS);
    this.state.ui.requestRender();
  }

  updateEditorBorderHighlight(text?: string): void {
    const trimmed = (text ?? this.state.editor.getText()).trimStart();
    const isBash = this.state.appState.inputMode === 'bash';
    this.state.editor.borderHighlighted =
      this.state.appState.planMode || isBash || trimmed.startsWith('/');
    this.state.ui.requestRender();
  }

  updateGoalLengthWarning(text: string | undefined): void {
    const warning = text === undefined ? undefined : goalObjectiveLengthWarning(text);
    this.state.footer.setWarningHint(warning ?? null);
    this.state.ui.requestRender();
  }

  async applyTheme(themeName: ThemeName, resolved?: ResolvedTheme): Promise<void> {
    const palette = await getColorPalette(themeName === 'auto' ? (resolved ?? 'dark') : themeName);
    currentTheme.setPalette(palette);
    this.setAppState({ theme: themeName });
    this.updateEditorBorderHighlight();
    invalidateThemedContent(this.state);
    this.state.ui.requestRender(true);
  }

  applyLanguage(language: Locale | undefined): void {
    setLocale(language ?? DEFAULT_LOCALE);
    this.lastActivityMode = undefined;
    this.setAppState({ language });
    this.sessionEventHandler.refreshMcpServersSummary();
    this.setupAutocomplete();
    this.updateQueueDisplay();
    this.state.ui.invalidate();
    this.state.ui.requestRender(true);
  }

  refreshTerminalThemeTracking(): void {
    this.stopTerminalThemeTracking();
    this.terminalThemeTrackingDispose = installTerminalThemeTracking(
      this.state.ui,
      (resolved) => {
        void this.applyResolvedAutoTheme(resolved);
      },
      (background) => {
        currentTheme.setTerminalBackground(background);
        this.state.ui.requestRender();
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
    currentTheme.setPalette(palette);
    this.updateEditorBorderHighlight();
    invalidateThemedContent(this.state);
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
    label: SpinnerLabel = '',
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
    this.clearActivityHintTimer();
    if (this.state.activitySpinner !== null) {
      this.state.activitySpinner.instance.stop();
      this.state.activitySpinner = null;
    }
  }

  private syncActivityBackgroundHintTimer(hintAt: number | undefined): void {
    this.clearActivityHintTimer();
    if (hintAt === undefined) return;
    const delay = hintAt - Date.now();
    if (delay <= 0) return;
    this.activityHintTimer = setTimeout(() => {
      this.activityHintTimer = undefined;
      this.updateActivityPane();
    }, delay);
    this.activityHintTimer.unref?.();
  }

  private clearActivityHintTimer(): void {
    if (this.activityHintTimer === undefined) return;
    clearTimeout(this.activityHintTimer);
    this.activityHintTimer = undefined;
  }

  private editorReplacementPanel: (Component & Focusable) | undefined;

  mountEditorReplacement(
    panel: Component & Focusable,
    onDisplaced?: () => void,
    onReplaced?: () => void,
    owner?: ReverseRpcModalOwner,
  ): void {
    const previousOnDisplaced = this.editorReplacementOnDisplaced;
    const previousOnReplaced = this.editorReplacementOnReplaced;
    const previousOwner = this.editorReplacementOwner;
    this.editorReplacementOnDisplaced = onDisplaced;
    this.editorReplacementOnReplaced = onReplaced;
    this.editorReplacementOwner = owner;
    this.surveyController.notifyDisplaced();
    if (this.state.activeDialog === 'model-switch-confirm') this.state.activeDialog = null;
    this.disposeEditorReplacement();
    this.state.editorReplacementMounted = true;
    this.editorReplacementPanel = panel;
    setEditorSlot(this.state, panel);
    if (!this.state.notifyPanel.focused) this.state.ui.setFocus(panel);
    this.state.ui.requestRender();
    previousOnDisplaced?.();
    const continuingSameOwner = owner !== undefined && previousOwner === owner;
    if (!continuingSameOwner) previousOnReplaced?.();
  }

  restoreEditor(): void {
    this.disposeEditorReplacement();
    const onDisplaced = this.editorReplacementOnDisplaced;
    this.editorReplacementOnDisplaced = undefined;
    this.editorReplacementOnReplaced = undefined;
    this.editorReplacementOwner = undefined;
    this.state.editorReplacementMounted = false;
    setEditorSlot(this.state, this.state.editor);
    if (!this.state.notifyPanel.focused) this.state.ui.setFocus(this.state.editor);
    onDisplaced?.();
    this.modelMigration.retry();
    this.tuiModePrompt.retry();
    this.state.ui.requestRender();
  }

  private disposeEditorReplacement(): void {
    const panel = this.editorReplacementPanel;
    this.editorReplacementPanel = undefined;
    if (panel !== undefined && hasDispose(panel)) panel.dispose();
  }

  restoreInputText(text: string, inlineSkillActivations?: readonly InlineSkillActivation[]): void {
    this.skillVariantPaths.clear();
    this.restoreEditor();
    for (const { commandName, path, start } of skillVariantPathsForInput(text, inlineSkillActivations ?? [], this.skillCommandMap)) {
      this.skillVariantPaths.set(start, { commandName, path });
    }
    this.state.editor.setText(text);
    this.updateEditorBorderHighlight(text);
    this.state.ui.requestRender();
  }

  recordSessionActivity(): void {
    this.cacheHint.recordActivity();
  }

  noteCompactionFinished(): void {
    this.programStatus.finishCompaction();
  }

  private async runMigrationScreen(plan: MigrationPlan): Promise<MigrationScreenResult> {
    await getEarlyInput()?.takeWaitingKeys();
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
      this.letStartupPromptAnswer();
    });
    getEarlyInput()?.holdAgain();
    this.restoreEditor();
    if (result.decision === 'never') {
      try {
        writeFileSync(join(this.harness.homeDir, '.skip-migration-from-kimi-cli'), '', 'utf-8');
      } catch {}
    }
    return result;
  }

  private async sessionToResumeHere(): Promise<string | undefined> {
    const { sessionFlag } = this.options.startup;
    if (sessionFlag === undefined || sessionFlag === '') return undefined;
    const session =
      this.startupResume?.target ?? (await this.harness.listSessions({ sessionId: sessionFlag }))[0];
    return session !== undefined && sameDir(session.workDir, this.state.appState.workDir) ? session.id : undefined;
  }

  private async maybeRunWorkspaceTrustPrompt(): Promise<boolean> {
    const workDir = this.state.appState.workDir;
    let sessionId: string | undefined;
    let info: WorkspaceTrustInfo;
    try {
      sessionId = await this.sessionToResumeHere();
      info = await this.harness.getWorkspaceTrustInfo(workDir, {
        sessionId,
        additionalDirs: this.state.appState.additionalDirs,
        environmentId: this.options.startup.environment,
        environmentCwd: this.options.startup.environmentCwd,
      });
    } catch (error) {
      if (isKimiError(error) && error.code === ErrorCodes.SESSION_NOT_FOUND) return false;
      if (isGitBashMissingError(error)) return false;
      throw new Error(
        t({
          en:
            `Could not check whether this project is trusted: ${formatErrorMessage(error)}\n` +
            `The project was not opened. Fix the problem and run kimi again; trust settings are kept in ${this.harness.homeDir}.`,
          zh: `无法确认这个工作区是否受信任：${formatErrorMessage(error)}\n工作区没有打开。解决问题后重新运行 kimi；信任设置保存在 ${this.harness.homeDir}。`,
        }),
        { cause: error },
      );
    }
    if (info.trusted || this.isShuttingDown) {
      return false;
    }
    this.startEventLoop();
    await getEarlyInput()?.takeWaitingKeys();
    const interaction = this.programStatus.startInteraction({
      kind: 'permission',
      message: t({ en: 'Workspace trust required', zh: '需要确认是否信任这个工作区' }),
    });
    let choice: TrustPromptChoice;
    try {
      choice = await new Promise<TrustPromptChoice>((resolve) => {
        this.state.activeDialog = 'trust-prompt';
        this.mountEditorReplacement(
          new TrustPromptComponent({
            info,
            getAvailableRows: () =>
              this.state.terminal.rows - (isViewportTUI(this.state.ui) ? 1 : 0),
            onSelect: (c) => {
              resolve(c);
            },
          }),
        );
        this.letStartupPromptAnswer();
      });
    } finally {
      this.programStatus.endInteraction(interaction);
      getEarlyInput()?.holdAgain();
    }
    this.state.activeDialog = null;
    if (choice !== 'trust') {
      await this.stop();
      return true;
    }
    this.restoreEditor();
    try {
      if (sessionId === undefined) await this.harness.trustWorkspace(workDir);
      else await this.harness.trustWorkspace(workDir, { sessionId });
    } catch {
    }
    return true;
  }

  showHelpPanel(): void {
    this.state.activeDialog = 'help';
    this.mountEditorReplacement(
      new HelpPanelComponent({
        commands: this.getSlashCommands(),
        shortcuts: keyboardShortcuts(
          resolveFollowUpBehavior(this.state.appState.followUpBehavior),
          isKittyProtocolActive(),
          this.state.ui.mode,
        ),
        onClose: () => {
          this.hideHelpPanel();
        },
      }),
    );
  }

  private hideHelpPanel(): void {
    this.state.activeDialog = null;
    this.restoreEditor();
  }

  private sessionPickerOptions: {
    readonly applyStartupModes: boolean;
    readonly closeOnCancel: boolean;
    readonly forwardEditorExit: boolean;
  } = {
    applyStartupModes: false,
    closeOnCancel: false,
    forwardEditorExit: false,
  };
  private sessionPickerScopeRequestToken = 0;
  private sessionPickerComponent: SessionPickerComponent | undefined;
  private sessionsPageFetchInFlight: Promise<boolean> | undefined;

  async showWorktreePanel(): Promise<void> {
    if (this.environmentIdOf(this.state.appState.environment) !== 'local') {
      this.track('worktree_entry_selected', { source: 'slash_command', available: false });
      this.showStatus(
        t({
          en: "Worktrees aren't available for remote environments.",
          zh: '远程环境不支持工作树。',
        }),
        'warning',
      );
      return;
    }
    this.track('worktree_entry_selected', {
      source: 'slash_command',
      available: this.state.appState.isGitRepo ?? false,
    });
    await this.worktreePanel.open();
  }

  async showSessionPicker(): Promise<void> {
    await this.openSessionPicker({
      applyStartupModes: false,
      closeOnCancel: false,
      forwardEditorExit: false,
    });
  }

  private async bootstrapFromPicker(): Promise<void> {
    await this.openSessionPicker({
      applyStartupModes: true,
      closeOnCancel: true,
      forwardEditorExit: true,
    });
  }

  private async openSessionPicker(options: {
    readonly applyStartupModes: boolean;
    readonly closeOnCancel: boolean;
    readonly forwardEditorExit: boolean;
  }): Promise<void> {
    this.sessionPickerOptions = options;
    const requestToken = ++this.sessionPickerScopeRequestToken;
    const loaded = await this.fetchSessions('cwd', requestToken);
    if (!loaded && requestToken !== this.sessionPickerScopeRequestToken) return;
    if (!loaded) {
      this.state.sessionsScope = 'cwd';
      this.state.sessionsNextCursor = undefined;
      this.state.sessions = [];
      this.showError(t({ en: 'Failed to load sessions.', zh: '加载会话失败。' }));
    }
    this.remountSessionPicker();
  }

  private async selectSessionPickerScope(
    nextScope: SessionsScope,
    selectedSessionId: string,
  ): Promise<void> {
    const requestToken = ++this.sessionPickerScopeRequestToken;
    if (!(await this.fetchSessions(nextScope, requestToken))) {
      if (
        requestToken === this.sessionPickerScopeRequestToken &&
        this.state.activeDialog === 'session-picker'
      ) {
        this.sessionPickerComponent?.clearPendingScope();
        this.showError(
          t(
            {
              cwd: { en: 'Failed to load cwd sessions.', zh: '加载当前工作目录的会话失败。' },
              project: { en: 'Failed to load project sessions.', zh: '加载当前工作区的会话失败。' },
              all: { en: 'Failed to load all sessions.', zh: '加载全部会话失败。' },
            }[nextScope],
          ),
        );
      }
      return;
    }
    if (this.state.activeDialog !== 'session-picker') return;
    this.remountSessionPicker(selectedSessionId);
  }

  private remountSessionPicker(initialSelectedSessionId?: string): void {
    this.mountSessionPicker({
      initialSelectedSessionId,
      applyStartupModes: this.sessionPickerOptions.applyStartupModes,
      onCancel: () => {
        this.hideSessionPicker();
        if (this.sessionPickerOptions.closeOnCancel) void this.stop();
      },
      onCtrlC: this.sessionPickerOptions.forwardEditorExit
        ? () => {
            this.state.editor.onCtrlC?.();
          }
        : undefined,
      onCtrlD: this.sessionPickerOptions.forwardEditorExit
        ? () => {
            this.state.editor.onCtrlD?.();
          }
        : undefined,
    });
  }

  hideSessionPicker(): void {
    this.sessionPickerScopeRequestToken += 1;
    this.sessionPickerComponent = undefined;
    this.editorKeyboard.clearPendingExit();
    this.state.activeDialog = null;
    this.restoreEditor();
    this.updateActivityPane();
  }

  private async deleteSessionFromPicker(session: SessionRow): Promise<void> {
    this.sessionPickerScopeRequestToken += 1;
    try {
      await this.waitForSessionAssembly();
      if (session.id === this.state.appState.sessionId && this.session !== undefined) {
        await this.deleteCurrentSessionFromPicker(session);
        return;
      }
      await this.harness.deleteSession(session.id);
      this.state.sessions = this.state.sessions.filter((row) => row.id !== session.id);
      const requestToken = ++this.sessionPickerScopeRequestToken;
      await this.fetchSessions(this.state.sessionsScope, requestToken);
      if (requestToken !== this.sessionPickerScopeRequestToken) return;
      if (this.state.activeDialog !== 'session-picker') return;
      this.remountSessionPicker();
      this.showStatus(t({ en: 'Session deleted.', zh: '会话已删除。' }));
    } catch (error) {
      this.showError(
        t({
          en: `Failed to delete session ${session.id}: ${formatErrorMessage(error)}`,
          zh: `删除会话 ${session.id} 失败：${formatErrorMessage(error)}`,
        }),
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
            t({
              en: `Failed to start a new session: ${formatErrorMessage(inheritError)}`,
              zh: `开始新会话失败：${formatErrorMessage(inheritError)}`,
            }),
          );
          return;
        }
        await this.createNewSession(inherited);
      };
      try {
        await this.closeSession('deleting session');
        await this.harness.deleteSession(session.id);
      } catch (error) {
        const message = t({
          en: `Failed to delete session ${session.id}: ${formatErrorMessage(error)}`,
          zh: `删除会话 ${session.id} 失败：${formatErrorMessage(error)}`,
        });
        try {
          const resumed = await this.harness.resumeSession({
            id: session.id,
            replayTurnLimit: REPLAY_FETCH_TURN_LIMIT,
          });
          await this.switchToSession(
            resumed,
            t({ en: `Resumed session (${resumed.id}).`, zh: `已恢复会话（${resumed.id}）。` }),
          );
        } catch {
          await startReplacement();
        }
        this.showError(message);
        this.hideSessionPicker();
        return;
      }
      await startReplacement();
      this.hideSessionPicker();
    });
  }

  openUndoSelector(): void {
    void slashCommands.handleUndoCommand(this, '');
  }

  private mountSessionPicker(options: {
    readonly onCancel: () => void;
    readonly onCtrlC?: () => void;
    readonly onCtrlD?: () => void;
    readonly initialSelectedSessionId?: string;
    readonly applyStartupModes?: boolean;
  }): void {
    this.state.activeDialog = 'session-picker';
    const pickerScope = this.state.sessionsScope;
    const pickerToken = this.sessionPickerScopeRequestToken;
    const picker = new SessionPickerComponent({
      sessions: this.state.sessions,
      loading: this.state.loadingSessions,
      currentSessionId: this.state.appState.sessionId,
      scope: pickerScope,
      showTabs: this.state.appState.isGitRepo === true,
      layout:
        this.state.dockContainer === undefined
          ? undefined
          : { maxBodyRows: DOCK_SESSION_PICKER_ROWS },
      initialSelectedSessionId: options.initialSelectedSessionId,
      pageSize: SESSION_LIST_PAGE_SIZE,
      hasMore: this.state.sessionsNextCursor !== undefined,
      loadingMore: this.state.sessionsLoadingMore,
      onLoadMore: () => {
        void this.fetchMoreSessions(false, pickerScope, pickerToken);
      },
      onSearchDrain: () => {
        void this.drainSessionsForSearch(pickerScope, pickerToken);
      },
      onSelect: (session: SessionRow) =>
        this.handleSessionPickerSelect(session, options.applyStartupModes === true).catch(
          (error) => {
            this.showError(
              t({
                en: `Failed to apply startup flags: ${formatErrorMessage(error)}`,
                zh: `应用启动参数失败：${formatErrorMessage(error)}`,
              }),
            );
          },
        ),
      onCancel: options.onCancel,
      onCtrlC: options.onCtrlC,
      onCtrlD: options.onCtrlD,
      onSelectScope: (scope: SessionsScope, selectedSessionId: string) => {
        void this.selectSessionPickerScope(scope, selectedSessionId);
      },
      onToggleScope: (selectedSessionId: string) => {
        void this.selectSessionPickerScope(
          this.state.sessionsScope === 'all' ? 'cwd' : 'all',
          selectedSessionId,
        );
      },
      requestRender: () => {
        this.state.ui.requestRender();
      },
      onDeleteRequest: (session: SessionRow) => this.deleteSessionFromPicker(session),
    });
    this.sessionPickerComponent = picker;
    this.mountEditorReplacement(picker);
  }

  private async handleSessionPickerSelect(
    session: SessionRow,
    applyStartupModes: boolean,
  ): Promise<void> {
    this.sessionPickerScopeRequestToken += 1;
    const plan = await planResume(
      this.harness,
      { workDir: session.work_dir, projectWorkDir: session.project_work_dir },
      this.state.appState,
    );
    if (plan.kind === 'other-project') {
      await this.showResumeOtherWorkDirHint(session);
      if (applyStartupModes) await this.stop(0);
      return;
    }

    const rejected: string[] = [];
    const switched = await this.resumeSession(
      session.id,
      plan,
      applyStartupModes
        ? (resumed) => this.applyStartupOverridesToResumedSession(resumed, (message) => rejected.push(message))
        : undefined,
      applyStartupModes
        ? resolveAdditionalDirs(this.options.startup.additionalDirs, this.state.appState.workDir)
        : undefined,
    );
    for (const message of rejected) this.showError(message);
    if (!switched) return;
    if (applyStartupModes) this.applyStartupPermissionAndPlanToAppState();
    this.hideSessionPicker();
  }

  private showApprovalPanel(payload: ApprovalPanelData): void {
    this.patchLivePane({ pendingApproval: { data: payload } });
    this.sessionEventHandler.notifications.setPrompt(true);
    notifyTerminalOnce(this.state, `approval:${payload.id}`, {
      title: t({ en: 'Kimi Code approval required', zh: 'Kimi Code 需要你审批' }),
      body: payload.tool_name,
    });
    const panel = new ApprovalPanelComponent(
      { data: payload },
      (response: ApprovalPanelResponse) => {
        this.approvalController.respond(adaptPanelResponse(response));
      },
      () => {
        this.toggleToolOutputExpansion();
      },
      (block) => {
        this.openApprovalPreview(panel, block);
      },
      {
        layout:
          this.state.dockContainer === undefined ? undefined : { maxBodyRows: DOCK_APPROVAL_ROWS },
        isTerminalFocused: () => this.state.terminalState.focused,
        onFocusUpdates: () => this.focusNotifyPanel(),
      },
    );
    this.activeApprovalPanel = panel;
    this.mountEditorReplacement(panel, undefined, () => {
      this.activeApprovalPanel = undefined;
      this.patchLivePane({ pendingApproval: null });
      this.approvalController.cancelAll('Approval panel displaced', false);
    }, 'approval');
  }

  private resolveApprovalEnvironment(): string | undefined {
    const environment = this.state.appState.environment;
    if (environment === undefined || environment.environmentId === 'local') return undefined;
    return `${environment.type}:${environment.environmentId}`;
  }

  private hideApprovalPanel(): void {
    if (this.approvalPreview !== undefined) this.closeApprovalPreview();
    this.activeApprovalPanel = undefined;
    this.patchLivePane({ pendingApproval: null });
    this.sessionEventHandler.notifications.setPrompt(false);
    this.restoreEditor();
  }

  private openApprovalPreview(panel: ApprovalPanelComponent, block: ApprovalPreviewBlock): void {
    if (this.approvalPreview !== undefined) return;
    const viewer = new ApprovalPreviewViewer(
      {
        block,
        onClose: () => {
          this.closeApprovalPreview();
        },
        requestRender: () => {
          this.state.ui.requestRender();
        },
      },
      this.state.terminal,
    );
    const takeover = beginScreenTakeover(this.state.ui, viewer);
    this.state.ui.setFocus(viewer);
    this.state.ui.requestRender(true);
    this.approvalPreview = { component: viewer, takeover, panel };
  }

  private closeApprovalPreview(): void {
    const preview = this.approvalPreview;
    if (preview === undefined) return;
    this.approvalPreview = undefined;
    endScreenTakeover(this.state.ui, preview.takeover);
    this.state.ui.setFocus(preview.panel);
    this.state.ui.requestRender(true);
  }

  private showQuestionDialog(payload: QuestionPanelData): void {
    this.patchLivePane({ pendingQuestion: { data: payload } });
    this.sessionEventHandler.notifications.setPrompt(true);
    notifyTerminalOnce(this.state, `question:${payload.id}`, {
      title: t({ en: 'Kimi Code needs your answer', zh: 'Kimi Code 需要你回答' }),
      body: payload.questions[0]?.question,
    });
    const dialog = new QuestionDialogComponent(
      { data: payload },
      (response) => {
        if (response.answers.length > 0) this.returnToLatest();
        this.questionController.respond(response);
      },
      6,
      () => {
        this.toggleToolOutputExpansion();
      },
      {
        layout:
          this.state.dockContainer === undefined
            ? undefined
            : { maxBodyRows: DOCK_QUESTION_ROWS },
        isTerminalFocused: () => this.state.terminalState.focused,
        onFocusUpdates: () => this.focusNotifyPanel(),
      },
    );
    this.mountEditorReplacement(dialog, undefined, () => {
      this.patchLivePane({ pendingQuestion: null });
      this.questionController.cancelAll('Question panel displaced', false);
    }, 'question');
  }

  private hideQuestionDialog(): void {
    this.patchLivePane({ pendingQuestion: null });
    this.sessionEventHandler.notifications.setPrompt(false);
    this.restoreEditor();
  }
}

function isSteerableQueuedMessage(message: QueuedMessage): message is QueuedPromptMessage {
  return (
    isPromptQueuedMessage(message) &&
    message.inlineSkillActivations === undefined &&
    message.holdUntilTurnEnds !== true
  );
}

function toSteerInputItem(message: QueuedPromptMessage): SteerInputItem {
  return {
    text: message.text,
    parts: message.parts,
    imageAttachmentIds: message.imageAttachmentIds,
    videoAttachmentIds: message.videoAttachmentIds,
    mediaSnapshots: message.mediaSnapshots,
    inlineSkillActivations: message.inlineSkillActivations,
  };
}

const PROMPT_BLOCKED_CODE = 'prompt.blocked';

function isPromptBlockedRejection(error: unknown): boolean {
  const direct = (error as { readonly code?: unknown } | null | undefined)?.code;
  if (direct === PROMPT_BLOCKED_CODE) return true;
  const details = (error as { readonly details?: { readonly code?: unknown } } | null | undefined)?.details;
  return details?.code === PROMPT_BLOCKED_CODE;
}
