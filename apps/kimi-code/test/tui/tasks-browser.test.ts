import { TuiAltScreen, visibleWidth, type Terminal } from '@moonshot-ai/pi-tui';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import type { BackgroundTaskInfo, BackgroundTaskStatus, Event } from '@moonshot-ai/kimi-code-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  computeDetailHeight,
  TasksBrowserApp,
  type TasksBrowserProps,
  type TasksFilter,
} from '@/tui/components/dialogs/tasks-browser';
import { AgentActivityViewer } from '@/tui/components/dialogs/agent-activity-viewer';
import { TaskOutputViewer } from '@/tui/components/dialogs/task-output-viewer';
import { SubagentActivityStore } from '@/tui/controllers/subagent-activity-store';
import { TasksBrowserController, type TasksBrowserState } from '@/tui/controllers/tasks-browser';
import { setLocale } from '@/tui/i18n';

const ANSI_SGR = /\[[0-9;]*m/g;
function strip(text: string): string {
  return text.replaceAll(ANSI_SGR, '');
}

function fakeTerminal(rows: number, columns = 120): Terminal {
  return {
    start: () => {},
    stop: () => {},
    drainInput: () => Promise.resolve(),
    write: () => {},
    get columns() {
      return columns;
    },
    get rows() {
      return rows;
    },
    get kittyProtocolActive() {
      return false;
    },
    moveBy: () => {},
    hideCursor: () => {},
    showCursor: () => {},
    clearLine: () => {},
    clearFromCursor: () => {},
    clearScreen: () => {},
    setTitle: () => {},
    setProgress: () => {},
    setProgramStatus: () => {},
  };
}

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

function makeProps(overrides: Partial<TasksBrowserProps> = {}): TasksBrowserProps {
  return {
    tasks: [],
    filter: 'all',
    selectedTaskId: undefined,
    tailOutput: undefined,
    tailLoading: false,
    flashMessage: undefined,
    availableModels: {},
    onSelect: vi.fn(),
    onToggleFilter: vi.fn(),
    onRefresh: vi.fn(),
    onCancel: vi.fn(),
    onStopConfirmed: vi.fn(),
    onOpenOutput: vi.fn(),
    onStopIgnored: vi.fn(),
    ...overrides,
  } as TasksBrowserProps;
}

const CATALOG = {
  'k2-cheap': {
    provider: 'managed:kimi-code',
    model: 'kimi-k2-cheap',
    displayName: 'Kimi K2 Cheap',
  },
} as never;

function makeApp(
  props: Partial<TasksBrowserProps> = {},
  rows = 30,
  columns = 120,
): TasksBrowserApp {
  return new TasksBrowserApp(makeProps(props), fakeTerminal(rows, columns));
}

afterEach(() => {
  setLocale('en');
});

describe('TasksBrowserApp — full-screen rendering', () => {
  it('fills exactly terminal.rows lines (height takeover)', () => {
    const rows = 30;
    const lines = makeApp({}, rows).render(120);
    expect(lines.length).toBe(rows);
  });

  it('reacts to terminal height changes', () => {
    const props = makeProps({
      tasks: [task({ taskId: 'bash-aaaaaaaa', status: 'running' })],
      selectedTaskId: 'bash-aaaaaaaa',
    });
    const small = new TasksBrowserApp(props, fakeTerminal(15, 120)).render(120);
    const big = new TasksBrowserApp(props, fakeTerminal(40, 120)).render(120);
    expect(small.length).toBe(15);
    expect(big.length).toBe(40);
  });

  it('clamps the detail frame to the body at the minimum terminal height', () => {
    const props = makeProps({
      tasks: [
        task({
          taskId: 'agent-aaaaaaaa',
          kind: 'agent',
          status: 'running',
          agentId: 'agent-1',
          subagentType: 'explore',
          model: 'kimi-code/k3-256k',
          thinkingEffort: 'low',
        }),
      ],
      selectedTaskId: 'agent-aaaaaaaa',
    });
    const lines = new TasksBrowserApp(props, fakeTerminal(10, 120)).render(120);
    expect(lines.length).toBe(10);
    expect(strip(lines.join('\n'))).toContain('Preview Output');
  });

  it('shows the header row with TASK BROWSER title and counts', () => {
    const props: Partial<TasksBrowserProps> = {
      tasks: [
        task({ taskId: 'bash-aaaaaaaa', status: 'running' }),
        task({ taskId: 'agent-bbbbbbbb', status: 'completed' }),
      ],
    };
    const out = strip(makeApp(props).render(120).join('\n'));
    expect(out).toContain('TASK BROWSER');
    expect(out).toContain('filter=ALL');
    expect(out).toContain('1 running');
    expect(out).toContain('1 completed');
    expect(out).toContain('2 total');
  });

  it('renders three framed panes: Tasks / Detail / Preview Output', () => {
    const out = strip(
      makeApp({
        tasks: [task({ taskId: 'bash-aaaaaaaa', status: 'running' })],
        selectedTaskId: 'bash-aaaaaaaa',
      })
        .render(120)
        .join('\n'),
    );
    expect(out).toContain('Tasks [all]');
    expect(out).toContain('Detail');
    expect(out).toContain('Preview Output');
  });

  it('shows the selected task details in the Detail pane', () => {
    const out = strip(
      makeApp({
        tasks: [
          task({
            taskId: 'bash-aaaaaaaa',
            status: 'running',
            description: 'long running task',
            pid: 9999,
          }),
        ],
        selectedTaskId: 'bash-aaaaaaaa',
      })
        .render(120)
        .join('\n'),
    );
    expect(out).toContain('Task ID:');
    expect(out).toContain('bash-aaaaaaaa');
    expect(out).toContain('long running task');
  });

  it('starts the values beside the Chinese labels in the Detail pane in one column', () => {
    setLocale('zh');
    const failed = task({
      taskId: 'bash-oom12345',
      status: 'failed',
      exitCode: 137,
      endedAt: Date.now(),
      stopReason: 'Out of memory',
    });
    const lines = makeApp({ tasks: [failed], selectedTaskId: 'bash-oom12345' })
      .render(120)
      .map(strip);
    const columns = Object.entries({
      '任务 ID：': 'bash-oom12345',
      '进程 ID：': '1234',
      '退出码：': '137',
      '原因：': 'Out of memory',
    }).map(([label, value]) => {
      const line = lines.find((row) => row.includes(label))!;
      return visibleWidth(line.slice(0, line.indexOf(value, line.indexOf(label))));
    });

    expect(new Set(columns).size).toBe(1);
  });

  it('shows question task details in the Detail pane', () => {
    const out = strip(
      makeApp({
        tasks: [
          task({
            taskId: 'question-aaaaaaaa',
            kind: 'question',
            description: 'Which database?',
            questionCount: 1,
            toolCallId: 'call_question',
          }),
        ],
        selectedTaskId: 'question-aaaaaaaa',
      })
        .render(120)
        .join('\n'),
    );
    expect(out).toContain('question-aaaaaaaa');
    expect(out).toContain('Questions:');
    expect(out).toContain('1');
    expect(out).toContain('Tool call:');
    expect(out).toContain('call_question');
  });

  it('shows the bound model and effort for agent tasks in the Detail pane', () => {
    const out = strip(
      makeApp({
        tasks: [
          task({
            taskId: 'agent-aaaaaaaa',
            kind: 'agent',
            description: 'explore project',
            agentId: 'agent-1',
            subagentType: 'explore',
            model: 'kimi-code/k3-256k',
            thinkingEffort: 'low',
          }),
        ],
        selectedTaskId: 'agent-aaaaaaaa',
      })
        .render(120)
        .join('\n'),
    );
    expect(out).toContain('Agent type:');
    expect(out).toContain('explore');
    expect(out).toContain('Model:');
    expect(out).toContain('kimi-code/k3-256k');
    expect(out).toContain('Effort:');
    expect(out).toContain('low');
  });

  it('shows the agent model on a secondary line under the task row', () => {
    const app = makeApp({
      tasks: [
        task({
          taskId: 'agent-aaaaaaaa',
          kind: 'agent',
          status: 'running',
          description: 'explore project',
          agentId: 'agent-1',
          model: 'k2-cheap',
        }),
        task({ taskId: 'bash-bbbbbbbb', status: 'running' }),
      ],
      selectedTaskId: 'agent-aaaaaaaa',
      availableModels: CATALOG,
    });
    const lines = app.render(120).map(strip);
    const rowIndex = lines.findIndex((line) => line.includes('agent-aaaaaaaa'));
    expect(rowIndex).toBeGreaterThanOrEqual(0);
    expect(lines[rowIndex + 1]).toContain('Kimi K2 Cheap');
    expect(lines[rowIndex + 2]).toContain('bash-bbbbbbbb');
  });

  it('falls back to the raw model alias when the catalog has no entry', () => {
    const app = makeApp({
      tasks: [
        task({
          taskId: 'agent-aaaaaaaa',
          kind: 'agent',
          status: 'running',
          agentId: 'agent-1',
          model: 'kimi-code/k3-256k',
        }),
      ],
      selectedTaskId: 'agent-aaaaaaaa',
    });
    const lines = app.render(120).map(strip);
    const rowIndex = lines.findIndex((line) => line.includes('agent-aaaaaaaa'));
    expect(rowIndex).toBeGreaterThanOrEqual(0);
    expect(lines[rowIndex + 1]).toContain('kimi-code/k3-256k');
  });

  it('resolves the Detail pane model through the catalog', () => {
    const out = strip(
      makeApp({
        tasks: [
          task({
            taskId: 'agent-aaaaaaaa',
            kind: 'agent',
            status: 'running',
            agentId: 'agent-1',
            model: 'k2-cheap',
          }),
        ],
        selectedTaskId: 'agent-aaaaaaaa',
        availableModels: CATALOG,
      })
        .render(120)
        .join('\n'),
    );
    expect(out).toContain('Model:');
    expect(out).toContain('Kimi K2 Cheap');
  });

  it('keeps agent tasks without a model on a single line', () => {
    const app = makeApp({
      tasks: [
        task({
          taskId: 'agent-aaaaaaaa',
          kind: 'agent',
          status: 'running',
          agentId: 'agent-1',
          startedAt: 1,
        }),
        task({ taskId: 'bash-bbbbbbbb', status: 'running', startedAt: 2 }),
      ],
      selectedTaskId: 'agent-aaaaaaaa',
    });
    const lines = app.render(120).map(strip);
    const rowIndex = lines.findIndex((line) => line.includes('agent-aaaaaaaa'));
    expect(rowIndex).toBeGreaterThanOrEqual(0);
    expect(lines[rowIndex + 1]).toContain('bash-bbbbbbbb');
  });

  it('keeps the selected agent row and its model line visible when scrolling', () => {
    const tasks = Array.from({ length: 12 }, (_, i) =>
      task({
        taskId: `agent-${String(i).padStart(8, '0')}`,
        kind: 'agent',
        status: 'running',
        description: `task ${String(i)}`,
        agentId: `agent-${String(i)}`,
        model: 'k2-cheap',
        startedAt: i,
      } as Partial<BackgroundTaskInfo>),
    );
    const app = new TasksBrowserApp(
      makeProps({ tasks, selectedTaskId: 'agent-00000011', availableModels: CATALOG }),
      fakeTerminal(12, 120),
    );
    const lines = app.render(120).map(strip);
    expect(lines.length).toBe(12);
    const rowIndex = lines.findIndex((line) => line.includes('agent-00000011'));
    expect(rowIndex).toBeGreaterThanOrEqual(0);
    expect(lines[rowIndex + 1]).toContain('Kimi K2 Cheap');
  });

  it('renders tail output in the Preview Output pane', () => {
    const out = strip(
      makeApp({
        tasks: [task({ taskId: 'bash-aaaaaaaa' })],
        selectedTaskId: 'bash-aaaaaaaa',
        tailOutput: 'ready in 432ms\nlistening on :3000',
      })
        .render(120)
        .join('\n'),
    );
    expect(out).toContain('ready in 432ms');
    expect(out).toContain('listening on :3000');
  });

  it('does not pass terminal controls from tail output into the framed preview', () => {
    const rendered = makeApp({
      tasks: [task({ taskId: 'bash-aaaaaaaa' })],
      selectedTaskId: 'bash-aaaaaaaa',
      tailOutput: 'Downloading wheel 25%\rDownloading wheel 75%\u001B[2Jdone',
    }).render(120);
    const raw = rendered.join('\n');

    expect(raw).not.toContain('\r');
    expect(raw).not.toContain('\u001B[2J');
    expect(strip(raw)).toContain('Downloading wheel 25%Downloading wheel 75%done');
  });

  it('shows a loading state when tail is loading', () => {
    const out = strip(
      makeApp({
        tasks: [task({ taskId: 'bash-aaaaaaaa' })],
        selectedTaskId: 'bash-aaaaaaaa',
        tailLoading: true,
      })
        .render(120)
        .join('\n'),
    );
    expect(out).toContain('[loading');
  });

  it('shows empty-state copy in the Tasks pane when no tasks', () => {
    const out = strip(makeApp().render(120).join('\n'));
    expect(out).toContain('No tasks');
  });

  it('filters out terminal tasks when filter=active', () => {
    const tasks = [
      task({ taskId: 'bash-aaaaaaaa', status: 'running' }),
      task({ taskId: 'bash-bbbbbbbb', status: 'completed' }),
    ];
    const out = strip(makeApp({ tasks, filter: 'active' }).render(120).join('\n'));
    expect(out).toContain('bash-aaaaaaaa');
    expect(out).not.toContain('bash-bbbbbbbb');
  });

  it('shows running foreground agents alongside background tasks', () => {
    const tasks = [
      task({ taskId: 'agent-foreground', kind: 'agent', detached: false, status: 'running' }),
      task({ taskId: 'agent-finished', kind: 'agent', detached: false, status: 'completed' }),
      task({ taskId: 'bash-foreground', detached: false, status: 'running' }),
      task({ taskId: 'bash-background', detached: true, status: 'running' }),
    ];
    const out = strip(makeApp({ tasks, selectedTaskId: 'agent-foreground' }).render(120).join('\n'));
    expect(out).toContain('agent-foreground');
    expect(out).toContain('Foreground');
    expect(out).not.toContain('agent-finished');
    expect(out).not.toContain('bash-foreground');
    expect(out).toContain('bash-background');
  });

  it('keeps background tasks with detached === true even when terminal', () => {
    const tasks = [task({ taskId: 'bash-done', detached: true, status: 'completed' })];
    const out = strip(makeApp({ tasks, filter: 'all' }).render(120).join('\n'));
    expect(out).toContain('bash-done');
  });

  it('keeps ghost tasks whose detached field is undefined', () => {
    const tasks = [task({ taskId: 'bash-ghost', status: 'lost' })];
    const out = strip(makeApp({ tasks, filter: 'all' }).render(120).join('\n'));
    expect(out).toContain('bash-ghost');
  });

  it('applies active filter after excluding foreground tasks', () => {
    const tasks = [
      task({ taskId: 'bash-fg-running', detached: false, status: 'running' }),
      task({ taskId: 'bash-bg-running', detached: true, status: 'running' }),
      task({ taskId: 'bash-bg-done', detached: true, status: 'completed' }),
    ];
    const out = strip(makeApp({ tasks, filter: 'active' }).render(120).join('\n'));
    expect(out).not.toContain('bash-fg-running');
    expect(out).toContain('bash-bg-running');
    expect(out).not.toContain('bash-bg-done');
  });

  it('renders without throwing for every BackgroundTaskStatus', () => {
    const statuses: BackgroundTaskStatus[] = [
      'running',
      'completed',
      'failed',
      'killed',
      'lost',
    ];
    for (const status of statuses) {
      const props = makeProps({
        tasks: [task({ taskId: 'bash-aaaaaaaa', status })],
        selectedTaskId: 'bash-aaaaaaaa',
      });
      expect(() => new TasksBrowserApp(props, fakeTerminal(30)).render(120)).not.toThrow();
    }
  });

  it('falls back to a single line when the terminal is too small', () => {
    const out = strip(makeApp({}, 5, 30).render(30).join('\n'));
    expect(out).toContain('too small');
  });
});

describe('TasksBrowserApp — input handling', () => {
  it('Esc invokes onCancel', () => {
    const onCancel = vi.fn();
    const app = makeApp({ onCancel });
    app.handleInput('');
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('q invokes onCancel', () => {
    const onCancel = vi.fn();
    makeApp({ onCancel }).handleInput('q');
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('Ctrl+T is not a tasks-browser shortcut', () => {
    const onCancel = vi.fn();
    makeApp({ onCancel }).handleInput('\u0014');
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('Tab invokes onToggleFilter', () => {
    const onToggleFilter = vi.fn();
    makeApp({ onToggleFilter }).handleInput('\t');
    expect(onToggleFilter).toHaveBeenCalledTimes(1);
  });

  it('R invokes onRefresh', () => {
    const onRefresh = vi.fn();
    makeApp({ onRefresh }).handleInput('r');
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('arrow keys move selection and invoke onSelect', () => {
    const onSelect = vi.fn();
    const tasks = [
      task({ taskId: 'bash-aaaaaaaa', status: 'running', startedAt: 1 }),
      task({ taskId: 'bash-bbbbbbbb', status: 'running', startedAt: 2 }),
      task({ taskId: 'bash-cccccccc', status: 'running', startedAt: 3 }),
    ];
    const app = makeApp({ tasks, selectedTaskId: 'bash-aaaaaaaa', onSelect });
    app.handleInput('[B');
    expect(onSelect).toHaveBeenLastCalledWith('bash-bbbbbbbb');
    app.handleInput('j');
    expect(onSelect).toHaveBeenLastCalledWith('bash-cccccccc');
    app.handleInput('[A');
    expect(onSelect).toHaveBeenLastCalledWith('bash-bbbbbbbb');
  });

  it('Enter and O both invoke onOpenOutput', () => {
    const onOpenOutput = vi.fn();
    const app = makeApp({
      tasks: [task({ taskId: 'bash-aaaaaaaa' })],
      selectedTaskId: 'bash-aaaaaaaa',
      onOpenOutput,
    });
    app.handleInput('o');
    app.handleInput('\r');
    expect(onOpenOutput).toHaveBeenCalledTimes(2);
    expect(onOpenOutput).toHaveBeenCalledWith('bash-aaaaaaaa');
  });
});

describe('TasksBrowserApp — Kitty CSI-u printable input', () => {
  const kitty = (ch: string): string => `\u001B[${String(ch.codePointAt(0) ?? 0)}u`;

  it('Kitty-encoded q invokes onCancel', () => {
    const onCancel = vi.fn();
    makeApp({ onCancel }).handleInput(kitty('q'));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('Kitty-encoded r invokes onRefresh', () => {
    const onRefresh = vi.fn();
    makeApp({ onRefresh }).handleInput(kitty('r'));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('Kitty-encoded j moves selection down', () => {
    const onSelect = vi.fn();
    const tasks = [
      task({ taskId: 'bash-aaaaaaaa', status: 'running', startedAt: 1 }),
      task({ taskId: 'bash-bbbbbbbb', status: 'running', startedAt: 2 }),
    ];
    const app = makeApp({ tasks, selectedTaskId: 'bash-aaaaaaaa', onSelect });
    app.handleInput(kitty('j'));
    expect(onSelect).toHaveBeenLastCalledWith('bash-bbbbbbbb');
  });

  it('Kitty-encoded o invokes onOpenOutput', () => {
    const onOpenOutput = vi.fn();
    const app = makeApp({
      tasks: [task({ taskId: 'bash-aaaaaaaa' })],
      selectedTaskId: 'bash-aaaaaaaa',
      onOpenOutput,
    });
    app.handleInput(kitty('o'));
    expect(onOpenOutput).toHaveBeenCalledWith('bash-aaaaaaaa');
  });

  it('Kitty-encoded s → y confirms a stop', () => {
    const onStopConfirmed = vi.fn();
    const app = makeApp({
      tasks: [task({ taskId: 'bash-aaaaaaaa', status: 'running' })],
      selectedTaskId: 'bash-aaaaaaaa',
      onStopConfirmed,
    });
    app.handleInput(kitty('s'));
    app.handleInput(kitty('y'));
    expect(onStopConfirmed).toHaveBeenCalledWith('bash-aaaaaaaa');
  });
});

describe('TasksBrowserApp — stop confirmation', () => {
  it('S → y confirms a stop and invokes onStopConfirmed', () => {
    const onStopConfirmed = vi.fn();
    const app = makeApp({
      tasks: [task({ taskId: 'bash-aaaaaaaa', status: 'running' })],
      selectedTaskId: 'bash-aaaaaaaa',
      onStopConfirmed,
    });
    app.handleInput('s');
    const after = strip(app.render(120).join('\n'));
    expect(after).toContain('Stop bash-aaaaaaaa?');
    app.handleInput('y');
    expect(onStopConfirmed).toHaveBeenCalledWith('bash-aaaaaaaa');
    expect(strip(app.render(120).join('\n'))).not.toContain('Stop bash-aaaaaaaa?');
  });

  it('S → n cancels without firing onStopConfirmed', () => {
    const onStopConfirmed = vi.fn();
    const app = makeApp({
      tasks: [task({ taskId: 'bash-aaaaaaaa', status: 'running' })],
      selectedTaskId: 'bash-aaaaaaaa',
      onStopConfirmed,
    });
    app.handleInput('s');
    app.handleInput('n');
    expect(onStopConfirmed).not.toHaveBeenCalled();
    expect(strip(app.render(120).join('\n'))).not.toContain('Stop bash-aaaaaaaa?');
  });

  it('S → Esc cancels the confirm without closing the panel', () => {
    const onStopConfirmed = vi.fn();
    const onCancel = vi.fn();
    const app = makeApp({
      tasks: [task({ taskId: 'bash-aaaaaaaa', status: 'running' })],
      selectedTaskId: 'bash-aaaaaaaa',
      onStopConfirmed,
      onCancel,
    });
    app.handleInput('s');
    app.handleInput('');
    expect(onStopConfirmed).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('S on a terminal task invokes onStopIgnored and stays out of confirm mode', () => {
    const onStopConfirmed = vi.fn();
    const onStopIgnored = vi.fn();
    const app = makeApp({
      tasks: [task({ taskId: 'bash-aaaaaaaa', status: 'completed', exitCode: 0 })],
      selectedTaskId: 'bash-aaaaaaaa',
      onStopConfirmed,
      onStopIgnored,
    });
    app.handleInput('s');
    expect(onStopIgnored).toHaveBeenCalledWith('bash-aaaaaaaa', 'terminal');
    expect(onStopConfirmed).not.toHaveBeenCalled();
    expect(strip(app.render(120).join('\n'))).not.toContain('Stop bash-aaaaaaaa?');
  });

  it('navigation during confirm mode is locked out', () => {
    const onSelect = vi.fn();
    const onStopConfirmed = vi.fn();
    const tasks = [
      task({ taskId: 'bash-aaaaaaaa', status: 'running', startedAt: 1 }),
      task({ taskId: 'bash-bbbbbbbb', status: 'running', startedAt: 2 }),
    ];
    const app = makeApp({ tasks, selectedTaskId: 'bash-aaaaaaaa', onSelect, onStopConfirmed });
    app.handleInput('s');
    onSelect.mockClear();
    app.handleInput('[B');
    expect(onSelect).not.toHaveBeenCalled();
    expect(strip(app.render(120).join('\n'))).not.toContain('Stop bash-aaaaaaaa?');
  });
});

describe('TasksBrowserApp — setProps', () => {
  it('keeps selection across prop updates when the task still exists', () => {
    const tasks = [
      task({ taskId: 'bash-aaaaaaaa', status: 'running' }),
      task({ taskId: 'bash-bbbbbbbb', status: 'running' }),
    ];
    const app = makeApp({ tasks, selectedTaskId: 'bash-bbbbbbbb' });
    app.setProps({
      ...makeProps({
        tasks: [...tasks, task({ taskId: 'bash-cccccccc', status: 'completed' })],
        selectedTaskId: 'bash-bbbbbbbb',
      }),
    });
    const out = strip(app.render(120).join('\n'));
    expect(out).toContain('bash-bbbbbbbb');
  });

  it('switches the filter via setProps without throwing', () => {
    const tasks = [task({ status: 'completed' })];
    const filters: TasksFilter[] = ['all', 'active', 'all'];
    const app = makeApp({ tasks });
    for (const filter of filters) {
      expect(() => {
        app.setProps(makeProps({ tasks, filter }));
      }).not.toThrow();
    }
  });
});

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
    tasksBrowser: undefined as TasksBrowserState | undefined,
    terminal: fakeTerminal(30),
    ui,
    editor: {},
    appState: { availableModels: {} },
  };
  const host = {
    state,
    sessionEventHandler: { subAgentEventHandler: { activityStore: store } },
    session: {
      listBackgroundTasks: async () => tasks,
      getBackgroundTaskOutput: async () => 'captured output',
    },
    showError: vi.fn(),
    setTasksBrowser(value: TasksBrowserState | undefined) {
      state.tasksBrowser = value;
    },
  };
  return { host, state };
}

describe('TasksBrowserController — a background command', () => {
  async function browse(session: { stopBackgroundTask?(taskId: string, options: { reason: string }): Promise<void>; getBackgroundTaskOutput?(): Promise<string> }, tasks = [task({ taskId: 'bash-dev', status: 'running' })]) {
    const { host, state } = makeControllerHost(tasks, new SubagentActivityStore());
    Object.assign(host.session, {
      listBackgroundTasks: async ({ activeOnly }: { activeOnly: boolean }) =>
        tasks.filter((entry) => !activeOnly || entry.status === 'running'),
      ...session,
    });
    const controller = new TasksBrowserController(host as never);
    await controller.show();
    const browser = state.tasksBrowser!;
    return {
      browser,
      controller,
      tasks,
      press: (...keys: string[]) => keys.forEach((key) => browser.component.handleInput(key)),
      screen: () => strip((browser.viewer?.component ?? browser.component).render(120).join('\n')),
    };
  }

  it('is stopped after a confirmation and then shown as stopped', async () => {
    const { controller, press, screen, tasks } = await browse({
      stopBackgroundTask: async (taskId) => {
        tasks[0] = task({ taskId, status: 'killed' });
      },
    });
    expect(screen()).toContain('1 running');

    press('s', 'y');

    await vi.waitFor(() => { expect(screen()).not.toContain('1 running'); });
    expect(screen()).toContain('killed');
    controller.close();
  });

  it('says in Chinese that the user stopped it', async () => {
    setLocale('zh');
    const { controller, press, screen, tasks } = await browse({
      stopBackgroundTask: async (taskId, { reason }) => {
        tasks[0] = task({ taskId, status: 'killed', stopReason: reason });
      },
    });

    press('s', 'y');

    await vi.waitFor(() => { expect(screen()).toMatch(/原因： +手动停止/); });
    controller.close();
  });

  it('says why it could not be stopped', async () => {
    const { controller, press, screen } = await browse({
      stopBackgroundTask: async () => {
        throw new Error('no such process');
      },
    });

    press('s', 'y');

    await vi.waitFor(() => { expect(screen()).toContain('Stop failed: no such process'); });
    expect(screen()).toContain('1 running');
    controller.close();
  });

  it('is listed after it finished until Tab leaves only the running ones', async () => {
    vi.useFakeTimers();
    const { controller, press, screen, tasks } = await browse({});
    try {
      tasks.unshift(task({ taskId: 'bash-build', command: 'npm run build', status: 'running' }));
      await vi.advanceTimersByTimeAsync(1000);
      expect(screen()).toContain('2 running');

      tasks[0] = task({ taskId: 'bash-build', command: 'npm run build', status: 'completed' });
      await vi.advanceTimersByTimeAsync(1000);
      expect(screen()).toMatch(/1 running.*1 completed.*2 total/);
      expect(screen()).toContain('bash-build');

      press('\t');
      expect(screen()).toContain('filter=ACTIVE');
      expect(screen()).not.toContain('bash-build');
      expect(screen()).toContain('bash-dev');
    } finally {
      controller.close();
      vi.useRealTimers();
    }
  });

  it('is listed when it finished before the list was opened', async () => {
    const { controller, screen } = await browse({}, [
      task({ taskId: 'bash-dev', status: 'running' }),
      task({ taskId: 'bash-old', status: 'completed' }),
    ]);

    expect(screen()).toContain('bash-old');
    controller.close();
  });

  it('keeps its opened output growing while it runs', async () => {
    vi.useFakeTimers();
    let output = 'compiling';
    const { browser, controller, press, screen } = await browse({ getBackgroundTaskOutput: async () => output });
    try {
      press('\r');
      await vi.advanceTimersByTimeAsync(0);
      expect(browser.viewer?.component).toBeInstanceOf(TaskOutputViewer);
      expect(screen()).toContain('compiling');

      output = 'compiling\nlistening on port 3000';
      await vi.advanceTimersByTimeAsync(1000);

      expect(screen()).toContain('listening on port 3000');
    } finally {
      controller.close();
      vi.useRealTimers();
    }
  });
});

describe('TasksBrowserController — opening an agent task', () => {
  function agentTaskInfo(store: SubagentActivityStore | null): BackgroundTaskInfo {
    const info = task({
      taskId: 'agent-task-1',
      kind: 'agent',
      agentId: 'agent-1',
      parentToolCallId: 'tc-1',
      status: 'running',
    } as Partial<BackgroundTaskInfo>);
    if (store !== null) {
      store.ensureRecord({ agentId: 'agent-1', agentName: 'explore', parentToolCallId: 'tc-1' });
    }
    return info;
  }

  async function openSelectedViewer(controller: TasksBrowserController, taskId: string) {
    await (
      controller as unknown as { handleOpenOutput(taskId: string): Promise<void> }
    ).handleOpenOutput(taskId);
  }

  it('opens the activity viewer when a record exists for the agent', async () => {
    const store = new SubagentActivityStore();
    const { host, state } = makeControllerHost([agentTaskInfo(store)], store);
    const controller = new TasksBrowserController(host as never);
    await controller.show();

    await openSelectedViewer(controller, 'agent-task-1');

    const viewer = (state.tasksBrowser as { viewer: { component: unknown } }).viewer;
    expect(viewer.component).toBeInstanceOf(AgentActivityViewer);
    controller.close();
  });

  it('falls back to the output viewer when no record exists', async () => {
    const store = new SubagentActivityStore();
    const { host, state } = makeControllerHost([agentTaskInfo(null)], store);
    const controller = new TasksBrowserController(host as never);
    await controller.show();

    await openSelectedViewer(controller, 'agent-task-1');

    const viewer = (state.tasksBrowser as { viewer: { component: unknown } }).viewer;
    expect(viewer.component).toBeInstanceOf(TaskOutputViewer);
    controller.close();
  });

  it('shows the captured output of a background task after the same agent is called again', async () => {
    const store = new SubagentActivityStore();
    const taskInfo = { ...agentTaskInfo(store), detached: true, status: 'completed' as const };
    store.markCompleted('agent-1', 'Previous result');
    store.ensureRecord({ agentId: 'agent-1', agentName: 'explore', parentToolCallId: 'tc-2' });
    const { host, state } = makeControllerHost([taskInfo], store);
    const controller = new TasksBrowserController(host as never);
    try {
      await controller.show();
      state.tasksBrowser?.component.handleInput('\r');
      await vi.waitFor(() => {
        const viewer = state.tasksBrowser?.viewer?.component;
        expect(viewer).toBeInstanceOf(TaskOutputViewer);
        expect(strip(viewer?.render(120).join('\n') ?? '')).toContain('captured output');
      });
    } finally {
      controller.close();
    }
  });

  it('opens a foreground agent, follows its activity, and keeps the result until closing', async () => {
    vi.useFakeTimers();
    const store = new SubagentActivityStore();
    const tasks = [
      { ...agentTaskInfo(null), detached: false },
      task({ taskId: 'bash-background', detached: true, startedAt: Date.now() }),
    ];
    const { host, state } = makeControllerHost(tasks, store);
    const controller = new TasksBrowserController(host as never);
    try {
      await controller.show();
      const browser = state.tasksBrowser!.component;
      browser.handleInput('s');
      expect(strip(browser.render(120).join('\n'))).not.toContain('Stop agent-task-1?');
      browser.handleInput('\t');
      browser.handleInput('\r');

      const viewer = state.tasksBrowser!.viewer?.component;
      expect(viewer).toBeInstanceOf(AgentActivityViewer);
      expect(strip(viewer!.render(120).join('\n'))).toContain('Waiting for activity');

      store.ensureRecord({ agentId: 'agent-1', agentName: 'explore', parentToolCallId: 'tc-1' });
      store.applyEvent({
        sessionId: 's1',
        agentId: 'agent-1',
        type: 'thinking.delta',
        turnId: 1,
        delta: 'Inspect the public entry point.',
      } as Event);
      store.applyEvent({
        sessionId: 's1',
        agentId: 'agent-1',
        type: 'assistant.delta',
        turnId: 1,
        delta: 'Found the main entry point.',
      } as Event);
      await vi.advanceTimersByTimeAsync(1000);

      const active = strip(viewer!.render(120).join('\n'));
      expect(active).toContain('Thinking');
      expect(active).toContain('Inspect the public entry point.');
      expect(active).toContain('Found the main entry point.');

      tasks.shift();
      const record = store.get('agent-1')!;
      store.markCompleted('agent-1', 'Agent result');
      store.drop('agent-1');
      controller.onSubagentSettled(record);

      const completed = strip(viewer!.render(120).join('\n'));
      expect(completed).toContain('completed');
      expect(completed).toContain('Agent result');
      viewer!.handleInput('\u001B');
      await Promise.resolve();
      const list = strip(browser.render(120).join('\n'));
      expect(list).not.toContain('agent-task-1');
      expect(list).toContain('bash-background');
      expect(list).toContain('captured output');
    } finally {
      controller.close();
      vi.useRealTimers();
    }
  });

  it('feeds the preview pane from the activity store for agent tasks', async () => {
    const store = new SubagentActivityStore();
    store.ensureRecord({ agentId: 'agent-1', agentName: 'explore', parentToolCallId: 'tc-1' });
    store.applyEvent({
      sessionId: 's1',
      agentId: 'agent-1',
      type: 'turn.step.started',
      turnId: 1,
      step: 0,
    } as Event);
    store.applyEvent({
      sessionId: 's1',
      agentId: 'agent-1',
      type: 'tool.call.started',
      turnId: 1,
      toolCallId: 't1',
      name: 'Grep',
      args: { pattern: 'foo', output_mode: 'content' },
    } as Event);
    store.applyEvent({
      sessionId: 's1',
      agentId: 'agent-1',
      type: 'tool.result',
      turnId: 1,
      toolCallId: 't1',
      output: 'src/a.ts:1:foo\nsrc/b.ts:2:foo',
      isError: false,
    } as Event);

    const { host, state } = makeControllerHost([agentTaskInfo(null)], store);
    const controller = new TasksBrowserController(host as never);
    await controller.show();

    const browser = state.tasksBrowser as { tailOutput?: string };
    expect(browser.tailOutput).toContain('── step 0 ──');
    expect(browser.tailOutput).toContain('✓ Used Grep (foo) · 2 matches across 2 files');
    controller.close();
  });

  it('supports fullscreen mouse hover, single-click selection, double-click output open, border wheel, borderless preview copy, and action-bar clicks', async () => {
    const chalk = (await import('chalk')).default;
    const prevChalkLevel = chalk.level;
    chalk.level = 3;
    let now = 70_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    let copied = '';
    const onSelect = vi.fn();
    const onOpenOutput = vi.fn();
    const onToggleFilter = vi.fn();
    const onStopConfirmed = vi.fn();
    const onCancel = vi.fn();
    const vt = new VirtualTerminal(100, 18);
    const ui = new TuiAltScreen(vt, undefined, undefined, {
      copySelection: async (text) => {
        copied = text;
        return true;
      },
    });
    const tasks = [
      task({ taskId: 'bash-aaaaaaaa', status: 'running', description: 'first server' }),
      task({ taskId: 'bash-bbbbbbbb', status: 'running', description: 'second worker' }),
    ];
    const app = new TasksBrowserApp(
      makeProps({
        tasks,
        selectedTaskId: 'bash-aaaaaaaa',
        tailOutput: Array.from({ length: 16 }, (_, i) => `tail-line-${String(i + 1)}`).join('\n'),
        onSelect,
        onOpenOutput,
        onToggleFilter,
        onStopConfirmed,
        onCancel,
        requestRender: () => {
          ui.requestRender();
        },
      }),
      vt,
    );
    ui.setLayoutRoot(app);
    ui.start();
    ui.setFocus(app);
    await vt.waitForRender();
    try {
      now += 500;
      let screen = vt.getViewport().map(strip);
      const firstRow = screen.findIndex((line) => line.includes('bash-aaaaaaaa'));
      const secondRow = screen.findIndex((line) => line.includes('bash-bbbbbbbb'));
      expect(firstRow).toBeGreaterThan(0);
      expect(secondRow).toBeGreaterThan(0);

      vt.sendInput(`\u001B[<0;8;${String(firstRow + 1)}M`);
      vt.sendInput(`\u001B[<0;8;${String(firstRow + 1)}m`);
      await vt.waitForRender();
      expect(onSelect).not.toHaveBeenCalled();
      expect(onOpenOutput).not.toHaveBeenCalled();

      vt.sendInput(`\u001B[<35;8;${String(secondRow + 1)}M`);
      await vt.waitForRender();
      expect(app.render(100)[secondRow]).toContain('\u001B[4m');
      expect(onSelect).not.toHaveBeenCalled();

      vt.sendInput('\u001B[<35;70;12M');
      await vt.waitForRender();
      expect(app.render(100)[secondRow]).not.toContain('\u001B[4m');

      now += 1000;
      vt.sendInput(`\u001B[<0;8;${String(secondRow + 1)}M`);
      vt.sendInput(`\u001B[<0;8;${String(secondRow + 1)}m`);
      await vt.waitForRender();
      expect(onSelect).toHaveBeenCalledExactlyOnceWith('bash-bbbbbbbb');
      expect(onOpenOutput).not.toHaveBeenCalled();

      now += 1000;
      vt.sendInput(`\u001B[<0;8;${String(secondRow + 1)}M`);
      vt.sendInput(`\u001B[<0;8;${String(secondRow + 1)}m`);
      await vt.waitForRender();
      expect(onOpenOutput).not.toHaveBeenCalled();

      now += 100;
      vt.sendInput(`\u001B[<0;8;${String(secondRow + 1)}M`);
      vt.sendInput(`\u001B[<0;8;${String(secondRow + 1)}m`);
      await vt.waitForRender();
      expect(onOpenOutput).toHaveBeenCalledExactlyOnceWith('bash-bbbbbbbb');

      screen = vt.getViewport().map(strip);
      const previewBorderRow = screen.findIndex((line) => line.includes('Preview Output'));
      expect(previewBorderRow).toBeGreaterThan(0);
      vt.sendInput(`\u001B[<64;70;${String(previewBorderRow + 1)}M`);
      await vt.waitForRender();
      expect(vt.getViewport().map(strip).join('\n')).not.toContain('tail-line-16');
      vt.sendInput(`\u001B[<65;70;${String(previewBorderRow + 1)}M`);
      await vt.waitForRender();

      screen = vt.getViewport().map(strip);
      const previewRow = screen.findIndex((line) => line.includes('tail-line-16'));
      expect(previewRow).toBeGreaterThan(0);
      const previewCol = screen[previewRow]!.indexOf('tail-line-16') + 1;
      vt.sendInput(`\u001B[<0;${String(previewCol)};${String(previewRow + 1)}M`);
      vt.sendInput(`\u001B[<32;${String(previewCol + 12)};${String(previewRow + 1)}M`);
      vt.sendInput(`\u001B[<0;${String(previewCol + 12)};${String(previewRow + 1)}m`);
      await vt.waitForRender();
      expect(copied).not.toContain('│');
      expect(copied).toContain('tail-line-16');

      const filterCol = screen[0]!.indexOf('filter=ALL') + 2;
      vt.sendInput(`\u001B[<35;${String(filterCol)};1M`);
      await vt.waitForRender();
      expect(app.render(100)[0]).toContain('\u001B[4m');

      vt.sendInput(`\u001B[<0;${String(filterCol)};1M`);
      vt.sendInput(`\u001B[<0;${String(filterCol)};1m`);
      await vt.waitForRender();
      expect(onToggleFilter).toHaveBeenCalledTimes(1);

      const footerRow = screen.length - 1;
      const stopCol = screen[footerRow]!.indexOf('S stop') + 2;
      vt.sendInput(`\u001B[<0;${String(stopCol)};${String(footerRow + 1)}M`);
      vt.sendInput(`\u001B[<0;${String(stopCol)};${String(footerRow + 1)}m`);
      await vt.waitForRender();

      screen = vt.getViewport().map(strip);
      expect(screen[footerRow]).toContain('Y confirm');
      const confirmCol = screen[footerRow]!.indexOf('Y confirm') + 2;
      vt.sendInput(`\u001B[<0;${String(confirmCol)};${String(footerRow + 1)}M`);
      vt.sendInput(`\u001B[<0;${String(confirmCol)};${String(footerRow + 1)}m`);
      await vt.waitForRender();
      expect(onStopConfirmed).toHaveBeenCalledExactlyOnceWith('bash-bbbbbbbb');

      screen = vt.getViewport().map(strip);
      const cancelCol = screen[footerRow]!.indexOf('cancel') + 2;
      vt.sendInput(`\u001B[<0;${String(cancelCol)};${String(footerRow + 1)}M`);
      vt.sendInput(`\u001B[<0;${String(cancelCol)};${String(footerRow + 1)}m`);
      await vt.waitForRender();
      expect(onCancel).toHaveBeenCalledTimes(1);
    } finally {
      ui.stop();
      vi.restoreAllMocks();
      chalk.level = prevChalkLevel;
    }
  });

  it('resets preview scroll on keyboard selection and keeps selected task visible when refresh reorders it', async () => {
    const vt = new VirtualTerminal(100, 12);
    const ui = new TuiAltScreen(vt);
    const initialTasks = Array.from({ length: 10 }, (_, i) =>
      task({
        taskId: `bash-${String(i + 1).padStart(8, '0')}`,
        status: 'running',
        startedAt: i + 1,
      }),
    );
    const tail = Array.from({ length: 15 }, (_, i) => `preview-row-${String(i + 1)}`).join('\n');
    let currentSelectedId = initialTasks[0]!.taskId;
    const app = new TasksBrowserApp(
      makeProps({
        tasks: initialTasks,
        selectedTaskId: currentSelectedId,
        tailOutput: tail,
        onSelect: (taskId) => {
          currentSelectedId = taskId;
          app.setProps(
            makeProps({
              tasks: initialTasks,
              selectedTaskId: currentSelectedId,
              tailOutput: tail,
            }),
          );
        },
        requestRender: () => {
          ui.requestRender();
        },
      }),
      vt,
    );
    ui.setLayoutRoot(app);
    ui.start();
    ui.setFocus(app);
    await vt.waitForRender();
    try {
      let screen = vt.getViewport().map(strip);
      const previewRow = screen.findIndex((line) => line.includes('preview-row-15'));
      expect(previewRow).toBeGreaterThan(0);
      vt.sendInput(`\u001B[<64;70;${String(previewRow + 1)}M`);
      vt.sendInput(`\u001B[<64;70;${String(previewRow + 1)}M`);
      await vt.waitForRender();
      expect(vt.getViewport().map(strip).join('\n')).not.toContain('preview-row-15');

      vt.sendInput('j');
      await vt.waitForRender();
      expect(vt.getViewport().map(strip).join('\n')).toContain('preview-row-15');

      const reordered = initialTasks.map((item) =>
        item.taskId === currentSelectedId
          ? { ...item, status: 'completed' as const, exitCode: 0, endedAt: 99 }
          : item,
      );
      app.setProps(
        makeProps({
          tasks: reordered,
          selectedTaskId: currentSelectedId,
          tailOutput: tail,
        }),
      );
      ui.requestRender();
      await vt.waitForRender();
      screen = vt.getViewport().map(strip);
      expect(screen.join('\n')).toContain(`❯ ${currentSelectedId}`);
    } finally {
      ui.stop();
    }
  });
});

describe('TasksBrowserApp — adaptive Detail pane height', () => {
  function extractRightColumnLines(rendered: readonly string[], width = 120): string[] {
    const listWidth = Math.max(28, Math.min(44, Math.floor(width * 0.32)));
    return rendered.map((line) => strip(line).slice(listWidth));
  }

  function runningSubagentTask(overrides: Partial<BackgroundTaskInfo> = {}): BackgroundTaskInfo {
    return task({
      taskId: 'agent-sub12345',
      kind: 'agent',
      status: 'running',
      description: 'audit TUI dialogs',
      agentId: 'agent-sub-1',
      subagentType: 'coder',
      model: 'k2-cheap',
      thinkingEffort: 'medium',
      startedAt: Date.now() - 12 * 60_000,
      endedAt: null,
      ...overrides,
    } as Partial<BackgroundTaskInfo>);
  }

  it.each([
    { rows: 50, expectedPreviewRow: 11, expectedPreviewHeight: 38 },
    { rows: 45, expectedPreviewRow: 11, expectedPreviewHeight: 33 },
  ])(
    'shrinks Detail to fit 8-line running subagent metadata with zero blank rows in $rows-row terminal',
    ({ rows, expectedPreviewRow, expectedPreviewHeight }) => {
      const tailLines = Array.from({ length: 40 }, (_, i) => `── step ${String(i + 1)} ──`);
      const app = makeApp(
        {
          tasks: [runningSubagentTask()],
          selectedTaskId: 'agent-sub12345',
          tailOutput: tailLines.join('\n'),
          availableModels: CATALOG,
        },
        rows,
        120,
      );
      const right = extractRightColumnLines(app.render(120), 120);

      expect(right[1]).toContain('─ Detail ');
      const previewRow = right.findIndex((line) => line.includes('─ Preview Output '));
      expect(previewRow).toBe(expectedPreviewRow);

      const detailInner = right.slice(2, previewRow - 1).map((line) => line.slice(1, -1).trim());
      expect(detailInner).toHaveLength(8);
      expect(detailInner.every((line) => line.length > 0)).toBe(true);
      expect(detailInner.at(-1)).toMatch(/^Time:\s+12m ago$/);
      expect(detailInner.at(-1)).not.toContain('running');

      const previewSlice = right.slice(previewRow, rows - 1);
      expect(previewSlice).toHaveLength(expectedPreviewHeight);
      expect(previewSlice.join('\n')).toContain('── step 40 ──');
    },
  );

  it('keeps all 8 lines visible on a 24-row terminal while shrinking shorter 5-line tasks to 7 rows', () => {
    const failed8Line = task({
      taskId: 'bash-oom12345',
      status: 'failed',
      endedAt: Date.now() - 5_000,
      exitCode: 137,
      stopReason: 'Out of memory',
    });
    const right8 = extractRightColumnLines(
      makeApp({ tasks: [failed8Line], selectedTaskId: 'bash-oom12345' }, 24, 120).render(120),
      120,
    );
    expect(right8.findIndex((line) => line.includes('─ Preview Output '))).toBe(11);
    expect(right8.join('\n')).toMatch(/Exit code:\s+137/);
    expect(right8.join('\n')).toMatch(/Reason:\s+Out of memory/);

    const concise5Line = task({
      taskId: 'bash-watch123',
      command: 'pnpm dev',
      description: 'pnpm dev',
      status: 'running',
      pid: 19204,
      startedAt: Date.now() - 6 * 60_000,
    });
    const right5 = extractRightColumnLines(
      makeApp({ tasks: [concise5Line], selectedTaskId: 'bash-watch123' }, 24, 96).render(96),
      96,
    );
    expect(right5.findIndex((line) => line.includes('─ Preview Output '))).toBe(8);
  });

  it('shrinks Detail to the 3-row minimum when no task is selected', () => {
    const right = extractRightColumnLines(makeApp({ tasks: [] }, 50, 120).render(120), 120);
    expect(right[1]).toContain('─ Detail ');
    expect(right[2]).toContain('Select a task from the list.');
    expect(right[4]).toContain('─ Preview Output ');
  });

  it('formats Time as clean relative time without repeating terminal status words', () => {
    const completed = task({
      taskId: 'bash-done1234',
      status: 'completed',
      exitCode: 0,
      startedAt: Date.now() - 20 * 60_000,
      endedAt: Date.now() - 5 * 60_000,
    });
    const out = strip(
      makeApp({ tasks: [completed], selectedTaskId: 'bash-done1234' }, 30, 120)
        .render(120)
        .join('\n'),
    );
    expect(out).toMatch(/Time:\s+5m ago/);
    expect(out).not.toContain('finished 5m ago');
  });

  it('caps Detail at 40% of body height for wrapped multi-field tasks and scrolls inside Detail', async () => {
    const longTask = task({
      taskId: 'bash-long1234',
      kind: 'process',
      status: 'failed',
      detached: true,
      description:
        'Execute full workspace regression verification across core packages, terminal layout adapters, and background process supervisors with verbose diagnostics enabled for failure triage',
      command:
        'NODE_ENV=test pnpm --filter @moonshot-ai/kimi-code exec vitest run --reporter=verbose --maxWorkers=1 test/tui/tasks-browser.test.ts test/tui/fullscreen-layout.test.ts',
      pid: 43210,
      exitCode: 1,
      startedAt: Date.now() - 15 * 60_000,
      endedAt: Date.now() - 2 * 60_000,
      stopReason:
        'Process terminated after exceeding configured diagnostic threshold while collecting sub-process trace artifacts across multiple test suites and verification stages',
    });

    const vt = new VirtualTerminal(100, 30);
    const ui = new TuiAltScreen(vt);
    const app = new TasksBrowserApp(
      makeProps({
        tasks: [longTask],
        selectedTaskId: 'bash-long1234',
        tailOutput: Array.from({ length: 20 }, (_, i) => `output-line-${String(i + 1)}`).join('\n'),
        requestRender: () => {
          ui.requestRender();
        },
      }),
      vt,
    );
    ui.setLayoutRoot(app);
    ui.start();
    ui.setFocus(app);
    await vt.waitForRender();
    try {
      const bodyHeight = 28;
      const expectedDetailCap = Math.max(10, Math.floor(bodyHeight * 0.4));
      let screen = vt.getViewport().map(strip);
      const previewBorderRow = screen.findIndex((line) => line.includes('─ Preview Output '));
      expect(previewBorderRow).toBe(1 + expectedDetailCap);
      expect(screen.slice(1, previewBorderRow).join('\n')).toContain('Task ID:');
      expect(screen.slice(1, previewBorderRow).join('\n')).not.toContain('Reason:');

      for (let burst = 0; burst < 2; burst++) {
        for (let step = 0; step < 6; step++) {
          vt.sendInput('\u001B[<65;70;4M');
        }
        await vt.waitForRender();
      }

      screen = vt.getViewport().map(strip);
      expect(screen.findIndex((line) => line.includes('─ Preview Output '))).toBe(
        1 + expectedDetailCap,
      );
      expect(screen.slice(1, previewBorderRow).join('\n')).toContain('Reason:');
    } finally {
      ui.stop();
    }
  });

  it.each([
    { columns: 96, rows: 24, minPreviewRows: 5 },
    { columns: 96, rows: 12, minPreviewRows: 5 },
    { columns: 96, rows: 10, minPreviewRows: 5 },
  ])(
    'preserves Preview Output minimum height in short terminal ($columns×$rows)',
    ({ columns, rows, minPreviewRows }) => {
      const rendered = makeApp(
        {
          tasks: [runningSubagentTask()],
          selectedTaskId: 'agent-sub12345',
          tailOutput: 'line-1\nline-2\nline-3\nline-4',
          availableModels: CATALOG,
        },
        rows,
        columns,
      ).render(columns);
      const right = extractRightColumnLines(rendered, columns);
      const previewRow = right.findIndex((line) => line.includes('─ Preview Output '));
      expect(previewRow).toBeGreaterThanOrEqual(4);
      const previewHeight = rows - 1 - previewRow;
      expect(previewHeight).toBeGreaterThanOrEqual(minPreviewRows);
      expect(computeDetailHeight(rows - 2, 20)).toBeLessThanOrEqual(rows - 2 - minPreviewRows);
    },
  );

  it('recomputes Detail and Preview heights dynamically when switching between tasks with different field counts', async () => {
    const shortBash = task({
      taskId: 'bash-short111',
      kind: 'process',
      command: 'watch',
      description: 'watch',
      status: 'running',
      pid: 0,
      startedAt: Date.now() - 3 * 60_000,
    });
    const subagent = runningSubagentTask({
      taskId: 'agent-mid22222',
      startedAt: Date.now() - 2 * 60_000,
    });
    const wrappedTask = task({
      taskId: 'bash-wrap3333',
      kind: 'process',
      status: 'running',
      description:
        'Long multi-line task description that wraps across multiple rows inside the Detail frame so its height expands up to the cap when selected in the task list',
      command:
        'node scripts/run-verification-suite.mjs --surface=tui --check-layout --check-scroll --verbose --strict',
      pid: 8888,
      startedAt: Date.now() - 60_000,
    });

    const vt = new VirtualTerminal(120, 40);
    const ui = new TuiAltScreen(vt);
    const tasks = [shortBash, subagent, wrappedTask];
    let selectedId = shortBash.taskId;
    const app = new TasksBrowserApp(
      makeProps({
        tasks,
        selectedTaskId: selectedId,
        tailOutput: 'tail-1\ntail-2\ntail-3',
        availableModels: CATALOG,
        onSelect: (nextId) => {
          selectedId = nextId;
          app.setProps(
            makeProps({
              tasks,
              selectedTaskId: selectedId,
              tailOutput: 'tail-1\ntail-2\ntail-3',
              availableModels: CATALOG,
            }),
          );
        },
        requestRender: () => {
          ui.requestRender();
        },
      }),
      vt,
    );
    ui.setLayoutRoot(app);
    ui.start();
    ui.setFocus(app);
    await vt.waitForRender();
    try {
      const previewRowAt = (): number =>
        vt
          .getViewport()
          .map(strip)
          .findIndex((line) => line.includes('─ Preview Output '));

      const shortPreviewRow = previewRowAt();
      expect(shortPreviewRow).toBe(7);

      vt.sendInput('j');
      await vt.waitForRender();
      const agentPreviewRow = previewRowAt();
      expect(agentPreviewRow).toBe(11);

      vt.sendInput('j');
      await vt.waitForRender();
      const wrappedPreviewRow = previewRowAt();
      expect(wrappedPreviewRow).toBeGreaterThan(agentPreviewRow);
      expect(wrappedPreviewRow).toBeLessThanOrEqual(1 + Math.max(10, Math.floor(38 * 0.4)));

      vt.sendInput('k');
      await vt.waitForRender();
      expect(previewRowAt()).toBe(11);
    } finally {
      ui.stop();
    }
  });
});
