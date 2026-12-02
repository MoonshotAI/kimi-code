import type { BackgroundTaskInfo, Session } from '@moonshot-ai/kimi-code-sdk';
import type { ProcessTerminal, TUI } from '@moonshot-ai/pi-tui';

import { t } from '#/i18n';
import type { Theme } from '#/tui/theme';

import { TasksPanelComponent, type TasksTab } from '../components/dialogs/tasks-browser';
import type { CustomEditor } from '../components/editor/custom-editor';
import type { AppState } from '../types';
import {
  beginScreenTakeover,
  endScreenTakeover,
  type ScreenTakeover,
} from '../utils/screen-takeover';
import type { SessionEventHandler } from './session-event-handler';
import type { SubagentActivityRecord } from './subagent-activity-store';
import { TaskPanelController, type TaskPanelState } from './task-panel-controller';

export interface TasksBrowserHost {
  readonly state: {
    readonly tasksBrowser: TasksBrowserState | undefined;
    readonly theme: Theme;
    readonly terminal: ProcessTerminal;
    readonly ui: TUI;
    readonly editor: CustomEditor;
    readonly appState: Pick<AppState, 'availableModels'>;
  };
  readonly backgroundTasks: ReadonlyMap<string, BackgroundTaskInfo>;
  readonly sessionEventHandler: SessionEventHandler;
  readonly session: Session | undefined;
  showError(msg: string): void;
  setTasksBrowser(value: TasksBrowserState | undefined): void;
}

export type TasksBrowserState = TaskPanelState & {
  component: TasksPanelComponent;
  takeover: ScreenTakeover;
  tab: TasksTab;
  selectedTaskId: string | undefined;
  /** Captured output of the selected task, straight from the engine. */
  output: string | undefined;
  outputLoading: boolean;
  outputRequestId: number;
  activity: SubagentActivityRecord | undefined;
};

export class TasksBrowserController extends TaskPanelController<TasksBrowserState> {
  private lastTasks: readonly BackgroundTaskInfo[] = [];
  private lastVisibleIds: readonly string[] = [];

  constructor(private readonly host: TasksBrowserHost) {
    super();
  }

  protected get panelState(): TasksBrowserState | undefined {
    return this.host.state.tasksBrowser;
  }

  protected get session(): Session | undefined {
    return this.host.session;
  }

  protected get ui(): TUI {
    return this.host.state.ui;
  }

  async show(): Promise<void> {
    const { state } = this.host;
    if (state.tasksBrowser !== undefined) return;

    const session = this.host.session;
    if (session === undefined) {
      this.host.showError(t('tui.statusMessages.noActiveSession'));
      return;
    }

    let tasks: readonly BackgroundTaskInfo[] = [];
    try {
      tasks = await session.listBackgroundTasks({ activeOnly: false });
    } catch (error) {
      this.host.showError(
        t('tui.messages.tasksLoadFailed', {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      return;
    }
    if (state.tasksBrowser !== undefined) return;

    const tab: TasksTab = 'all';
    this.lastTasks = tasks;
    this.lastVisibleIds = this.tasksForTab(tasks, tab).map((task) => task.taskId);
    const selectedTaskId = this.pickInitialSelection(tasks, tab);
    const initialActivity =
      selectedTaskId === undefined ? undefined : this.activityFor(selectedTaskId);
    const component = new TasksPanelComponent({
      tasks,
      tab,
      selectedTaskId,
      height: state.terminal.rows,
      output: undefined,
      outputLoading: false,
      activity: initialActivity,
      cwd: session.workDir,
      flashMessage: undefined,
      availableModels: state.appState.availableModels,
      ...this.buildCallbacks(),
    });

    const takeover = beginScreenTakeover(state.ui, component);
    const pollTimer = this.activatePanel(component);

    this.host.setTasksBrowser({
      component,
      takeover,
      tab,
      selectedTaskId,
      output: undefined,
      outputLoading: false,
      outputRequestId: 0,
      activity: initialActivity,
      flashMessage: undefined,
      flashTimer: undefined,
      pollTimer,
    });

    if (selectedTaskId !== undefined) {
      void this.loadOutput(selectedTaskId);
    }
  }

  close(): void {
    const { state } = this.host;
    const browser = state.tasksBrowser;
    if (browser === undefined) return;
    this.deactivatePanel(browser);

    endScreenTakeover(state.ui, browser.takeover);
    this.host.setTasksBrowser(undefined);
    state.ui.setFocus(state.editor);
    state.ui.requestRender(true);
  }

  repaint(): void {
    const browser = this.host.state.tasksBrowser;
    if (browser === undefined) return;
    const tasks = this.mergeTasksForRepaint(this.host.backgroundTasks, this.lastTasks);
    this.lastTasks = tasks;
    this.ensureSelection(browser, tasks);
    browser.activity = this.activityFor(browser.selectedTaskId);
    this.pushProps(tasks);
  }

  /** Re-read the captured output of the selected task. */
  async refreshOutputViewer(opts: { silent?: boolean } = {}): Promise<void> {
    const browser = this.host.state.tasksBrowser;
    if (browser === undefined || browser.selectedTaskId === undefined) return;
    await this.loadOutput(browser.selectedTaskId, opts);
  }

  // ---------------------------------------------------------------------------

  private pickInitialSelection(
    tasks: readonly BackgroundTaskInfo[],
    tab: TasksTab,
  ): string | undefined {
    const candidates = this.tasksForTab(tasks, tab);
    if (candidates.length === 0) return undefined;
    return candidates.find((t) => t.status === 'running')?.taskId ?? candidates[0]!.taskId;
  }

  private tasksForTab(
    tasks: readonly BackgroundTaskInfo[],
    tab: TasksTab,
  ): readonly BackgroundTaskInfo[] {
    const backgroundOnly = tasks.filter((t) => t.detached !== false);
    if (tab === 'all') return backgroundOnly;
    if (tab === 'running') return backgroundOnly.filter((t) => t.status === 'running');
    return backgroundOnly.filter(
      (t) =>
        t.status === 'completed' ||
        t.status === 'failed' ||
        t.status === 'timed_out' ||
        t.status === 'killed' ||
        t.status === 'lost',
    );
  }

  protected async applyTasks(
    browser: TasksBrowserState,
    tasks: readonly BackgroundTaskInfo[],
  ): Promise<void> {
    this.lastTasks = tasks;
    const reselected = this.ensureSelection(browser, tasks);
    browser.activity = this.activityFor(browser.selectedTaskId);
    this.pushProps(tasks);
    if (browser.selectedTaskId === undefined) return;
    if (reselected) {
      await this.loadOutput(browser.selectedTaskId);
      return;
    }
    if (!browser.outputLoading) {
      await this.loadOutput(browser.selectedTaskId, { silent: true });
    }
  }

  /**
   * Keep the selection on a task the current tab actually shows. A selected
   * task can leave the visible list — it was pruned, or the tab no longer
   * includes it — and leaving its id behind made the detail render one task
   * with another task's output and activity.
   */
  private ensureSelection(
    browser: TasksBrowserState,
    tasks: readonly BackgroundTaskInfo[],
  ): boolean {
    const visible = this.tasksForTab(tasks, browser.tab);
    const previousIds = this.lastVisibleIds;
    const visibleIds = visible.map((task) => task.taskId);
    this.lastVisibleIds = visibleIds;
    const current = browser.selectedTaskId;
    if (current !== undefined && visibleIds.includes(current)) return false;
    const previousIndex = current === undefined ? -1 : previousIds.indexOf(current);
    const index = previousIndex >= 0 ? Math.min(previousIndex, visible.length - 1) : 0;
    const next = visible[index] ?? visible[0];
    browser.selectedTaskId = next?.taskId;
    browser.output = undefined;
    browser.outputLoading = next !== undefined;
    browser.activity = this.activityFor(browser.selectedTaskId);
    return true;
  }

  private pushProps(tasks: readonly BackgroundTaskInfo[]): void {
    const browser = this.host.state.tasksBrowser;
    if (browser === undefined) return;
    browser.component.setProps({
      tasks,
      tab: browser.tab,
      selectedTaskId: browser.selectedTaskId,
      height: this.host.state.terminal.rows,
      output: browser.output,
      outputLoading: browser.outputLoading,
      activity: browser.activity,
      cwd: this.host.session?.workDir,
      flashMessage: browser.flashMessage,
      availableModels: this.host.state.appState.availableModels,
      ...this.buildCallbacks(),
    });
    this.host.state.ui.requestRender();
  }

  /** The in-memory activity of the selected agent task, when this session holds one. */
  private activityFor(taskId: string | undefined) {
    return this.resolveActivity(
      taskId,
      this.host.backgroundTasks,
      this.lastTasks,
      this.host.sessionEventHandler.subAgentEventHandler.activityStore,
    );
  }

  private buildCallbacks(): {
    onSelect: (taskId: string) => void;
    onTabChange: (tab: TasksTab) => void;
    onRefresh: () => void;
    onCancel: () => void;
    onStop: (taskId: string) => void;
    onStopIgnored: (taskId: string, reason: 'terminal') => void;
  } {
    return {
      onSelect: (taskId) => {
        this.handleSelect(taskId);
      },
      onTabChange: (tab) => {
        this.handleTabChange(tab);
      },
      onRefresh: () => {
        this.handleRefresh();
      },
      onCancel: () => {
        this.close();
      },
      onStop: (taskId) => {
        void this.handleStop(taskId);
      },
      onStopIgnored: (taskId, reason) => {
        if (reason === 'terminal') {
          this.flash(t('tui.messages.tasksAlreadyTerminal', { taskId }));
        }
      },
    };
  }

  private handleSelect(taskId: string): void {
    const browser = this.host.state.tasksBrowser;
    if (browser === undefined) return;
    if (browser.selectedTaskId === taskId) return;
    browser.selectedTaskId = taskId;
    browser.output = undefined;
    browser.outputLoading = true;
    browser.activity = this.activityFor(taskId);
    this.repaint();
    void this.loadOutput(taskId);
  }

  private handleTabChange(tab: TasksTab): void {
    const browser = this.host.state.tasksBrowser;
    if (browser === undefined) return;
    browser.tab = tab;
    if (this.ensureSelection(browser, this.lastTasks)) {
      this.repaint();
      if (browser.selectedTaskId !== undefined) void this.loadOutput(browser.selectedTaskId);
      return;
    }
    this.repaint();
  }

  private handleRefresh(): void {
    this.flash(t('tui.messages.tasksRefreshing'), 600);
    void this.refresh();
  }

  private async handleStop(taskId: string): Promise<void> {
    const browser = this.host.state.tasksBrowser;
    if (browser === undefined) return;

    const session = this.host.session;
    if (session === undefined) {
      this.flash(t('tui.statusMessages.noActiveSession'));
      return;
    }

    this.flash(t('tui.messages.tasksStopping', { taskId }), 1500);
    try {
      await session.stopBackgroundTask(taskId, {
        reason: t('tui.messages.tasksStopReasonUserInitiated'),
      });
      await this.refresh({ silent: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.flash(t('tui.messages.tasksStopFailed', { message }));
    }
  }

  /**
   * Load the captured output of a task. The engine's output log is the source
   * of truth — it survives a session restart, unlike the in-memory activity
   * of a subagent, so the panel can always show what a task printed.
   */
  private async loadOutput(taskId: string, opts: { silent?: boolean } = {}): Promise<void> {
    const { state } = this.host;
    const browser = state.tasksBrowser;
    if (browser === undefined) return;

    const session = this.host.session;
    if (session === undefined) {
      browser.outputLoading = false;
      this.repaint();
      return;
    }

    const requestId = ++browser.outputRequestId;
    // Silent polls (the 1s refresh) must not flash a loading spinner — it
    // flickers the panel every second even when nothing changed. Only the
    // user-initiated reads (select / manual refresh) show loading.
    if (!opts.silent) {
      browser.outputLoading = true;
      this.repaint();
    }
    try {
      const output = await session.getBackgroundTaskOutput(taskId, { tail: 4000 });
      const current = state.tasksBrowser;
      if (current === undefined || current !== browser) return;
      if (current.outputRequestId !== requestId) return;
      if (current.selectedTaskId !== taskId) return;
      if (current.output === output) {
        current.outputLoading = false;
        // Clear any spinner the non-silent path may have shown.
        if (!opts.silent) this.repaint();
        return;
      }
      current.output = output;
      current.outputLoading = false;
      this.repaint();
    } catch (error) {
      const current = state.tasksBrowser;
      if (current === undefined || current !== browser) return;
      if (current.outputRequestId !== requestId) return;
      if (current.selectedTaskId !== taskId) return;
      if (!opts.silent) {
        const message = error instanceof Error ? error.message : String(error);
        this.flash(t('tui.messages.tasksOutputRefreshFailed', { message }));
      }
      current.output = '';
      current.outputLoading = false;
      if (!opts.silent) this.repaint();
    }
  }
}
