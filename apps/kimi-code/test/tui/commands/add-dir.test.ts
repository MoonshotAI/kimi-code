import { describe, expect, it, mock, type Mock } from 'bun:test';

import { handleAddDirCommand } from '#/tui/commands/add-dir';
import { dispatchInput, type SlashCommandHost } from '#/tui/commands/dispatch';
import { waitForAssertion } from '#test/helpers/waitFor';

type MountedPanel = {
  handleInput: (data: string) => void;
  render: (width: number) => string[];
};

const ANSI_SGR = /\u001B\[[0-9;]*m/g;

function strip(text: string): string {
  return text.replaceAll(ANSI_SGR, '');
}

function makeHost(additionalDirs: readonly string[] = []) {
  const state = {
    appState: {
      additionalDirs,
      streamingPhase: 'idle',
      isCompacting: false,
    },
    ui: { mode: 'regular' as const },
  };
  let mountedPanel: MountedPanel | null = null;
  const session = {
    id: 'session-1',
    summary: {
      additionalDirs,
    },
    addAdditionalDir: mock(async (path: string, options: { persist: boolean }) => ({
      additionalDirs: [...additionalDirs, path],
      projectRoot: '/repo',
      configPath: '/repo/.kimi-code/local.toml',
      persisted: options.persist,
    })),
  };
  const host = {
    state,
    session,
    skillCommandMap: new Map<string, string>(),
    setAppState: mock((patch: Record<string, unknown>) => Object.assign(state.appState, patch)),
    refreshSlashCommandAutocomplete: mock(),
    appendTranscriptEntry: mock(),
    showError: mock(),
    showStatus: mock(),
    sendNormalUserInput: mock(),
    track: mock(),
    mountEditorReplacement: mock((panel: MountedPanel) => {
      mountedPanel = panel;
    }),
    restoreEditor: mock(() => {
      mountedPanel = null;
    }),
  } as unknown as SlashCommandHost & {
    session: typeof session;
    state: typeof state;
    setAppState: Mock<(...args: any[]) => any>;
    refreshSlashCommandAutocomplete: Mock<(...args: any[]) => any>;
    appendTranscriptEntry: Mock<(...args: any[]) => any>;
    showError: Mock<(...args: any[]) => any>;
    showStatus: Mock<(...args: any[]) => any>;
    sendNormalUserInput: Mock<(...args: any[]) => any>;
    mountEditorReplacement: Mock<(...args: any[]) => any>;
    restoreEditor: Mock<(...args: any[]) => any>;
  };
  return {
    host,
    session,
    getMountedPanel: () => mountedPanel,
  };
}

describe('handleAddDirCommand', () => {
  it('shows the empty message when no additional dirs are configured', async () => {
    const { host } = makeHost();

    await handleAddDirCommand(host, '');

    expect(host.showStatus).toHaveBeenCalledWith('No additional directories configured.');
  });

  it('lists current additional dirs for no args', async () => {
    const { host } = makeHost(['/repo/shared', '/repo/docs']);

    await handleAddDirCommand(host, '');

    expect(host.showStatus).toHaveBeenCalledWith(
      'Additional directories:\n  /repo/shared\n  /repo/docs',
    );
  });

  it('lists current additional dirs for the list subcommand', async () => {
    const { host } = makeHost(['/repo/shared']);

    await handleAddDirCommand(host, 'list');

    expect(host.showStatus).toHaveBeenCalledWith('Additional directories:\n  /repo/shared');
  });

  it('renders the add-dir confirmation without option descriptions', async () => {
    const { host, getMountedPanel } = makeHost();

    await handleAddDirCommand(host, '../shared');

    const rendered = getMountedPanel()?.render(120).map(strip).join('\n') ?? '';
    expect(rendered).toContain('Add directory to workspace: ../shared');
    expect(rendered).toContain('Yes, for this session');
    expect(rendered).toContain('Yes, and remember this directory');
    expect(rendered).toContain('No');
    expect(rendered).not.toContain('Use this directory in the current session only');
    expect(rendered).not.toContain('Save this directory to the project workspace config');
    expect(rendered).not.toContain('Do not add this directory.');
  });

  it('adds a workspace dir for this session only after confirmation', async () => {
    const { host, session, getMountedPanel } = makeHost();

    await handleAddDirCommand(host, '../shared');
    getMountedPanel()?.handleInput(' ');

    await waitForAssertion(() => {
      expect(session.addAdditionalDir).toHaveBeenCalledWith('../shared', { persist: false });
    });
    expect(host.restoreEditor).toHaveBeenCalledTimes(1);
    expect(host.setAppState).toHaveBeenCalledWith({
      additionalDirs: ['../shared'],
    });
    expect(host.refreshSlashCommandAutocomplete).toHaveBeenCalledTimes(1);
    await waitForAssertion(() => {
      expect(host.showStatus).toHaveBeenCalledWith(
        'Added workspace directory:\n  ../shared\n  For this session only',
        'success',
      );
    });
    expect(host.appendTranscriptEntry).not.toHaveBeenCalled();
  });

  it('adds a remembered workspace dir after confirmation', async () => {
    const { host, session, getMountedPanel } = makeHost();

    await handleAddDirCommand(host, '../shared');
    getMountedPanel()?.handleInput('\u001B[B');
    getMountedPanel()?.handleInput(' ');

    await waitForAssertion(() => {
      expect(session.addAdditionalDir).toHaveBeenCalledWith('../shared', { persist: true });
    });
    await waitForAssertion(() => {
      expect(host.showStatus).toHaveBeenCalledWith(
        'Added workspace directory:\n  ../shared\n  Saved to:\n  /repo/.kimi-code/local.toml',
        'success',
      );
    });
    expect(host.appendTranscriptEntry).not.toHaveBeenCalled();
  });

  it('does not add a workspace dir when the confirmation is cancelled', async () => {
    const { host, session, getMountedPanel } = makeHost();

    await handleAddDirCommand(host, '../shared');
    getMountedPanel()?.handleInput('\u001B[B');
    getMountedPanel()?.handleInput('\u001B[B');
    getMountedPanel()?.handleInput(' ');

    expect(session.addAdditionalDir).not.toHaveBeenCalled();
    expect(host.showStatus).toHaveBeenCalledWith('Did not add ../shared as a working directory.');
  });

  it('routes /add-dir errors through the slash-command dispatcher error handler', async () => {
    const { host, session, getMountedPanel } = makeHost();
    session.addAdditionalDir.mockRejectedValueOnce(
      new Error('workspace.additional_dir must exist and be a directory'),
    );

    dispatchInput(host, '/add-dir ../other');
    await waitForAssertion(() => {
      expect(getMountedPanel()).not.toBeNull();
    });
    getMountedPanel()?.handleInput(' ');

    await waitForAssertion(() => {
      expect(host.showError).toHaveBeenCalledWith(
        'workspace.additional_dir must exist and be a directory',
      );
    });

    expect(host.setAppState).not.toHaveBeenCalled();
    expect(host.refreshSlashCommandAutocomplete).not.toHaveBeenCalled();
    expect(host.sendNormalUserInput).not.toHaveBeenCalled();
  });

  it('re-checks the busy gate after lazy session creation (v2)', async () => {
    const { host, session, getMountedPanel } = makeHost();
    // Session-less v2: the path-adding form lazy-creates via ensureSession.
    Object.assign(host, {
      session: undefined,
      ensureSession: mock(async () => {
        // A first prompt starts a turn while the session is being created.
        host.state.appState.streamingPhase = 'waiting';
        return session;
      }),
    });

    await handleAddDirCommand(host, '../shared');

    expect(host.showError).toHaveBeenCalledWith(
      'Cannot /add-dir while streaming — press Esc or Ctrl-C first.',
    );
    expect(getMountedPanel()).toBeNull();
    expect(session.addAdditionalDir).not.toHaveBeenCalled();
  });
});
