import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';

import type {
  ConversationItem,
  ConversationTurn,
  ToolCallItem,
} from '@moonshot-ai/kap-server/protocol/conversation';
import type { InteractionEventMessage } from '@moonshot-ai/kap-server/protocol/interaction';
import type { ConfigResponse } from '@moonshot-ai/kap-server/protocol/rest-config';
import type { MetaResponse } from '@moonshot-ai/kap-server/protocol/rest-meta';
import type { Session as KapSession } from '@moonshot-ai/kap-server/protocol/session';
import type { AgentEventMessage, QueuedInput } from '@moonshot-ai/kap-server/protocol/ws-agent';
import type { ApprovalRequest, ModelAlias, PermissionMode, ToolInputDisplay } from '@moonshot-ai/kimi-code-sdk/lite';
import { sameDir } from '@moonshot-ai/kimi-code-sdk/lite';
import { isViewportTUI, Spacer } from '@moonshot-ai/pi-tui';

import type {
  InProcessKapClient,
  KapModelItem,
  KapProviderItem,
  KapWorkLocation,
  KapWsFrame,
} from '#/cli/kap/client';
import type { CLIOptions } from '#/cli/options';
import { signalExitCode } from '#/cli/run-prompt';
import { startupTrace } from '#/utils/startup-trace';
import { restoreTerminalModes } from '#/utils/terminal-restore';

import { MoonLoader } from './components/chrome/moon-loader';
import { WelcomeComponent } from './components/chrome/welcome';
import {
  ApprovalPanelComponent,
  type ApprovalPanelResponse,
} from './components/dialogs/approval-panel';
import {
  SessionPickerComponent,
  type SessionRow,
  type SessionsScope,
} from './components/dialogs/session-picker';
import { AssistantMessageComponent } from './components/messages/assistant-message';
import { CompactionComponent } from './components/dialogs/compaction';
import { ShellRunComponent } from './components/messages/shell-run';
import { StatusMessageComponent } from './components/messages/status-message';
import { ThinkingComponent } from './components/messages/thinking';
import { ToolCallComponent } from './components/messages/tool-call';
import { UserMessageComponent } from './components/messages/user-message';
import { ActivityPaneComponent } from './components/panes/activity-pane';
import { FOLLOW_UP_KEYMAP, resolveFollowUpBehavior, type FollowUpDelivery, type TuiConfig, type TuiMode } from './config';
import {
  CTRL_C_HINT,
  CTRL_D_HINT,
  ERROR_STATUS_PREFIX,
  EXIT_CONFIRM_WINDOW_MS,
  LLM_NOT_SET_MESSAGE,
  PRODUCT_NAME,
  SHUTTING_DOWN_HINT,
  TURN_INTERRUPTED_BY_USER_NOTICE,
} from './constant/kimi-tui';
import { DOCK_APPROVAL_ROWS, DOCK_SESSION_PICKER_ROWS } from './constant/rendering';
import { adaptApprovalRequest, adaptPanelResponse } from './reverse-rpc/approval/adapter';
import { currentTheme, type ColorToken } from './theme';
import { createTUIState, mountFooter, setEditorSlot, type TUIState } from './tui-state';
import type { AppState, KimiTUIOptions, QueuedMessage, ToolCallBlockData } from './types';
import { hasDispose } from './utils/component-capabilities';
import { formatErrorMessage } from './utils/event-payload';
import { hasPatchChanges } from './utils/object-patch';
import { formatBashOutputForDisplay } from './utils/shell-output';
import { nextTranscriptId } from './utils/transcript-id';

export interface KapTUIStartupInput {
  readonly cliOptions: CLIOptions;
  readonly agentProfile?: string;
  readonly additionalDirs?: readonly string[];
  readonly tuiConfig: TuiConfig;
  readonly resolvedTuiMode?: TuiMode;
  readonly animationFrameRate?: number;
  readonly tuiDom?: boolean;
  readonly version: string;
  readonly workLocation: KapWorkLocation;
  readonly config: ConfigResponse;
  readonly meta: MetaResponse;
  readonly models: readonly KapModelItem[];
  readonly providers: readonly KapProviderItem[];
  readonly startupNotice?: string;
}

interface LiveAssistantEntry {
  readonly component: AssistantMessageComponent;
  text: string;
}

interface LiveThinkingEntry {
  readonly component: ThinkingComponent;
  text: string;
  readonly startedAt: number;
}

interface LiveToolEntry {
  readonly component: ToolCallComponent;
  name: string;
  inputText: string;
  args: Record<string, unknown>;
  readonly startedAt: number;
}

interface LocalShellRun {
  readonly commandId: string;
  readonly child: ChildProcess;
  readonly component: ShellRunComponent;
  stdout: string;
  stderr: string;
  cancelled: boolean;
}

function buildAvailableModels(
  configModels: ConfigResponse['models'],
  catalogModels: readonly KapModelItem[],
): Record<string, ModelAlias> {
  const out: Record<string, ModelAlias> = {};
  if (configModels !== undefined) {
    for (const [alias, raw] of Object.entries(configModels)) {
      if (typeof raw !== 'object' || raw === null) continue;
      const entry = raw as Record<string, unknown>;
      const provider = typeof entry['provider'] === 'string' ? entry['provider'] : '';
      const model = typeof entry['model'] === 'string' ? entry['model'] : alias;
      const maxContextSize =
        typeof entry['maxContextSize'] === 'number'
          ? entry['maxContextSize']
          : typeof entry['max_context_size'] === 'number'
            ? entry['max_context_size']
            : 131072;
      const displayName =
        typeof entry['displayName'] === 'string'
          ? entry['displayName']
          : typeof entry['display_name'] === 'string'
            ? entry['display_name']
            : undefined;
      out[alias] = {
        provider,
        model,
        displayName,
        maxContextSize,
        capabilities: Array.isArray(entry['capabilities'])
          ? (entry['capabilities'] as string[])
          : undefined,
      };
    }
  }
  for (const m of catalogModels) {
    const key = m.id ?? `${m.provider}/${m.model}`;
    if (out[key] === undefined) {
      out[key] = {
        provider: m.provider,
        model: m.model,
        displayName: m.display_name,
        maxContextSize: m.max_context_size ?? 131072,
        capabilities: m.capabilities ? [...m.capabilities] : undefined,
        supportEfforts: m.support_efforts ? [...m.support_efforts] : undefined,
        defaultEffort: m.default_effort,
      };
    }
  }
  return out;
}

function buildAvailableProviders(
  providers: readonly KapProviderItem[],
): AppState['availableProviders'] {
  const out: Record<string, { type: AppState['availableProviders'][string]['type']; displayName?: string }> = {};
  for (const p of providers) {
    out[p.id] = {
      type: p.type as AppState['availableProviders'][string]['type'],
      displayName: p.display_name,
    };
  }
  return out;
}

function parsePermissionMode(value: unknown, cliOptions: CLIOptions): PermissionMode {
  if (cliOptions.auto) return 'auto';
  if (cliOptions.yolo) return 'yolo';
  if (value === 'auto' || value === 'yolo' || value === 'manual') return value;
  return 'manual';
}

function createInitialAppState(input: KapTUIStartupInput): AppState {
  const model = input.cliOptions.model ?? input.config.default_model ?? '';
  const availableModels = buildAvailableModels(input.config.models, input.models);
  const availableProviders = buildAvailableProviders(input.providers);
  return {
    model,
    workDir: input.workLocation.cwd,
    projectRoot: input.workLocation.project_root,
    isGitRepo: input.workLocation.is_git_repo,
    worktree: input.workLocation.worktree
      ? {
          root: input.workLocation.worktree.root,
          name: input.workLocation.worktree.name,
          repoRoot: input.workLocation.worktree.repo_root,
        }
      : undefined,
    additionalDirs: [...(input.additionalDirs ?? [])],
    sessionId: '',
    permissionMode: parsePermissionMode(input.config.default_permission_mode, input.cliOptions),
    planMode: input.cliOptions.plan || input.config.default_plan_mode === true,
    inputMode: 'prompt',
    swarmMode: false,
    towerMode: false,
    thinkingEffort: 'off',
    contextUsage: 0,
    contextTokens: 0,
    maxContextTokens: availableModels[model]?.maxContextSize ?? 0,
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
    availableModels,
    availableProviders,
    sessionTitle: null,
    goal: null,
    mcpServersSummary: null,
    banner: undefined,
  };
}

function queuedInputText(item: QueuedInput): string {
  const parts = item.content ?? [];
  const text = parts
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('\n')
    .trim();
  return text.length > 0 ? text : '(queued input)';
}

function toQueuedMessages(inputs: readonly QueuedInput[]): QueuedMessage[] {
  return inputs.map((input) => ({
    text: queuedInputText(input),
    agentId: 'main',
  }));
}

function safeRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function kapSessionToRow(session: KapSession): SessionRow {
  const updatedMs = Date.parse(session.updated_at);
  return {
    id: session.id,
    title: session.title || null,
    last_prompt: session.last_prompt ?? null,
    work_dir: session.cwd,
    updated_at: Number.isFinite(updatedMs) ? updatedMs : Date.now(),
    metadata: session.metadata,
  };
}

export class KimiKapTUI {
  readonly state: TUIState;
  readonly options: KimiTUIOptions;

  public onExit?: (exitCode?: number) => Promise<void>;
  public exitError: string | undefined;

  private readonly client: InProcessKapClient;
  private readonly startupInput: KapTUIStartupInput;

  private currentSessionId = '';
  private ensureSessionPromise: Promise<string | undefined> | null = null;
  private wsUnsubscribe: (() => void) | undefined;
  private signalCleanups: Array<() => void> = [];
  private isShuttingDown = false;
  private hasContent = false;

  private serverAgentStatus: 'idle' | 'running' | 'ended' = 'idle';
  private serverQueue: QueuedInput[] = [];
  private pendingInteractions: Extract<InteractionEventMessage, { kind: 'approval' }>[] = [];
  private activeApprovalId: string | undefined;
  private activeApprovalPanel: ApprovalPanelComponent | undefined;
  private activeSessionPicker: SessionPickerComponent | undefined;

  private readonly liveAssistants = new Map<string, LiveAssistantEntry>();
  private readonly liveThinkings = new Map<string, LiveThinkingEntry>();
  private readonly liveTools = new Map<string, LiveToolEntry>();
  private readonly renderedItemIds = new Set<string>();
  private readonly renderedUserPromptIds = new Set<string>();

  private activeShell: LocalShellRun | undefined;
  private pendingExit: { kind: 'ctrl-c' | 'ctrl-d'; timer: ReturnType<typeof setTimeout> } | null = null;
  private activitySpinner: MoonLoader | undefined;

  constructor(client: InProcessKapClient, startupInput: KapTUIStartupInput) {
    this.client = client;
    this.startupInput = startupInput;
    this.options = {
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
        agentFiles: startupInput.cliOptions.agentFiles,
        startupNotice: startupInput.startupNotice,
      },
    };
    this.state = createTUIState(this.options);
    this.installEditorBindings();
  }

  getCurrentSessionId(): string {
    return this.currentSessionId;
  }

  hasSessionContent(): boolean {
    return this.hasContent;
  }

  async start(): Promise<void> {
    startupTrace('tui:start');
    this.registerSignalHandlers();
    this.wsUnsubscribe = this.client.onWsFrame((frame) => this.handleWsFrame(frame));

    startupTrace('initMainTui:begin');
    this.state.ui.start();
    mountFooter(this.state);
    this.renderWelcome();
    setEditorSlot(this.state, this.state.editor);
    this.state.ui.setFocus(this.state.editor);
    this.state.footer.setState(this.state.appState);
    this.updateActivityPane();
    startupTrace('initMainTui:end');

    if (this.startupInput.startupNotice) {
      this.showStatus(this.startupInput.startupNotice);
    }
    for (const warning of this.startupInput.config.warnings ?? []) {
      this.showStatus(warning.message, 'warning');
    }

    const { sessionFlag, continueLast } = this.options.startup;
    if (sessionFlag === '') {
      this.state.startupState = 'picker';
      await this.openSessionPicker();
    } else if (sessionFlag !== undefined) {
      await this.resumeSessionById(sessionFlag, true);
      this.state.startupState = 'ready';
    } else if (continueLast) {
      const listed = await this.client.listSessions({
        cwd: this.state.appState.workDir,
        page_size: 1,
      });
      const latest = listed.items[0];
      if (latest !== undefined && 'cwd' in latest) {
        await this.resumeSessionById(latest.id, true);
      } else {
        this.showStatus(
          `No sessions to continue under "${this.state.appState.workDir}"; starting a fresh session.`,
        );
      }
      this.state.startupState = 'ready';
    } else {
      this.state.startupState = 'ready';
    }

    this.state.ui.requestRender();
    startupTrace('eventLoop:started');

    void this.fetchSessionsInBackground();
  }

  async stop(exitCode = 0): Promise<void> {
    if (this.isShuttingDown) return;
    this.isShuttingDown = true;
    this.clearPendingExit();
    this.cancelLocalShell();
    this.stopActivitySpinner();
    this.wsUnsubscribe?.();
    this.wsUnsubscribe = undefined;
    this.state.footer.setTransientHint(SHUTTING_DOWN_HINT, { spinning: true });
    this.state.ui.requestRender();

    try {
      if (this.currentSessionId !== '') {
        await this.client.unsubscribeSession(this.currentSessionId).catch(() => {});
      }
      await this.client.close().catch(() => {});
    } finally {
      this.state.footer.setTransientHint(null);
      this.state.footer.dispose();
      for (const child of this.state.transcriptContainer.children) {
        if (hasDispose(child)) child.dispose();
      }
      this.state.transcriptContainer.dispose();
      try {
        await this.state.terminal.drainInput();
      } catch {}
      try {
        this.state.rendererSession.exitToMainScreen(() => {
          this.state.layoutShell.mount(this.state);
        });
      } catch {}
      this.unregisterSignalHandlers();
    }

    if (this.onExit) {
      await this.onExit(exitCode);
    }
  }

  private installEditorBindings(): void {
    const editor = this.state.editor;

    editor.onInputModeChange = (mode) => {
      this.setAppState({ inputMode: mode });
      this.updateEditorBorder();
    };

    editor.onChange = () => {
      this.clearPendingExit();
      this.updateEditorBorder();
    };

    editor.onSubmit = (text: string) => {
      const behavior = resolveFollowUpBehavior(this.state.appState.followUpBehavior);
      const delivery = FOLLOW_UP_KEYMAP[behavior][editor.submitKey];
      void this.handleUserInput(text, delivery);
    };

    editor.onEscape = () => {
      this.clearPendingExit();
      if (this.activeSessionPicker !== undefined) {
        this.closeSessionPicker();
        return;
      }
      if (this.activeShell !== undefined) {
        this.cancelLocalShell();
        return;
      }
      if (this.serverAgentStatus === 'running' || this.state.appState.streamingPhase !== 'idle') {
        void this.cancelCurrentTurn();
      }
    };

    editor.onCtrlC = () => {
      if (this.activeShell !== undefined) {
        this.clearPendingExit();
        this.cancelLocalShell();
        return;
      }
      if (this.serverAgentStatus === 'running' || this.state.appState.streamingPhase !== 'idle') {
        this.clearPendingExit();
        if (editor.getText().length > 0) {
          editor.setText('');
          this.state.ui.requestRender();
          return;
        }
        void this.cancelCurrentTurn();
        return;
      }
      if (this.pendingExit?.kind === 'ctrl-c') {
        this.clearPendingExit();
        void this.stop(0);
        return;
      }
      if (editor.getText().length > 0) {
        editor.setText('');
      }
      this.armPendingExit('ctrl-c', CTRL_C_HINT);
    };

    editor.onCtrlD = () => {
      if (this.pendingExit?.kind === 'ctrl-d') {
        this.clearPendingExit();
        void this.stop(0);
        return;
      }
      this.armPendingExit('ctrl-d', CTRL_D_HINT);
    };

    editor.onCtrlS = () => {
      if (this.currentSessionId === '' || this.serverQueue.length === 0) return;
      const ids = this.serverQueue.map((item) => item.prompt_id);
      void this.client.steerQueued(this.currentSessionId, ids).catch((error) => {
        this.showError(`Failed to steer queued messages: ${formatErrorMessage(error)}`);
      });
    };

    editor.onUpArrowEmpty = () => {
      if (this.currentSessionId === '' || this.serverQueue.length === 0) return false;
      const last = this.serverQueue.at(-1);
      if (last === undefined) return false;
      const text = queuedInputText(last);
      void this.client.abortQueuedPrompt(this.currentSessionId, last.prompt_id).catch(() => {});
      editor.setText(text);
      this.state.ui.requestRender();
      return true;
    };

    editor.onShiftTab = () => {
      const next = !this.state.appState.planMode;
      this.setAppState({ planMode: next });
      this.updateEditorBorder();
      if (this.currentSessionId !== '') {
        void this.client
          .updateSessionProfile(this.currentSessionId, { agent_config: { plan_mode: next } })
          .catch((error) => {
            this.showError(`Failed to toggle plan mode: ${formatErrorMessage(error)}`);
          });
      }
    };
  }

  private async handleUserInput(text: string, delivery: FollowUpDelivery): Promise<void> {
    const wasBash = this.state.appState.inputMode === 'bash';
    if (wasBash) {
      this.state.editor.inputMode = 'prompt';
      this.setAppState({ inputMode: 'prompt' });
      this.updateEditorBorder();
    }

    const trimmed = text.trim();
    if (trimmed.length === 0) return;

    if (wasBash) {
      this.runLocalShellCommand(trimmed);
      return;
    }

    if (trimmed.startsWith('/')) {
      const handled = await this.handleSlashCommand(trimmed);
      if (handled) return;
    }

    if (this.state.appState.model.trim().length === 0) {
      this.showError(LLM_NOT_SET_MESSAGE);
      return;
    }

    const sessionId = await this.ensureSession();
    if (sessionId === undefined) return;

    const promptId = `p_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const kapDelivery =
      delivery === 'steer-draft'
        ? 'steer'
        : delivery === 'queue'
          ? 'queue'
          : undefined;

    if (this.serverAgentStatus !== 'running') {
      this.setAppState({ streamingPhase: 'waiting', streamingStartTime: Date.now() });
    }

    try {
      const result = await this.client.submitPrompt(sessionId, promptId, {
        content: [{ type: 'text', text: trimmed }],
        ...(kapDelivery !== undefined ? { delivery: kapDelivery } : {}),
      });
      if (result.accepted_as === 'queue') {
        this.state.ui.requestRender();
      }
    } catch (error) {
      this.setAppState({ streamingPhase: this.serverAgentStatus === 'running' ? 'waiting' : 'idle' });
      this.showError(`Failed to send: ${formatErrorMessage(error)}`);
    }
  }

  private async handleSlashCommand(raw: string): Promise<boolean> {
    const [cmd, ...rest] = raw.split(/\s+/);
    const arg = rest.join(' ').trim();
    switch (cmd) {
      case '/exit':
      case '/quit':
        void this.stop(0);
        return true;
      case '/new':
      case '/clear':
        await this.resetToFreshSession();
        return true;
      case '/resume':
        if (arg.length > 0) {
          await this.resumeSessionById(arg, false);
        } else {
          await this.openSessionPicker();
        }
        return true;
      case '/compact':
        if (this.currentSessionId === '') {
          this.showStatus('No active session to compact.');
          return true;
        }
        await this.client
          .request(
            'POST',
            `/api/v1/sessions/${encodeURIComponent(this.currentSessionId)}:compact`,
            arg.length > 0 ? { instruction: arg } : {},
          )
          .catch((error) => this.showError(`Compaction failed: ${formatErrorMessage(error)}`));
        return true;
      case '/plan': {
        const next = arg === 'on' ? true : arg === 'off' ? false : !this.state.appState.planMode;
        this.setAppState({ planMode: next });
        this.updateEditorBorder();
        if (this.currentSessionId !== '') {
          await this.client
            .updateSessionProfile(this.currentSessionId, { agent_config: { plan_mode: next } })
            .catch((error) => this.showError(`Failed to update plan mode: ${formatErrorMessage(error)}`));
        }
        this.showStatus(`Plan mode: ${next ? 'ON' : 'OFF'}`);
        return true;
      }
      default:
        return false;
    }
  }

  private async ensureSession(): Promise<string | undefined> {
    if (this.currentSessionId !== '') return this.currentSessionId;
    if (this.ensureSessionPromise !== null) return this.ensureSessionPromise;
    this.ensureSessionPromise = this.createLazySession().finally(() => {
      this.ensureSessionPromise = null;
    });
    return this.ensureSessionPromise;
  }

  private async createLazySession(): Promise<string | undefined> {
    try {
      const session = await this.client.createSession({
        workspace_root: this.state.appState.workDir,
        ...(this.state.appState.additionalDirs.length > 0
          ? { additional_dirs: this.state.appState.additionalDirs }
          : {}),
        agent_config: {
          profile: this.options.startup.agentProfile ?? 'agent',
          model: this.state.appState.model,
          permission_mode: this.state.appState.permissionMode,
          plan_mode: this.state.appState.planMode,
        },
      });
      await this.attachSession(session.id, session.title || null);
      return session.id;
    } catch (error) {
      this.showError(`Failed to start session: ${formatErrorMessage(error)}`);
      return undefined;
    }
  }

  private async resetToFreshSession(): Promise<void> {
    if (this.currentSessionId !== '') {
      await this.client.unsubscribeSession(this.currentSessionId).catch(() => {});
    }
    this.currentSessionId = '';
    this.hasContent = false;
    this.serverAgentStatus = 'idle';
    this.serverQueue = [];
    this.pendingInteractions = [];
    this.hideApprovalPanel();
    this.clearTranscript();
    this.setAppState({
      sessionId: '',
      sessionTitle: null,
      streamingPhase: 'idle',
      isCompacting: false,
      contextTokens: 0,
      contextUsage: 0,
    });
    this.updateQueueDisplay();
    this.showStatus('Started a new session.');
  }

  private async resumeSessionById(sessionId: string, applyStartupOverrides: boolean): Promise<void> {
    let session: KapSession;
    try {
      session = await this.client.getSession(sessionId);
    } catch (error) {
      this.showError(`Session "${sessionId}" not found: ${formatErrorMessage(error)}`);
      return;
    }

    if (this.currentSessionId !== '' && this.currentSessionId !== session.id) {
      await this.client.unsubscribeSession(this.currentSessionId).catch(() => {});
    }

    this.clearTranscript();
    this.serverQueue = [];
    this.pendingInteractions = [];
    this.hideApprovalPanel();

    if (applyStartupOverrides) {
      const patch: {
        model?: string;
        permission_mode?: 'manual' | 'yolo' | 'auto';
        plan_mode?: boolean;
      } = {};
      if (this.options.startup.model !== undefined) patch.model = this.options.startup.model;
      if (this.options.startup.auto) patch.permission_mode = 'auto';
      else if (this.options.startup.yolo) patch.permission_mode = 'yolo';
      if (this.options.startup.plan) patch.plan_mode = true;
      if (Object.keys(patch).length > 0) {
        await this.client.updateSessionProfile(session.id, { agent_config: patch }).catch(() => {});
      }
    }

    await this.attachSession(session.id, session.title || null);
    if (session.cwd && !sameDir(session.cwd, this.state.appState.workDir)) {
      this.setAppState({ workDir: session.cwd });
    }
    this.showStatus(`Resumed session ${session.id}.`);
  }

  private async attachSession(sessionId: string, title: string | null): Promise<void> {
    this.currentSessionId = sessionId;
    this.liveAssistants.clear();
    this.liveThinkings.clear();
    this.liveTools.clear();
    this.renderedItemIds.clear();
    this.renderedUserPromptIds.clear();

    this.setAppState({
      sessionId,
      sessionTitle: title,
      isReplaying: true,
    });

    let resolveSnapshot!: () => void;
    const snapshotReceived = new Promise<void>((resolve) => {
      resolveSnapshot = resolve;
    });
    const prevHook = this.onTurnsSnapshot;
    this.onTurnsSnapshot = () => {
      prevHook?.();
      resolveSnapshot();
    };

    await this.client.subscribeSession(sessionId);
    await Promise.race([
      snapshotReceived,
      new Promise<void>((resolve) => setTimeout(resolve, 3000)),
    ]);
    this.setAppState({ isReplaying: false });
    this.state.terminal.setTitle(title && title.trim().length > 0 ? title.trim() : PRODUCT_NAME);
  }

  private onTurnsSnapshot: (() => void) | undefined;

  private async openSessionPicker(initialScope: SessionsScope = 'cwd'): Promise<void> {
    if (this.activeSessionPicker !== undefined) return;
    const loadRows = async (targetScope: SessionsScope): Promise<SessionRow[]> => {
      const listed = await this.client.listSessions({
        ...(targetScope === 'cwd' ? { cwd: this.state.appState.workDir } : {}),
        page_size: 30,
      });
      return listed.items
        .filter((item): item is KapSession => 'cwd' in item)
        .map(kapSessionToRow);
    };

    const rows = await loadRows(initialScope).catch(() => []);
    const picker = new SessionPickerComponent({
      sessions: rows,
      loading: false,
      currentSessionId: this.currentSessionId,
      scope: initialScope,
      showTabs: true,
      layout: isViewportTUI(this.state.ui)
        ? { maxBodyRows: DOCK_SESSION_PICKER_ROWS }
        : undefined,
      onSelect: async (row) => {
        this.closeSessionPicker();
        await this.resumeSessionById(row.id, false);
      },
      onCancel: () => {
        this.closeSessionPicker();
      },
      onCtrlC: () => {
        this.closeSessionPicker();
      },
      onSelectScope: (nextScope) => {
        this.closeSessionPicker();
        void this.openSessionPicker(nextScope);
      },
    });
    this.activeSessionPicker = picker;
    this.state.activeDialog = 'session-picker';
    setEditorSlot(this.state, picker);
    this.state.ui.setFocus(picker);
    this.state.ui.requestRender();
  }

  private closeSessionPicker(): void {
    if (this.activeSessionPicker === undefined) return;
    this.activeSessionPicker = undefined;
    this.state.activeDialog = null;
    setEditorSlot(this.state, this.state.editor);
    this.state.ui.setFocus(this.state.editor);
    this.state.ui.requestRender();
  }

  private async cancelCurrentTurn(): Promise<void> {
    if (this.currentSessionId === '') return;
    try {
      await this.client.cancelSession(this.currentSessionId, false);
    } catch (error) {
      this.showError(`Failed to cancel turn: ${formatErrorMessage(error)}`);
    }
  }

  private runLocalShellCommand(command: string): void {
    this.hasContent = true;
    this.state.transcriptContainer.addChild(
      new UserMessageComponent(currentTheme.fg('shellMode', `$ ${command}`), undefined, ''),
    );
    const commandId = nextTranscriptId();
    const component = new ShellRunComponent(() => {
      this.state.ui.requestRender();
    });
    this.state.transcriptContainer.addChild(component);
    this.setAppState({ streamingPhase: 'shell' });

    const isWindows = process.platform === 'win32';
    const shellBin = isWindows
      ? (process.env['COMSPEC'] ?? 'cmd.exe')
      : (process.env['SHELL'] ?? '/bin/sh');
    const shellArgs = isWindows ? ['/d', '/s', '/c', command] : ['-c', command];

    const child = spawn(shellBin, shellArgs, {
      cwd: this.state.appState.workDir,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const run: LocalShellRun = {
      commandId,
      child,
      component,
      stdout: '',
      stderr: '',
      cancelled: false,
    };
    this.activeShell = run;

    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      run.stdout += text;
      component.append(text);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      run.stderr += text;
      component.append(text);
    });
    child.on('error', (error) => {
      if (this.activeShell !== run) return;
      this.activeShell = undefined;
      component.finish(run.stdout, error.message, true);
      this.setAppState({ streamingPhase: this.serverAgentStatus === 'running' ? 'waiting' : 'idle' });
      this.state.ui.requestRender();
    });
    child.on('close', (code) => {
      if (this.activeShell !== run) return;
      this.activeShell = undefined;
      const stderr = run.cancelled
        ? (run.stderr ? `${run.stderr}\nCancelled.` : 'Cancelled.')
        : run.stderr;
      component.finish(run.stdout, stderr, run.cancelled || (code !== null && code !== 0));
      this.state.transcriptEntries.push({
        id: commandId,
        kind: 'status',
        turnId: undefined,
        renderMode: 'plain',
        content: formatBashOutputForDisplay(run.stdout, stderr, code !== 0),
      });
      this.setAppState({ streamingPhase: this.serverAgentStatus === 'running' ? 'waiting' : 'idle' });
      this.state.ui.requestRender();
    });
  }

  private cancelLocalShell(): void {
    const run = this.activeShell;
    if (run === undefined) return;
    run.cancelled = true;
    try {
      if (process.platform === 'win32') run.child.kill();
      else run.child.kill('SIGTERM');
    } catch {}
  }

  private handleWsFrame(frame: KapWsFrame): void {
    if (this.isShuttingDown) return;

    if (frame.type === 'session' && 'session' in frame && frame.session) {
      const s = frame.session as KapSession;
      if (s.id === this.currentSessionId && s.title) {
        this.setAppState({ sessionTitle: s.title });
      }
      return;
    }

    if ('session_id' in frame && frame.session_id !== this.currentSessionId) return;
    if ('agent_id' in frame && frame.agent_id !== 'main') return;

    switch (frame.type) {
      case 'turns': {
        this.renderTurnsSnapshot(frame.turns);
        const hook = this.onTurnsSnapshot;
        this.onTurnsSnapshot = undefined;
        hook?.();
        return;
      }
      case 'agent': {
        this.applyAgentState(frame);
        return;
      }
      case 'context': {
        const maxTokens = frame.max_context_tokens ?? this.state.appState.maxContextTokens;
        const usage = maxTokens > 0 ? Math.min(1, frame.context_tokens / maxTokens) : 0;
        this.setAppState({
          contextTokens: frame.context_tokens,
          maxContextTokens: maxTokens,
          contextUsage: usage,
        });
        return;
      }
      case 'queue': {
        this.serverQueue = [...frame.inputs];
        this.state.queuedMessages = toQueuedMessages(this.serverQueue);
        this.updateQueueDisplay();
        this.state.ui.requestRender();
        return;
      }
      case 'goal': {
        this.setAppState({
          goal: frame.goal
            ? {
                goalId: '',
                objective: frame.goal.objective,
                status: frame.goal.status,
                completionCriterion: frame.goal.completion_criterion,
                turnsUsed: frame.goal.turns_used,
                tokensUsed: frame.goal.tokens_used,
                wallClockMs: frame.goal.wall_clock_ms,
                budget: {
                  tokenBudget: null,
                  turnBudget: null,
                  wallClockBudgetMs: null,
                  remainingTokens: null,
                  remainingTurns: null,
                  remainingWallClockMs: null,
                  tokenBudgetReached: false,
                  turnBudgetReached: false,
                  wallClockBudgetReached: false,
                  overBudget: false,
                },
              }
            : null,
        });
        return;
      }
      case 'interaction': {
        this.handleInteractionFrame(frame);
        return;
      }
      case 'turn.started': {
        this.serverAgentStatus = 'running';
        this.setAppState({ streamingPhase: 'waiting', streamingStartTime: Date.now() });
        return;
      }
      case 'turn.ended': {
        this.finalizeLiveItems();
        if (frame.turn.outcome === 'interrupted') {
          this.showStatus(TURN_INTERRUPTED_BY_USER_NOTICE, 'error');
        } else if (frame.turn.outcome === 'failed' && frame.turn.error !== undefined) {
          this.showError(`${frame.turn.error.code}: ${frame.turn.error.message}`);
        }
        this.serverAgentStatus = 'idle';
        this.setAppState({
          streamingPhase: this.activeShell !== undefined ? 'shell' : 'idle',
          stepRetry: null,
        });
        return;
      }
      case 'item.started': {
        this.handleItemStarted(frame.item);
        return;
      }
      case 'item.delta': {
        this.handleItemDelta(frame.item_id, frame.field, frame.delta);
        return;
      }
      case 'item.updated': {
        this.handleItemUpdated(frame.item_id, frame.set);
        return;
      }
      case 'item.ended': {
        this.handleItemEnded(frame.item);
        return;
      }
      case 'notice': {
        this.showStatus(frame.detail ? `${frame.title}: ${frame.detail}` : frame.title, frame.level === 'error' ? 'error' : frame.level === 'warning' ? 'warning' : undefined);
        return;
      }
    }
  }

  private applyAgentState(frame: AgentEventMessage): void {
    this.serverAgentStatus = frame.status;
    const patch: Partial<AppState> = {
      isCompacting: frame.compacting,
      planMode: frame.plan_mode,
      swarmMode: frame.swarm_mode,
      towerMode: frame.tower_mode,
    };
    if (frame.model !== undefined) patch.model = frame.model;
    if (frame.permission_mode !== undefined) patch.permissionMode = frame.permission_mode;
    if (frame.status === 'idle' && this.activeShell === undefined) {
      patch.streamingPhase = 'idle';
    } else if (frame.status === 'running' && this.state.appState.streamingPhase === 'idle') {
      patch.streamingPhase = 'waiting';
    }
    this.setAppState(patch);
    this.updateEditorBorder();
  }

  private renderTurnsSnapshot(turns: readonly ConversationTurn[]): void {
    for (const turn of turns) {
      for (const item of turn.items) {
        if (this.renderedItemIds.has(item.item_id)) continue;
        this.renderCompletedItem(item);
      }
      if (turn.status === 'ended' && turn.outcome === 'interrupted') {
        this.showStatus(TURN_INTERRUPTED_BY_USER_NOTICE, 'error');
      } else if (turn.status === 'ended' && turn.outcome === 'failed' && turn.error !== undefined) {
        this.showError(`${turn.error.code}: ${turn.error.message}`);
      }
    }
    this.state.ui.requestRender();
  }

  private renderCompletedItem(item: ConversationItem): void {
    this.renderedItemIds.add(item.item_id);
    switch (item.type) {
      case 'user_message': {
        if (item.text.trim().length === 0) return;
        this.hasContent = true;
        for (const pid of item.prompt_ids) this.renderedUserPromptIds.add(pid);
        this.state.transcriptContainer.addChild(new UserMessageComponent(item.text));
        return;
      }
      case 'reasoning': {
        if (item.text.trim().length === 0) return;
        this.hasContent = true;
        const thinking = new ThinkingComponent(item.text, true, 'finalized', this.state.ui);
        this.state.transcriptContainer.addChild(thinking);
        return;
      }
      case 'assistant_message': {
        if (item.text.trim().length === 0) return;
        this.hasContent = true;
        const msg = new AssistantMessageComponent();
        msg.updateContent(item.text);
        this.state.transcriptContainer.addChild(msg);
        return;
      }
      case 'tool_call': {
        this.hasContent = true;
        const block = toToolCallBlockData(item);
        const result =
          item.status === 'ended'
            ? {
                tool_call_id: item.item_id,
                output: item.error ?? item.output ?? '',
                is_error: item.error !== undefined || item.outcome === 'failed',
              }
            : undefined;
        const tc = new ToolCallComponent(block, result, this.state.ui, this.state.appState.workDir);
        this.state.transcriptContainer.addChild(tc);
        return;
      }
      case 'system': {
        if (item.kind === 'compaction') {
          const comp = new CompactionComponent(this.state.ui, item.instruction);
          if (item.outcome === 'interrupted') comp.markCanceled();
          else comp.markDone(item.tokens_before, item.tokens_after, item.summary);
          this.state.transcriptContainer.addChild(comp);
        }
        return;
      }
      case 'notification': {
        this.showStatus(`${item.title}: ${item.body}`);
        return;
      }
    }
  }

  private handleItemStarted(item: ConversationItem): void {
    if (this.renderedItemIds.has(item.item_id)) return;
    this.renderedItemIds.add(item.item_id);
    this.hasContent = true;

    switch (item.type) {
      case 'user_message': {
        if (item.prompt_ids.some((pid) => this.renderedUserPromptIds.has(pid))) return;
        for (const pid of item.prompt_ids) this.renderedUserPromptIds.add(pid);
        this.state.transcriptContainer.addChild(new UserMessageComponent(item.text));
        this.state.ui.requestRender();
        return;
      }
      case 'reasoning': {
        const comp = new ThinkingComponent(item.text, true, 'live', this.state.ui);
        this.liveThinkings.set(item.item_id, {
          component: comp,
          text: item.text,
          startedAt: Date.now(),
        });
        this.state.transcriptContainer.addChild(comp);
        this.setAppState({ streamingPhase: 'thinking' });
        this.state.ui.requestRender();
        return;
      }
      case 'assistant_message': {
        const comp = new AssistantMessageComponent();
        if (item.text.length > 0) comp.updateContent(item.text);
        this.liveAssistants.set(item.item_id, { component: comp, text: item.text });
        this.state.transcriptContainer.addChild(comp);
        this.setAppState({ streamingPhase: 'composing' });
        this.state.ui.requestRender();
        return;
      }
      case 'tool_call': {
        const block = toToolCallBlockData(item);
        const comp = new ToolCallComponent(block, undefined, this.state.ui, this.state.appState.workDir);
        this.liveTools.set(item.item_id, {
          component: comp,
          name: item.name,
          inputText: item.input_text ?? '',
          args: safeRecord(item.input),
          startedAt: Date.now(),
        });
        this.state.transcriptContainer.addChild(comp);
        this.setAppState({ streamingPhase: 'waiting' });
        this.state.ui.requestRender();
        return;
      }
      default:
        return;
    }
  }

  private handleItemDelta(
    itemId: string,
    field: 'text' | 'input_text' | 'output',
    delta: string,
  ): void {
    const assistant = this.liveAssistants.get(itemId);
    if (assistant !== undefined && field === 'text') {
      assistant.text += delta;
      assistant.component.updateContent(assistant.text);
      this.setAppState({ streamingPhase: 'composing' });
      this.state.ui.requestRender();
      return;
    }
    const thinking = this.liveThinkings.get(itemId);
    if (thinking !== undefined && field === 'text') {
      thinking.text += delta;
      thinking.component.setText(thinking.text);
      this.setAppState({ streamingPhase: 'thinking' });
      this.state.ui.requestRender();
      return;
    }
    const tool = this.liveTools.get(itemId);
    if (tool !== undefined) {
      if (field === 'input_text') {
        tool.inputText += delta;
        tool.component.updateToolCall({
          id: itemId,
          name: tool.name,
          args: tool.args,
          streamingArguments: tool.inputText,
        });
      } else if (field === 'output') {
        tool.component.appendLiveOutput(delta);
      }
      this.state.ui.requestRender();
    }
  }

  private handleItemUpdated(
    itemId: string,
    set: Partial<Omit<ToolCallItem, 'type' | 'item_id'>>,
  ): void {
    const tool = this.liveTools.get(itemId);
    if (tool === undefined) return;
    if (set.name !== undefined) tool.name = set.name;
    if (set.input !== undefined) tool.args = safeRecord(set.input);
    tool.component.updateToolCall({
      id: itemId,
      name: tool.name,
      args: tool.args,
      streamingArguments: tool.inputText || undefined,
    });
    this.state.ui.requestRender();
  }

  private handleItemEnded(item: ConversationItem): void {
    if (item.type === 'assistant_message') {
      const live = this.liveAssistants.get(item.item_id);
      this.liveAssistants.delete(item.item_id);
      if (live !== undefined) {
        live.text = item.text;
        live.component.updateContent(item.text);
      } else if (!this.renderedItemIds.has(item.item_id)) {
        this.renderCompletedItem(item);
      }
      this.state.ui.requestRender();
      return;
    }
    if (item.type === 'reasoning') {
      const live = this.liveThinkings.get(item.item_id);
      this.liveThinkings.delete(item.item_id);
      if (live !== undefined) {
        live.component.setText(item.text);
        live.component.finalize({ known: true, ms: Math.max(0, Date.now() - live.startedAt) });
      }
      this.state.ui.requestRender();
      return;
    }
    if (item.type === 'tool_call') {
      const live = this.liveTools.get(item.item_id);
      this.liveTools.delete(item.item_id);
      const isError = item.error !== undefined || item.outcome === 'failed';
      const output = item.error ?? item.output ?? '';
      if (live !== undefined) {
        if (item.input !== undefined) {
          live.args = safeRecord(item.input);
          live.component.updateToolCall({
            id: item.item_id,
            name: item.name,
            args: live.args,
          });
        }
        live.component.setResult(
          { tool_call_id: item.item_id, output, is_error: isError },
          { known: true, ms: Math.max(0, Date.now() - live.startedAt) },
        );
      } else if (!this.renderedItemIds.has(item.item_id)) {
        this.renderCompletedItem(item);
      }
      this.state.ui.requestRender();
      return;
    }
    if (!this.renderedItemIds.has(item.item_id)) {
      this.renderCompletedItem(item);
      this.state.ui.requestRender();
    }
  }

  private finalizeLiveItems(): void {
    for (const live of this.liveThinkings.values()) {
      live.component.finalize({ known: true, ms: Math.max(0, Date.now() - live.startedAt) });
    }
    this.liveThinkings.clear();
    this.liveAssistants.clear();
    this.liveTools.clear();
  }

  private handleInteractionFrame(frame: InteractionEventMessage): void {
    if (frame.kind !== 'approval') return;
    if (frame.status === 'pending') {
      if (!this.pendingInteractions.some((item) => item.interaction_id === frame.interaction_id)) {
        this.pendingInteractions.push(frame);
      }
      if (this.activeApprovalId === undefined) {
        this.showNextApproval();
      }
      return;
    }
    this.pendingInteractions = this.pendingInteractions.filter(
      (item) => item.interaction_id !== frame.interaction_id,
    );
    if (this.activeApprovalId === frame.interaction_id) {
      this.hideApprovalPanel();
      this.showNextApproval();
    }
  }

  private showNextApproval(): void {
    const next = this.pendingInteractions[0];
    if (next === undefined) return;
    this.activeApprovalId = next.interaction_id;

    const approvalReq: ApprovalRequest = {
      toolCallId: next.tool_call_id ?? next.interaction_id,
      toolName: next.request.tool_name,
      action: next.request.action,
      display: (next.request.tool_input_display ?? { kind: 'generic', summary: next.request.action }) as ToolInputDisplay,
    };
    const panelData = adaptApprovalRequest(approvalReq);
    const panel = new ApprovalPanelComponent(
      { data: panelData },
      (response: ApprovalPanelResponse) => {
        void this.submitApprovalResponse(next, response);
      },
      undefined,
      undefined,
      {
        layout: isViewportTUI(this.state.ui)
          ? { maxBodyRows: DOCK_APPROVAL_ROWS }
          : undefined,
      },
    );
    this.activeApprovalPanel = panel;
    this.state.livePane.pendingApproval = { data: panelData };
    setEditorSlot(this.state, panel);
    this.state.ui.setFocus(panel);
    this.updateActivityPane();
    this.state.ui.requestRender();
  }

  private async submitApprovalResponse(
    interaction: Extract<InteractionEventMessage, { kind: 'approval' }>,
    panelResponse: ApprovalPanelResponse,
  ): Promise<void> {
    const adapted = adaptPanelResponse(panelResponse);
    this.hideApprovalPanel();
    this.pendingInteractions = this.pendingInteractions.filter(
      (item) => item.interaction_id !== interaction.interaction_id,
    );

    const decisionLabel =
      adapted.decision === 'approved'
        ? adapted.scope === 'session'
          ? 'Approved for session'
          : 'Approved'
        : adapted.decision === 'rejected'
          ? 'Rejected'
          : 'Cancelled';
    this.showStatus(`${decisionLabel}: ${interaction.request.action}`);

    try {
      await this.client.respondInteraction(this.currentSessionId, interaction.interaction_id, {
        kind: 'approval',
        decision: adapted.decision,
        scope: adapted.scope,
        feedback: adapted.feedback,
        selected_label: adapted.selectedLabel,
      });
    } catch (error) {
      this.showError(`Approval response failed: ${formatErrorMessage(error)}`);
    }
    this.showNextApproval();
  }

  private hideApprovalPanel(): void {
    if (this.activeApprovalPanel === undefined) return;
    this.activeApprovalPanel = undefined;
    this.activeApprovalId = undefined;
    this.state.livePane.pendingApproval = null;
    if (this.activeSessionPicker === undefined) {
      setEditorSlot(this.state, this.state.editor);
      this.state.ui.setFocus(this.state.editor);
    }
    this.updateActivityPane();
    this.state.ui.requestRender();
  }

  private async fetchSessionsInBackground(): Promise<void> {
    try {
      const listed = await this.client.listSessions({
        cwd: this.state.appState.workDir,
        page_size: 20,
      });
      this.state.sessions = listed.items
        .filter((item): item is KapSession => 'cwd' in item)
        .map(kapSessionToRow);
    } catch {}
  }

  private updateQueueDisplay(): void {
    const { queueContainer, queuePane, queuedMessages } = this.state;
    if (queuedMessages.length === 0) {
      queuePane.scrollBodyToTop();
      queueContainer.clear();
      return;
    }
    queuePane.setOptions({
      messages: queuedMessages,
      isCompacting: this.state.appState.isCompacting,
      isStreaming: this.serverAgentStatus === 'running' || this.state.appState.streamingPhase !== 'idle',
      canSteerImmediately: !this.state.appState.isCompacting,
      availableModels: this.state.appState.availableModels,
    });
    if (queueContainer.children.length === 0) queueContainer.addChild(queuePane);
  }

  private updateActivityPane(): void {
    this.state.activityContainer.clear();
    if (this.activeApprovalPanel !== undefined || this.activeSessionPicker !== undefined) {
      this.stopActivitySpinner();
      return;
    }
    const phase = this.state.appState.streamingPhase;
    if (phase === 'idle' && !this.state.appState.isCompacting) {
      this.stopActivitySpinner();
      this.state.activityContainer.addChild(new Spacer(1));
      return;
    }
    const mode = this.state.appState.isCompacting
      ? 'compacting'
      : phase === 'thinking'
        ? 'thinking'
        : phase === 'composing'
          ? 'composing'
          : 'waiting';
    if (this.activitySpinner === undefined) {
      this.activitySpinner = new MoonLoader(
        this.state.ui,
        mode === 'waiting' ? 'moon' : 'braille',
        (s) => currentTheme.fg('primary', s),
        mode === 'compacting' ? 'Compacting…' : 'Working…',
      );
    }
    this.state.activityContainer.addChild(
      new ActivityPaneComponent({ mode, spinner: this.activitySpinner }),
    );
  }

  private stopActivitySpinner(): void {
    this.activitySpinner?.stop();
    this.activitySpinner = undefined;
  }

  private updateEditorBorder(): void {
    const mode = this.state.appState.inputMode;
    if (mode === 'bash') {
      this.state.editor.borderColor = (s) => currentTheme.fg('shellMode', s);
    } else if (this.state.appState.planMode) {
      this.state.editor.borderColor = (s) => currentTheme.fg('accent', s);
    } else {
      this.state.editor.borderColor = (s) => currentTheme.fg('border', s);
    }
  }

  private renderWelcome(): void {
    if (this.state.transcriptContainer.children.some((c) => c instanceof WelcomeComponent)) return;
    this.state.transcriptContainer.insertChild(0, new WelcomeComponent(this.state.appState));
    this.state.transcriptContainer.invalidate();
  }

  private clearTranscript(): void {
    this.liveAssistants.clear();
    this.liveThinkings.clear();
    this.liveTools.clear();
    this.renderedItemIds.clear();
    this.renderedUserPromptIds.clear();
    for (const child of this.state.transcriptContainer.children) {
      if (hasDispose(child)) child.dispose();
    }
    this.state.transcriptContainer.clear();
    this.state.transcriptEntries = [];
    this.renderWelcome();
    this.state.ui.requestRender();
  }

  private setAppState(patch: Partial<AppState>): void {
    if (!hasPatchChanges(this.state.appState, patch)) return;
    Object.assign(this.state.appState, patch);
    this.state.footer.setState(this.state.appState);
    this.updateActivityPane();
    this.updateQueueDisplay();
    this.state.ui.requestRender();
  }

  private showStatus(message: string, color?: ColorToken): void {
    this.state.transcriptContainer.addChild(new StatusMessageComponent(message, color));
    this.state.ui.requestRender();
  }

  private showError(message: string): void {
    this.showStatus(`${ERROR_STATUS_PREFIX}${message}`, 'error');
  }

  private armPendingExit(kind: 'ctrl-c' | 'ctrl-d', hint: string): void {
    this.clearPendingExit();
    this.state.footer.setTransientHint(hint);
    this.state.ui.requestRender();
    const timer = setTimeout(() => {
      this.clearPendingExit();
    }, EXIT_CONFIRM_WINDOW_MS);
    timer.unref?.();
    this.pendingExit = { kind, timer };
  }

  private clearPendingExit(): void {
    if (this.pendingExit === null) return;
    clearTimeout(this.pendingExit.timer);
    this.pendingExit = null;
    this.state.footer.setTransientHint(null);
    this.state.ui.requestRender();
  }

  private registerSignalHandlers(): void {
    const signals: NodeJS.Signals[] =
      process.platform === 'win32' ? ['SIGTERM', 'SIGINT'] : ['SIGTERM', 'SIGINT', 'SIGHUP'];
    for (const signal of signals) {
      const code = signalExitCode(signal);
      const handler = (): void => {
        if (this.isShuttingDown) {
          restoreTerminalModes();
          process.exit(code);
        }
        void this.stop(code).finally(() => process.exit(code));
      };
      process.prependListener(signal, handler);
      this.signalCleanups.push(() => process.off(signal, handler));
    }
  }

  private unregisterSignalHandlers(): void {
    for (const cleanup of this.signalCleanups) cleanup();
    this.signalCleanups = [];
  }
}

function toToolCallBlockData(item: ToolCallItem): ToolCallBlockData {
  return {
    id: item.item_id,
    name: item.name,
    args: safeRecord(item.input),
    streamingArguments: item.input_text,
    ...(item.status === 'ended'
      ? {
          result: {
            tool_call_id: item.item_id,
            output: item.error ?? item.output ?? '',
            is_error: item.error !== undefined || item.outcome === 'failed',
          },
        }
      : {}),
  };
}
