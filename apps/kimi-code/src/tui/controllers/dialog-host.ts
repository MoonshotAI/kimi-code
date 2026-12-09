import type { Session } from '@moonshot-ai/kimi-code-sdk';
import { isKittyProtocolActive, type Component, type Focusable } from '@moonshot-ai/pi-tui';

import { t } from '#/i18n';
import { resolveFollowUpBehavior } from '#/tui/config';
import {
  DOCK_APPROVAL_ROWS,
  DOCK_QUESTION_ROWS,
  DOCK_SESSION_PICKER_ROWS,
} from '#/tui/constant/rendering';
import { setEditorSlot } from '#/tui/tui-state';

import type { KimiSlashCommand } from '../commands';
import {
  ApprovalPanelComponent,
  type ApprovalPanelResponse,
} from '../components/dialogs/approval-panel';
import {
  ApprovalPreviewViewer,
  type ApprovalPreviewBlock,
} from '../components/dialogs/approval-preview';
import { getDefaultKeyboardShortcuts, HelpPanelComponent } from '../components/dialogs/help-panel';
import { QuestionDialogComponent } from '../components/dialogs/question-dialog';
import {
  SessionPickerComponent,
  type SessionRow,
  type SessionsScope,
} from '../components/dialogs/session-picker';
import { SESSION_LIST_PAGE_SIZE } from '../constant/kimi-tui';
import { adaptPanelResponse } from '../reverse-rpc/approval/adapter';
import type { ApprovalController } from '../reverse-rpc/approval/controller';
import type { QuestionController } from '../reverse-rpc/question/controller';
import type { ApprovalPanelData, QuestionPanelData } from '../reverse-rpc/types';
import type { TUIState } from '../state';
import type { LivePaneState } from '../types';
import { formatErrorMessage } from '../utils/event-payload';
import type { ResumePlan } from '../utils/session-location';
import {
  beginScreenTakeover,
  endScreenTakeover,
  type ScreenTakeover,
} from '../utils/screen-takeover';
import { notifyTerminalOnce } from '../utils/terminal-notification';
import type { EditorKeyboardController } from './editor-keyboard';

/**
 * Everything the dialog host needs from the `KimiTUI` coordinator: shared UI
 * state plus the session-runtime and presentation operations the dialogs
 * trigger. The reverse-rpc responders are injected directly.
 */
export interface DialogHost {
  readonly state: TUIState;
  readonly editorKeyboard: EditorKeyboardController;
  getSlashCommands(): readonly KimiSlashCommand[];
  fetchSessions(scope?: SessionsScope, requestToken?: number): Promise<boolean>;
  fetchMoreSessions(
    waitForInFlight?: boolean,
    scope?: SessionsScope,
    requestToken?: number,
  ): Promise<boolean>;
  drainSessionsForSearch(scope?: SessionsScope, requestToken?: number): Promise<void>;
  planResumeForSession(session: SessionRow): Promise<ResumePlan>;
  resumeSession(targetSessionId: string, plan?: ResumePlan): Promise<boolean>;
  requireSession(): Session;
  stop(exitCode?: number): Promise<void>;
  applyStartupModesToResumedSession(session: Session): Promise<void>;
  applyStartupPermissionAndPlanToAppState(): void;
  showResumeOtherWorkDirHint(session: SessionRow): Promise<void>;
  deleteSessionFromPicker(session: SessionRow): Promise<void>;
  /** Archive or restore a session from the picker; hosts without it hide Ctrl+E. */
  archiveSessionFromPicker?(session: SessionRow, archived: boolean): Promise<void>;
  showError(message: string): void;
  patchLivePane(patch: Partial<LivePaneState>): void;
  toggleToolOutputExpansion(): void;
  updateEditorBorderHighlight(text: string): void;
  promptOptimizerEnabled(): boolean;
}

/**
 * Owns the editor-replacement lifecycle: the mount/restore primitives and the
 * full-screen dialogs that temporarily take over the input area (help panel,
 * session picker, approval panel + full-screen preview, question dialog).
 */
export class DialogHostController {
  private readonly host: DialogHost;
  private readonly approvalController: ApprovalController;
  private readonly questionController: QuestionController;

  // The currently-mounted approval panel, if any. Kept so the full-screen
  // preview viewer can restore focus to the exact same instance (and its
  // selection / feedback state) when it closes.
  private activeApprovalPanel: ApprovalPanelComponent | undefined;
  // Active full-screen approval preview. While set, the previous screen is
  // stashed in `takeover` (root children in regular mode, the layout root in
  // fullscreen); closing restores it.
  private approvalPreview:
    | {
        component: ApprovalPreviewViewer;
        takeover: ScreenTakeover;
        panel: ApprovalPanelComponent;
      }
    | undefined;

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
  /**
   * Callback of the panel currently occupying the editor slot, invoked right
   * before it is displaced (see {@link mountEditorReplacement}).
   */
  private displacedCallback: (() => void) | undefined;

  constructor(
    host: DialogHost,
    approvalController: ApprovalController,
    questionController: QuestionController,
  ) {
    this.host = host;
    this.approvalController = approvalController;
    this.questionController = questionController;
  }

  mountEditorReplacement(panel: Component & Focusable, onDisplaced?: () => void): void {
    const displaced = this.displacedCallback;
    this.displacedCallback = onDisplaced;
    if (this.host.state.activeDialog === 'model-switch-confirm') {
      this.host.state.activeDialog = null;
    }
    this.host.state.editorReplacementMounted = true;
    // A `clear()`ed panel gets no dispose hook, so its pending decision would
    // be unreachable forever; tell the panel being evicted first.
    displaced?.();
    setEditorSlot(this.host.state, panel);
    this.host.state.ui.setFocus(panel);
    this.host.state.ui.requestRender();
  }

  restoreEditor(): void {
    this.displacedCallback = undefined;
    this.host.state.editorReplacementMounted = false;
    setEditorSlot(this.host.state, this.host.state.editor);
    this.host.state.ui.setFocus(this.host.state.editor);
    // Differential render only: closing a tall panel leaves the editor a few
    // rows above the bottom (blank tail) until the next append, but avoids a
    // destructive full redraw on every dialog close.
    this.host.state.ui.requestRender();
  }

  restoreInputText(text: string): void {
    this.restoreEditor();
    this.host.state.editor.setText(text);
    this.host.updateEditorBorderHighlight(text);
    this.host.state.ui.requestRender();
  }

  showHelpPanel(): void {
    this.host.state.activeDialog = 'help';
    this.mountEditorReplacement(
      new HelpPanelComponent({
        commands: this.host.getSlashCommands(),
        shortcuts: getDefaultKeyboardShortcuts({
          promptOptimizerEnabled: this.host.promptOptimizerEnabled(),
          followUpBehavior: resolveFollowUpBehavior(this.host.state.appState.followUpBehavior),
          ctrlEnterRecognized: isKittyProtocolActive(),
          tuiMode: this.host.state.ui.mode,
        }),
        // Fit the terminal (borders + scroll info take 3 rows) instead of
        // the fixed 24-row window, which overflows short terminals.
        maxVisible: Math.max(5, this.host.state.terminal.rows - 3),
        onClose: () => {
          this.hideHelpPanel();
        },
      }),
    );
  }

  private hideHelpPanel(): void {
    this.host.state.activeDialog = null;
    this.restoreEditor();
  }

  async showSessionPicker(): Promise<void> {
    await this.openSessionPicker({
      applyStartupModes: false,
      closeOnCancel: false,
      forwardEditorExit: false,
    });
  }

  async bootstrapFromPicker(): Promise<void> {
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
    const loaded = await this.host.fetchSessions('cwd', requestToken);
    if (!loaded && requestToken !== this.sessionPickerScopeRequestToken) return;
    if (!loaded) {
      this.host.state.sessionsScope = 'cwd';
      this.host.state.sessionsNextCursor = undefined;
      this.host.state.sessions = [];
      this.host.showError(t('tui.statusMessages.failedToLoadSessions'));
    }
    this.remountSessionPicker();
  }

  private async selectSessionPickerScope(
    nextScope: SessionsScope,
    selectedSessionId: string,
  ): Promise<void> {
    const requestToken = ++this.sessionPickerScopeRequestToken;
    if (!(await this.host.fetchSessions(nextScope, requestToken))) {
      if (
        requestToken === this.sessionPickerScopeRequestToken &&
        this.host.state.activeDialog === 'session-picker'
      ) {
        this.sessionPickerComponent?.clearPendingScope();
        this.host.showError(
          t('tui.statusMessages.failedToLoadScopeSessions', { scope: nextScope }),
        );
      }
      return;
    }
    if (this.host.state.activeDialog !== 'session-picker') return;
    this.remountSessionPicker(selectedSessionId);
  }

  remountSessionPicker(initialSelectedSessionId?: string): void {
    this.mountSessionPicker({
      initialSelectedSessionId,
      applyStartupModes: this.sessionPickerOptions.applyStartupModes,
      onCancel: () => {
        this.hideSessionPicker();
        if (this.sessionPickerOptions.closeOnCancel) void this.host.stop();
      },
      onCtrlC: this.sessionPickerOptions.forwardEditorExit
        ? () => {
            this.host.state.editor.onCtrlC?.();
          }
        : undefined,
      onCtrlD: this.sessionPickerOptions.forwardEditorExit
        ? () => {
            this.host.state.editor.onCtrlD?.();
          }
        : undefined,
    });
  }

  /**
   * Discards in-flight picker work (page fetches, a pending scope-toggle
   * remount) by superseding the request token. Used when the picker state is
   * about to be rebuilt out from under those requests, e.g. by a delete.
   */
  invalidateSessionPickerRequests(): void {
    this.sessionPickerScopeRequestToken += 1;
  }

  hideSessionPicker(): void {
    this.sessionPickerScopeRequestToken += 1;
    this.sessionPickerComponent = undefined;
    this.host.editorKeyboard.clearPendingExit();
    this.host.state.activeDialog = null;
    this.restoreEditor();
  }

  private mountSessionPicker(options: {
    readonly onCancel: () => void;
    readonly onCtrlC?: () => void;
    readonly onCtrlD?: () => void;
    readonly initialSelectedSessionId?: string;
    // CLI mode flags (--auto/--yolo/--plan) target the session picked at
    // startup (bare --session); later /sessions switches keep the picked
    // session's own persisted modes.
    readonly applyStartupModes?: boolean;
  }): void {
    this.host.state.activeDialog = 'session-picker';
    const pickerScope = this.host.state.sessionsScope;
    const pickerToken = this.sessionPickerScopeRequestToken;
    const picker = new SessionPickerComponent({
      sessions: this.host.state.sessions,
      loading: this.host.state.loadingSessions,
      currentSessionId: this.host.state.appState.sessionId,
      scope: pickerScope,
      showTabs: this.host.state.appState.isGitRepo === true,
      archivedEnabled: this.host.archiveSessionFromPicker !== undefined,
      layout:
        this.host.state.dockContainer === undefined
          ? undefined
          : { maxBodyRows: DOCK_SESSION_PICKER_ROWS },
      initialSelectedSessionId: options.initialSelectedSessionId,
      pageSize: SESSION_LIST_PAGE_SIZE,
      hasMore: this.host.state.sessionsNextCursor !== undefined,
      loadingMore: this.host.state.sessionsLoadingMore,
      onLoadMore: () => {
        void this.host.fetchMoreSessions(false, pickerScope, pickerToken);
      },
      onSearchDrain: () => {
        void this.host.drainSessionsForSearch(pickerScope, pickerToken);
      },
      onSelect: (session: SessionRow) =>
        this.handleSessionPickerSelect(session, options.applyStartupModes === true).catch(
          (error) => {
            this.host.showError(
              t('tui.statusMessages.failedToApplyStartupFlags', {
                message: formatErrorMessage(error),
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
          this.host.state.sessionsScope === 'all' ? 'cwd' : 'all',
          selectedSessionId,
        );
      },
      requestRender: () => {
        this.host.state.ui.requestRender();
      },
      onDeleteRequest: (session: SessionRow) => this.host.deleteSessionFromPicker(session),
      onArchiveRequest: (session: SessionRow, archived: boolean) =>
        this.host.archiveSessionFromPicker === undefined
          ? Promise.resolve()
          : this.host.archiveSessionFromPicker(session, archived),
    });
    this.sessionPickerComponent = picker;
    this.mountEditorReplacement(picker);
  }

  private async handleSessionPickerSelect(
    session: SessionRow,
    applyStartupModes: boolean,
  ): Promise<void> {
    // Invalidate any pending scope-toggle remount: it would replace the picker
    // and drop the selection lock.
    this.sessionPickerScopeRequestToken += 1;
    const plan = await this.host.planResumeForSession(session);
    if (plan.kind === 'other-project') {
      await this.host.showResumeOtherWorkDirHint(session);
      if (applyStartupModes) await this.host.stop(0);
      return;
    }

    const switched = await this.host.resumeSession(session.id, plan);
    if (!switched) return;
    if (applyStartupModes) {
      await this.host.applyStartupModesToResumedSession(this.host.requireSession());
      this.host.applyStartupPermissionAndPlanToAppState();
    }
    this.hideSessionPicker();
  }

  /**
   * Show a pending approval as an inline region of the status surface.
   *
   * The panel does not replace the editor: the draft stays visible and typed
   * text survives the prompt, which is the point of moving approvals into the
   * strip. `livePane.pendingApproval` is still patched because the activity
   * pane and the survey gate read it as "the user owes an answer".
   */
  showApprovalPanel(payload: ApprovalPanelData): void {
    this.host.patchLivePane({ pendingApproval: { data: payload } });
    notifyTerminalOnce(this.host.state, `approval:${payload.id}`, {
      title: t('tui.messages.kimiTuiApprovalRequired'),
      body: payload.tool_name,
    });
    const panel = new ApprovalPanelComponent(
      { data: payload },
      (response: ApprovalPanelResponse) => {
        this.approvalController.respond(adaptPanelResponse(response));
      },
      () => {
        this.host.toggleToolOutputExpansion();
      },
      (block) => {
        this.openApprovalPreview(panel, block);
      },
      {
        layout:
          this.host.state.dockContainer === undefined
            ? undefined
            : { maxBodyRows: DOCK_APPROVAL_ROWS },
        isTerminalFocused: () => this.host.state.terminalState.focused,
        wasTyping: this.isEditorMidComposition(),
      },
    );
    this.activeApprovalPanel = panel;
    this.host.state.approvalRegion.show(payload, panel);
    this.host.state.statusSurface.focusRegion('approval');
    this.host.state.ui.requestRender();
  }

  /**
   * Whether the editor holds an unsent draft, which means the keystroke that
   * submits the next approval probably belonged to that draft.
   *
   * Reading the draft is the honest signal available: pi-tui delivers input
   * synchronously with no buffer to inspect, so "was the user typing" has to be
   * inferred from whether they left text behind. A prompt arriving while they
   * were mid-word is exactly the case that must not approve on their behalf;
   * a prompt arriving to an empty editor cannot have interrupted anything.
   *
   * A non-empty draft is a conservative over-estimate — the user may have
   * parked text there minutes ago — but the failure it produces is one extra
   * Enter, while the failure it prevents is an unwanted approval.
   */
  private isEditorMidComposition(): boolean {
    try {
      return this.host.state.editor.getText().trim().length > 0;
    } catch {
      return false;
    }
  }

  hideApprovalPanel(): void {
    // If the full-screen preview is open, fold it back first so the saved
    // screen state is restored before the region goes away.
    if (this.approvalPreview !== undefined) this.closeApprovalPreview();
    this.activeApprovalPanel = undefined;
    this.host.state.approvalRegion.clear();
    // Hand the keyboard back: the approval had it, and leaving focus on an
    // empty region would strand the next keystroke.
    this.host.state.statusSurface.focusRegion(null);
    this.host.patchLivePane({ pendingApproval: null });
    this.host.state.ui.requestRender();
  }

  // Mounts the full-screen approval preview viewer on top of the current
  // approval panel. Uses the same nested-takeover pattern as
  // openTaskOutputViewer: beginScreenTakeover swaps the viewer in (root
  // children in regular mode, layout root in fullscreen) and closing restores
  // it. The approval panel instance is
  // kept around in `activeApprovalPanel` so its selection state survives.
  private openApprovalPreview(panel: ApprovalPanelComponent, block: ApprovalPreviewBlock): void {
    if (this.approvalPreview !== undefined) return;
    const viewer = new ApprovalPreviewViewer(
      {
        block,
        onClose: () => {
          this.closeApprovalPreview();
        },
      },
      this.host.state.terminal,
    );
    const takeover = beginScreenTakeover(this.host.state.ui, viewer);
    this.host.state.ui.setFocus(viewer);
    this.host.state.ui.requestRender(true);
    this.approvalPreview = { component: viewer, takeover, panel };
  }

  private closeApprovalPreview(): void {
    const preview = this.approvalPreview;
    if (preview === undefined) return;
    this.approvalPreview = undefined;
    endScreenTakeover(this.host.state.ui, preview.takeover);
    this.host.state.ui.setFocus(preview.panel);
    this.host.state.ui.requestRender(true);
  }

  showQuestionDialog(payload: QuestionPanelData): void {
    this.host.patchLivePane({ pendingQuestion: { data: payload } });
    notifyTerminalOnce(this.host.state, `question:${payload.id}`, {
      title: t('tui.messages.kimiTuiNeedsAnswer'),
      body: payload.questions[0]?.question,
    });
    const dialog = new QuestionDialogComponent(
      { data: payload },
      (response) => {
        this.questionController.respond(response);
      },
      6,
      () => {
        this.host.toggleToolOutputExpansion();
      },
      {
        layout:
          this.host.state.dockContainer === undefined
            ? undefined
            : { maxBodyRows: DOCK_QUESTION_ROWS },
        isTerminalFocused: () => this.host.state.terminalState.focused,
      },
    );
    this.mountEditorReplacement(dialog);
  }

  hideQuestionDialog(): void {
    this.host.patchLivePane({ pendingQuestion: null });
    this.restoreEditor();
  }

  /**
   * Monotonic token bumped on picker close/scope switch; in-flight page
   * fetches (fetchMoreSessions on the host) compare against it to discard
   * superseded results.
   */
  get sessionPickerRequestToken(): number {
    return this.sessionPickerScopeRequestToken;
  }

  setSessionPickerPaging(hasMore: boolean, loadingMore: boolean): void {
    this.sessionPickerComponent?.setPaging(hasMore, loadingMore);
  }

  appendSessionPickerRows(rows: SessionRow[]): void {
    this.sessionPickerComponent?.appendSessions(rows);
  }
}
