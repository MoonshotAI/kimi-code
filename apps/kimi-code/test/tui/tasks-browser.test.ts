import { describe, expect, it, mock } from 'bun:test';

import { type BackgroundTaskInfo } from '@moonshot-ai/kimi-code-sdk';

import { mouse, pastSettlingWindow } from '#test/helpers/mouse';
import { t } from '#/i18n';
import { BackgroundTasksMiniPanel } from '@/tui/components/dialogs/background-tasks-mini';
import { TasksPanelComponent, type TasksPanelProps } from '@/tui/components/dialogs/tasks-browser';
import { BackgroundTasksMiniController } from '@/tui/controllers/background-tasks-mini';
import { SubagentActivityStore } from '@/tui/controllers/subagent-activity-store';
import type { SubagentActivityRecord } from '@/tui/controllers/subagent-activity-store';
import { TasksBrowserController } from '@/tui/controllers/tasks-browser';

const ANSI_SGR = /\[[0-9;]*m/g;
function strip(text: string): string {
  return text.replaceAll(ANSI_SGR, '');
}

/** The column of `text` in a rendered row; 0 when the row is missing. */
function columnOf(row: string | undefined, text: string): number {
  return row === undefined ? 0 : row.indexOf(text);
}

/** The first row that contains every needle, or -1. */
function rowContaining(screen: readonly string[], ...needles: string[]): number {
  return screen.findIndex((line) => needles.every((needle) => line.includes(needle)));
}

/** Kitty CSI-u form of Ctrl+O (codepoint 111, modifier 1+4). */
const CTRL_O = '\u001B[111;5u';

function task(overrides: Partial<BackgroundTaskInfo> = {}): BackgroundTaskInfo {
  return {
    taskId: 'bash-abcd1234',
    kind: 'process',
    command: 'npm run dev',
    description: 'dev server',
    status: 'running',
    pid: 1234,
    exitCode: null,
    startedAt: Date.now() - 60_000,
    endedAt: null,
    ...overrides,
  } as BackgroundTaskInfo;
}

function makeProps(overrides: Partial<TasksPanelProps> = {}): TasksPanelProps {
  return {
    tasks: [],
    tab: 'all',
    selectedTaskId: undefined,
    height: 30,
    output: undefined,
    outputLoading: false,
    activity: undefined,
    cwd: undefined,
    flashMessage: undefined,
    availableModels: {},
    onSelect: mock(),
    onTabChange: mock(),
    onRefresh: mock(),
    onCancel: mock(),
    onStop: mock(),
    onStopIgnored: mock(),
    ...overrides,
  } as TasksPanelProps;
}

function makePanel(props: Partial<TasksPanelProps> = {}, height = 30): TasksPanelComponent {
  return new TasksPanelComponent(makeProps({ ...props, height }));
}

function render(props: Partial<TasksPanelProps> = {}, width = 120, height = 30): string {
  return strip(makePanel(props, height).render(width).join('\n'));
}

function record(overrides: Partial<SubagentActivityRecord> = {}): SubagentActivityRecord {
  return {
    agentId: 'agent-1',
    agentName: 'explore',
    description: 'find things',
    parentToolCallId: 'tc-1',
    steps: [],
    totalSteps: 0,
    status: 'running',
    version: 1,
    ...overrides,
  };
}

describe('TasksPanelComponent — layout', () => {
  it('fills exactly the height it was given', () => {
    expect(makePanel({}, 30).render(120).length).toBe(30);
    expect(makePanel({}, 18).render(120).length).toBe(18);
  });

  it('renders two columns separated by a rule', () => {
    const out = render({
      tasks: [task({ taskId: 'bash-aaaaaaaa' })],
      selectedTaskId: 'bash-aaaaaaaa',
    });
    expect(out).toContain('│');
    expect(out).toContain('bash-aaaaaaaa');
  });

  it('stacks the columns on a narrow terminal', () => {
    const out = render(
      { tasks: [task({ taskId: 'bash-aaaaaaaa' })], selectedTaskId: 'bash-aaaaaaaa' },
      80,
    );
    expect(out).not.toContain('│');
    expect(out).toContain('bash-aaaaaaaa');
  });

  it('falls back to a single line when the terminal is too small', () => {
    expect(render({}, 30, 5)).toContain('too small');
  });

  it('shows the title, the tab strip and the hint', () => {
    const out = render();
    expect(out).toContain('Tasks');
    expect(out).toContain('All');
    expect(out).toContain('Running');
    expect(out).toContain('Finished');
    expect(out).toContain('navigate');
    expect(out).toContain('cancel');
  });
});

describe('TasksPanelComponent — tabs', () => {
  const tasks = [
    task({ taskId: 'bash-aaaaaaaa', status: 'running', description: 'web server' }),
    task({ taskId: 'bash-bbbbbbbb', status: 'completed', description: 'test runner' }),
  ];

  it('lists every task on the All tab', () => {
    const out = render({ tasks, tab: 'all' });
    expect(out).toContain('web server');
    expect(out).toContain('test runner');
  });

  it('lists only running tasks on the Running tab', () => {
    const out = render({ tasks, tab: 'running' });
    expect(out).toContain('web server');
    expect(out).not.toContain('test runner');
  });

  it('lists only finished tasks on the Finished tab', () => {
    const out = render({ tasks, tab: 'finished' });
    expect(out).not.toContain('web server');
    expect(out).toContain('test runner');
  });

  it('cycles the tab with Tab', () => {
    const onTabChange = mock();
    makePanel({ tasks, onTabChange }).handleInput('\t');
    expect(onTabChange).toHaveBeenCalledWith('running');
    makePanel({ tasks, tab: 'running', onTabChange }).handleInput('\t');
    expect(onTabChange).toHaveBeenCalledWith('finished');
    makePanel({ tasks, tab: 'finished', onTabChange }).handleInput('\t');
    expect(onTabChange).toHaveBeenCalledWith('all');
  });

  it('shows an empty state per tab', () => {
    expect(render({ tasks: [], tab: 'running' })).toContain('No running tasks');
    expect(render({ tasks: [], tab: 'finished' })).toContain('No finished tasks');
    expect(render({ tasks: [], tab: 'all' })).toContain('No background tasks');
  });
});

describe('TasksPanelComponent — detail narrative', () => {
  it('tells what, where and how it ended', () => {
    const out = render({
      tasks: [
        task({
          taskId: 'bash-aaaaaaaa',
          status: 'completed',
          exitCode: 0,
          endedAt: Date.now() - 1000,
        }),
      ],
      selectedTaskId: 'bash-aaaaaaaa',
      cwd: '/repo',
      output: 'ready in 432ms',
    });
    expect(out).toContain('What');
    expect(out).toContain('npm run dev');
    expect(out).toContain('Where');
    expect(out).toContain('/repo');
    expect(out).toContain('Outcome');
    expect(out).toContain('exit code: 0');
    expect(out).toContain('Output');
    expect(out).toContain('ready in 432ms');
  });

  it('hides the noise fields until the raw view is asked for', () => {
    const props = {
      tasks: [task({ taskId: 'bash-aaaaaaaa', pid: 9999 })],
      selectedTaskId: 'bash-aaaaaaaa',
    };
    const plain = render(props);
    expect(plain).not.toContain('9999');
    expect(plain).not.toContain('pid');

    const panel = makePanel(props);
    panel.handleInput(CTRL_O);
    const raw = strip(panel.render(120).join('\n'));
    expect(raw).toContain('pid');
    expect(raw).toContain('9999');
  });

  it('keeps the task id as the last line', () => {
    const out = render({
      tasks: [task({ taskId: 'bash-aaaaaaaa' })],
      selectedTaskId: 'bash-aaaaaaaa',
    });
    const lines = out.split('\n');
    const taskIdIndex = lines.findIndex((line) => line.includes('task id'));
    const outputIndex = lines.findIndex((line) => line.trim() === 'Output');
    expect(taskIdIndex).toBeGreaterThan(outputIndex);
    expect(lines[taskIdIndex]).toContain('bash-aaaaaaaa');
  });

  it('drops the agent model and type into tags', () => {
    const out = render({
      tasks: [
        task({
          taskId: 'agent-aaaaaaaa',
          kind: 'agent',
          agentId: 'agent-1',
          subagentType: 'explore',
          model: 'kimi-code/k3-256k',
        }),
      ],
      selectedTaskId: 'agent-aaaaaaaa',
    });
    expect(out).toContain('type: explore');
    expect(out).toContain('model: kimi-code/k3-256k');
  });
});

describe('TasksPanelComponent — output section', () => {
  it('always renders the output section', () => {
    const out = render({
      tasks: [task({ taskId: 'bash-aaaaaaaa' })],
      selectedTaskId: 'bash-aaaaaaaa',
    });
    expect(out).toContain('Output');
    expect(out).toContain('[no output captured]');
  });

  it('shows a loading state while the output is being read', () => {
    const out = render({
      tasks: [task({ taskId: 'bash-aaaaaaaa' })],
      selectedTaskId: 'bash-aaaaaaaa',
      outputLoading: true,
    });
    expect(out).toContain('[loading');
  });

  it('follows the tail of a long output', () => {
    const output = Array.from(
      { length: 200 },
      (_, i) => `line-${String(i + 1).padStart(3, '0')}`,
    ).join('\n');
    const out = render({
      tasks: [task({ taskId: 'bash-aaaaaaaa' })],
      selectedTaskId: 'bash-aaaaaaaa',
      output,
    });
    expect(out).toContain('line-200');
    expect(out).not.toContain('line-001');
  });

  it('does not pass terminal controls from the output into the panel', () => {
    const raw = makePanel({
      tasks: [task({ taskId: 'bash-aaaaaaaa' })],
      selectedTaskId: 'bash-aaaaaaaa',
      output: 'Downloading wheel 25%\rDownloading wheel 75%\u001B[2Jdone',
    })
      .render(120)
      .join('\n');
    expect(raw).not.toContain('\r');
    expect(raw).not.toContain('\u001B[2J');
    expect(strip(raw)).toContain('Downloading wheel 25%Downloading wheel 75%done');
  });
});

describe('TasksPanelComponent — agent activity', () => {
  const agentTask = task({
    taskId: 'agent-aaaaaaaa',
    kind: 'agent',
    agentId: 'agent-1',
    subagentType: 'explore',
  });

  it('says the activity is not live when a running agent has no record', () => {
    const out = render({
      tasks: [agentTask],
      selectedTaskId: 'agent-aaaaaaaa',
      activity: undefined,
    });
    expect(out).toContain('Activity');
    expect(out).toContain('no live activity for this task in this session');
  });

  it('blames the session restart only for a task that was lost', () => {
    const out = render({
      tasks: [{ ...agentTask, status: 'lost' } as BackgroundTaskInfo],
      selectedTaskId: 'agent-aaaaaaaa',
      activity: undefined,
    });
    expect(out).toContain('activity unavailable (session restarted)');
  });

  it('renders the activity of a running agent above the output', () => {
    const out = render({
      tasks: [agentTask],
      selectedTaskId: 'agent-aaaaaaaa',
      activity: record({ status: 'running' }),
      output: 'engine output',
    });
    expect(out.indexOf('Activity')).toBeLessThan(out.indexOf('Output'));
  });

  it('renders the output of a finished agent above the activity', () => {
    const out = render({
      tasks: [{ ...agentTask, status: 'completed' } as BackgroundTaskInfo],
      selectedTaskId: 'agent-aaaaaaaa',
      activity: record({ status: 'completed' }),
      output: 'engine output',
    });
    expect(out.indexOf('Output')).toBeLessThan(out.indexOf('Activity'));
  });

  it('never substitutes the output for the activity', () => {
    const out = render({
      tasks: [agentTask],
      selectedTaskId: 'agent-aaaaaaaa',
      activity: undefined,
      output: 'engine output',
    });
    expect(out).toContain('engine output');
    expect(out).toContain('no live activity for this task in this session');
  });

  it('never attributes another task’s streams to the task it shows', () => {
    const out = render({
      tasks: [task({ taskId: 'bash-bbbbbbbb' })],
      selectedTaskId: 'agent-aaaaaaaa',
      activity: record({ status: 'running' }),
      output: 'other task output',
    });
    expect(out).toContain('bash-bbbbbbbb');
    expect(out).not.toContain('other task output');
    expect(out).not.toContain('Activity');
  });

  it('gives a process task no activity section', () => {
    const out = render({
      tasks: [task({ taskId: 'bash-aaaaaaaa' })],
      selectedTaskId: 'bash-aaaaaaaa',
      activity: record(),
    });
    expect(out).not.toContain('Activity');
  });
});

describe('TasksPanelComponent — input handling', () => {
  it('Esc invokes onCancel', () => {
    const onCancel = mock();
    makePanel({ onCancel }).handleInput('\u001B');
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('q invokes onCancel', () => {
    const onCancel = mock();
    makePanel({ onCancel }).handleInput('q');
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('R invokes onRefresh', () => {
    const onRefresh = mock();
    makePanel({ onRefresh }).handleInput('r');
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('arrow keys move the selection and invoke onSelect', () => {
    const onSelect = mock();
    const tasks = [
      task({ taskId: 'bash-aaaaaaaa', status: 'running', startedAt: 1 }),
      task({ taskId: 'bash-bbbbbbbb', status: 'running', startedAt: 2 }),
      task({ taskId: 'bash-cccccccc', status: 'running', startedAt: 3 }),
    ];
    const panel = makePanel({ tasks, selectedTaskId: 'bash-aaaaaaaa', onSelect });
    panel.handleInput('\u001B[B');
    expect(onSelect).toHaveBeenLastCalledWith('bash-bbbbbbbb');
    panel.handleInput('\u001B[A');
    expect(onSelect).toHaveBeenLastCalledWith('bash-aaaaaaaa');
  });

  it('Enter focuses the output and Esc leaves it again', () => {
    const onCancel = mock();
    const panel = makePanel({
      tasks: [task({ taskId: 'bash-aaaaaaaa' })],
      selectedTaskId: 'bash-aaaaaaaa',
      onCancel,
    });
    panel.handleInput('\r');
    panel.handleInput('\u001B');
    expect(onCancel).not.toHaveBeenCalled();
  });
});

describe('TasksPanelComponent — Kitty CSI-u printable input', () => {
  const kitty = (ch: string): string => `\u001B[${String(ch.codePointAt(0) ?? 0)}u`;

  it('Kitty-encoded q invokes onCancel', () => {
    const onCancel = mock();
    makePanel({ onCancel }).handleInput(kitty('q'));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('Kitty-encoded r invokes onRefresh', () => {
    const onRefresh = mock();
    makePanel({ onRefresh }).handleInput(kitty('r'));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});

describe('TasksPanelComponent — stop confirmation', () => {
  it('arms the stop on the first S and fires on the second', () => {
    const onStop = mock();
    const panel = makePanel({
      tasks: [task({ taskId: 'bash-aaaaaaaa', status: 'running' })],
      selectedTaskId: 'bash-aaaaaaaa',
      onStop,
    });
    panel.handleInput('s');
    expect(strip(panel.render(120).join('\n'))).toContain('press S again to stop');
    expect(onStop).not.toHaveBeenCalled();
    panel.handleInput('s');
    expect(onStop).toHaveBeenCalledWith('bash-aaaaaaaa');
    expect(strip(panel.render(120).join('\n'))).not.toContain('press S again to stop');
  });

  it('cancels the armed stop when another key arrives, without also acting', () => {
    const onStop = mock();
    const onRefresh = mock();
    const panel = makePanel({
      tasks: [task({ taskId: 'bash-aaaaaaaa', status: 'running' })],
      selectedTaskId: 'bash-aaaaaaaa',
      onStop,
      onRefresh,
    });
    panel.handleInput('s');
    panel.handleInput('r');
    // Any other key only cancels the armed stop; it does not also run its own
    // action (the footer advertises Y and N/Esc while the stop is armed).
    expect(onRefresh).not.toHaveBeenCalled();
    expect(onStop).not.toHaveBeenCalled();
    expect(strip(panel.render(120).join('\n'))).not.toContain('press S again to stop');

    panel.handleInput('r');
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('refuses to stop a task that already settled', () => {
    const onStop = mock();
    const onStopIgnored = mock();
    const panel = makePanel({
      tasks: [task({ taskId: 'bash-aaaaaaaa', status: 'completed', exitCode: 0 })],
      selectedTaskId: 'bash-aaaaaaaa',
      onStop,
      onStopIgnored,
    });
    panel.handleInput('s');
    expect(onStopIgnored).toHaveBeenCalledWith('bash-aaaaaaaa', 'terminal');
    expect(onStop).not.toHaveBeenCalled();
  });
});

describe('TasksPanelComponent — setProps', () => {
  it('keeps the selection across prop updates when the task still exists', () => {
    const tasks = [
      task({ taskId: 'bash-aaaaaaaa', status: 'running' }),
      task({ taskId: 'bash-bbbbbbbb', status: 'running' }),
    ];
    const panel = makePanel({ tasks, selectedTaskId: 'bash-bbbbbbbb' });
    panel.setProps(
      makeProps({
        tasks: [...tasks, task({ taskId: 'bash-cccccccc', status: 'completed' })],
        selectedTaskId: 'bash-bbbbbbbb',
      }),
    );
    expect(strip(panel.render(120).join('\n'))).toContain('bash-bbbbbbbb');
  });
});

describe('TasksBrowserController — data sources', () => {
  function makeControllerHost(tasks: BackgroundTaskInfo[], store: SubagentActivityStore) {
    const ui = {
      children: [] as unknown[],
      clear() {
        this.children = [];
      },
      addChild(child: unknown) {
        this.children.push(child);
      },
      setFocus: () => {},
      requestRender: () => {},
    };
    const state = {
      tasksBrowser: undefined as unknown,
      terminal: { rows: 30 },
      ui,
      editor: {},
      appState: { availableModels: {} },
    };
    const host = {
      state,
      backgroundTasks: new Map(tasks.map((t) => [t.taskId, t])),
      sessionEventHandler: { subAgentEventHandler: { activityStore: store } },
      session: {
        listBackgroundTasks: async () => tasks,
        getBackgroundTaskOutput: async () => 'engine output',
        workDir: '/repo',
      },
      showError: mock(),
      setTasksBrowser(value: unknown) {
        state.tasksBrowser = value;
      },
    };
    return { host, state };
  }

  it('feeds the panel the engine output and the activity record separately', async () => {
    const store = new SubagentActivityStore();
    const info = task({
      taskId: 'agent-task-1',
      kind: 'agent',
      agentId: 'agent-1',
      status: 'running',
    } as Partial<BackgroundTaskInfo>);
    const { host, state } = makeControllerHost([info], store);
    store.ensureRecord({ agentId: 'agent-1', agentName: 'explore', parentToolCallId: 'tc-1' });
    const controller = new TasksBrowserController(host as never);
    await controller.show();

    const browser = state.tasksBrowser as {
      output?: string;
      component: { setProps: (props: unknown) => void };
    };
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(browser.output).toBe('engine output');
    controller.close();
  });

  it('re-selects when the selected task leaves the list', async () => {
    const store = new SubagentActivityStore();
    const list = [task({ taskId: 'bash-first' }), task({ taskId: 'bash-second' })];
    const { host, state } = makeControllerHost(list, store);
    const controller = new TasksBrowserController(host as never);
    await controller.show();
    const browser = state.tasksBrowser as { selectedTaskId?: string; output?: string };
    expect(browser.selectedTaskId).toBe('bash-first');

    list.splice(0, 1);
    await (controller as unknown as { refresh(): Promise<void> }).refresh();
    expect(browser.selectedTaskId).toBe('bash-second');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(browser.output).toBe('engine output');
    controller.close();
  });

  it('re-selects inside the new tab when the tab changes', async () => {
    const store = new SubagentActivityStore();
    const list = [
      task({ taskId: 'bash-running', status: 'running' }),
      task({ taskId: 'bash-done', status: 'completed' }),
    ];
    const { host, state } = makeControllerHost(list, store);
    const controller = new TasksBrowserController(host as never);
    await controller.show();
    const browser = state.tasksBrowser as {
      selectedTaskId?: string;
      tab: string;
      component: { props: { onTabChange: (tab: string) => void } };
    };
    expect(browser.selectedTaskId).toBe('bash-running');

    browser.component.props.onTabChange('finished');
    expect(browser.tab).toBe('finished');
    expect(browser.selectedTaskId).toBe('bash-done');
    controller.close();
  });
});

describe('TasksPanelComponent — mouse', () => {
  it('selects the task whose row the pointer is over', () => {
    const onSelect = mock();
    const panel = makePanel({
      tasks: [
        task({ taskId: 'bash-first', description: 'first task' }),
        task({ taskId: 'bash-second', description: 'second task' }),
      ],
      selectedTaskId: 'bash-first',
      onSelect,
    });
    pastSettlingWindow();
    panel.focused = true;
    const rows = panel.render(120);
    const row = rows.findIndex((line) => line.includes('second task'));
    expect(row).toBeGreaterThan(0);
    const column = rows[row]!.indexOf('second task');

    for (const type of ['press', 'release', 'click'] as const) {
      panel.handleMouse(mouse(type, row, undefined, column));
    }
    expect(onSelect).toHaveBeenCalledWith('bash-second');
  });

  it('ignores a click in the detail column', () => {
    const onSelect = mock();
    const panel = makePanel({
      tasks: [
        task({ taskId: 'bash-first', description: 'first task' }),
        task({ taskId: 'bash-second', description: 'second task' }),
      ],
      selectedTaskId: 'bash-first',
      onSelect,
    });
    pastSettlingWindow();
    panel.focused = true;
    const rows = panel.render(120);
    const row = rows.findIndex((line) => line.includes('second task'));
    expect(row).toBeGreaterThan(0);

    // The detail pane starts after the list column; a click there is not a
    // click on a task row.
    const detailColumn = rows[row]!.indexOf('│') + 2;
    for (const type of ['press', 'release', 'click'] as const) {
      panel.handleMouse(mouse(type, row, undefined, detailColumn));
    }
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('switches tabs when the tab strip is clicked', () => {
    const onTabChange = mock();
    const panel = makePanel({
      tasks: [task({ taskId: 'bash-first', status: 'running' })],
      selectedTaskId: 'bash-first',
      onTabChange,
    });
    const rows = panel.render(120).map(strip);
    const row = rows.findIndex((line) => line.includes('Finished'));
    expect(row).toBeGreaterThan(0);
    const column = rows[row]!.indexOf('Finished');

    panel.handleMouse(mouse('click', row, undefined, column + 1));

    expect(onTabChange).toHaveBeenCalledWith('finished');
  });

  it('runs the hint segment under the pointer', () => {
    const onRefresh = mock();
    const panel = makePanel({
      tasks: [task({ taskId: 'bash-first' })],
      selectedTaskId: 'bash-first',
      onRefresh,
    });
    const rows = panel.render(120).map(strip);
    const row = rows.findIndex((line) => line.includes('refresh'));
    expect(row).toBeGreaterThan(0);
    const column = rows[row]!.indexOf('refresh');

    panel.handleMouse(mouse('click', row, undefined, column + 1));

    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('scrolls the inline output when the wheel is over the detail pane', () => {
    const output = Array.from({ length: 200 }, (_, i) => `out-${String(i).padStart(3, '0')}`).join(
      '\n',
    );
    const panel = makePanel({
      tasks: [task({ taskId: 'bash-first' })],
      selectedTaskId: 'bash-first',
      output,
      outputLoading: false,
    });
    panel.focused = true;
    const before = panel.render(120).map(strip);
    expect(before.join('\n')).toContain('out-199');
    const row = before.findIndex((line) => line.includes('out-199'));
    const detailColumn = before[row]!.indexOf('│') + 2;
    expect(detailColumn).toBeGreaterThan(0);

    for (let i = 0; i < 10; i++) {
      panel.handleMouse(mouse('wheel', row, -1, detailColumn));
    }

    const after = panel.render(120).map(strip).join('\n');
    expect(after).not.toContain('out-199');
    expect(after).toContain('out-16');
  });

  it('opens the detail pane on a double click on a task row', () => {
    const onSelect = mock();
    const panel = makePanel({
      tasks: [
        task({ taskId: 'bash-first', description: 'first task' }),
        task({ taskId: 'bash-second', description: 'second task' }),
      ],
      selectedTaskId: 'bash-first',
      onSelect,
    });
    pastSettlingWindow();
    panel.focused = true;
    const rows = panel.render(120).map(strip);
    const row = rows.findIndex((line) => line.includes('second task'));
    const column = rows[row]!.indexOf('second task');

    panel.handleMouse({ ...mouse('click', row, undefined, column), clickCount: 2 });

    expect(onSelect).toHaveBeenCalledWith('bash-second');
    // The detail takeover replaces the two-column body with its own chrome.
    const detail = panel.render(120).map(strip).join('\n');
    expect(detail).toContain(t('tui.dialogs.tasksBrowser.detailTitle'));
    expect(detail).toContain(t('tui.dialogs.tasksBrowser.hintRaw'));
    expect(panel.render(120).length).toBe(30);
  });

  it('does not select a task when a row in the detail takeover is clicked', () => {
    const onSelect = mock();
    const panel = makePanel({
      tasks: [
        task({ taskId: 'bash-first', description: 'first task' }),
        task({ taskId: 'bash-second', description: 'second task' }),
      ],
      selectedTaskId: 'bash-first',
      output: 'first output\nsecond line',
      outputLoading: false,
      onSelect,
    });
    panel.focused = true;
    // Render the split first so its list regions exist, then open the takeover.
    const split = panel.render(120).map(strip);
    const staleRow = split.findIndex((line) => line.includes('second task'));
    expect(staleRow).toBeGreaterThan(0);
    panel.handleInput('o');
    const rows = panel.render(120).map(strip);
    expect(rows.join('\n')).toContain(t('tui.dialogs.tasksBrowser.detailTitle'));
    onSelect.mockClear();

    // The row that selected the second task in the split is now detail text.
    panel.handleMouse(mouse('click', staleRow, undefined, 6));

    expect(onSelect).not.toHaveBeenCalled();
    expect(panel.render(120).map(strip).join('\n')).toContain(
      t('tui.dialogs.tasksBrowser.detailTitle'),
    );
  });

  it('confirms an armed stop through the footer confirm action', () => {
    const onStop = mock();
    const panel = makePanel({
      tasks: [task({ taskId: 'bash-running', status: 'running' })],
      selectedTaskId: 'bash-running',
      onStop,
    });
    panel.focused = true;

    let rows = panel.render(120).map(strip);
    const hintRow = rowContaining(rows, 'stop', 'refresh');
    expect(hintRow).toBeGreaterThan(0);
    panel.handleMouse(mouse('click', hintRow, undefined, columnOf(rows[hintRow], 'stop') + 1));
    expect(onStop).not.toHaveBeenCalled();

    rows = panel.render(120).map(strip);
    const armed = rows.join('\n');
    expect(armed).toContain(t('tui.dialogs.tasksBrowser.stopPrompt'));
    expect(armed).toContain('confirm');
    const confirmRow = rows.findIndex((line) => line.includes('confirm'));
    expect(confirmRow).toBeGreaterThan(0);
    panel.handleMouse(
      mouse('click', confirmRow, undefined, columnOf(rows[confirmRow], 'confirm') + 1),
    );

    expect(onStop).toHaveBeenCalledWith('bash-running');
    expect(panel.render(120).map(strip).join('\n')).not.toContain(t('tui.dialogs.tasksBrowser.stopPrompt'));
  });

  it('cancels an armed stop through the footer cancel action', () => {
    const onStop = mock();
    const panel = makePanel({
      tasks: [task({ taskId: 'bash-running', status: 'running' })],
      selectedTaskId: 'bash-running',
      onStop,
    });
    panel.focused = true;

    let rows = panel.render(120).map(strip);
    const hintRow = rowContaining(rows, 'stop', 'refresh');
    panel.handleMouse(mouse('click', hintRow, undefined, columnOf(rows[hintRow], 'stop') + 1));

    rows = panel.render(120).map(strip);
    const cancelRow = rowContaining(rows, 'cancel', t('tui.dialogs.tasksBrowser.stopPrompt'));
    expect(cancelRow).toBeGreaterThan(0);
    panel.handleMouse(
      mouse('click', cancelRow, undefined, columnOf(rows[cancelRow], 'cancel') + 1),
    );

    expect(onStop).not.toHaveBeenCalled();
    const after = panel.render(120).map(strip).join('\n');
    expect(after).not.toContain(t('tui.dialogs.tasksBrowser.stopPrompt'));
    expect(after).toContain('refresh');
  });

  it('confirms an armed stop on the keyboard Y', () => {
    const onStop = mock();
    const panel = makePanel({
      tasks: [task({ taskId: 'bash-running', status: 'running' })],
      selectedTaskId: 'bash-running',
      onStop,
    });
    panel.focused = true;

    panel.handleInput('s');
    expect(onStop).not.toHaveBeenCalled();
    panel.handleInput('y');

    expect(onStop).toHaveBeenCalledWith('bash-running');
    expect(panel.render(120).map(strip).join('\n')).not.toContain(t('tui.dialogs.tasksBrowser.stopPrompt'));
  });

  it('only cancels an armed stop on keyboard Esc', () => {
    const onStop = mock();
    const onCancel = mock();
    const panel = makePanel({
      tasks: [task({ taskId: 'bash-running', status: 'running' })],
      selectedTaskId: 'bash-running',
      onStop,
      onCancel,
    });
    panel.focused = true;

    panel.handleInput('s');
    panel.handleInput('\u001B');

    expect(onStop).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    expect(panel.render(120).map(strip).join('\n')).not.toContain(t('tui.dialogs.tasksBrowser.stopPrompt'));
  });

  it('ignores task-row clicks while a stop is armed', () => {
    const onSelect = mock();
    const panel = makePanel({
      tasks: [
        task({ taskId: 'bash-first', description: 'first task' }),
        task({ taskId: 'bash-second', description: 'second task' }),
      ],
      selectedTaskId: 'bash-first',
      onSelect,
    });
    panel.focused = true;
    panel.handleInput('s');
    const rows = panel.render(120).map(strip);
    const row = rowContaining(rows, 'second task');
    expect(row).toBeGreaterThan(0);
    onSelect.mockClear();

    panel.handleMouse(mouse('click', row, undefined, columnOf(rows[row], 'second task') + 1));

    expect(onSelect).not.toHaveBeenCalled();
    expect(panel.render(120).map(strip).join('\n')).toContain(t('tui.dialogs.tasksBrowser.stopPrompt'));
  });

  it('cancels an armed stop when a tab is clicked', () => {
    const onStop = mock();
    const onTabChange = mock();
    const panel = makePanel({
      tasks: [task({ taskId: 'bash-running', status: 'running' })],
      selectedTaskId: 'bash-running',
      onStop,
      onTabChange,
    });
    panel.focused = true;
    panel.handleInput('s');
    const rows = panel.render(120).map(strip);
    const row = rowContaining(rows, 'Finished');
    expect(row).toBeGreaterThan(0);

    panel.handleMouse(mouse('click', row, undefined, columnOf(rows[row], 'Finished') + 1));

    expect(onTabChange).toHaveBeenCalledWith('finished');
    expect(onStop).not.toHaveBeenCalled();
    expect(panel.render(120).map(strip).join('\n')).not.toContain(t('tui.dialogs.tasksBrowser.stopPrompt'));
  });

  it('ignores right-clicks on the tab and hint bars', () => {
    const onRefresh = mock();
    const onTabChange = mock();
    const onStop = mock();
    const panel = makePanel({
      tasks: [task({ taskId: 'bash-running', status: 'running' })],
      selectedTaskId: 'bash-running',
      onRefresh,
      onTabChange,
      onStop,
    });
    panel.focused = true;
    const rows = panel.render(120).map(strip);

    const refreshRow = rowContaining(rows, 'refresh');
    panel.handleMouse({
      ...mouse('click', refreshRow, undefined, columnOf(rows[refreshRow], 'refresh') + 1),
      button: 'right',
    });
    expect(onRefresh).not.toHaveBeenCalled();

    const tabRow = rowContaining(rows, 'Finished');
    panel.handleMouse({
      ...mouse('click', tabRow, undefined, columnOf(rows[tabRow], 'Finished') + 1),
      button: 'right',
    });
    expect(onTabChange).not.toHaveBeenCalled();

    const stopRow = rowContaining(rows, 'stop', 'refresh');
    panel.handleMouse({
      ...mouse('click', stopRow, undefined, columnOf(rows[stopRow], 'stop') + 1),
      button: 'right',
    });
    expect(onStop).not.toHaveBeenCalled();
    expect(panel.render(120).map(strip).join('\n')).not.toContain(t('tui.dialogs.tasksBrowser.stopPrompt'));
  });

  it('keeps an armed stop when the pointer only hovers the tab strip', () => {
    const onStop = mock();
    const panel = makePanel({
      tasks: [task({ taskId: 'bash-running', status: 'running' })],
      selectedTaskId: 'bash-running',
      onStop,
    });
    panel.focused = true;
    panel.handleInput('s');

    let rows = panel.render(120).map(strip);
    const tabRow = rowContaining(rows, 'Finished');
    panel.handleMouse(mouse('move', tabRow, undefined, columnOf(rows[tabRow], 'Finished') + 1));

    rows = panel.render(120).map(strip);
    expect(rows.join('\n')).toContain(t('tui.dialogs.tasksBrowser.stopPrompt'));
    const confirmRow = rowContaining(rows, 'confirm');
    panel.handleMouse(
      mouse('click', confirmRow, undefined, columnOf(rows[confirmRow], 'confirm') + 1),
    );
    expect(onStop).toHaveBeenCalledWith('bash-running');
  });

  it('ignores a right-click on the armed confirm span', () => {
    const onStop = mock();
    const panel = makePanel({
      tasks: [task({ taskId: 'bash-running', status: 'running' })],
      selectedTaskId: 'bash-running',
      onStop,
    });
    panel.focused = true;
    panel.handleInput('s');
    const rows = panel.render(120).map(strip);
    const confirmRow = rowContaining(rows, 'confirm');
    expect(confirmRow).toBeGreaterThan(0);

    panel.handleMouse({
      ...mouse('click', confirmRow, undefined, columnOf(rows[confirmRow], 'confirm') + 1),
      button: 'right',
    });

    expect(onStop).not.toHaveBeenCalled();
    expect(panel.render(120).map(strip).join('\n')).toContain(t('tui.dialogs.tasksBrowser.stopPrompt'));
  });
});

describe('TasksPanelComponent — tight height and selection sync', () => {
  it('keeps running agent activity visible on a 16-row panel even with raw fields enabled', () => {
    const runningAgent = task({
      taskId: 'agent-tight-1',
      kind: 'agent',
      agentId: 'agent-49',
      subagentType: 'coder',
      model: 'MiniMax-M78',
      thinkingEffort: 'max',
      description: 'Sharpen T bound',
    });
    const activity = record({
      agentId: 'agent-49',
      agentName: 'coder',
      description: 'Sharpen T bound',
      steps: [{ step: 1, textTail: 'Checking proof invariants', toolCalls: [] }],
      totalSteps: 1,
    });
    const panel = makePanel(
      {
        tasks: [runningAgent],
        selectedTaskId: 'agent-tight-1',
        activity,
        cwd: 'G:/geba',
      },
      16,
    );
    panel.handleInput(CTRL_O);
    const out = strip(panel.render(120).join('\n'));
    expect(out).toContain('agent-49');
    expect(out).toContain('Activity');
    expect(out).toContain('Checking proof invariants');
    expect(out).toContain('agent-tight-1');
  });

  it('re-syncs the list cursor when props.selectedTaskId returns to an earlier emitted id', () => {
    const tasks = [
      task({ taskId: 'bash-aaaaaaaa', description: 'first task' }),
      task({ taskId: 'bash-bbbbbbbb', description: 'second task' }),
    ];
    const panel = makePanel({
      tasks,
      selectedTaskId: 'bash-aaaaaaaa',
      output: 'first output',
    });
    panel.handleInput('\u001B[B');
    panel.handleInput('\u001B[A');
    panel.setProps(
      makeProps({
        tasks,
        selectedTaskId: 'bash-bbbbbbbb',
        output: 'second output',
      }),
    );
    const out = strip(panel.render(120).join('\n'));
    expect(out).toContain('second task');
    expect(out).toContain('Output');
    expect(out).toContain('second output');
  });
});

describe('BackgroundTasksMiniController & BackgroundTasksMiniPanel', () => {
  it('wires live subagent activity and handles Escape, Enter, and Kitty CSI-u keys', async () => {
    const store = new SubagentActivityStore();
    const info = task({
      taskId: 'agent-mini-1',
      kind: 'agent',
      agentId: 'agent-mini',
      subagentType: 'coder',
      description: 'Verify equivalence',
      status: 'running',
    });
    store.ensureRecord({
      agentId: 'agent-mini',
      agentName: 'coder',
      description: 'Verify equivalence',
      parentToolCallId: 'tc-mini',
    });
    store.applyEvent({
      type: 'turn.step.started',
      sessionId: 'sess-1',
      agentId: 'agent-mini',
      turnId: 1,
      step: 1,
      stepId: 's1',
    });
    store.applyEvent({
      type: 'assistant.delta',
      sessionId: 'sess-1',
      agentId: 'agent-mini',
      turnId: 1,
      delta: 'Live step output in mini pane',
    });

    const miniChildren: unknown[] = [];
    const state = {
      tasksBrowserMini: undefined as unknown,
      backgroundTasksMiniContainer: {
        clear: () => {
          miniChildren.length = 0;
        },
        addChild: (child: unknown) => {
          miniChildren.push(child);
        },
      },
      dockContainer: undefined,
      terminal: { rows: 28 },
      ui: {
        setFocus: () => {},
        requestRender: () => {},
      },
      editor: {},
      appState: { availableModels: {} },
    };
    const host = {
      state,
      backgroundTasks: new Map<string, BackgroundTaskInfo>(),
      sessionEventHandler: { subAgentEventHandler: { activityStore: store } },
      session: {
        listBackgroundTasks: () => Promise.resolve([info]),
        getBackgroundTaskOutput: () => Promise.resolve(''),
        workDir: '/repo',
      },
      tasksBrowserController: { show: () => Promise.resolve() },
      showError: mock(),
      setTasksBrowserMini(value: unknown) {
        state.tasksBrowserMini = value;
      },
    };

    const controller = new BackgroundTasksMiniController(host as never);
    await controller.show();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const miniState = state.tasksBrowserMini as {
      component: BackgroundTasksMiniPanel;
      activity: SubagentActivityRecord | undefined;
    };
    expect(miniState.activity?.agentId).toBe('agent-mini');
    const out = strip(miniState.component.render(120).join('\n'));
    expect(out).not.toContain('Terminal too small');
    expect(out).toContain('Activity');
    expect(out).toContain('Live step output in mini pane');

    controller.repaint();
    expect(miniState.activity?.agentId).toBe('agent-mini');
    controller.close();

    const onCancel = mock();
    const onAmplify = mock();
    const keyPanel = new BackgroundTasksMiniPanel({
      tasks: [info],
      tab: 'all',
      selectedTaskId: 'agent-mini-1',
      height: 17,
      output: undefined,
      outputLoading: false,
      activity: miniState.activity,
      cwd: '/repo',
      flashMessage: undefined,
      availableModels: {},
      onSelect: mock(),
      onTabChange: mock(),
      onRefresh: mock(),
      onCancel,
      onStop: mock(),
      onAmplify,
    });
    keyPanel.handleInput('\u001B');
    keyPanel.handleInput('\u001B[113u');
    expect(onCancel).toHaveBeenCalledTimes(2);
    keyPanel.handleInput('\r');
    keyPanel.handleInput('\u001B[97u');
    expect(onAmplify).toHaveBeenCalledTimes(2);
  });
});
