import { stripVTControlCharacters } from 'node:util';

import { ErrorCodes, KimiError, type WorktreeRemovalCheck } from '@moonshot-ai/kimi-code-sdk/lite';
import type { Component, Focusable } from '@moonshot-ai/pi-tui';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  formatWorktreeExit,
  WorktreeExitController,
  type WorktreeExitHost,
} from '#/tui/controllers/worktree-exit';
import { quoteShellArg } from '#/utils/shell-quote';

const ENTER = '\r';
const DOWN = '\u001B[B';
const ESC = '\u001B';
const CTRL_C = '\u0003';
const CTRL_D = '\u0004';

const WORKTREE = '/home/me/.kimi-code/worktrees/wd_repo/fix-login';

function check(overrides: Partial<WorktreeRemovalCheck> = {}): WorktreeRemovalCheck {
  return {
    path: WORKTREE,
    missing: false,
    branch: undefined,
    uncommittedFiles: 0,
    uniqueCommits: 0,
    openSessionIds: [],
    closedSessionCount: 0,
    ...overrides,
  };
}

function makeHost() {
  let mounted: (Component & Focusable) | undefined;
  let onDisplaced: (() => void) | undefined;
  const backgroundTasks = new Map<string, { readonly status: 'running' | 'completed' }>();
  const events: string[] = [];
  const host = {
    harness: {
      inspectWorktreeRemoval: vi.fn(async (_input: { deleteBranch: boolean }) => check()),
      removeWorktree: vi.fn(async (_input: unknown) => {
        events.push('removeWorktree');
      }),
    },
    state: {
      appState: {
        sessionId: 'ses-1',
        environment: undefined,
        streamingPhase: 'idle' as 'idle' | 'waiting' | 'thinking' | 'composing' | 'shell',
        isCompacting: false,
        worktree: { root: WORKTREE, name: 'fix-login', repoRoot: '/repo' } as
          | { root: string; name: string; repoRoot: string }
          | undefined,
      },
    },
    backgroundTasks,
    mountEditorReplacement: vi.fn((panel: Component & Focusable, displaced?: () => void) => {
      mounted = panel;
      onDisplaced = displaced;
    }),
    restoreEditor: vi.fn(() => {
      mounted = undefined;
    }),
    stop: vi.fn(async () => {
      events.push('closeSession');
      await controller.finishShutdown();
      events.push('harnessClose');
    }),
    track: vi.fn(),
  };
  const controller = new WorktreeExitController(host as unknown as WorktreeExitHost);
  const dialog = async (): Promise<{ text: string; press: (...keys: string[]) => void }> => {
    await vi.waitFor(() => {
      expect(mounted).toBeDefined();
    });
    const panel = mounted!;
    return {
      text: stripVTControlCharacters(panel.render(100).join('\n')),
      press: (...keys) => {
        for (const key of keys) panel.handleInput?.(key);
      },
    };
  };
  return { host, controller, dialog, events, displace: () => onDisplaced?.() };
}

describe('WorktreeExitController', () => {
  beforeEach(() => {
    vi.stubEnv('HOME', '/home/me');
    vi.stubEnv('USERPROFILE', '/home/me');
  });

  it('exits right away outside a Kimi worktree', async () => {
    const { host, controller } = makeHost();
    host.state.appState.worktree = undefined;

    await controller.exit();

    expect(host.stop).toHaveBeenCalledOnce();
    expect(host.harness.inspectWorktreeRemoval).not.toHaveBeenCalled();
    expect(controller.outcome).toBeUndefined();
  });

  it('keeps a worktree another window has open, without asking', async () => {
    const { host, controller } = makeHost();
    host.harness.inspectWorktreeRemoval.mockResolvedValue(
      check({ uncommittedFiles: 2, openSessionIds: ['ses-2'] }),
    );

    await controller.exit();

    expect(host.harness.inspectWorktreeRemoval).toHaveBeenCalledWith({
      repoRoot: '/repo',
      path: WORKTREE,
      deleteBranch: false,
      excludeSessionId: 'ses-1',
    });
    expect(host.mountEditorReplacement).not.toHaveBeenCalled();
    expect(host.harness.removeWorktree).not.toHaveBeenCalled();
    expect(host.stop).toHaveBeenCalledOnce();
    expect(formatWorktreeExit(controller.outcome!)).toEqual([
      'Kept worktree fix-login: it is open in another Kimi Code window.',
    ]);
    expect(host.track).toHaveBeenCalledWith('worktree_remove_finished', {
      trigger: 'cli_exit',
      outcome: 'kept_in_use',
      batch_count: 1,
      delete_branch: false,
      duration_ms: 0,
      worktree_origin: 'product',
      failure_reason: 'in_use',
    });
  });

  it('asks before leaving even when the worktree has no changes or conversation yet', async () => {
    const { host, controller, dialog, events } = makeHost();
    host.state.appState.sessionId = '';

    const exiting = controller.exit();
    const { text, press } = await dialog();
    expect(text).toContain('Leaving worktree fix-login');
    expect(text).toMatch(/❯ Keep it\n\s+Delete worktree/);
    expect(host.harness.removeWorktree).not.toHaveBeenCalled();
    expect(host.stop).not.toHaveBeenCalled();

    press(DOWN, ENTER);
    await exiting;

    expect(host.harness.removeWorktree).toHaveBeenCalledWith({
      repoRoot: '/repo',
      path: WORKTREE,
      excludeSessionId: undefined,
      deleteBranch: false,
      discard: { uncommittedFiles: 0, uniqueCommits: 0 },
    });
    expect(host.stop).toHaveBeenCalledOnce();
    expect(events).toEqual(['closeSession', 'removeWorktree', 'harnessClose']);
    expect(formatWorktreeExit(controller.outcome!)).toEqual(['Deleted worktree fix-login.']);
    expect(host.track).toHaveBeenCalledWith('worktree_remove_finished', {
      trigger: 'cli_exit',
      outcome: 'removed',
      batch_count: 1,
      delete_branch: false,
      duration_ms: expect.any(Number),
      worktree_origin: 'product',
      has_uncommitted: false,
      unpushed_commits_bucket: '0',
    });
  });

  it('keeps the worktree by default and says how to save its commits', async () => {
    const { host, controller, dialog } = makeHost();
    host.harness.inspectWorktreeRemoval.mockResolvedValue(
      check({ uncommittedFiles: 3, uniqueCommits: 2 }),
    );
    vi.useFakeTimers({ toFake: ['Date'], now: 0 });
    onTestFinished(() => {
      vi.useRealTimers();
    });

    const exiting = controller.exit();
    const { text, press } = await dialog();
    expect(text).toContain('↑↓ navigate · Enter select · Esc stay · Ctrl+C keep and exit');
    expect(text).toContain('3 uncommitted files will be lost.');
    expect(text).toContain('2 commits exist only in this worktree.');
    expect(text).toMatch(/❯ Keep it\n\s+Delete worktree\n\s+Discards 3 files and 2 commits/);
    expect(text).not.toContain('Delete worktree and branch');
    vi.setSystemTime(5_000);
    press(ENTER);
    await exiting;

    expect(host.harness.removeWorktree).not.toHaveBeenCalled();
    expect(host.stop).toHaveBeenCalledOnce();
    expect(formatWorktreeExit(controller.outcome!)).toEqual([
      'Kept worktree fix-login at ~/.kimi-code/worktrees/wd_repo/fix-login (detached HEAD).',
      '2 commits exist only in this worktree. To keep them on a branch:',
      `  git -C ${quoteShellArg(WORKTREE)} switch -c <branch-name>`,
    ]);
    expect(host.track).toHaveBeenCalledWith('worktree_remove_finished', {
      trigger: 'cli_exit',
      outcome: 'kept',
      batch_count: 1,
      delete_branch: false,
      duration_ms: 0,
      worktree_origin: 'product',
      has_uncommitted: true,
      unpushed_commits_bucket: '1-5',
    });
  });

  it('shell-quotes the full path in the retained-worktree git command when home has spaces or quotes', () => {
    vi.stubEnv('HOME', "/Users/Example User's");
    vi.stubEnv('USERPROFILE', "/Users/Example User's");
    const spacedPath = "/Users/Example User's/.kimi-code/worktrees/wd_repo/fix-login";
    expect(
      formatWorktreeExit({
        kind: 'kept',
        name: 'fix-login',
        path: spacedPath,
        branch: undefined,
        uniqueCommits: 1,
        uncommittedFiles: 0,
      }),
    ).toEqual([
      'Kept worktree fix-login at ~/.kimi-code/worktrees/wd_repo/fix-login (detached HEAD).',
      '1 commit exists only in this worktree. To keep it on a branch:',
      `  git -C ${quoteShellArg(spacedPath)} switch -c <branch-name>`,
    ]);
  });

  it.each([
    ['Ctrl+C', CTRL_C],
    ['Ctrl+D', CTRL_D],
  ])('keeps the worktree and exits on %s in the dialog', async (_key, key) => {
    const { host, controller, dialog } = makeHost();
    host.harness.inspectWorktreeRemoval.mockResolvedValue(check({ uncommittedFiles: 1 }));

    const exiting = controller.exit();
    (await dialog()).press(DOWN, key);
    await exiting;

    expect(host.harness.removeWorktree).not.toHaveBeenCalled();
    expect(host.stop).toHaveBeenCalledOnce();
    expect(controller.outcome?.kind).toBe('kept');
  });

  it('cancels the exit on Esc and asks again on the next exit', async () => {
    const { host, controller, dialog } = makeHost();
    vi.useFakeTimers({ toFake: ['Date'], now: 0 });
    onTestFinished(() => {
      vi.useRealTimers();
    });

    const first = controller.exit();
    const prompt = await dialog();
    vi.setSystemTime(5_000);
    prompt.press('x', ESC);
    await first;

    expect(host.restoreEditor).toHaveBeenCalledOnce();
    expect(host.stop).not.toHaveBeenCalled();
    expect(controller.outcome).toBeUndefined();
    expect(host.track).toHaveBeenCalledWith('worktree_remove_finished', {
      trigger: 'cli_exit',
      outcome: 'cancelled',
      batch_count: 1,
      delete_branch: false,
      duration_ms: 0,
      worktree_origin: 'product',
    });

    const second = controller.exit();
    (await dialog()).press(ENTER);
    await second;
    expect(host.stop).toHaveBeenCalledOnce();
  });

  it('stays when the exit dialog is displaced', async () => {
    const { host, controller, dialog, displace } = makeHost();

    const exiting = controller.exit();
    await dialog();
    displace();
    await exiting;

    expect(host.harness.removeWorktree).not.toHaveBeenCalled();
    expect(host.stop).not.toHaveBeenCalled();
    expect(controller.outcome).toBeUndefined();
  });

  it('deletes the worktree and its branch with the discards the dialog showed', async () => {
    const { host, controller, dialog, events } = makeHost();
    host.harness.inspectWorktreeRemoval.mockImplementation(async ({ deleteBranch }) =>
      check({ branch: 'feat', uncommittedFiles: 1, uniqueCommits: deleteBranch ? 2 : 0 }),
    );

    const exiting = controller.exit();
    const { text, press } = await dialog();
    expect(text).toContain('2 commits exist only on branch feat.');
    expect(text).toMatch(/Delete worktree\n\s+Discards 1 file\n/);
    expect(text).toMatch(/Delete worktree and branch feat\n\s+Discards 1 file and 2 commits/);
    press(DOWN, DOWN, ENTER);
    await exiting;

    expect(host.harness.removeWorktree).toHaveBeenCalledWith({
      repoRoot: '/repo',
      path: WORKTREE,
      excludeSessionId: 'ses-1',
      deleteBranch: true,
      discard: { uncommittedFiles: 1, uniqueCommits: 2 },
    });
    expect(events).toEqual(['closeSession', 'removeWorktree', 'harnessClose']);
    expect(formatWorktreeExit(controller.outcome!)).toEqual([
      'Deleted worktree fix-login and branch feat.',
    ]);
  });

  it('warns about running session work in the dialog and closes the session before deleting', async () => {
    const { host, controller, dialog, events } = makeHost();
    host.state.appState.streamingPhase = 'thinking';
    host.backgroundTasks.set('task-1', { status: 'running' });
    host.backgroundTasks.set('task-2', { status: 'completed' });

    const exiting = controller.exit();
    const { text, press } = await dialog();
    expect(text).toContain('Work is still running in this session and will be stopped.');
    expect(text).toContain('1 background task is still running and will be stopped.');
    press(DOWN, ENTER);
    await exiting;

    expect(events).toEqual(['closeSession', 'removeWorktree', 'harnessClose']);
    expect(controller.outcome).toEqual({ kind: 'deleted', name: 'fix-login', branch: undefined });
  });

  it('reports the error and exits when deleting after shutdown fails', async () => {
    const { host, controller, dialog, events } = makeHost();
    host.harness.inspectWorktreeRemoval.mockResolvedValue(check({ branch: 'feat' }));
    host.harness.removeWorktree.mockRejectedValueOnce(
      new KimiError(ErrorCodes.WORKTREE_GIT_FAILED, 'Could not delete branch feat.'),
    );

    const exiting = controller.exit();
    (await dialog()).press(DOWN, DOWN, ENTER);
    await exiting;

    expect(host.stop).toHaveBeenCalledOnce();
    expect(events).toEqual(['closeSession', 'harnessClose']);
    expect(controller.outcome?.kind).toBe('delete-failed');
    expect(formatWorktreeExit(controller.outcome!)).toEqual([
      "Couldn't delete worktree fix-login and branch feat (~/.kimi-code/worktrees/wd_repo/fix-login): Could not delete branch feat.",
    ]);
    expect(host.track).toHaveBeenCalledWith('worktree_remove_finished', {
      trigger: 'cli_exit',
      outcome: 'failed',
      batch_count: 1,
      delete_branch: true,
      duration_ms: expect.any(Number),
      worktree_origin: 'product',
      has_uncommitted: false,
      unpushed_commits_bucket: '0',
      failure_reason: 'unknown',
    });
    expect(JSON.stringify(host.track.mock.calls)).not.toContain(WORKTREE);
    expect(JSON.stringify(host.track.mock.calls)).not.toContain('feat');
  });

  it('only executes a pending shutdown delete once', async () => {
    const { host, controller, dialog } = makeHost();

    const exiting = controller.exit();
    (await dialog()).press(DOWN, ENTER);
    await exiting;
    await controller.finishShutdown();

    expect(host.harness.removeWorktree).toHaveBeenCalledOnce();
  });

  it('exits and leaves the worktree alone when it cannot be checked', async () => {
    const { host, controller } = makeHost();
    host.harness.inspectWorktreeRemoval.mockRejectedValue(
      new KimiError(ErrorCodes.WORKTREE_NOT_FOUND, `No Kimi worktree at ${WORKTREE}.`),
    );

    await controller.exit();

    expect(host.mountEditorReplacement).not.toHaveBeenCalled();
    expect(host.harness.removeWorktree).not.toHaveBeenCalled();
    expect(host.stop).toHaveBeenCalledOnce();
    expect(formatWorktreeExit(controller.outcome!)).toEqual([
      `Couldn't check worktree fix-login, so it was left as it is: No Kimi worktree at ${WORKTREE}.`,
    ]);
  });
});
