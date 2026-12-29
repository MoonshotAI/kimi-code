// @vitest-environment jsdom
import { nextTick, type Component } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToastOptions } from '../../../src/renderer/ui';
import type { AppWorkspace, WorkspaceGitBranches, WorktreeList } from '../../../src/renderer/core/api';
import { initClientApi, onToast, resetClientApi, resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client';
import { registerWorktreeSettingsOpener, resetWorktreeManageDialogs, useNewSessionEnvironment } from '../../../src/renderer/client/composables';
import { noopProductTracker, setProductTracker } from '../../../src/renderer/client/contracts';
import { workspacesStore, worktreesStore } from '../../../src/renderer/client/stores';
import { appWorktree, createFakeKimiWebApi, memoryStorage } from '../../../src/renderer/client/testing';
import WorktreesPanel from '../../../src/renderer/features/settings/WorktreesPanel.vue';
import CreateEnvironmentPicker from '../../../src/renderer/features/worktree/CreateEnvironmentPicker.vue';
import CreateSourceBranchPicker from '../../../src/renderer/features/worktree/CreateSourceBranchPicker.vue';
import { accessibleName, cleanup, containing, msg, pointerDown, press, render, screen, settle, textOf, typeInto, within, type Rendered } from './helpers/dom';

const GB = 1024 * 1024 * 1024;

const api = {
  getWorkspaceGitBranches: vi.fn<(workspaceId: string) => Promise<WorkspaceGitBranches>>(),
  listWorktrees: vi.fn(),
  inspectWorktrees: vi.fn(async () => ({ items: [], errors: {} })),
  removeWorktree: vi.fn(),
  getWorkspaceTrust: vi.fn(async () => ({ trusted: true })),
};

const repo: WorkspaceGitBranches = {
  isRepo: true,
  headBranch: 'main',
  dirty: true,
  remotes: ['origin'],
  branches: [
    {
      name: 'feature/login',
      committedAt: '2026-11-18T00:00:00.000Z',
      remoteRef: 'origin/feature/login',
      remote: 'origin',
      remoteSource: 'upstream',
    },
    { name: 'local-only', committedAt: '2026-11-17T00:00:00.000Z' },
    {
      name: 'main',
      committedAt: '2026-11-16T00:00:00.000Z',
      remoteRef: 'origin/main',
      remote: 'origin',
      remoteSource: 'upstream',
    },
  ],
};

const notRepo: WorkspaceGitBranches = { isRepo: false, dirty: false, remotes: [], branches: [] };

function workspace(id: string, extra: Partial<AppWorkspace> = {}): AppWorkspace {
  return { id, root: `/repo/${id}`, name: id, kind: 'managed', additionalDirs: [], sessionCount: 0, ...extra };
}

let rendered: Rendered | null = null;
let toasts: ToastOptions[] = [];
let stopToasts: (() => void) | undefined;
const trackMock = vi.fn();

const environment = () => useNewSessionEnvironment();
const view = () => within(rendered!.host);

function mount(component: Component, props: Record<string, unknown>): void {
  rendered = render(component, props);
}

async function loadBranches(info: WorkspaceGitBranches): Promise<void> {
  api.getWorkspaceGitBranches.mockResolvedValue(info);
  await environment().refreshBranches('ws1');
}

const originalUserAgent = window.navigator.userAgent;

function stubMobileViewport(): void {
  Object.defineProperty(window.navigator, 'userAgent', {
    configurable: true,
    value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(max-width: 640px)',
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
}

beforeEach(() => {
  Object.defineProperty(window.navigator, 'userAgent', { configurable: true, value: originalUserAgent });
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  for (const mock of Object.values(api)) mock.mockReset();
  api.getWorkspaceGitBranches.mockResolvedValue(repo);
  api.listWorktrees.mockResolvedValue({ items: [], totalSizeBytes: 0 });
  initClientApi(createFakeKimiWebApi(api as never));
  setKimiClientDeps({ t: (key, params) => msg(key, params ?? {}) });
  workspacesStore().workspaces = [workspace('ws1'), workspace('ws2'), workspace('remote', { hostId: 'h1' })];
  environment().reset();
  worktreesStore().reset();
  resetWorktreeManageDialogs();
  trackMock.mockReset();
  setProductTracker({ track: trackMock });
  toasts = [];
  stopToasts = onToast((event) => {
    if (event.type === 'show' && event.options) toasts.push(event.options);
  });
});

afterEach(() => {
  cleanup();
  Object.defineProperty(window.navigator, 'userAgent', { configurable: true, value: originalUserAgent });
  rendered = null;
  stopToasts?.();
  resetWorktreeManageDialogs();
  resetClientApi();
  resetKimiClientDeps();
  vi.useRealTimers();
  setProductTracker(noopProductTracker);
});

describe('CreateEnvironmentPicker', () => {
  const chipName = (option: 'local' | 'worktree') =>
    `${msg('worktreeCreate.environment.label')}: ${msg(`worktreeCreate.environment.${option}`)}`;
  const chip = () => view().getByRole('button', { name: new RegExp(`^${msg('worktreeCreate.environment.label')}: `) });
  const menu = () => view().queryByRole('menu', { name: msg('worktreeCreate.environment.label') });
  const option = (id: 'local' | 'worktree') =>
    view().getByRole('menuitemradio', {
      name: new RegExp(`^${msg(`worktreeCreate.environment.${id}`)} `),
    }) as HTMLButtonElement;
  const checking = () => within(option('worktree')).queryByRole('status', { name: msg('worktreeCreate.environment.checking') });

  async function mountOpen(): Promise<void> {
    mount(CreateEnvironmentPicker, { workspaceId: 'ws1' });
    await nextTick();
    chip().click();
    await settle();
  }

  it('starts on Local and enables Worktree once the project is known to be a Git repository', async () => {
    const branches = Promise.withResolvers<WorkspaceGitBranches>();
    api.getWorkspaceGitBranches.mockReturnValueOnce(branches.promise);
    await mountOpen();

    expect(chip().getAttribute('aria-label')).toBe(chipName('local'));
    expect(chip().getAttribute('aria-haspopup')).toBe('menu');
    expect(chip().getAttribute('aria-expanded')).toBe('true');
    expect(option('local').getAttribute('aria-checked')).toBe('true');
    expect(option('worktree').disabled).toBe(true);
    expect(checking()).not.toBeNull();
    option('worktree').click();
    expect(environment().preferred).toBe('local');

    branches.resolve(repo);
    await settle();
    expect(option('worktree').disabled).toBe(false);
    expect(checking()).toBeNull();

    option('worktree').click();
    await settle();
    expect(environment().preferred).toBe('worktree');
    await vi.waitFor(() => expect(menu()).toBeNull());
    expect(chip().getAttribute('aria-label')).toBe(chipName('worktree'));
    expect(chip().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(chip());
    expect(trackMock).toHaveBeenCalledWith('worktree_entry_selected', {
      source: 'new_session_picker',
      available: true,
      availability: 'available',
    });
    const selectedPayload = trackMock.mock.calls.find(([event]) => event === 'worktree_entry_selected')?.[1];
    expect(selectedPayload).not.toHaveProperty('unavailable_reason');
  });

  it('disables Worktree with the reason for a project that is not a Git repository and falls back to Local', async () => {
    api.getWorkspaceGitBranches.mockResolvedValue(notRepo);
    environment().selectEnvironment('worktree');
    await mountOpen();

    expect(chip().getAttribute('aria-label')).toBe(chipName('local'));
    expect(option('worktree').disabled).toBe(true);
    expect(textOf(option('worktree'))).toContain(msg('worktreeCreate.environment.notGitRepo'));
    expect(checking()).toBeNull();
    expect(option('local').getAttribute('aria-checked')).toBe('true');

    option('worktree').dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(trackMock).toHaveBeenCalledWith('worktree_entry_selected', {
      source: 'new_session_picker',
      available: false,
      availability: 'not_git_repo',
      unavailable_reason: 'not_git_repo',
    });
    expect(JSON.stringify(trackMock.mock.calls)).not.toContain('/repo/');
  });

  it('tracks selector open once per expansion without refiring on close, hover, or loading flips', async () => {
    const branches = Promise.withResolvers<WorkspaceGitBranches>();
    api.getWorkspaceGitBranches.mockReturnValueOnce(branches.promise);
    await mountOpen();

    const openedCalls = () => trackMock.mock.calls.filter(([event]) => event === 'worktree_entry_selector_opened');
    expect(openedCalls()).toEqual([
      [
        'worktree_entry_selector_opened',
        {
          current_environment: 'local',
          worktree_available: false,
          availability: 'loading',
          unavailable_reason: 'loading',
          has_cached_check: false,
        },
      ],
    ]);

    option('worktree').dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    option('local').dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    branches.resolve(repo);
    await settle();
    expect(option('worktree').disabled).toBe(false);
    expect(openedCalls()).toHaveLength(1);

    press(menu()!, 'Escape');
    await vi.waitFor(() => expect(menu()).toBeNull());
    expect(openedCalls()).toHaveLength(1);

    chip().click();
    await settle();
    expect(openedCalls()).toHaveLength(2);
    expect(openedCalls()[1]).toEqual([
      'worktree_entry_selector_opened',
      {
        current_environment: 'local',
        worktree_available: true,
        availability: 'available',
        has_cached_check: true,
      },
    ]);

    pointerDown(document.body);
    await vi.waitFor(() => expect(menu()).toBeNull());
    expect(openedCalls()).toHaveLength(2);

    chip().click();
    await settle();
    expect(openedCalls()).toHaveLength(3);
  });

  it('reports the picker availability and unavailable reason for disabled and ready selections without leaking paths', async () => {
    const cases = [
      {
        name: 'notRepo',
        workspaceId: 'ws1',
        setup: () => api.getWorkspaceGitBranches.mockResolvedValue(notRepo),
        settleBranches: true,
        availability: 'not_git_repo',
        unavailable_reason: 'not_git_repo',
      },
      {
        name: 'remoteHost',
        workspaceId: 'remote',
        setup: () => {},
        settleBranches: true,
        availability: 'remote_host',
        unavailable_reason: 'remote_host',
      },
      {
        name: 'pending',
        workspaceId: 'ws1',
        setup: () => api.getWorkspaceGitBranches.mockReturnValue(new Promise<WorkspaceGitBranches>(() => {})),
        settleBranches: false,
        availability: 'loading',
        unavailable_reason: 'loading',
      },
      {
        name: 'reject',
        workspaceId: 'ws1',
        setup: () => api.getWorkspaceGitBranches.mockRejectedValue(new Error('/repo/ws1 request failed')),
        settleBranches: true,
        availability: 'check_failed',
        unavailable_reason: 'request_failed',
      },
      {
        name: 'noSourceBranch',
        workspaceId: 'ws1',
        setup: () => api.getWorkspaceGitBranches.mockResolvedValue({ isRepo: true, dirty: false, remotes: [], branches: [] }),
        settleBranches: true,
        availability: 'check_failed',
        unavailable_reason: 'repo_check_failed',
      },
      {
        name: 'backendSubdirectory',
        workspaceId: 'ws1',
        setup: () =>
          api.getWorkspaceGitBranches.mockResolvedValue({
            ...notRepo,
            worktreeUnavailableReason: 'repo_subdirectory',
          }),
        settleBranches: true,
        availability: 'not_git_repo',
        unavailable_reason: 'repo_subdirectory',
      },
      {
        name: 'backendEmptyRepo',
        workspaceId: 'ws1',
        setup: () =>
          api.getWorkspaceGitBranches.mockResolvedValue({
            isRepo: true,
            dirty: false,
            remotes: [],
            branches: [],
            worktreeUnavailableReason: 'empty_repo',
          }),
        settleBranches: true,
        availability: 'check_failed',
        unavailable_reason: 'empty_repo',
      },
    ] as const;

    for (const item of cases) {
      cleanup();
      environment().reset();
      trackMock.mockClear();
      item.setup();
      mount(CreateEnvironmentPicker, { workspaceId: item.workspaceId });
      await nextTick();
      chip().click();
      if (item.settleBranches) await settle();
      else await nextTick();

      option('worktree').dispatchEvent(new Event('pointerdown', { bubbles: true }));
      expect(trackMock, item.name).toHaveBeenCalledWith('worktree_entry_selected', {
        source: 'new_session_picker',
        available: false,
        availability: item.availability,
        unavailable_reason: item.unavailable_reason,
      });
      expect(JSON.stringify(trackMock.mock.calls), item.name).not.toContain('/repo/');
      expect(JSON.stringify(trackMock.mock.calls), item.name).not.toContain('feature/login');
      expect(JSON.stringify(trackMock.mock.calls), item.name).not.toContain('local-only');
      expect(JSON.stringify(trackMock.mock.calls), item.name).not.toContain('ws1');
    }
  });

  it('rechecks on open and enables a repository that became available', async () => {
    await loadBranches(notRepo);
    const branches = Promise.withResolvers<WorkspaceGitBranches>();
    api.getWorkspaceGitBranches.mockReturnValueOnce(branches.promise);
    await mountOpen();
    expect(checking()).not.toBeNull();

    branches.resolve(repo);
    await settle();
    expect(option('worktree').disabled).toBe(false);
    expect(checking()).toBeNull();
  });

  it('focuses the menu and supports arrow keys, Enter and Esc', async () => {
    await mountOpen();

    expect(document.activeElement).toBe(menu());
    press(menu()!, 'ArrowDown');
    await nextTick();
    expect(menu()!.getAttribute('aria-activedescendant')).toBe(option('worktree').id);
    press(menu()!, 'Enter');
    await settle();
    expect(environment().preferred).toBe('worktree');
    await vi.waitFor(() => expect(menu()).toBeNull());
    expect(document.activeElement).toBe(chip());

    chip().click();
    await settle();
    expect(document.activeElement).toBe(menu());
    press(menu()!, 'Escape');
    await nextTick();
    await vi.waitFor(() => expect(menu()).toBeNull());
    expect(document.activeElement).toBe(chip());
    expect(environment().preferred).toBe('worktree');
  });

  it('reminds about disk usage for 8 seconds with a Manage action after choosing Worktree', async () => {
    api.listWorktrees.mockResolvedValue({ items: [], totalSizeBytes: 5.3 * GB });
    const openSettings = vi.fn();
    registerWorktreeSettingsOpener(openSettings);
    await mountOpen();
    option('worktree').click();
    await vi.waitFor(() => expect(toasts).toHaveLength(1));

    expect(toasts[0]).toMatchObject({
      layout: 'bar',
      title: msg('worktreeCreate.disk.reminder', { size: '5.3 GB' }),
      duration: 8000,
    });
    expect(toasts[0]?.actions?.map((action) => action.label)).toEqual([msg('worktreeManage.manage')]);
    const dismiss = vi.fn();
    await toasts[0]?.actions?.[0]?.onClick({ dismiss });
    expect(dismiss).toHaveBeenCalled();
    expect(openSettings).toHaveBeenCalled();
    expect(worktreesStore().shouldRemindDiskUsage).toBe(false);
  });

  it('keeps backfilling pending sizes for the reminder after the settings panel unmounts', async () => {
    vi.useFakeTimers();
    const pending = { items: [appWorktree('a', { sizeStatus: 'measuring' })] };
    api.listWorktrees
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(pending)
      .mockResolvedValue({
        items: [appWorktree('a', { sizeBytes: 6 * GB, sizeStatus: 'ready' })],
        totalSizeBytes: 6 * GB,
      });
    await mountOpen();
    option('worktree').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.listWorktrees).toHaveBeenCalledTimes(1);
    expect(toasts).toHaveLength(0);

    const panel = render(WorktreesPanel);
    await vi.advanceTimersByTimeAsync(0);
    panel.unmount();
    await vi.advanceTimersByTimeAsync(0);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatchObject({
      title: msg('worktreeCreate.disk.reminder', { size: '6.0 GB' }),
    });
  });

  it('shares an in-flight reminder poll when the settings panel mounts', async () => {
    vi.useFakeTimers();
    const poll = Promise.withResolvers<WorktreeList>();
    api.listWorktrees
      .mockResolvedValueOnce({ items: [appWorktree('a', { sizeStatus: 'measuring' })] })
      .mockReturnValueOnce(poll.promise)
      .mockRejectedValueOnce(new Error('duplicate failed'));
    await mountOpen();
    option('worktree').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.listWorktrees).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(api.listWorktrees).toHaveBeenCalledTimes(2);

    const panel = render(WorktreesPanel);
    await vi.advanceTimersByTimeAsync(0);
    expect(api.listWorktrees).toHaveBeenCalledTimes(2);
    panel.unmount();
    await vi.advanceTimersByTimeAsync(0);

    poll.resolve({
      items: [appWorktree('a', { sizeBytes: 6 * GB, sizeStatus: 'ready' })],
      totalSizeBytes: 6 * GB,
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(api.listWorktrees).toHaveBeenCalledTimes(2);
    expect(worktreesStore().loadError).toBeNull();
    expect(worktreesStore().totalSizeBytes).toBe(6 * GB);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatchObject({
      title: msg('worktreeCreate.disk.reminder', { size: '6.0 GB' }),
    });
  });

  it('labels the reminder total as a lower bound when ready sizes exceed the threshold and another scan fails', async () => {
    vi.useFakeTimers();
    api.listWorktrees
      .mockResolvedValueOnce({
        items: [
          appWorktree('ready', { sizeBytes: 5.3 * GB, sizeStatus: 'ready' }),
          appWorktree('slow', { sizeStatus: 'measuring' }),
        ],
      })
      .mockResolvedValue({
        items: [
          appWorktree('ready', { sizeBytes: 5.3 * GB, sizeStatus: 'ready' }),
          appWorktree('slow', { sizeBytes: undefined, sizeStatus: 'failed' }),
        ],
      });
    await mountOpen();
    option('worktree').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(toasts).toHaveLength(0);
    expect(worktreesStore().sizesPending).toBe(true);

    await vi.advanceTimersByTimeAsync(2_000);

    expect(worktreesStore().sizesPending).toBe(false);
    expect(worktreesStore().totalSizeBytes).toBe(5.3 * GB);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatchObject({
      title: msg('worktreeCreate.disk.reminderPartial', { size: '5.3 GB' }),
    });
  });

  it('waits for an in-flight settings refresh after the panel closes and keeps polling until the reminder settles', async () => {
    vi.useFakeTimers();
    api.listWorktrees.mockResolvedValueOnce({
      items: [appWorktree('a', { sizeBytes: 2 * GB, sizeStatus: 'ready' })],
      totalSizeBytes: 2 * GB,
    });
    await mountOpen();
    const panel = render(WorktreesPanel);
    await vi.advanceTimersByTimeAsync(0);
    expect(worktreesStore().totalSizeBytes).toBe(2 * GB);

    const refresh = Promise.withResolvers<WorktreeList>();
    api.listWorktrees.mockReturnValueOnce(refresh.promise);
    void worktreesStore().refreshSizes();
    panel.unmount();
    await vi.advanceTimersByTimeAsync(0);

    option('worktree').click();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(api.listWorktrees).toHaveBeenCalledTimes(2);
    expect(toasts).toHaveLength(0);

    refresh.resolve({ items: [appWorktree('a', { sizeStatus: 'measuring' })] });
    await vi.advanceTimersByTimeAsync(0);
    expect(worktreesStore().sizesPending).toBe(true);
    expect(toasts).toHaveLength(0);

    api.listWorktrees.mockResolvedValue({
      items: [appWorktree('a', { sizeBytes: 6 * GB, sizeStatus: 'ready' })],
      totalSizeBytes: 6 * GB,
    });
    await vi.advanceTimersByTimeAsync(2_000);

    expect(api.listWorktrees).toHaveBeenCalledTimes(3);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatchObject({
      title: msg('worktreeCreate.disk.reminder', { size: '6.0 GB' }),
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.listWorktrees).toHaveBeenCalledTimes(3);
  });

  it('releases the reminder size polling lease when a backfill request fails', async () => {
    vi.useFakeTimers();
    api.listWorktrees
      .mockResolvedValueOnce({ items: [appWorktree('a', { sizeStatus: 'measuring' })] })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ items: [appWorktree('a', { sizeStatus: 'measuring' })] });
    await mountOpen();
    option('worktree').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.listWorktrees).toHaveBeenCalledTimes(1);
    expect(worktreesStore().sizesPending).toBe(true);

    await vi.advanceTimersByTimeAsync(2_000);

    expect(api.listWorktrees).toHaveBeenCalledTimes(2);
    expect(worktreesStore().loadError).toBe('offline');
    expect(worktreesStore().sizesPending).toBe(true);

    await worktreesStore().load();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.listWorktrees).toHaveBeenCalledTimes(3);

    api.listWorktrees.mockResolvedValue({
      items: [appWorktree('a', { sizeBytes: 6 * GB, sizeStatus: 'ready' })],
      totalSizeBytes: 6 * GB,
    });
    chip().click();
    await vi.advanceTimersByTimeAsync(0);
    option('worktree').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatchObject({
      title: msg('worktreeCreate.disk.reminder', { size: '6.0 GB' }),
    });
  });

  it('releases pending size polling when switching back to Local before sizes settle', async () => {
    vi.useFakeTimers();
    const pending = { items: [appWorktree('a', { sizeStatus: 'measuring' })] };
    api.listWorktrees.mockResolvedValue(pending);
    await mountOpen();
    option('worktree').click();
    await vi.advanceTimersByTimeAsync(50);
    expect(api.listWorktrees).toHaveBeenCalledTimes(1);
    expect(toasts).toHaveLength(0);

    chip().click();
    await vi.advanceTimersByTimeAsync(50);
    option('local').click();
    await vi.advanceTimersByTimeAsync(50);
    expect(environment().preferred).toBe('local');

    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.listWorktrees).toHaveBeenCalledTimes(1);
    expect(toasts).toHaveLength(0);
  });

  it('releases pending size polling when switching back to Local before the initial list resolves', async () => {
    vi.useFakeTimers();
    const initial = Promise.withResolvers<WorktreeList>();
    const pending = { items: [appWorktree('a', { sizeStatus: 'measuring' })] };
    api.listWorktrees.mockReturnValueOnce(initial.promise).mockResolvedValue(pending);
    await mountOpen();
    option('worktree').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.listWorktrees).toHaveBeenCalledTimes(1);

    chip().click();
    await vi.advanceTimersByTimeAsync(0);
    option('local').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(environment().preferred).toBe('local');

    initial.resolve(pending);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.listWorktrees).toHaveBeenCalledTimes(1);
    expect(toasts).toHaveLength(0);
  });

  it('settles the disk reminder after legacy size polling exhausts without a total', async () => {
    vi.useFakeTimers();
    api.listWorktrees.mockResolvedValue({ items: [appWorktree('a')] });
    await mountOpen();
    option('worktree').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(worktreesStore().sizesPending).toBe(true);

    await vi.advanceTimersByTimeAsync(12_000);

    expect(api.listWorktrees).toHaveBeenCalledTimes(6);
    expect(worktreesStore().sizesPending).toBe(false);
    expect(worktreesStore().items[0]?.sizeStatus).toBe('failed');
    expect(toasts).toHaveLength(0);

    api.listWorktrees.mockResolvedValue({ items: [appWorktree('b', { sizeStatus: 'pending' })] });
    await worktreesStore().load();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.listWorktrees).toHaveBeenCalledTimes(7);
  });

  it('reminds from known legacy sizes once legacy polling exhausts', async () => {
    vi.useFakeTimers();
    api.listWorktrees.mockResolvedValue({
      items: [appWorktree('known', { sizeBytes: 5.3 * GB }), appWorktree('slow')],
    });
    await mountOpen();
    option('worktree').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(toasts).toHaveLength(0);
    expect(worktreesStore().sizesPending).toBe(true);

    await vi.advanceTimersByTimeAsync(12_000);

    expect(worktreesStore().sizesPending).toBe(false);
    expect(worktreesStore().items[1]?.sizeStatus).toBe('failed');
    expect(worktreesStore().totalSizeBytes).toBe(5.3 * GB);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatchObject({
      title: msg('worktreeCreate.disk.reminderPartial', { size: '5.3 GB' }),
    });
  });

  it('does not repeat an acknowledged disk reminder after failed measurements recover to unchanged usage', async () => {
    vi.useFakeTimers();
    worktreesStore().lastRemindedLevel = 5;
    api.listWorktrees.mockResolvedValue({
      items: [
        appWorktree('ready', { sizeBytes: 2 * GB, sizeStatus: 'ready' }),
        appWorktree('unreadable', { sizeBytes: undefined, sizeStatus: 'failed' }),
      ],
      totalSizeBytes: 2 * GB,
    });
    await mountOpen();
    option('worktree').click();
    await vi.advanceTimersByTimeAsync(0);

    expect(toasts).toHaveLength(0);
    expect(worktreesStore().totalSizeBytes).toBe(2 * GB);
    expect(worktreesStore().lastRemindedLevel).toBe(5);

    api.listWorktrees.mockResolvedValue({
      items: [
        appWorktree('ready', { sizeBytes: 2 * GB, sizeStatus: 'ready' }),
        appWorktree('unreadable', { sizeBytes: 3.3 * GB, sizeStatus: 'ready' }),
      ],
      totalSizeBytes: 5.3 * GB,
    });
    await worktreesStore().refreshSizes();
    chip().click();
    await vi.advanceTimersByTimeAsync(0);
    option('worktree').click();
    await vi.advanceTimersByTimeAsync(0);

    expect(worktreesStore().totalSizeBytes).toBe(5.3 * GB);
    expect(worktreesStore().lastRemindedLevel).toBe(5);
    expect(toasts).toHaveLength(0);
  });

  it('does not rearm size polling when a background reload runs after settings unmounts', async () => {
    vi.useFakeTimers();
    api.listWorktrees.mockResolvedValue({ items: [appWorktree('a', { sizeStatus: 'pending' })] });
    const panel = render(WorktreesPanel);
    await vi.advanceTimersByTimeAsync(0);
    expect(api.listWorktrees).toHaveBeenCalledTimes(1);

    panel.unmount();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(api.listWorktrees).toHaveBeenCalledTimes(1);

    await worktreesStore().load();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.listWorktrees).toHaveBeenCalledTimes(2);
  });

  it('opens a bottom sheet on mobile and skips the disk usage settings reminder when choosing Worktree', async () => {
    stubMobileViewport();
    api.listWorktrees.mockResolvedValue({ items: [], totalSizeBytes: 5.3 * GB });
    const openSettings = vi.fn();
    registerWorktreeSettingsOpener(openSettings);
    await loadBranches(repo);
    mount(CreateEnvironmentPicker, { workspaceId: 'ws1' });
    await nextTick();

    expect(chip().getAttribute('aria-haspopup')).toBe('dialog');
    chip().click();
    await settle();

    const sheet = screen.getByRole('dialog', { name: msg('worktreeCreate.environment.label') });
    expect(menu()).toBeNull();
    const worktreeOption = within(sheet).getByRole('menuitemradio', {
      name: new RegExp(`^${msg('worktreeCreate.environment.worktree')} `),
    }) as HTMLButtonElement;
    worktreeOption.click();
    await settle();

    expect(environment().preferred).toBe('worktree');
    await vi.waitFor(() => expect(screen.queryByRole('dialog', { name: msg('worktreeCreate.environment.label') })).toBeNull());
    expect(api.listWorktrees).not.toHaveBeenCalled();

    await worktreesStore().load();
    await settle();
    expect(worktreesStore().shouldRemindDiskUsage).toBe(true);
    expect(worktreesStore().lastRemindedLevel).toBe(0);
    expect(toasts).toEqual([]);
    expect(openSettings).not.toHaveBeenCalled();
  });

  it('does not load disk usage for the settings reminder on mobile when Worktree is already selected', async () => {
    stubMobileViewport();
    api.listWorktrees.mockResolvedValue({ items: [], totalSizeBytes: 5.3 * GB });
    environment().selectEnvironment('worktree');
    await loadBranches(repo);
    mount(CreateEnvironmentPicker, { workspaceId: 'ws1' });
    await settle();

    expect(api.listWorktrees).not.toHaveBeenCalled();
    await worktreesStore().load();
    await settle();
    expect(worktreesStore().shouldRemindDiskUsage).toBe(true);
    expect(worktreesStore().lastRemindedLevel).toBe(0);
    expect(toasts).toEqual([]);
  });
});

describe('CreateSourceBranchPicker', () => {
  const chipName = (branch: string) => `${msg('worktreeCreate.branch.label')}: ${branch}`;
  const chip = () => view().getByRole('button', { name: new RegExp(`^${msg('worktreeCreate.branch.label')}: `) });
  const panel = () => view().queryByRole('dialog', { name: msg('worktreeCreate.branch.label') });
  const search = () => view().getByRole('textbox', { name: msg('worktreeCreate.branch.searchPlaceholder') }) as HTMLInputElement;
  const options = () => view().queryAllByRole('option');
  const optionNames = () => options().map((item) => textOf(item));
  const branchOption = (branch: string) => view().getByRole('option', { name: new RegExp(`^${branch}( \\w+)?$`) });
  const localChangesOption = () =>
    view().queryByRole('option', { name: containing(msg('worktreeCreate.branch.includeLocalChangesHint')) });
  const selected = () => view().getAllByRole('option').filter((item) => item.getAttribute('aria-selected') === 'true');
  const active = () => view().getAllByRole('option').find((item) => item.id === search().getAttribute('aria-activedescendant'));
  const remoteSwitch = () => view().queryByRole('switch', { name: msg('worktreeCreate.branch.useRemote') });
  const glyph = () => chip().querySelector<HTMLElement>('[data-glyph]')!;

  async function mountOpen(info: WorkspaceGitBranches = repo): Promise<void> {
    await loadBranches(info);
    environment().selectEnvironment('worktree');
    mount(CreateSourceBranchPicker, { workspaceId: 'ws1' });
    await settle();
    chip().click();
    await settle();
  }

  it('is hidden in Local mode and names the selected branch in Worktree mode', async () => {
    await loadBranches(repo);
    mount(CreateSourceBranchPicker, { workspaceId: 'ws1' });
    await nextTick();
    expect(view().queryByRole('button')).toBeNull();

    environment().selectEnvironment('worktree');
    await settle();
    expect(chip().getAttribute('aria-label')).toBe(chipName('main'));
    expect(chip().getAttribute('aria-haspopup')).toBe('dialog');
    expect(glyph().dataset.glyph).toBe('worktree-branch');
    expect(glyph().querySelector('.kw-dot')).toBeNull();
  });

  it('opens with the search focused, local changes first and branches by recency', async () => {
    await mountOpen();

    expect(panel()).not.toBeNull();
    expect(document.activeElement).toBe(search());
    expect(api.getWorkspaceGitBranches).toHaveBeenCalledWith('ws1');
    const listbox = view().getByRole('listbox', { name: msg('worktreeCreate.branch.label') });
    expect(within(listbox).getAllByRole('group').map((group) => accessibleName(group))).toEqual([
      msg('worktreeCreate.branch.localFileStatus'),
      msg('worktreeCreate.branch.localBranches'),
    ]);
    expect(textOf(listbox)).toContain(msg('worktreeCreate.branch.localFileStatus'));
    expect(textOf(listbox)).toContain(msg('worktreeCreate.branch.localBranches'));
    expect(optionNames()).toEqual([
      `main ${msg('worktreeCreate.branch.includeLocalChangesHint')}`,
      'feature/login',
      'local-only',
      'main',
    ]);
    expect(selected()).toEqual([branchOption('main')]);
  });

  it('names each branch remote only when the repository has several remotes', async () => {
    await mountOpen();
    expect(optionNames().slice(1)).toEqual(['feature/login', 'local-only', 'main']);
    cleanup();

    await mountOpen({
      ...repo,
      remotes: ['fork', 'origin'],
      branches: [
        ...repo.branches.slice(0, 2),
        { name: 'main', committedAt: '2026-11-16T00:00:00.000Z', remoteRef: 'fork/main', remote: 'fork', remoteSource: 'same_name' },
      ],
    });
    expect(optionNames()).toEqual([
      `main ${msg('worktreeCreate.branch.includeLocalChangesHint')}`,
      'feature/login origin',
      'local-only',
      'main fork',
    ]);
  });

  it('omits the local changes option for a clean main directory', async () => {
    await mountOpen({ ...repo, dirty: false });

    expect(textOf(view().getByRole('listbox'))).not.toContain(msg('worktreeCreate.branch.localFileStatus'));
    expect(localChangesOption()).toBeNull();
  });

  it('keeps the panel open after a selection and records included local changes', async () => {
    await mountOpen();

    branchOption('feature/login').click();
    await settle();
    expect(panel()).not.toBeNull();
    expect(chip().getAttribute('aria-label')).toBe(chipName('feature/login'));
    expect(selected()).toEqual([branchOption('feature/login')]);
    expect(environment().worktreeRequest('ws1')).toMatchObject({ sourceBranch: 'feature/login' });
    expect(environment().worktreeRequest('ws1')?.includeLocalChanges).not.toBe(true);

    localChangesOption()!.click();
    await settle();
    expect(panel()).not.toBeNull();
    expect(selected()).toEqual([localChangesOption()]);
    expect(glyph().querySelector('.kw-dot')).not.toBeNull();
    expect(environment().worktreeRequest('ws1')).toMatchObject({ sourceBranch: 'main', includeLocalChanges: true });
  });

  it('filters case-insensitively while typing and reports no matches', async () => {
    await mountOpen();

    typeInto(search(), 'LOGIN');
    await settle();
    expect(optionNames()).toEqual(['feature/login']);

    typeInto(search(), 'nothing-here');
    await settle();
    expect(options()).toEqual([]);
    expect(view().getByText(msg('worktreeCreate.branch.empty'))).toBeTruthy();
  });

  it('moves through branches with the arrow keys and selects with Enter without closing', async () => {
    await mountOpen({ ...repo, dirty: false });

    expect(active()).toBe(branchOption('main'));
    press(search(), 'ArrowUp');
    await nextTick();
    expect(active()).toBe(branchOption('local-only'));
    press(search(), 'Enter');
    await settle();
    expect(chip().getAttribute('aria-label')).toBe(chipName('local-only'));
    expect(panel()).not.toBeNull();
  });

  it('scrolls the keyboard-active row into view on desktop even when the selected row comes first', async () => {
    const manyBranches: WorkspaceGitBranches = {
      ...repo,
      dirty: false,
      branches: Array.from({ length: 16 }, (_, index) => ({
        name: `branch-${String(index).padStart(2, '0')}`,
        committedAt: '2026-11-18T00:00:00.000Z',
      })),
    };
    await loadBranches(manyBranches);
    environment().selectEnvironment('worktree');
    environment().selectSource('ws1', { branch: 'branch-00' });
    const scrollSpy = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollSpy;
    try {
      mount(CreateSourceBranchPicker, { workspaceId: 'ws1' });
      await settle();
      chip().click();
      await settle();

      scrollSpy.mockClear();
      press(search(), 'ArrowDown');
      await settle();
      press(search(), 'ArrowDown');
      await settle();

      const activeRow = active();
      expect(textOf(activeRow!)).toBe('branch-02');
      expect(selected()).not.toContain(activeRow);
      expect(scrollSpy).toHaveBeenCalledTimes(2);
      expect(scrollSpy.mock.instances.at(-1)).toBe(activeRow);
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    }
  });

  it('keeps arrow-key navigation and returns focus to the search after a row or the remote switch takes focus', async () => {
    await mountOpen({ ...repo, dirty: false });
    remoteSwitch()!.focus();
    press(remoteSwitch()!, 'ArrowUp');
    await nextTick();
    expect(active()).toBe(branchOption('local-only'));
    expect(document.activeElement).toBe(search());

    const row = branchOption('local-only');
    row.focus();
    row.click();
    await settle();
    press(row, 'ArrowDown');
    await nextTick();
    expect(active()).toBe(branchOption('main'));
    expect(document.activeElement).toBe(search());
  });

  it('switches to the latest remote code without closing', async () => {
    await mountOpen();
    expect(remoteSwitch()!.getAttribute('aria-checked')).toBe('false');

    remoteSwitch()!.click();
    await settle();

    expect(panel()).not.toBeNull();
    expect(remoteSwitch()!.getAttribute('aria-checked')).toBe('true');
    expect(glyph().dataset.glyph).toBe('git-branch-cloud');
    expect(environment().worktreeRequest('ws1')).toMatchObject({ sourceBranch: 'main', useRemote: true });
  });

  it('replaces the remote switch with a note for a branch that has no remote', async () => {
    await mountOpen();

    branchOption('local-only').click();
    await settle();

    expect(remoteSwitch()).toBeNull();
    expect(view().getByText(msg('worktreeCreate.branch.noRemote'))).toBeTruthy();
  });

  it('closes on Esc, on an outside press and on a second click of the button', async () => {
    await mountOpen();
    press(document.body, 'Escape');
    await nextTick();
    await vi.waitFor(() => expect(panel()).toBeNull());
    expect(document.activeElement).toBe(chip());

    chip().click();
    await settle();
    pointerDown(document.body);
    await nextTick();
    await vi.waitFor(() => expect(panel()).toBeNull());

    chip().click();
    await settle();
    pointerDown(panel()!);
    await nextTick();
    expect(panel()).not.toBeNull();
    pointerDown(chip());
    chip().click();
    await nextTick();
    await vi.waitFor(() => expect(panel()).toBeNull());
    expect(chip().getAttribute('aria-expanded')).toBe('false');
  });

  it('shows the remote ref and the included changes in the hover card', async () => {
    await loadBranches(repo);
    vi.useFakeTimers();
    try {
      environment().selectEnvironment('worktree');
      environment().selectSource('ws1', { branch: 'main', includeLocalChanges: true });
      environment().setUseRemote('ws1', true);
      mount(CreateSourceBranchPicker, { workspaceId: 'ws1' });
      await nextTick();
      const picker = rendered!.host.querySelector('[data-worktree-source-branch]')!;
      picker.dispatchEvent(new MouseEvent('mouseenter'));
      vi.advanceTimersByTime(200);
      await nextTick();
      const tooltip = view().getByRole('tooltip');
      expect(textOf(tooltip)).toBe(`origin/main ${msg('worktreeCreate.branch.includeLocalChanges')}`);
      expect(tooltip.querySelector('[data-icon="git-branch-cloud"]')).not.toBeNull();
      picker.dispatchEvent(new MouseEvent('mouseleave'));
      await nextTick();
      expect(view().queryByRole('tooltip')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens a bottom sheet on mobile without autofocusing search and closes after picking a branch', async () => {
    stubMobileViewport();
    await mountOpen();

    const sheet = screen.getByRole('dialog', { name: msg('worktreeCreate.branch.label') });
    expect(panel()).toBeNull();
    const input = within(sheet).getByRole('textbox', { name: msg('worktreeCreate.branch.searchPlaceholder') }) as HTMLInputElement;
    expect(document.activeElement).not.toBe(input);

    typeInto(input, 'feature');
    await settle();
    const matched = within(sheet).getAllByRole('option');
    expect(matched.map((item) => textOf(item))).toEqual(['feature/login']);

    matched[0]!.click();
    await settle();

    expect(environment().worktreeRequest('ws1')).toMatchObject({ sourceBranch: 'feature/login' });
    expect(chip().getAttribute('aria-label')).toBe(chipName('feature/login'));
    await vi.waitFor(() => expect(screen.queryByRole('dialog', { name: msg('worktreeCreate.branch.label') })).toBeNull());
  });

  it('toggles the latest remote code inside the mobile sheet without closing it', async () => {
    stubMobileViewport();
    await mountOpen();

    const sheet = screen.getByRole('dialog', { name: msg('worktreeCreate.branch.label') });
    const remote = within(sheet).getByRole('switch', { name: msg('worktreeCreate.branch.useRemote') });
    expect(remote.classList.contains('ui-switch--md')).toBe(true);
    remote.click();
    await settle();

    expect(environment().worktreeRequest('ws1')).toMatchObject({ sourceBranch: 'main', useRemote: true });
    expect(screen.getByRole('dialog', { name: msg('worktreeCreate.branch.label') })).toBe(sheet);
  });
});
