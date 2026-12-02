import type { BackgroundTaskInfo, Session } from '@moonshot-ai/kimi-code-sdk';
import type { Container, ProcessTerminal, TUI, VStack } from '@moonshot-ai/pi-tui';

import { t } from '#/i18n';
import type { Theme } from '#/tui/theme';

import { BackgroundTasksMiniPanel } from '../components/dialogs/background-tasks-mini';
import type { TasksTab } from '../components/dialogs/tasks-browser';
import type { CustomEditor } from '../components/editor/custom-editor';
import type { AppState } from '../types';
import { isActiveTaskStatus, isTerminalTaskStatus } from '../utils/background-task';
import type { SessionEventHandler } from './session-event-handler';
import type { SubagentActivityRecord } from './subagent-activity-store';
import { TaskPanelController, type TaskPanelState } from './task-panel-controller';
import { TasksBrowserController } from './tasks-browser';

export interface BackgroundTasksMiniHost {
  readonly state: {
    readonly tasksBrowserMini: BackgroundTasksMiniState | undefined;
    readonly backgroundTasksMiniContainer: Container;
    readonly dockContainer: VStack | undefined;
    readonly theme: Theme;
    readonly terminal: ProcessTerminal;
    readonly ui: TUI;
    readonly editor: CustomEditor;
    readonly appState: Pick<AppState, 'availableModels'>;
  };
  readonly backgroundTasks: ReadonlyMap<string, BackgroundTaskInfo>;
  readonly sessionEventHandler: SessionEventHandler;
  readonly session: Session | undefined;
  readonly tasksBrowserController: TasksBrowserController;
  showError(msg: string): void;
  setTasksBrowserMini(value: BackgroundTasksMiniState | undefined): void;
}

export type BackgroundTasksMiniState = TaskPanelState & {
  component: BackgroundTasksMiniPanel;
  tab: TasksTab;
  selectedTaskId: string | undefined;
  output: string | undefined;
  outputLoading: boolean;
  outputRequestId: number;
  activity: SubagentActivityRecord | undefined;
};

function miniPanelHeight(terminalRows: number): number {
  const half = Math.floor(terminalRows * 0.5);
  if (terminalRows <= 18) return Math.max(4, half);
  return Math.min(terminalRows - 4, Math.max(17, half));
}

export class BackgroundTasksMiniController extends TaskPanelController<BackgroundTasksMiniState> {
  private hiddenDockEntries: { component: any; options: Record<string, unknown> }[] = [];
  private lastTasks: readonly BackgroundTaskInfo[] = [];
  private lastVisibleIds: readonly string[] = [];

  constructor(private readonly host: BackgroundTasksMiniHost) {
    super();
  }

  protected get panelState(): BackgroundTasksMiniState | undefined {
    return this.host.state.tasksBrowserMini;
  }

  protected get session(): Session | undefined {
    return this.host.session;
  }

  protected get ui(): TUI {
    return this.host.state.ui;
  }

  async show(): Promise<void> {
    const { state } = this.host;
    if (state.tasksBrowserMini !== undefined) return;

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
    if (state.tasksBrowserMini !== undefined) return;

    const tab: TasksTab = 'all';
    this.lastTasks = tasks;
    const visible = this.visibleTasks(tasks, tab);
    this.lastVisibleIds = visible.map((task) => task.taskId);
    const selectedTaskId =
      visible.find((task) => isActiveTaskStatus(task.status))?.taskId ?? visible[0]?.taskId;
    const initialActivity = this.activityFor(selectedTaskId);
    const component = new BackgroundTasksMiniPanel({
      tasks,
      tab,
      selectedTaskId,
      height: miniPanelHeight(state.terminal.rows),
      output: undefined,
      outputLoading: false,
      activity: initialActivity,
      cwd: session.workDir,
      flashMessage: undefined,
      availableModels: state.appState.availableModels,
      ...this.buildCallbacks(),
    });

    const container = state.backgroundTasksMiniContainer;
    // In fullscreen mode the dock is a flex column: leaving the other chrome
    // (editor, footer, ...) in place would shrink the transcript to a single
    // row once the panel claims half the height. Hide them while the mini
    // panel is open and restore them on close.
    const dock = state.dockContainer;
    if (dock !== undefined && this.hiddenDockEntries.length === 0) {
      const entries = (dock as unknown as { entries: any[] }).entries;
      // `removeChild` splices `entries`, so iterate a copy.
      // oxlint-disable-next-line unicorn/no-useless-spread
      for (const entry of [...entries]) {
        if (entry.component === container) continue;
        this.hiddenDockEntries.push({
          component: entry.component,
          options: {
            basis: entry.basis,
            grow: entry.grow,
            shrink: entry.shrink,
            minSize: entry.minSize,
            maxSize: entry.maxSize,
            visible: entry.visible,
          },
        });
        dock.removeChild(entry.component);
      }
    }
    container.clear();
    container.addChild(component);
    const pollTimer = this.activatePanel(component);

    this.host.setTasksBrowserMini({
      component,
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

  async refreshOutputViewer(opts: { silent?: boolean } = {}): Promise<void> {
    const browser = this.host.state.tasksBrowserMini;
    if (browser === undefined || browser.selectedTaskId === undefined) return;
    await this.loadOutput(browser.selectedTaskId, opts);
  }

  close(): void {
    const { state } = this.host;
    const browser = state.tasksBrowserMini;
    if (browser === undefined) return;
    this.deactivatePanel(browser);

    state.backgroundTasksMiniContainer.clear();
    const dock = state.dockContainer;
    if (dock !== undefined && this.hiddenDockEntries.length > 0) {
      for (const { component, options } of this.hiddenDockEntries) {
        dock.addChild(component, options as any);
      }
      this.hiddenDockEntries = [];
    }
    this.host.setTasksBrowserMini(undefined);
    state.ui.setFocus(state.editor);
    state.ui.requestRender(true);
  }

  protected async applyTasks(
    browser: BackgroundTasksMiniState,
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

  private visibleTasks(
    tasks: readonly BackgroundTaskInfo[],
    tab: TasksTab,
  ): readonly BackgroundTaskInfo[] {
    const backgroundOnly = tasks.filter((task) => task.detached !== false);
    if (tab === 'running') return backgroundOnly.filter((task) => isActiveTaskStatus(task.status));
    if (tab === 'finished') {
      return backgroundOnly.filter((task) => isTerminalTaskStatus(task.status));
    }
    return backgroundOnly;
  }

  /**
   * Keep the selection on a task the current tab shows, so the detail never
   * ends up describing one task with another task's output.
   */
  private ensureSelection(
    browser: BackgroundTasksMiniState,
    tasks: readonly BackgroundTaskInfo[],
  ): boolean {
    const visible = this.visibleTasks(tasks, browser.tab);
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

  private handleSelect(taskId: string): void {
    const browser = this.host.state.tasksBrowserMini;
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
    const browser = this.host.state.tasksBrowserMini;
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
    const browser = this.host.state.tasksBrowserMini;
    if (browser === undefined) return;
    const session = this.host.session;
    if (session === undefined) return;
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

  private async loadOutput(taskId: string, opts: { silent?: boolean } = {}): Promise<void> {
    const { state } = this.host;
    const browser = state.tasksBrowserMini;
    if (browser === undefined || browser.selectedTaskId !== taskId) return;
    const session = this.host.session;
    if (session === undefined) {
      browser.outputLoading = false;
      this.repaint();
      return;
    }

    const requestId = ++browser.outputRequestId;
    if (!opts.silent) {
      browser.outputLoading = true;
      this.repaint();
    }
    try {
      const output = await session.getBackgroundTaskOutput(taskId, { tail: 2000 });
      const current = state.tasksBrowserMini;
      if (current === undefined || current !== browser) return;
      if (current.outputRequestId !== requestId) return;
      if (current.selectedTaskId !== taskId) return;
      if (current.output === output) {
        current.outputLoading = false;
        if (!opts.silent) this.repaint();
        return;
      }
      current.output = output;
      current.outputLoading = false;
      this.repaint();
    } catch (error) {
      const current = state.tasksBrowserMini;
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

  repaint(): void {
    const browser = this.host.state.tasksBrowserMini;
    if (browser === undefined) return;
    const tasks = this.mergeTasksForRepaint(this.host.backgroundTasks, this.lastTasks);
    this.lastTasks = tasks;
    this.ensureSelection(browser, tasks);
    browser.activity = this.activityFor(browser.selectedTaskId);
    this.pushProps(tasks);
  }

  private pushProps(tasks: readonly BackgroundTaskInfo[]): void {
    const browser = this.host.state.tasksBrowserMini;
    if (browser === undefined) return;
    browser.component.setProps({
      tasks,
      tab: browser.tab,
      selectedTaskId: browser.selectedTaskId,
      height: miniPanelHeight(this.host.state.terminal.rows),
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

  private activityFor(taskId: string | undefined): SubagentActivityRecord | undefined {
    return this.resolveActivity(
      taskId,
      this.host.backgroundTasks,
      this.lastTasks,
      this.host.sessionEventHandler.subAgentEventHandler.activityStore,
    );
  }

  private buildCallbacks() {
    return {
      onSelect: (taskId: string) => this.handleSelect(taskId),
      onTabChange: (tab: TasksTab) => this.handleTabChange(tab),
      onRefresh: () => this.handleRefresh(),
      onCancel: () => this.close(),
      onStop: (taskId: string) => void this.handleStop(taskId),
      onStopIgnored: (taskId: string, reason: 'terminal') => {
        if (reason === 'terminal') {
          this.flash(t('tui.messages.tasksAlreadyTerminal', { taskId }));
        }
      },
      onAmplify: () => this.amplify(),
    };
  }

  private amplify(): void {
    this.close();
    void this.host.tasksBrowserController.show();
  }
}
