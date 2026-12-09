import { describe, expect, it, mock } from 'bun:test';

import { CronPanelComponent, type CronTaskView } from '#/tui/components/dialogs/cron-panel';
import { waitForAssertion } from '#test/helpers/waitFor';

const ANSI_SGR = /\u001B\[[0-9;]*m/g;

function strip(text: string): string {
  return text.replaceAll(ANSI_SGR, '');
}

function render(panel: CronPanelComponent): string {
  return panel.render(120).map(strip).join('\n');
}

function makeTask(overrides: Partial<CronTaskView> = {}): CronTaskView {
  return {
    id: 'task-1',
    cron: '*/5 * * * *',
    prompt: 'check the build',
    recurring: true,
    nextFireAt: null,
    ...overrides,
  };
}

function makePanel(options: {
  tasks?: readonly CronTaskView[];
  refresh?: () => Promise<readonly CronTaskView[]>;
  create?: (input: {
    readonly cron: string;
    readonly prompt: string;
    readonly recurring: boolean;
  }) => Promise<CronTaskView>;
  remove?: (id: string) => Promise<boolean>;
  onClose?: () => void;
  onError?: (message: string) => void;
  terminalRows?: () => number;
} = {}) {
  const onRefresh = mock(options.refresh ?? (() => Promise.resolve(options.tasks ?? [])));
  const onCreate = mock(
    options.create ??
      ((input) => Promise.resolve(makeTask({ id: 'created', cron: input.cron, prompt: input.prompt, recurring: input.recurring }))),
  );
  const onDelete = mock(options.remove ?? (() => Promise.resolve(true)));
  const onClose = mock(options.onClose ?? (() => {}));
  const onError = mock(options.onError ?? (() => {}));
  const panel = new CronPanelComponent({
    tasks: options.tasks ?? [],
    terminalRows: options.terminalRows,
    onRefresh,
    onCreate,
    onDelete,
    onClose,
    onError,
  });
  return { panel, onRefresh, onCreate, onDelete, onClose, onError };
}

function fillForm(panel: CronPanelComponent, cron: string, prompt: string): void {
  panel.handleInput('n');
  panel.handleInput(cron);
  panel.handleInput('\t');
  panel.handleInput(prompt);
  panel.handleInput('\r');
}

describe('CronPanelComponent', () => {
  it('renders one row per task with schedule, next fire, recurring and prompt summary', () => {
    const { panel } = makePanel({
      tasks: [
        makeTask({ id: 'a', cron: '*/5 * * * *', prompt: 'check the build' }),
        makeTask({ id: 'b', cron: '0 9 * * *', prompt: 'morning report', recurring: false }),
      ],
    });

    const text = render(panel);

    expect(text).toContain('*/5 * * * *');
    expect(text).toContain('check the build');
    expect(text).toContain('0 9 * * *');
    expect(text).toContain('morning report');
    expect(text).toContain('recurring');
    expect(text).toContain('once');
  });

  it('windows a long task list around the selection on a short terminal', () => {
    const tasks = Array.from({ length: 30 }, (_, i) =>
      makeTask({ id: `t${i}`, cron: `*/${i + 1} * * * *`, prompt: `prompt-${i}` }),
    );
    const { panel } = makePanel({ tasks, terminalRows: () => 14 });
    const DOWN = '\u001B[B';
    for (let i = 0; i < 15; i++) panel.handleInput(DOWN); // select prompt-15

    const lines = panel.render(120);
    expect(lines.length).toBeLessThanOrEqual(14);
    const text = lines.map(strip).join('\n');
    expect(text).toContain('❯');
    expect(text).toContain('prompt-15');
    expect(text).not.toContain('prompt-0\n');
    expect(text).toContain('▲');
    expect(text).toContain('▼');
    expect(text).toContain('PgUp/PgDn page');
  });

  it('shows the empty state when there are no tasks', () => {
    const { panel } = makePanel();

    expect(render(panel)).toContain('No cron tasks.');
  });

  it('creates a task from the form and refreshes the list', async () => {
    const created = makeTask({ id: 'created', cron: '*/10 * * * *', prompt: 'run tests' });
    const { panel, onCreate, onRefresh } = makePanel({
      refresh: () => Promise.resolve([created]),
    });

    fillForm(panel, '*/10 * * * *', 'run tests');

    await waitForAssertion(() => {
      expect(onCreate).toHaveBeenCalledTimes(1);
    });
    expect(onCreate.mock.calls[0]?.[0]).toEqual({
      cron: '*/10 * * * *',
      prompt: 'run tests',
      recurring: true,
    });
    await waitForAssertion(() => {
      expect(onRefresh).toHaveBeenCalled();
    });
    await waitForAssertion(() => {
      expect(render(panel)).toContain('run tests');
    });
  });

  it('rejects an invalid cron expression without calling create', async () => {
    const { panel, onCreate, onError } = makePanel();

    fillForm(panel, 'not a cron', 'run tests');

    await waitForAssertion(() => {
      expect(render(panel)).toContain('Invalid cron expression');
    });
    expect(onCreate).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(render(panel)).toContain('not a cron');
    expect(render(panel)).toContain('run tests');
  });

  it('deletes after the y confirmation and refreshes', async () => {
    const task = makeTask({ id: 'task-1' });
    const { panel, onDelete, onRefresh } = makePanel({
      tasks: [task],
      refresh: () => Promise.resolve([]),
    });

    panel.handleInput('x');
    expect(render(panel)).toContain('Press y to confirm');
    panel.handleInput('y');

    await waitForAssertion(() => {
      expect(onDelete).toHaveBeenCalledWith('task-1');
    });
    await waitForAssertion(() => {
      expect(onRefresh).toHaveBeenCalled();
    });
    await waitForAssertion(() => {
      expect(render(panel)).toContain('No cron tasks.');
    });
  });

  it('refreshes on r and closes on escape', async () => {
    const { panel, onRefresh, onClose } = makePanel();

    panel.handleInput('r');
    await waitForAssertion(() => {
      expect(onRefresh).toHaveBeenCalled();
    });

    panel.handleInput('\u001B');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
