import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { stripVTControlCharacters } from 'node:util';

import type { Component, Focusable } from '@moonshot-ai/pi-tui';

import { t } from '#/i18n';
import { setExperimentalFeatures } from '#/tui/commands/experimental-flags';
import {
  formatWorktreeExit,
  WorktreeExitController,
  type WorktreeExitHost,
  type WorktreeExitOutcome,
} from '#/tui/controllers/worktree-exit';
import { waitForAssertion } from '#test/helpers/waitFor';

let savedHome: string | undefined;
let savedProfile: string | undefined;

const WORKTREE = {
  root: '/home/me/.kimi-code/worktrees/wd_repo/fix-login',
  name: 'fix-login',
  repoRoot: '/repo',
};

function removalCheck(overrides: Record<string, unknown> = {}) {
  return {
    path: WORKTREE.root,
    missing: false,
    branch: 'feat/login',
    uncommittedFiles: 0,
    uniqueCommits: 0,
    openSessionIds: [] as readonly string[],
    closedSessionCount: 0,
    ...overrides,
  };
}

function makeHost(options: { readonly worktree?: typeof WORKTREE; readonly inspectRejects?: boolean } = {}) {
  let mounted: (Component & Focusable) | undefined;
  const host = {
    harness: {
      inspectWorktreeRemoval: mock(() => {
        if (options.inspectRejects === true) return Promise.reject(new Error('git unavailable'));
        return Promise.resolve(removalCheck());
      }),
      removeWorktree: mock(() => Promise.resolve()),
    },
    state: {
      appState: {
        worktree: options.worktree,
        streamingPhase: 'idle',
        isCompacting: false,
        sessionId: 'ses_1',
      },
    },
    backgroundTasks: new Map(),
    mountEditorReplacement: mock((panel: Component & Focusable) => {
      mounted = panel;
    }),
    restoreEditor: mock(() => {
      mounted = undefined;
    }),
    stop: mock(() => Promise.resolve()),
  };
  const controller = new WorktreeExitController(host as unknown as WorktreeExitHost);
  const prompt = async (): Promise<Component & Focusable> => {
    await waitForAssertion(() => {
      expect(mounted).toBeDefined();
    });
    return mounted!;
  };
  return { host, controller, prompt };
}

beforeEach(() => {
  savedHome = process.env['HOME'];
  savedProfile = process.env['USERPROFILE'];
  process.env['HOME'] = '/home/me';
  process.env['USERPROFILE'] = '/home/me';
});

afterEach(() => {
  if (savedHome === undefined) delete process.env['HOME'];
  else process.env['HOME'] = savedHome;
  if (savedProfile === undefined) delete process.env['USERPROFILE'];
  else process.env['USERPROFILE'] = savedProfile;
  setExperimentalFeatures([]);
});

describe('WorktreeExitController', () => {
  it('stops directly when the session is not in a worktree', async () => {
    setExperimentalFeatures([{ id: 'worktree', enabled: true }]);
    const { host, controller } = makeHost();

    await controller.exit();

    expect(host.stop).toHaveBeenCalledTimes(1);
    expect(host.harness.inspectWorktreeRemoval).not.toHaveBeenCalled();
    expect(host.mountEditorReplacement).not.toHaveBeenCalled();
  });

  it('stops directly when the worktree flag is off', async () => {
    const { host, controller } = makeHost({ worktree: WORKTREE });

    await controller.exit();

    expect(host.stop).toHaveBeenCalledTimes(1);
    expect(host.harness.inspectWorktreeRemoval).not.toHaveBeenCalled();
  });

  it('keeps the worktree when the user chooses to keep it', async () => {
    setExperimentalFeatures([{ id: 'worktree', enabled: true }]);
    const { host, controller, prompt } = makeHost({ worktree: WORKTREE });

    const exit = controller.exit();
    const leave = await prompt();
    leave.handleInput!('\r');
    await exit;

    expect(host.stop).toHaveBeenCalledTimes(1);
    expect(host.harness.removeWorktree).not.toHaveBeenCalled();
    expect(controller.outcome).toEqual({
      kind: 'kept',
      name: 'fix-login',
      path: WORKTREE.root,
      branch: 'feat/login',
      uniqueCommits: 0,
    });
  });

  it('stays when the user cancels the leave prompt', async () => {
    setExperimentalFeatures([{ id: 'worktree', enabled: true }]);
    const { host, controller, prompt } = makeHost({ worktree: WORKTREE });

    const exit = controller.exit();
    const leave = await prompt();
    leave.handleInput!('\u001B');
    await exit;

    expect(host.stop).not.toHaveBeenCalled();
    expect(controller.outcome).toBeUndefined();
  });

  it('deletes the worktree on shutdown when the user chooses delete', async () => {
    setExperimentalFeatures([{ id: 'worktree', enabled: true }]);
    const { host, controller, prompt } = makeHost({ worktree: WORKTREE });
    host.stop.mockImplementation(async () => {
      await controller.finishShutdown();
    });

    const exit = controller.exit();
    const leave = await prompt();
    leave.handleInput!('\u001B[B');
    leave.handleInput!('\r');
    await exit;

    expect(host.harness.removeWorktree).toHaveBeenCalledWith(
      expect.objectContaining({
        repoRoot: '/repo',
        path: WORKTREE.root,
        deleteBranch: false,
        excludeSessionId: 'ses_1',
      }),
    );
    expect(controller.outcome).toEqual({
      kind: 'deleted',
      name: 'fix-login',
      branch: undefined,
    });
  });

  it('keeps the worktree when another window holds it open', async () => {
    setExperimentalFeatures([{ id: 'worktree', enabled: true }]);
    const { host, controller } = makeHost({ worktree: WORKTREE });
    host.harness.inspectWorktreeRemoval.mockResolvedValueOnce(
      removalCheck({ openSessionIds: ['ses_2'] }),
    );

    await controller.exit();

    expect(controller.outcome).toEqual({ kind: 'in-use', name: 'fix-login' });
    expect(host.stop).toHaveBeenCalledTimes(1);
    expect(host.mountEditorReplacement).not.toHaveBeenCalled();
  });

  it('records an unchecked outcome when inspection fails', async () => {
    setExperimentalFeatures([{ id: 'worktree', enabled: true }]);
    const { host, controller } = makeHost({ worktree: WORKTREE, inspectRejects: true });

    await controller.exit();

    expect(controller.outcome).toEqual({
      kind: 'unchecked',
      name: 'fix-login',
      reason: 'git unavailable',
    });
    expect(host.stop).toHaveBeenCalledTimes(1);
  });

  it('warns about running work in the leave prompt', async () => {
    setExperimentalFeatures([{ id: 'worktree', enabled: true }]);
    const { host, controller, prompt } = makeHost({ worktree: WORKTREE });
    host.state.appState.streamingPhase = 'waiting';
    const exit = controller.exit();
    const leave = await prompt();

    const text = stripVTControlCharacters(leave.render(100).join('\n'));
    expect(text).toContain(t('tui.worktree.choices.foregroundRunning'));

    leave.handleInput!('\r');
    await exit;
  });
});

describe('formatWorktreeExit', () => {
  const outcomes: readonly [WorktreeExitOutcome, string][] = [
    [
      {
        kind: 'kept',
        name: 'fix-login',
        path: '/home/me/.kimi-code/worktrees/wd_repo/fix-login',
        branch: 'feat/login',
        uniqueCommits: 0,
      },
      t('tui.worktree.exit.kept', {
        name: 'fix-login',
        path: '~/.kimi-code/worktrees/wd_repo/fix-login',
        checkout: t('tui.worktree.exit.checkoutBranch', { branch: 'feat/login' }),
      }),
    ],
    [
      { kind: 'in-use', name: 'fix-login' },
      t('tui.worktree.exit.inUse', { name: 'fix-login' }),
    ],
    [
      { kind: 'deleted', name: 'fix-login', branch: 'feat/login' },
      t('tui.worktree.exit.deletedBranch', { name: 'fix-login', branch: 'feat/login' }),
    ],
  ];

  it('formats kept, in-use, and deleted outcomes', () => {
    for (const [outcome, expected] of outcomes) {
      expect(formatWorktreeExit(outcome)).toEqual([expected]);
    }
  });

  it('prints the branch command when detached commits would be lost', () => {
    const lines = formatWorktreeExit({
      kind: 'kept',
      name: 'fix-login',
      path: '/home/me/.kimi-code/worktrees/wd_repo/fix-login',
      branch: undefined,
      uniqueCommits: 2,
    });
    expect(lines[1]).toContain(
      t('tui.worktree.exit.uniqueCommit_other', { count: '2' }),
    );
    expect(lines[2]).toContain('git -C');
    expect(lines[2]).toContain('switch -c');
  });

  it('reports a failed delete with the reason', () => {
    const lines = formatWorktreeExit({
      kind: 'delete-failed',
      name: 'fix-login',
      path: '/home/me/.kimi-code/worktrees/wd_repo/fix-login',
      branch: undefined,
      reason: 'locked',
    });
    expect(lines[0]).toContain(
      t('tui.worktree.exit.deleteTargetWorktree', { name: 'fix-login' }),
    );
    expect(lines[0]).toContain('locked');
  });
});
