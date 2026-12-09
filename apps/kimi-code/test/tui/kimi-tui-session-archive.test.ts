import { describe, expect, it, mock, spyOn } from 'bun:test';

import { KimiTUI, type KimiTUIStartupInput, type TUIState } from '#/tui/kimi-tui';
import type { SessionRow } from '#/tui/components/dialogs/session-picker';

interface ArchiveDriver {
  state: TUIState;
  archiveSessionFromPicker(session: SessionRow, archived: boolean): Promise<void>;
  showError(message: string): void;
  showStatus(message: string): void;
  dialogController: {
    remountSessionPicker: (initialSelectedSessionId?: string) => void;
  };
}

function makeStartupInput(): KimiTUIStartupInput {
  return {
    cliOptions: {
      session: undefined,
      continue: false,
      yolo: false,
      auto: false,
      plan: false,
      model: undefined,
      outputFormat: undefined,
      prompt: undefined,
      skillsDirs: [],
      agent: undefined,
      agentFiles: [],
      environment: undefined,
    },
    tuiConfig: {
      theme: 'dark',
      disablePasteBurst: false,
      locale: 'en',
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
      upgrade: { autoInstall: true },
      transcript: { toolCallDensity: 'compact', thinking: 'grouped' },
    },
    version: '0.0.0-test',
    workDir: '/tmp/proj-a',
  };
}

function summary(id: string, archived = false) {
  return {
    id,
    workDir: '/tmp/proj-a',
    sessionDir: `/tmp/proj-a/.kimi/sessions/${id}`,
    createdAt: 1,
    updatedAt: 1,
    archived,
  };
}

function row(id: string, archived = false): SessionRow {
  return {
    id,
    title: id,
    work_dir: '/tmp/proj-a',
    updated_at: 1,
    archived,
  };
}

function makeDriver(options: {
  sessions?: SessionRow[];
  scope?: 'cwd' | 'archived';
  currentSessionId?: string;
  archivedError?: unknown;
  pageItems?: ReturnType<typeof summary>[];
} = {}) {
  const sessions = options.sessions ?? [row('ses_a')];
  const pageItems = options.pageItems ?? [];
  const harness = {
    onConfigSectionChanged: () => () => {},
    onConfigDiagnosticsChanged: () => () => {},
    setSessionArchived: mock(() => {
      if (options.archivedError === undefined) return Promise.resolve();
      const error =
        options.archivedError instanceof Error
          ? options.archivedError
          : new Error(JSON.stringify(options.archivedError) ?? 'unknown error');
      return Promise.reject(error);
    }),
    listSessionsPage: mock(() => Promise.resolve({ items: pageItems, nextCursor: undefined })),
    resolveWorkLocation: mock(() => Promise.resolve({})),
  };
  const driver = new KimiTUI(harness as never, makeStartupInput()) as unknown as ArchiveDriver;
  driver.state.sessions = sessions;
  driver.state.sessionsScope = options.scope ?? 'cwd';
  driver.state.activeDialog = 'session-picker';
  driver.state.appState = {
    ...driver.state.appState,
    sessionId: options.currentSessionId ?? 'ses_current',
  };
  spyOn(driver, 'showError').mockImplementation(() => {});
  spyOn(driver, 'showStatus').mockImplementation(() => {});
  const remount = spyOn(driver.dialogController, 'remountSessionPicker').mockImplementation(() => {});
  return { driver, harness, remount };
}

describe('KimiTUI.archiveSessionFromPicker', () => {
  it('archives through the harness, drops the row and remounts the picker', async () => {
    const { driver, harness, remount } = makeDriver({
      sessions: [row('ses_a'), row('ses_b')],
      pageItems: [summary('ses_b')],
    });

    await driver.archiveSessionFromPicker(row('ses_a'), true);

    expect(harness.setSessionArchived).toHaveBeenCalledWith('ses_a', true);
    expect(driver.state.sessions.map((session) => session.id)).toEqual(['ses_b']);
    expect(remount).toHaveBeenCalledTimes(1);
    expect(driver.showStatus).toHaveBeenCalled();
  });

  it('restores in the archived scope and drops the row from the archived list', async () => {
    const { driver, harness, remount } = makeDriver({
      sessions: [row('ses_a', true)],
      scope: 'archived',
      pageItems: [],
    });

    await driver.archiveSessionFromPicker(row('ses_a', true), false);

    expect(harness.setSessionArchived).toHaveBeenCalledWith('ses_a', false);
    expect(driver.state.sessions).toEqual([]);
    expect(remount).toHaveBeenCalledTimes(1);
  });

  it('refuses to archive the current session without calling the harness', async () => {
    const { driver, harness } = makeDriver({
      sessions: [row('ses_current')],
      currentSessionId: 'ses_current',
    });

    await driver.archiveSessionFromPicker(row('ses_current'), true);

    expect(harness.setSessionArchived).not.toHaveBeenCalled();
    expect(driver.showError).toHaveBeenCalledWith(
      'The current session cannot be archived. Switch to another session first.',
    );
  });

  it('allows restoring the current session', async () => {
    const { driver, harness } = makeDriver({
      sessions: [row('ses_current', true)],
      scope: 'archived',
      currentSessionId: 'ses_current',
      pageItems: [],
    });

    await driver.archiveSessionFromPicker(row('ses_current', true), false);

    expect(harness.setSessionArchived).toHaveBeenCalledWith('ses_current', false);
  });

  it('shows the error and keeps the row when the harness reports not_found', async () => {
    const { driver, harness, remount } = makeDriver({
      sessions: [row('ses_a'), row('ses_b')],
      archivedError: Object.assign(new Error('missing'), { code: 'session.not_found' }),
    });

    await driver.archiveSessionFromPicker(row('ses_a'), true);

    expect(driver.showError).toHaveBeenCalledWith('missing');
    expect(driver.state.sessions.map((session) => session.id)).toEqual(['ses_a', 'ses_b']);
    expect(remount).not.toHaveBeenCalled();
    expect(harness.listSessionsPage).not.toHaveBeenCalled();
  });

  it('shows the error and keeps the row when the session is busy', async () => {
    const { driver, remount } = makeDriver({
      sessions: [row('ses_a')],
      archivedError: Object.assign(new Error('busy'), { code: 'session.busy' }),
    });

    await driver.archiveSessionFromPicker(row('ses_a'), true);

    expect(driver.showError).toHaveBeenCalledWith('busy');
    expect(driver.state.sessions.map((session) => session.id)).toEqual(['ses_a']);
    expect(remount).not.toHaveBeenCalled();
  });
});
