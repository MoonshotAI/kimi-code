import { basename } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import type { KimiWorktree, WorktreeListing, WorktreeRemovalCheck } from '@moonshot-ai/kimi-code-sdk';
import { ErrorCodes, KimiError } from '@moonshot-ai/kimi-code-sdk/lite';
import type { Component, Focusable } from '@moonshot-ai/pi-tui';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { WorktreePanelController, type WorktreePanelHost } from '#/tui/controllers/worktree-panel';

const ENTER = '\r';
const ESC = '\u001B';
const ARROW_DOWN = '[B';
const CTRL_X = '';

function worktree(overrides: Partial<KimiWorktree> = {}): KimiWorktree {
  return {
    path: '/home/me/.kimi-code/worktrees/wd_repo/feat-secret',
    name: 'feat-secret',
    head: 'abcdef1234567890',
    branch: 'kimi/feat-secret',
    missing: false,
    managed: true,
    ...overrides,
  };
}

function listing(wt: KimiWorktree): WorktreeListing {
  return {
    repoRoot: '/repo',
    currentCheckoutRoot: '/repo',
    bare: false,
    repoBranch: 'main',
    worktrees: [wt],
  };
}

function check(overrides: Partial<WorktreeRemovalCheck> = {}): WorktreeRemovalCheck {
  return {
    path: '/home/me/.kimi-code/worktrees/wd_repo/feat-secret',
    missing: false,
    branch: 'kimi/feat-secret',
    uncommittedFiles: 2,
    uniqueCommits: 7,
    openSessionIds: [],
    closedSessionCount: 0,
    ...overrides,
  };
}

function makeHost(wt = worktree()) {
  let mounted: (Component & Focusable) | undefined;
  let onDisplaced: (() => void) | undefined;
  const host = {
    harness: {
      listWorktrees: vi.fn(async () => listing(wt)),
      inspectWorktreeRemoval: vi.fn(async () => check()),
      removeWorktree: vi.fn(async () => {}),
    },
    state: {
      appState: { workDir: '/repo', projectRoot: '/repo', isGitRepo: true },
      dockContainer: undefined,
      ui: { requestRender: vi.fn() },
    },
    worktreeCreation: { run: vi.fn(), cancel: vi.fn() },
    session: { id: 'ses-1' },
    mountEditorReplacement: vi.fn((panel: Component & Focusable, displaced?: () => void) => {
      mounted = panel;
      onDisplaced = displaced;
    }),
    restoreEditor: vi.fn(() => {
      mounted = undefined;
    }),
    showStatus: vi.fn(),
    showError: vi.fn(),
    startSessionAt: vi.fn(async () => true),
    track: vi.fn(),
  };
  const controller = new WorktreePanelController(host as unknown as WorktreePanelHost);
  const panel = async (): Promise<Component & Focusable> => {
    await vi.waitFor(() => {
      expect(mounted).toBeDefined();
    });
    return mounted!;
  };
  return {
    host,
    controller,
    panel,
    displace: () => onDisplaced?.(),
  };
}

function removalCalls(host: ReturnType<typeof makeHost>['host']): Record<string, unknown>[] {
  return host.track.mock.calls
    .filter(([event]) => event === 'worktree_remove_finished')
    .map(([, props]) => props as Record<string, unknown>);
}

describe('WorktreePanelController telemetry', () => {
  it('reports kept_in_use when another session has the worktree open', async () => {
    const { host, controller, panel } = makeHost();
    host.harness.inspectWorktreeRemoval.mockResolvedValue(check({ openSessionIds: ['ses-2'] }));
    await controller.open();

    const firstRow = await panel();
    firstRow.handleInput?.(ARROW_DOWN);
    firstRow.handleInput?.(CTRL_X);
    await vi.waitFor(() => expect(removalCalls(host)).toHaveLength(1));

    expect(removalCalls(host)[0]).toMatchObject({
      trigger: 'cli_panel',
      outcome: 'kept_in_use',
      batch_count: 1,
      delete_branch: false,
      duration_ms: 0,
      worktree_origin: 'product',
      failure_reason: 'in_use',
    });
  });

  it('reports cancelled when the delete confirmation is displaced', async () => {
    const { host, controller, panel, displace } = makeHost();
    vi.useFakeTimers({ toFake: ['Date'], now: 0 });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    await controller.open();

    const list = await panel();
    list.handleInput?.(ARROW_DOWN);
    list.handleInput?.(CTRL_X);
    await vi.waitFor(async () => {
      expect(await panel()).not.toBe(list);
    });
    vi.setSystemTime(5_000);
    displace();
    await vi.waitFor(() => expect(removalCalls(host)).toHaveLength(1));

    expect(removalCalls(host)[0]).toMatchObject({
      trigger: 'cli_panel',
      outcome: 'cancelled',
      batch_count: 1,
      delete_branch: false,
      duration_ms: 0,
      worktree_origin: 'product',
    });
  });

  it('reports kept with bucketed unpushed commits and no branch or path names', async () => {
    const { host, controller, panel } = makeHost();
    vi.useFakeTimers({ toFake: ['Date'], now: 0 });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    await controller.open();

    const list = await panel();
    list.handleInput?.(ARROW_DOWN);
    list.handleInput?.(CTRL_X);
    const confirm = await vi.waitFor(async () => {
      const current = await panel();
      expect(current).not.toBe(list);
      return current;
    });
    vi.setSystemTime(5_000);
    confirm.handleInput?.(ENTER);
    await vi.waitFor(() => expect(removalCalls(host)).toHaveLength(1));

    expect(removalCalls(host)[0]).toMatchObject({
      trigger: 'cli_panel',
      outcome: 'kept',
      batch_count: 1,
      delete_branch: false,
      duration_ms: 0,
      worktree_origin: 'product',
      has_uncommitted: true,
      unpushed_commits_bucket: '6-20',
    });
    const serialized = JSON.stringify(removalCalls(host));
    expect(serialized).not.toContain('feat-secret');
    expect(serialized).not.toContain('/home/me');
  });

  it('reports removed and failed background deletes for external worktrees', async () => {
    const external = worktree({ managed: false, path: '/tmp/manual-wt', branch: 'manual-secret' });
    const removedRun = makeHost(external);
    await removedRun.controller.open();
    const list = await removedRun.panel();
    list.handleInput?.(ARROW_DOWN);
    list.handleInput?.(CTRL_X);
    const confirm = await vi.waitFor(async () => {
      const current = await removedRun.panel();
      expect(current).not.toBe(list);
      return current;
    });
    for (const key of [ARROW_DOWN, ENTER]) confirm.handleInput?.(key);
    await vi.waitFor(() => expect(removalCalls(removedRun.host)).toHaveLength(1));
    await removedRun.controller.waitForPendingDeletes();

    expect(removalCalls(removedRun.host)[0]).toMatchObject({
      trigger: 'cli_panel',
      outcome: 'removed',
      batch_count: 1,
      worktree_origin: 'external',
      has_uncommitted: true,
      unpushed_commits_bucket: '6-20',
    });

    const failedRun = makeHost(external);
    failedRun.host.harness.removeWorktree.mockRejectedValueOnce(
      new KimiError(ErrorCodes.WORKTREE_IN_USE, 'worktree is busy at /tmp/manual-wt'),
    );
    await failedRun.controller.open();
    const failedList = await failedRun.panel();
    failedList.handleInput?.(ARROW_DOWN);
    failedList.handleInput?.(CTRL_X);
    const failedConfirm = await vi.waitFor(async () => {
      const current = await failedRun.panel();
      expect(current).not.toBe(failedList);
      return current;
    });
    for (const key of [ARROW_DOWN, ENTER]) failedConfirm.handleInput?.(key);
    await vi.waitFor(() => expect(removalCalls(failedRun.host)).toHaveLength(1));
    await failedRun.controller.waitForPendingDeletes();

    expect(removalCalls(failedRun.host)[0]).toMatchObject({
      trigger: 'cli_panel',
      outcome: 'failed',
      batch_count: 1,
      worktree_origin: 'external',
      failure_reason: 'in_use',
    });
    expect(JSON.stringify(removalCalls(failedRun.host))).not.toContain('manual-secret');
    expect(JSON.stringify(removalCalls(failedRun.host))).not.toContain('/tmp/manual-wt');
  });
});

describe('WorktreePanelController deletes', () => {
  const text = (panel: Component): string => stripVTControlCharacters(panel.render(160).join('\n'));
  const paths = ['first', 'second'].map((name) => `/home/me/.kimi-code/worktrees/wd_repo/${name}`);

  it('says why a worktree could not be checked and asks nothing', async () => {
    const { host, controller, panel } = makeHost();
    host.harness.inspectWorktreeRemoval.mockRejectedValue(
      new KimiError(ErrorCodes.WORKTREE_IN_USE, 'git status failed', { details: { stderr: 'index.lock exists\n' } }),
    );
    await controller.open();
    const list = await panel();

    list.handleInput?.(ARROW_DOWN);
    list.handleInput?.(CTRL_X);

    await vi.waitFor(() => {
      expect(text(list)).toMatch(/git status failed\s+index\.lock exists/);
    });
    expect(await panel()).toBe(list);
    expect(host.harness.removeWorktree).not.toHaveBeenCalled();
  });

  it('counts the ones under way and reports each result after the panel is closed', async () => {
    const { host, controller, panel, displace } = makeHost();
    const worktrees = paths.map((path) => worktree({ path, name: basename(path), branch: undefined }));
    host.harness.listWorktrees.mockResolvedValue({ ...listing(worktree()), worktrees });
    host.harness.inspectWorktreeRemoval.mockImplementation((async (input: { path: string }) =>
      check({ path: input.path, branch: undefined, uncommittedFiles: 0, uniqueCommits: 0 })) as never);
    const settle: Array<{ done: () => void; fail: (error: Error) => void }> = [];
    host.harness.removeWorktree.mockImplementation(
      () =>
        new Promise<void>((done, fail) => {
          settle.push({ done, fail });
        }),
    );
    await controller.open();
    const list = await panel();
    for (const [index] of paths.entries()) {
      list.handleInput?.(ARROW_DOWN);
      list.handleInput?.(CTRL_X);
      const confirm = await vi.waitFor(async () => {
        const current = await panel();
        expect(current).not.toBe(list);
        return current;
      });
      confirm.handleInput?.(ARROW_DOWN);
      confirm.handleInput?.(ENTER);
      await vi.waitFor(() => {
        expect(settle).toHaveLength(index + 1);
      });
    }

    expect(controller.pendingDeleteLabel).toBe('Deleting 2 worktrees…');
    expect(text(list)).toContain('Deleting 2 worktrees…');

    list.handleInput?.(ESC);
    expect(host.restoreEditor).toHaveBeenCalledOnce();
    displace();
    settle[0]?.done();
    await vi.waitFor(() => {
      expect(host.showStatus.mock.calls.map(([message]) => message)).toEqual([
        expect.stringMatching(/first.*Deleting second…/),
      ]);
    });
    settle[1]?.fail(new Error('permission denied'));
    await controller.waitForPendingDeletes();
    expect(host.showError.mock.calls).toEqual([['permission denied']]);
    expect(controller.pendingDeleteLabel).toBeUndefined();
  });
});
