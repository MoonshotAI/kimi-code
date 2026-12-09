import { describe, expect, it, mock } from 'bun:test';

import type { CronTaskSnapshot } from '@moonshot-ai/kimi-code-sdk';

import { handleCronCommand } from '#/tui/commands/cron';
import { dispatchInput, type SlashCommandHost } from '#/tui/commands/dispatch';
import { findBuiltInSlashCommand } from '#/tui/commands/registry';
import { waitForAssertion } from '#test/helpers/waitFor';

const ANSI_SGR = /\u001B\[[0-9;]*m/g;

function strip(text: string): string {
  return text.replaceAll(ANSI_SGR, '');
}

function renderMounted(
  panel: { render: (width: number) => readonly string[] } | null,
): string {
  if (panel === null) return '';
  return panel.render(120).map(strip).join('\n');
}

function makeTask(overrides: Partial<CronTaskSnapshot> = {}): CronTaskSnapshot {
  return {
    id: 'task-1',
    cron: '*/5 * * * *',
    prompt: 'check the build',
    recurring: true,
    createdAt: 1,
    lastFiredAt: undefined,
    nextFireAt: null,
    ...overrides,
  };
}

function makeHost(options: { tasks?: readonly CronTaskSnapshot[]; withSession?: boolean } = {}) {
  const tasks = options.tasks ?? [makeTask()];
  let mountedPanel: { render: (width: number) => readonly string[] } | null = null;
  const session = {
    getCronTasks: mock(() => Promise.resolve({ tasks })),
    createCronTask: mock((input: { cron: string; prompt: string; recurring?: boolean }) =>
      Promise.resolve(makeTask({ id: 'created', ...input, recurring: input.recurring ?? true })),
    ),
    deleteCronTask: mock(() => Promise.resolve(true)),
  };
  const host = {
    state: {
      appState: {
        model: 'kimi',
        streamingPhase: 'idle',
        isCompacting: false,
        additionalDirs: [],
      },
      ui: { mode: 'regular' as const },
    },
    session: options.withSession === false ? undefined : session,
    track: mock(),
    showError: mock(),
    showStatus: mock(),
    showNotice: mock(),
    restoreInputText: mock(),
    sendNormalUserInput: mock(),
    ensureSession: mock(() => Promise.resolve(session)),
    mountEditorReplacement: mock((panel: { render: (width: number) => readonly string[] }) => {
      mountedPanel = panel;
    }),
    restoreEditor: mock(),
  };
  return {
    host: host as unknown as SlashCommandHost & {
      showError: ReturnType<typeof mock>;
      mountEditorReplacement: ReturnType<typeof mock>;
    },
    session,
    getMountedPanel: () => mountedPanel,
  };
}

describe('/cron registry', () => {
  it('registers cron at priority 60 and always available', () => {
    const command = findBuiltInSlashCommand('cron');

    expect(command).toMatchObject({
      name: 'cron',
      priority: 60,
      availability: 'always',
      description: 'Manage scheduled cron tasks',
    });
  });
});

describe('handleCronCommand', () => {
  it('opens the panel for no args and lists the session tasks', async () => {
    const { host, session, getMountedPanel } = makeHost();

    await handleCronCommand(host, '');

    expect(session.getCronTasks).toHaveBeenCalledTimes(1);
    const rendered = renderMounted(getMountedPanel());
    expect(rendered).toContain('Scheduled cron tasks');
    expect(rendered).toContain('*/5 * * * *');
    expect(rendered).toContain('check the build');
  });

  it('accepts the list subcommand', async () => {
    const { host, session } = makeHost();

    await handleCronCommand(host, 'list');

    expect(session.getCronTasks).toHaveBeenCalledTimes(1);
    expect(host.showError).not.toHaveBeenCalled();
  });

  it('rejects unknown subcommands with the usage', async () => {
    const { host, session } = makeHost();

    await handleCronCommand(host, 'add */5 * * * *');

    expect(host.showError).toHaveBeenCalledWith('Usage: /cron [list]');
    expect(session.getCronTasks).not.toHaveBeenCalled();
  });

  it('reports a missing session', async () => {
    const { host } = makeHost({ withSession: false });

    await handleCronCommand(host, '');

    expect(host.showError).toHaveBeenCalledWith('Start a session before managing cron tasks.');
    expect(host.mountEditorReplacement).not.toHaveBeenCalled();
  });

  it('reports a failed initial load', async () => {
    const { host, session } = makeHost();
    session.getCronTasks.mockRejectedValueOnce(new Error('rpc down'));

    await handleCronCommand(host, '');

    expect(host.showError).toHaveBeenCalledWith('Failed to load cron tasks: rpc down');
    expect(host.mountEditorReplacement).not.toHaveBeenCalled();
  });

  it('reaches handleCronCommand through dispatch', async () => {
    const { host, session, getMountedPanel } = makeHost();

    dispatchInput(host, '/cron');

    await waitForAssertion(() => {
      expect(session.getCronTasks).toHaveBeenCalledTimes(1);
    });
    await waitForAssertion(() => {
      expect(getMountedPanel()).not.toBeNull();
    });
    expect(host.showError).not.toHaveBeenCalled();
  });
});
