import { stripVTControlCharacters } from 'node:util';

import type { BackgroundTaskInfo } from '@moonshot-ai/kimi-code-sdk';
import { TuiAltScreen, type Component } from '@moonshot-ai/pi-tui';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TaskOutputViewer } from '#/tui/components/dialogs/task-output-viewer';
import { TasksBrowserApp, type TasksBrowserProps } from '#/tui/components/dialogs/tasks-browser';

const NOW = 1_000_000_000;
const UP = '\u001B[A';
const DOWN = '\u001B[B';

function task(taskId: string, overrides: Record<string, unknown> = {}): BackgroundTaskInfo {
  return {
    taskId,
    kind: 'process',
    command: `run ${taskId}`,
    description: `about ${taskId}`,
    status: 'running',
    pid: 1234,
    exitCode: null,
    startedAt: NOW - 60_000,
    endedAt: null,
    ...overrides,
  } as BackgroundTaskInfo;
}

function panelProps(overrides: Partial<TasksBrowserProps>) {
  return {
    tasks: [],
    filter: 'all' as const,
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
    requestRender: vi.fn(),
    ...overrides,
  };
}

function visible(lines: readonly string[]): string[] {
  return lines.map((line) => stripVTControlCharacters(line).trimEnd());
}

function listedTasks(lines: readonly string[]): string[] {
  return lines.flatMap((line) => /^│(?:❯ | {2})(\S+) +(?:running|completed|failed)/.exec(line)?.[1] ?? []);
}

describe('task browser', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function open(overrides: Partial<TasksBrowserProps>, columns = 120, rows = 24) {
    const props = panelProps(overrides);
    const app = new TasksBrowserApp(props, new VirtualTerminal(columns, rows));
    return { app, props, lines: () => visible(app.render(columns)) };
  }

  it('forgets an unanswered stop question after five seconds', () => {
    const requestRender = vi.fn();
    const { app, props, lines } = open({ tasks: [task('bash-a')], requestRender });
    app.handleInput('s');
    expect(lines().at(-1)).toBe(' Stop bash-a? Y confirm  N/esc cancel');

    vi.advanceTimersByTime(4999);
    expect(lines().at(-1)).toContain('Stop bash-a?');
    requestRender.mockClear();
    vi.advanceTimersByTime(1);
    expect(requestRender).toHaveBeenCalledOnce();
    expect(lines().at(-1)).not.toContain('Stop bash-a?');

    app.handleInput('y');
    expect(props.onStopConfirmed).not.toHaveBeenCalled();
  });

  it.each([
    ['ends', [task('bash-a', { status: 'completed', endedAt: NOW })]],
    ['is gone', [task('bash-b')]],
  ])('drops the stop question when the task %s before the answer', (_case, tasks) => {
    const { app, props, lines } = open({ tasks: [task('bash-a')] });
    app.handleInput('s');
    app.setProps({ ...props, tasks: [task('bash-a', { description: 'renamed' }), task('bash-b')] });
    expect(lines().at(-1)).toContain('Stop bash-a?');

    app.setProps({ ...props, tasks });
    expect(lines().at(-1)).not.toContain('Stop bash-a?');
    app.handleInput('y');
    expect(props.onStopConfirmed).not.toHaveBeenCalled();
  });

  it('lists running tasks oldest first, then finished tasks with the latest end on top', () => {
    const { lines } = open({
      tasks: [
        task('done-early', { status: 'completed', startedAt: NOW - 9000, endedAt: NOW - 8000 }),
        task('done-late', { status: 'failed', startedAt: NOW - 9500, endedAt: NOW - 1000 }),
        task('done-middle', { status: 'completed', startedAt: NOW - 9900, endedAt: NOW - 5000 }),
        task('run-new', { startedAt: NOW - 2000 }),
        task('run-old', { startedAt: NOW - 7000 }),
      ],
    });

    expect(listedTasks(lines())).toEqual(['run-old', 'run-new', 'done-late', 'done-middle', 'done-early']);
  });

  it('tells how a finished task ended', () => {
    const { lines } = open({
      tasks: [task('bash-a', { status: 'failed', endedAt: NOW - 5000, exitCode: 137, stopReason: 'Out of memory' })],
    });

    const shown = lines().join('\n');
    expect(shown).toMatch(/Exit code: +137/);
    expect(shown).toMatch(/Reason: +Out of memory/);
  });

  it('shows a short notice beside the keys and gives the keys the room on a narrow screen', () => {
    const wide = open({ tasks: [task('bash-a')], flashMessage: 'Refreshed.' });
    expect(wide.lines().at(-1)).toMatch(/^ ↑↓ select .*Q\/Esc cancel +Refreshed\.$/);

    const narrow = open({ tasks: [task('bash-a')], flashMessage: 'Refreshed.' }, 80);
    expect(narrow.lines().at(-1)).toContain('Q/Esc cancel');
    expect(narrow.lines().at(-1)).not.toContain('Refreshed.');
  });

  it('moves on to the last task when the selected one leaves the list', () => {
    const tasks = ['bash-a', 'bash-b', 'bash-c'].map((id, index) => task(id, { startedAt: NOW - 1000 + index }));
    const { app, props, lines } = open({ tasks });
    app.handleInput(DOWN);
    app.handleInput(DOWN);
    expect(props.onSelect).toHaveBeenLastCalledWith('bash-c');

    app.setProps({ ...props, tasks: tasks.slice(0, 2), selectedTaskId: 'bash-c' });
    expect(lines().join('\n')).toMatch(/Task ID: +bash-b/);
    app.handleInput('o');
    expect(props.onOpenOutput).toHaveBeenCalledExactlyOnceWith('bash-b');
  });

  it('scrolls a long list with the selection in both directions', () => {
    const tasks = Array.from({ length: 20 }, (_, index) =>
      task(`bash-${String(index + 1)}`, { startedAt: NOW - 1000 + index }));
    const { app, lines } = open({ tasks }, 120, 12);
    expect(listedTasks(lines())).toEqual(tasks.slice(0, 8).map((item) => item.taskId));

    for (let step = 0; step < 19; step += 1) app.handleInput(DOWN);
    expect(listedTasks(lines())).toEqual(tasks.slice(12).map((item) => item.taskId));
    for (let step = 0; step < 10; step += 1) app.handleInput(UP);
    expect(listedTasks(lines())).toEqual(tasks.slice(9, 17).map((item) => item.taskId));
  });
});

describe('takeover screens with the mouse', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function show(vt: VirtualTerminal, build: (requestRender: () => void) => Component & { focused: boolean }) {
    let now = NOW;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const ui = new TuiAltScreen(vt);
    const panel = build(() => {
      ui.requestRender();
    });
    ui.setLayoutRoot(panel);
    ui.start();
    ui.setFocus(panel);
    await vt.waitForRender();
    now += 1000;
    const lines = (): string[] => visible(vt.getViewport());
    return {
      ui,
      lines,
      press: async (...keys: string[]) => {
        for (const key of keys) vt.sendInput(key);
        await vt.waitForRender();
      },
      click: async (row: number, text: string) => {
        const column = lines().at(row)!.indexOf(text) + 1;
        expect(column, text).toBeGreaterThan(0);
        const y = row < 0 ? vt.rows + row + 1 : row + 1;
        now += 1000;
        vt.sendInput(`\u001B[<0;${String(column)};${String(y)}M`);
        vt.sendInput(`\u001B[<0;${String(column)};${String(y)}m`);
        await vt.waitForRender();
      },
    };
  }

  it('runs every action of the task browser footer and takes back a stop question', async () => {
    const vt = new VirtualTerminal(110, 14);
    const tasks = Array.from({ length: 14 }, (_, index) =>
      task(`bash-${String(index + 1)}`, { startedAt: NOW - 1000 + index }));
    const props = panelProps({ tasks });
    const screen = await show(vt, (requestRender) => new TasksBrowserApp({ ...props, requestRender }, vt));
    try {
      await screen.click(-1, 'output');
      expect(props.onOpenOutput).toHaveBeenCalledExactlyOnceWith('bash-1');
      await screen.click(-1, 'refresh');
      expect(props.onRefresh).toHaveBeenCalledOnce();
      await screen.click(-1, 'filter');
      expect(props.onToggleFilter).toHaveBeenCalledOnce();

      await screen.click(-1, 'stop');
      expect(screen.lines().at(-1)).toContain('Stop bash-1?');
      const row = screen.lines().findIndex((line) => line.includes('bash-3 '));
      await screen.click(row, 'bash-3');
      expect(props.onSelect).not.toHaveBeenCalled();
      expect(screen.lines().at(-1)).toContain('Stop bash-1?');
      await screen.click(-1, 'cancel');
      expect(screen.lines().at(-1)).toContain('refresh');
      expect(props.onStopConfirmed).not.toHaveBeenCalled();
      expect(props.onCancel).not.toHaveBeenCalled();

      await screen.press(...Array.from({ length: 13 }, () => DOWN));
      expect(listedTasks(screen.lines())).toEqual(tasks.slice(4).map((item) => item.taskId));
      await screen.press(...Array.from({ length: 13 }, () => UP));
      expect(listedTasks(screen.lines())).toEqual(tasks.slice(0, 10).map((item) => item.taskId));
    } finally {
      screen.ui.stop();
    }
  });

  it('asks for a larger window when the task browser does not fit', async () => {
    const vt = new VirtualTerminal(40, 14);
    const screen = await show(vt, () => new TasksBrowserApp(panelProps({ tasks: [task('bash-a')] }), vt));
    try {
      const shown = screen.lines().join('\n');
      expect(shown).toMatch(/too small/i);
      expect(shown).not.toContain('bash-a');
    } finally {
      screen.ui.stop();
    }
  });

  it('jumps to the start and back to the end of a task output, and then follows new lines again', async () => {
    const vt = new VirtualTerminal(90, 12);
    const output = Array.from({ length: 40 }, (_, index) => `line ${String(index + 1)}`);
    const props = {
      taskId: 'bash-a',
      info: task('bash-a', { status: 'failed', exitCode: 2, endedAt: NOW }),
      onClose: vi.fn(),
    };
    let viewer: TaskOutputViewer | undefined;
    const screen = await show(vt, (requestRender) => {
      viewer = new TaskOutputViewer({ ...props, output: output.join('\n'), requestRender }, vt);
      return viewer;
    });
    const append = async (line: string): Promise<void> => {
      output.push(line);
      viewer!.setProps({ ...props, output: output.join('\n') });
      screen.ui.requestRender();
      await vt.waitForRender();
    };
    const body = (): string[] => screen.lines().slice(2, -2).map((line) => line.replaceAll(/[│┃█▐▕]/g, '').trim());
    try {
      expect(screen.lines()[0]).toContain('exit 2');
      await screen.press('G');
      expect(body()).toEqual(output.slice(-8));
      expect(screen.lines().at(-1)).toContain('33-40 / 40 (100%)');

      await screen.press('g');
      expect(body()).toEqual(output.slice(0, 8));
      await append('line 41');
      expect(body()).toEqual(output.slice(0, 8));

      await screen.press('G');
      await append('line 42');
      expect(body()).toEqual(output.slice(-8));
      await screen.press(UP);
      expect(body()).toEqual(output.slice(-9, -1));
    } finally {
      screen.ui.stop();
    }
  });
});

describe('task output viewer in the scrollback', () => {
  it('moves one line at a time with the arrow keys', () => {
    const viewer = new TaskOutputViewer(
      {
        taskId: 'bash-a',
        info: undefined,
        output: Array.from({ length: 20 }, (_, index) => `line ${String(index + 1)}`).join('\n'),
        onClose: () => {},
      },
      new VirtualTerminal(80, 12),
    );
    const position = (): string | undefined => /\d+-\d+ \/ \d+/.exec(visible(viewer.render(80)).at(-1)!)?.[0];

    viewer.handleInput('g');
    viewer.handleInput(DOWN);
    viewer.handleInput(DOWN);
    expect(position()).toBe('3-10 / 20');
    viewer.handleInput(UP);
    expect(position()).toBe('2-9 / 20');
  });
});
