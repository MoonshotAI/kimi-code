import type { DeviceAuthorization } from '@moonshot-ai/kimi-code-oauth';
import type { KimiHarness, Session, ThinkingEffort } from '@moonshot-ai/kimi-code-sdk';
import { TuiAltScreen, type Component, type Focusable } from '@moonshot-ai/pi-tui';

import { t } from '#/i18n';
import type { ColorToken, ThemeName } from '#/tui/theme';

import type { FollowUpDelivery, TuiMode } from '../config';
import { getLlmNotSetMessage } from '../constant/kimi-tui';
import type { AuthFlowController } from '../controllers/auth-flow';
import type { BtwPanelController } from '../controllers/btw-panel';
import type { ModelMigrationController } from '../controllers/model-migration';
import type { StreamingUIController } from '../controllers/streaming-ui';
import type { TasksBrowserController } from '../controllers/tasks-browser';
import { tryHandleDanceCommand } from '../easter-eggs/dance';
import type { TUIState } from '../state';
import type { ResolvedTheme } from '../theme/colors';
import type { TuiModeSwitchResult } from '../tui-renderer';
import type {
  AppState,
  InlineSkillActivation,
  LoginProgressSpinnerHandle,
  ModelSwitchPersistence,
  QueuedMessage,
  TranscriptEntry,
} from '../types';
import { formatErrorMessage } from '../utils/event-payload';
import type { ExtractionResult } from '../utils/image-placeholder';
import { hasUnavailableSessionModel } from '../utils/model-switch';
import { handleLoginCommand, handleLogoutCommand } from './auth';
import { handleBtwCommand } from './btw';
import { handleClipboardCommand } from './clipboard';
import {
  handleAdvisorCommand,
  handleCompactCommand,
  handleEditorCommand,
  handleEffortCommand,
  handleModelCommand,
  handlePlanCommand,
  handleSpecCommand,
  handleSecondaryModelCommand,
  handleThemeCommand,
  showExperimentsPanel,
  showModelPicker,
  showPermissionPicker,
  showSettingsSelector,
} from './config';
import { handleCopyCommand } from './copy';
import { handleCronCommand } from './cron';
import { handleDesktopCommand } from './desktop';
import { handleGoalCommand } from './goal';
import { handleHelloWorldCommand } from './hello-world';
import { handleImportSessionsCommand } from './import-sessions';
import { handleFeedbackCommand, showMcpServers, showStatusReport, showUsage } from './info';
import { handleOperationCommand } from './operation';
import { parseSlashInput } from './parse';
import { handlePluginsCommand } from './plugins';
import { handleProviderCommand } from './provider';
import {
  findBuiltInSlashCommand,
  resolveSlashCommandAvailability,
  type BuiltinSlashCommandName,
} from './registry';
import { handleReloadCommand, handleReloadTuiCommand } from './reload';
import {
  canRestoreSubmittedInput,
  resolveHostUserInput,
  type SlashCommandIntent,
  slashBusyMessage,
  slashCommandBusyReason,
} from './resolve';
import {
  handleExportDebugZipCommand,
  handleExportMdCommand,
  handleForkCommand,
  handleInitCommand,
  handleTitleCommand,
} from './session';
import type { SkillListSession } from './skills';
import { handleSuperagentCommand, type SuperAgentClient } from './superagent';
import { handleSwarmCommand } from './swarm';
import { handleTowerCommand } from './tower';
import { handleUndoCommand } from './undo';
import { handleRemoteControlCommand, handleWebCommand } from './web';
import { handleWorkspaceCommand } from './workspace';
import { handleWorkflowCommand } from './workflow';

// ---------------------------------------------------------------------------
// Re-exports — keep existing consumers working
// ---------------------------------------------------------------------------

export { handleLoginCommand, handleLogoutCommand } from './auth';
export { handleBtwCommand } from './btw';
export { handleCopyCommand } from './copy';
export { handleClipboardCommand } from './clipboard';
export { handleImportSessionsCommand } from './import-sessions';
export { handleDesktopCommand } from './desktop';
import { handleAddDirCommand } from './add-dir';
export { handleAddDirCommand } from './add-dir';
export {
  handleAdvisorCommand,
  handleCompactCommand,
  handleEditorCommand,
  handleEffortCommand,
  handleModelCommand,
  handlePlanCommand,
  handleSpecCommand,
  handleSecondaryModelCommand,
  handleThemeCommand,
  showModelPicker,
  showExperimentsPanel,
  showPermissionPicker,
  showSettingsSelector,
} from './config';
export { handleSwarmCommand } from './swarm';
export { handleHelloWorldCommand } from './hello-world';
export { handleSuperagentCommand } from './superagent';
export { handleTowerCommand } from './tower';
export { handleFeedbackCommand, showMcpServers, showStatusReport, showUsage } from './info';
export { handlePluginsCommand } from './plugins';
export { handleReloadCommand, handleReloadTuiCommand } from './reload';
export { handleGoalCommand } from './goal';
export {
  handleExportDebugZipCommand,
  handleExportMdCommand,
  handleForkCommand,
  handleInitCommand,
  handleTitleCommand,
} from './session';
export { handleUndoCommand } from './undo';
export { handleOperationCommand } from './operation';
export { handleRemoteControlCommand, handleWebCommand } from './web';
export { handleWorkspaceCommand } from './workspace';

// ---------------------------------------------------------------------------
// Host interface
// ---------------------------------------------------------------------------

export interface SlashCommandHost {
  state: TUIState;
  session: Session | undefined;
  readonly harness: KimiHarness;
  cancelInFlight: (() => void) | undefined;
  deferUserMessages: boolean;
  createSuperAgentClient?: () => Promise<SuperAgentClient>;

  setAppState(patch: Partial<AppState>): void;
  resetLivePane(): void;
  showError(msg: string): void;
  showStatus(msg: string, color?: ColorToken): void;
  showNotice(title: string, detail?: string): void;
  appendTranscriptEntry(entry: TranscriptEntry, component?: Component): void;
  replaceTranscriptEntries?(entries: readonly TranscriptEntry[]): void;
  mountTranscriptComponent(entry: TranscriptEntry, component: Component): void;
  track(event: string, props?: Record<string, unknown>): void;
  mountEditorReplacement(panel: Component & Focusable, onDisplaced?: () => void): void;
  beginAuthBlock(): () => void;
  restoreEditor(): void;
  restoreInputText(text: string, inlineSkillActivations?: readonly InlineSkillActivation[]): void;
  refreshSlashCommandAutocomplete(): void;
  /**
   * Rebuild the plugin slash-command list. With no session (v2 session-less
   * startup) this reads the app-global plugin commands instead, so `/plugins`
   * mutations apply before the first session exists.
   */
  refreshPluginCommands(session?: Session): Promise<void>;
  /**
   * Rebuild the skill slash-command list. With no session (v2 session-less
   * startup) this reads the workspace skills instead.
   */
  refreshSkillCommands(session?: SkillListSession): Promise<void>;
  /**
   * Seed appState with the config defaults the v2 engine would apply at
   * createSession time (model, permission, plan mode, thinking effort,
   * context cap). No-op semantics on a live session path: only /reload calls
   * it while still session-less.
   */
  hydrateLazyConfigDefaults(): Promise<void>;

  // Session
  requireSession(): Session;
  /**
   * Lazy-create the session on first use (v2 engine). Returns the existing
   * session, or undefined (with the error already surfaced) when creation
   * fails.
   */
  ensureSession(): Promise<Session | undefined>;
  /** Await in-flight session assembly — lazy creation or a `/new` replacement — if any; no-op otherwise. */
  waitForSessionAssembly(): Promise<void>;
  /** True while a `/new` replacement is assembling; idle checks must treat it as busy. */
  readonly sessionReplacementInFlight: boolean;
  switchToSession(session: Session, message: string): Promise<void>;
  reloadCurrentSessionView(session: Session, message?: string): Promise<void>;
  beginSessionRequest(): void;
  failSessionRequest(message: string): void;
  sendQueuedMessage(session: Session, item: QueuedMessage): void;
  drainQueueIfIdle(): void;
  completedCompactionSerial: number;
  /** Queue a `/compact` for FIFO dispatch; false when one is already queued. */
  enqueueCompactCommand(args: string): boolean;
  enqueueModelSwitch(
    alias: string,
    thinking: ThinkingEffort,
    persist: ModelSwitchPersistence,
  ): void;
  requestQueuedGoalPromotion?(): void;
  /** Reset the client-side cache-break baseline after the context was cut
   *  (/undo): the next step's cache-read drop is expected, not a break. */
  noteContextCut?(): void;
  /**
   * Last measured step's full input size — what a model/effort switch would
   * reprocess against the provider prompt cache. Undefined when there is no
   * measurable baseline (fresh session, post-compaction, or missing usage).
   */
  estimateSwitchLossTokens?(): number | undefined;

  // UI
  showLoginProgressSpinner(label: string): LoginProgressSpinnerHandle;
  showLoginAuthorizationPrompt(
    auth: Pick<DeviceAuthorization, 'verificationUriComplete'> & {
      userCode?: string;
      title?: string;
    },
  ): LoginProgressSpinnerHandle;
  showProgressSpinner(label: string): LoginProgressSpinnerHandle;

  // Theme
  applyTheme(theme: ThemeName, resolved?: ResolvedTheme): Promise<void>;
  refreshTerminalThemeTracking(): void;
  switchTuiMode(mode: TuiMode): TuiModeSwitchResult;

  // Dispatch
  stop(exitCode?: number): Promise<void>;
  requestExit(): Promise<void>;
  setExitOpenUrl(url: string): void;
  /**
   * Register a task that takes over the process after the TUI has shut down
   * (instead of exiting): the runner awaits it and only exits when it returns.
   * Used by `/web` to keep a freshly started server attached to this terminal
   * until Ctrl+C.
   */
  setExitForegroundTask(task: (exitCode: number) => Promise<void>): void;
  showHelpPanel(): void;
  createNewSession(): Promise<void>;
  environmentForNewSession(): Promise<
    { readonly environmentId: string; readonly environmentCwd?: string } | undefined
  >;
  showSessionPicker(): Promise<void>;
  showWorktreePanel(): Promise<void>;
  sendNormalUserInput(
    text: string,
    preExtracted?: ExtractionResult,
    delivery?: FollowUpDelivery,
  ): void;
  /**
   * Submit a prompt that explicitly activates one or more skills inline
   * (v2 engine only): all activations ride the same submission as the prompt
   * and launch as a single turn.
   */
  sendInlineSkillUserInput(
    text: string,
    activations: readonly InlineSkillActivation[],
    preExtracted?: ExtractionResult,
    delivery?: FollowUpDelivery,
  ): Promise<void>;
  activatePluginCommand(
    session: Session,
    pluginId: string,
    commandName: string,
    args: string,
  ): void;
  readonly skillCommandMap: Map<string, string>;
  readonly pluginCommandMap: Map<string, string>;
  readonly skillVariantPathForCommand?: (
    commandName: string,
    tokenStart: number,
  ) => string | undefined;
  readonly defaultSkillPathForCommand?: (commandName: string) => string | undefined;

  // Controller refs
  readonly streamingUI: StreamingUIController;
  readonly btwPanelController: BtwPanelController;
  readonly tasksBrowserController: TasksBrowserController;
  readonly authFlow: AuthFlowController;
  readonly modelMigration?: ModelMigrationController;
}

// ---------------------------------------------------------------------------
// Dispatch — entry point from handleUserInput
// ---------------------------------------------------------------------------

export function dispatchInput(
  host: SlashCommandHost,
  text: string,
  delivery: FollowUpDelivery = 'default',
): void {
  const { intent, activations } = resolveHostUserInput(host, text);
  if (intent.kind === 'skill' || (activations.length > 0 && intent.kind !== 'builtin')) {
    const leading = activations[0];
    if (
      intent.kind === 'skill' &&
      leading?.args !== undefined &&
      host.state.appState.model.trim().length > 0
    ) {
      host.track('input_command', {
        command: intent.commandName,
        skill_name: leading.skillName,
      });
    }
    void host.sendInlineSkillUserInput(text, activations, undefined, delivery);
    return;
  }
  if (intent.kind !== 'not-command') {
    void executeSlashCommand(host, text, intent, activations, delivery);
    return;
  }
  host.sendNormalUserInput(text, undefined, delivery);
}

async function executeSlashCommand(
  host: SlashCommandHost,
  input: string,
  intent: Exclude<SlashCommandIntent, { readonly kind: 'skill' | 'not-command' }>,
  activations: readonly InlineSkillActivation[],
  delivery: FollowUpDelivery,
): Promise<void> {
  const parsedCommand = parseSlashInput(input);

  switch (intent.kind) {
    case 'blocked':
      host.track('input_command_invalid', { reason: 'blocked', command: intent.commandName });
      host.showError(slashBusyMessage(intent.commandName, intent.reason));
      // The editor buffer was already cleared on submit; give the rejected
      // command line back so hand-typed input is not lost.
      host.restoreInputText(input);
      return;
    case 'invalid':
      host.track('input_command_invalid', {
        reason: intent.reason,
        command: intent.commandName,
      });
      host.showError(t('tui.messages.configInvalidSlashCommand', { name: intent.commandName }));
      // Same rationale as the `blocked` branch above: the editor buffer was
      // cleared on submit, so a rejected command line is handed back.
      host.restoreInputText(input);
      return;
    case 'plugin-command': {
      if (host.state.appState.model.trim().length === 0) {
        host.showError(getLlmNotSetMessage());
        return;
      }
      if (hasUnavailableSessionModel(host)) return;
      let session = host.session;
      if (session === undefined) {
        session = await ensureSessionForCommand(host);
        if (session === undefined) return;
        const busyReason = slashCommandBusyReason({
          isStreaming: host.state.appState.streamingPhase !== 'idle',
          isCompacting: host.state.appState.isCompacting,
        });
        if (busyReason !== undefined) {
          host.showError(slashBusyMessage(intent.commandName, busyReason));
          return;
        }
      }
      host.track('input_command', { command: `${intent.pluginId}:${intent.commandName}` });
      host.activatePluginCommand(session, intent.pluginId, intent.commandName, intent.args);
      return;
    }
    case 'message':
      // Unknown slash command: let /dance claim it before it falls through to
      // the model as a normal message. This runs *after* builtin and skill
      // resolution, so a real command or a same-named skill always wins.
      if (parsedCommand !== null && tryHandleDanceCommand(host, parsedCommand)) {
        return;
      }
      host.sendNormalUserInput(intent.input, undefined, delivery);
      return;
    case 'builtin':
      if (intent.enqueue === true) {
        if (!host.enqueueCompactCommand(intent.args)) {
          host.track('input_command_invalid', {
            reason: 'duplicate-compact',
            command: intent.name,
          });
          host.showError(t('tui.statusMessages.compactAlreadyQueued'));
          host.restoreInputText(input);
          return;
        }
        host.track('input_queue');
        return;
      }
      host.track('input_command', { command: intent.name });
      if (intent.name === 'new' && parsedCommand?.name === 'clear') {
        host.track('clear');
      }
      try {
        await handleBuiltInSlashCommand(host, intent.name, intent.args, input, activations);
      } catch (error) {
        host.showError(formatErrorMessage(error));
      }
      return;
  }
}

/**
 * Lazy-create the session for a slash command that needs one (v2 engine). A
 * missing session means the TUI started session-less, so commands create it
 * on first use. Returns undefined (error already shown) when creation fails.
 */
async function ensureSessionForCommand(host: SlashCommandHost): Promise<Session | undefined> {
  return host.ensureSession();
}

/** Builtin commands that need an active session; lazy-created on the v2 engine. */
const SESSION_REQUIRING_COMMANDS: ReadonlySet<BuiltinSlashCommandName> = new Set([
  'btw',
  'compact',
  'export-debug-zip',
  'export-md',
  'fork',
  'goal',
  'hello-world',
  'init',
  'plan',
  'swarm',
  'undo',
  'web',
]);

async function handleBuiltInSlashCommand(
  host: SlashCommandHost,
  name: BuiltinSlashCommandName,
  args: string,
  input: string,
  activations: readonly InlineSkillActivation[],
): Promise<void> {
  if (host.session === undefined && SESSION_REQUIRING_COMMANDS.has(name)) {
    const session = await ensureSessionForCommand(host);
    if (session === undefined) {
      // Creation failed after submit cleared the buffer; give the input
      // back unless the user moved on — a newer draft or an opened panel.
      if (canRestoreSubmittedInput(host)) host.restoreInputText(input, activations);
      return;
    }
    // A first prompt may have started a turn while the session was being
    // created; re-check the availability gate that was resolved before the
    // await (idle-only commands are blocked while a turn is active).
    const command = findBuiltInSlashCommand(name);
    const busyReason = slashCommandBusyReason({
      isStreaming: host.state.appState.streamingPhase !== 'idle',
      isCompacting: host.state.appState.isCompacting,
    });
    if (
      busyReason !== undefined &&
      command !== undefined &&
      resolveSlashCommandAvailability(command, args) === 'idle-only'
    ) {
      // Same enqueue semantics as the dispatch builtin branch: a /compact
      // submitted before the session existed joins the queue when the
      // awaited creation lands on a running turn.
      if (name === 'compact' && busyReason === 'streaming' && !host.state.appState.isCompacting) {
        if (!host.enqueueCompactCommand(args)) {
          host.showError(t('tui.statusMessages.compactAlreadyQueued'));
          // Same restore as the adjacent blocked path, guarded the same way.
          if (canRestoreSubmittedInput(host)) host.restoreInputText(input);
        }
        return;
      }
      host.showError(slashBusyMessage(name, busyReason));
      // Same as the dispatch blocked branch: give the cleared input back,
      // guarded the same way — session creation awaited above.
      if (canRestoreSubmittedInput(host)) host.restoreInputText(input);
      return;
    }
  }
  switch (name) {
    case 'exit':
      void host.requestExit();
      return;
    case 'help':
      host.showHelpPanel();
      return;
    case 'find': {
      if (host.state.ui instanceof TuiAltScreen) {
        const query = args.trim();
        host.state.ui.openSearch(query.length > 0 ? query : undefined);
      }
      return;
    }
    case 'version':
      host.showStatus(
        t('tui.messages.configVersionDisplay', { version: host.state.appState.version }),
      );
      return;
    case 'new': {
      // A first-use lazy creation may still be in flight: wait it out so /new
      // never races a second createSession against the pending prompt.
      await host.waitForSessionAssembly();
      // The waited-out prompt may have started a turn meanwhile; /new is
      // idle-only, so re-run the busy gate resolved before the await.
      const busyReason = slashCommandBusyReason({
        isStreaming: host.state.appState.streamingPhase !== 'idle',
        isCompacting: host.state.appState.isCompacting,
      });
      if (busyReason !== undefined) {
        host.showError(slashBusyMessage(name, busyReason));
        return;
      }
      await host.createNewSession();
      host.state.ui.requestRender();
      return;
    }
    case 'sessions':
      void host.showSessionPicker();
      return;
    case 'worktree':
      await host.showWorktreePanel();
      return;
    case 'tasks':
      void host.tasksBrowserController.show();
      return;
    case 'mcp':
      void showMcpServers(host);
      return;
    case 'plugins':
      // `handlePluginsCommand` throws when no session is active (its own
      // requireSession), so catch here instead of letting the `void` call
      // reject unhandled.
      try {
        await handlePluginsCommand(host, args);
      } catch (error) {
        host.showError(formatErrorMessage(error));
      }
      return;
    case 'add-dir':
      await handleAddDirCommand(host, args);
      return;
    case 'cron':
      await handleCronCommand(host, args);
      return;
    case 'experiments':
      await showExperimentsPanel(host);
      return;
    case 'reload':
      await handleReloadCommand(host);
      return;
    case 'reload-tui':
      await handleReloadTuiCommand(host);
      return;
    case 'editor':
      await handleEditorCommand(host, args);
      return;
    case 'theme':
      await handleThemeCommand(host, args);
      return;
    case 'model':
      await handleModelCommand(host, args);
      return;
    case 'secondary-model':
      await handleSecondaryModelCommand(host, args);
      return;
    case 'advisor':
      await handleAdvisorCommand(host, args);
      return;
    case 'effort':
      await handleEffortCommand(host, args);
      return;
    case 'provider':
      await handleProviderCommand(host, args);
      return;
    case 'permission':
      showPermissionPicker(host);
      return;
    case 'settings':
      showSettingsSelector(host);
      return;
    case 'usage':
      void showUsage(host);
      return;
    case 'status':
      void showStatusReport(host);
      return;
    case 'workspace':
      await handleWorkspaceCommand(host);
      return;
    case 'feedback':
      await handleFeedbackCommand(host);
      return;
    case 'btw':
      await handleBtwCommand(host, args, activations);
      return;
    case 'title':
      await handleTitleCommand(host, args);
      return;
    case 'yolo':
      showPermissionPicker(host, 'yolo');
      return;
    case 'auto':
      showPermissionPicker(host, 'auto');
      return;
    case 'plan':
      await handlePlanCommand(host, args);
      return;
    case 'spec':
      await handleSpecCommand(host, args);
      return;
    case 'swarm':
      await handleSwarmCommand(host, args);
      return;
    case 'hello-world':
      await handleHelloWorldCommand(host, args);
      return;
    case 'tower':
      await handleTowerCommand(host, args);
      return;
    case 'superagent': {
      const createSuperAgentClient = host.createSuperAgentClient;
      await handleSuperagentCommand(
        host,
        args,
        createSuperAgentClient === undefined
          ? {}
          : { createClient: () => createSuperAgentClient.call(host) },
      );
      return;
    }
    case 'workflow':
      await handleWorkflowCommand(host, args);
      return;
    case 'compact':
      await handleCompactCommand(host, args);
      return;
    case 'goal':
      await handleGoalCommand(host, args);
      return;
    case 'init':
      await handleInitCommand(host);
      return;
    case 'fork':
      await handleForkCommand(host, args);
      return;
    case 'export-md':
      await handleExportMdCommand(host, args);
      return;
    case 'export-debug-zip':
      await handleExportDebugZipCommand(host);
      return;
    case 'copy':
      await handleCopyCommand(host);
      return;
    case 'clipboard':
      await handleClipboardCommand(host);
      return;
    case 'import-sessions':
      handleImportSessionsCommand(host);
      return;
    case 'login':
      await handleLoginCommand(host);
      return;
    case 'logout':
      await handleLogoutCommand(host);
      return;
    case 'undo':
      await handleUndoCommand(host, args);
      return;
    case 'operation':
      await handleOperationCommand(host, args);
      return;
    case 'web':
      await handleWebCommand(host);
      return;
    case 'desktop': {
      const invoked = parseSlashInput(input)?.name.toLowerCase();
      await handleDesktopCommand(host, invoked === 'install-desktop' ? 'install' : args);
      return;
    }
    case 'remote-control':
      await handleRemoteControlCommand(host);
      return;
    default:
      host.showError(t('tui.messages.configUnknownSlashCommand', { name: String(name) }));
      return;
  }
}
