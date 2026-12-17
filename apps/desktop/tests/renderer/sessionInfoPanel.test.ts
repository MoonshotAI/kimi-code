// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, reactive, type App } from 'vue';
import { useContextInspector } from '@moonshot-ai/app-core/composables';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { Icon, IconResolverKey } from '@moonshot-ai/app-ui';
import { getIcon, type IconName } from '@moonshot-ai/app-ui/icons';
import { noopProductTracker, setProductTracker } from '@moonshot-ai/app-client/contracts';
import { panelApiKey } from '@moonshot-ai/app-client/panel';
import { setDebugModeEnabled } from '@moonshot-ai/app-client/trace';
import type { SessionContextInfoState, SessionFolderInfoRow } from '@moonshot-ai/app-client/stores';
import { appSession, sessionWorktree } from '@moonshot-ai/app-client/testing';
import type { AppSession, AppSessionWorktree, AppWorktreeSetup, GitStatusEntry } from '@moonshot-ai/app-core/api';
import type { SessionWorktreeDisplay } from '@moonshot-ai/app-components/support';

import SessionInfoContext from '../../src/renderer/components/chat/SessionInfoContext.vue';
import SessionInfoFolder from '../../src/renderer/components/chat/SessionInfoFolder.vue';
import SessionInfoPanel from '../../src/renderer/components/chat/SessionInfoPanel.vue';
import { ActivityNotice } from '@moonshot-ai/app-components';
import {
  ContextComposition,
  resolveCompactPhase,
  resolveContextUsageParts,
  resolveContextWindowCapacity,
} from '@moonshot-ai/app-components/support';
import sessionInfoFolderSource from '../../src/renderer/components/chat/SessionInfoFolder.vue?raw';
import sessionInfoPanelSource from '../../src/renderer/components/chat/SessionInfoPanel.vue?raw';
import sessionInfoTabsSource from '../../src/renderer/components/chat/SessionInfoTabs.vue?raw';
import conversationPaneSource from '../../src/renderer/components/chat/ConversationPane.vue?raw';
import appSource from '../../src/renderer/App.vue?raw';
import chatHeaderSource from '../../src/renderer/components/chat/ChatHeader.vue?raw';
import chatDockSource from '../../src/renderer/components/chat/ChatDock.vue?raw';
import chatPaneSource from '../../../../packages/app-components/src/chat/ChatPane.vue?raw';
import turnFoldSource from '../../../../packages/app-components/src/chat/TurnFold.vue?raw';
import pullRequestStateSource from '../../../../packages/app-components/src/worktree/SessionPullRequestState.vue?raw';

const sessionInfoHeadingSource = readFileSync(
  resolve(__dirname, '../../src/renderer/components/chat/session-info-heading.css'),
  'utf8',
);
const markdownWideTableStyle = readFileSync(
  resolve(__dirname, '../../../../packages/app-components/src/chat/markdown-wide-table.css'),
  'utf8',
);

const store = vi.hoisted(() => ({
  rows: vi.fn(),
  foldersForSession: vi.fn(),
  contextState: vi.fn<(_sessionId: string) => SessionContextInfoState | undefined>(),
  observe: vi.fn(),
  observeContext: vi.fn(),
  refreshContext: vi.fn(),
  unobserve: vi.fn(),
  unobserveContext: vi.fn(),
  refresh: vi.fn(),
  refreshing: vi.fn(),
}));

const sessionState = vi.hoisted(() => ({
  sessions: [] as AppSession[],
  fsHome: null as string | null,
  mergedWorkspaces: [] as Array<{ id: string; name: string }>,
  workspaceIdForSession: (session: { workspaceId?: string }) => session.workspaceId ?? '',
}));

vi.mock('@moonshot-ai/app-client/stores', () => ({
  sessionsStore: () => sessionState,
  workspacesStore: () => sessionState,
}));

vi.mock('@moonshot-ai/app-client/composables', async (importOriginal) => {
  const { toRef } = await import('vue');
  return {
    ...(await importOriginal<typeof import('@moonshot-ai/app-client/composables')>()),
    useSessionInfo: () => store,
    useWorkspaceViews: () => ({ mergedWorkspaces: toRef(() => sessionState.mergedWorkspaces) }),
  };
});

let app: App | undefined;
let host: HTMLDivElement | undefined;

beforeEach(() => {
  store.rows.mockReset();
  store.foldersForSession.mockReset();
  store.contextState.mockReset();
  store.observe.mockReset();
  store.observeContext.mockReset();
  store.refreshContext.mockReset();
  store.unobserve.mockReset();
  store.refresh.mockReset();
  store.refreshing.mockReset().mockReturnValue(false);
  sessionState.sessions = [];
  sessionState.fsHome = null;
  store.unobserveContext.mockReset();
  useContextInspector().setContextInspectorEnabled(false);
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  document.querySelectorAll('[data-session-info-popover]').forEach(node => node.remove());
  delete (window as { kimiDesktop?: unknown }).kimiDesktop;
  vi.useRealTimers();
});

function readyRow(overrides: Partial<GitStatusEntry> = {}): SessionFolderInfoRow {
  return {
    path: '/repo/a',
    primary: true,
    state: {
      status: 'ready',
      value: {
        branch: 'feat/session-info',
        upstream: 'origin/feat/session-info',
        detached: false,
        ahead: 2,
        behind: 1,
        entries: { 'src/a.ts': 'M' },
        additions: 128,
        deletions: 42,
        pullRequest: { number: 1287, state: 'open', url: 'https://github.com/acme/repo/pull/1287' },
        ...overrides,
      },
    },
  };
}

function worktree(overrides: Partial<SessionWorktreeDisplay> = {}): SessionWorktreeDisplay {
  return {
    path: '/repo/a',
    branch: 'kimi/1104-b8b6',
    base: { ref: 'main', remote: false },
    missing: false,
    ...overrides,
  };
}

function worktreeSession(
  overrides: Partial<AppSessionWorktree> = {},
  status: AppWorktreeSetup['status'] = 'ready',
): AppSession {
  return appSession({
    id: 's1',
    cwd: '/repo/a',
    worktree: sessionWorktree(status, {
      path: '/repo/a',
      branch: 'kimi/1104-b8b6',
      base: { ref: 'origin/main', remote: true },
      ...overrides,
    }),
  });
}

function mount(component: unknown, props: Record<string, unknown>) {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp(component as never, props);
  app.use(createKimiI18n({ locale: 'zh' }));
  app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
  app.mount(host);
  return host;
}

async function mountFolder(props: Record<string, unknown>): Promise<HTMLDivElement> {
  const el = mount(SessionInfoFolder, props);
  await nextTick();
  return el;
}

async function mountPanel(
  rows: SessionFolderInfoRow[] = [readyRow()],
  props: Record<string, unknown> = {},
): Promise<HTMLDivElement> {
  store.rows.mockReturnValue(rows);
  store.foldersForSession.mockReturnValue(rows.map(row => ({ path: row.path, primary: row.primary })));
  const el = mount(SessionInfoPanel, { sessionId: 's1', mode: 'sidebar', ...props });
  await nextTick();
  return el;
}

function popover(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-session-info-popover]');
}

async function openPopover(trigger: string): Promise<HTMLElement> {
  host!.querySelector<HTMLButtonElement>(trigger)!.click();
  await nextTick();
  await nextTick();
  const element = popover();
  if (element === null) throw new Error('Expected an open popover');
  return element;
}

describe('SessionInfoFolder', () => {
  it('renders branch, sync, diff and PR independently and emits diff and PR clicks', async () => {
    const openPr = vi.fn();
    const openDiff = vi.fn();
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({ render: () => h(SessionInfoFolder, { row: readyRow(), onOpenPr: openPr, onOpenDiff: openDiff }) });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.mount(host);
    await nextTick();

    expect(host.textContent).toContain('feat/session-info');
    expect(host.textContent).toContain('↑2');
    expect(host.textContent).toContain('↓1');
    expect(host.textContent).toContain('+128');
    expect(host.textContent).toContain('-42');
    expect(host.textContent).toContain('PR #1287');
    expect(host.textContent).not.toContain('未推送');
    expect(host.querySelector('.sif-created')).toBeNull();

    host.querySelector<HTMLButtonElement>('.sif-diff-button')!.click();
    expect(openDiff).toHaveBeenCalledExactlyOnceWith('/repo/a');
    const trackMock = vi.fn();
    setProductTracker({ track: trackMock });
    try {
      host.querySelector<HTMLButtonElement>('.sif-pr')!.click();
      expect(openPr).toHaveBeenCalledExactlyOnceWith('https://github.com/acme/repo/pull/1287');
      expect(trackMock).toHaveBeenCalledExactlyOnceWith('session_menu_action', { action: 'openPr' });
    } finally {
      setProductTracker(noopProductTracker);
    }
  });

  it('tracks worktree diff and PR clicks from the info panel without emitting overlapping menu events', async () => {
    const trackMock = vi.fn();
    setProductTracker({ track: trackMock });
    try {
      await mountFolder({ row: readyRow(), worktree: worktree() });

      host!.querySelector<HTMLButtonElement>('.sif-diff-button')!.click();
      host!.querySelector<HTMLButtonElement>('.sif-pr')!.click();

      expect(trackMock.mock.calls).toEqual([
        ['worktree_artifact_opened', { target: 'changes', source: 'info_panel', outcome: 'ok' }],
        ['worktree_artifact_opened', { target: 'pr', source: 'info_panel', outcome: 'ok' }],
      ]);
      expect(JSON.stringify(trackMock.mock.calls)).not.toContain('github.com');
      expect(JSON.stringify(trackMock.mock.calls)).not.toContain('feat/session-info');
    } finally {
      setProductTracker(noopProductTracker);
    }
  });

  it('tracks diff and PR clicks on an additional folder of a worktree session as ordinary actions', async () => {
    await mountFolder({ row: { ...readyRow(), path: '/repo/b', primary: false }, worktree: worktree() });
    host!.querySelector<HTMLButtonElement>('.sif-heading')!.click();
    await nextTick();
    const trackMock = vi.fn();
    setProductTracker({ track: trackMock });
    try {
      host!.querySelector<HTMLButtonElement>('.sif-diff-button')!.click();
      host!.querySelector<HTMLButtonElement>('.sif-pr')!.click();

      expect(trackMock.mock.calls).toEqual([['session_menu_action', { action: 'openPr' }]]);
    } finally {
      setProductTracker(noopProductTracker);
    }
  });

  it('shows the rows in the specified order for a worktree main directory', async () => {
    await mountFolder({ row: readyRow(), worktree: worktree() });

    const names = ['sif-created', 'sif-branch-line', 'sif-row', 'sif-pr'];
    const order = [...host!.querySelectorAll(names.map(name => `.sif-body .${name}`).join(', '))]
      .map(node => names.find(name => node.classList.contains(name)));
    expect(order).toEqual(names);
  });

  it('shows a clickable no-changes state instead of zero diff counts', async () => {
    const openDiff = vi.fn();
    mount(SessionInfoFolder, { row: readyRow({ additions: 0, deletions: 0, entries: {} }), onOpenDiff: openDiff });
    await nextTick();

    expect(host!.textContent).toContain('无变更');
    expect(host!.querySelector('.sif-diff')).toBeNull();
    host!.querySelector<HTMLButtonElement>('.sif-diff-button')!.click();
    expect(openDiff).toHaveBeenCalledOnce();
  });

  it.each([
    { name: 'not pushed', value: { upstream: undefined, ahead: 0, behind: 0 }, text: '未推送', sync: null },
    { name: 'ahead', value: { ahead: 3, behind: 0 }, text: null, sync: '↑3' },
    { name: 'behind', value: { ahead: 0, behind: 4 }, text: null, sync: '↓4' },
    { name: 'in sync', value: { ahead: 0, behind: 0 }, text: null, sync: null },
  ])('shows the $name sync status after the branch name', async ({ value, text, sync }) => {
    await mountFolder({ row: readyRow(value) });

    expect(host!.querySelector('.sif-not-pushed')?.textContent ?? null).toBe(text);
    expect(host!.querySelector('.sif-sync')?.textContent ?? null).toBe(sync);
  });

  it('shows the short head with a warning tooltip when detached', async () => {
    vi.useFakeTimers();
    await mountFolder({ row: readyRow({ branch: '', detached: true, head: '3f2a91c', upstream: undefined }) });

    const branch = host!.querySelector<HTMLElement>('.sif-branch-line .ui-tip .sif-branch')!;
    expect(branch.textContent).toBe('HEAD @ 3f2a91c');
    expect(host!.querySelector('.sif-not-pushed')).toBeNull();

    branch.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 10, clientY: 10 }));
    branch.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 27, clientY: 10 }));
    await vi.advanceTimersByTimeAsync(200);
    expect(document.querySelector('.ui-tip__bubble')?.textContent).toBe('当前不在任何分支上，新提交可能会丢失。');
  });

  it('uses the app tooltip only when the branch is truncated', async () => {
    let callback!: ResizeObserverCallback;
    vi.stubGlobal('ResizeObserver', class {
      constructor(next: ResizeObserverCallback) { callback = next }
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    });
    mount(SessionInfoFolder, { row: readyRow() });
    await nextTick();
    const branch = host!.querySelector<HTMLElement>('.sif-branch')!;
    expect(branch.getAttribute('title')).toBeNull();
    expect(host!.querySelector('.sif-branch-line .ui-tip')).toBeNull();

    Object.defineProperties(branch, {
      scrollWidth: { value: 240, configurable: true },
      clientWidth: { value: 100, configurable: true },
    });
    callback([], {} as ResizeObserver);
    await nextTick();
    expect(host!.querySelector('.sif-branch-line .ui-tip')).not.toBeNull();
  });

  it('rechecks the branch tooltip when the branch text changes', async () => {
    const row = reactive(readyRow());
    mount(SessionInfoFolder, { row });
    await nextTick();
    const branch = host!.querySelector<HTMLElement>('.sif-branch')!;
    Object.defineProperties(branch, {
      scrollWidth: { value: 240, configurable: true },
      clientWidth: { value: 100, configurable: true },
    });
    if (row.state.status !== 'ready') throw new Error('Expected ready Git state');

    row.state.value.branch = 'feat/a-very-long-branch-name-that-needs-a-tooltip';
    await nextTick();
    expect(host!.querySelector('.sif-branch-line .ui-tip')).not.toBeNull();
    row.state.value.branch = 'main';
    await nextTick();
    expect(host!.querySelector('.sif-branch-line .ui-tip')).toBeNull();
  });

  it('collapses additional folders by default and shows the same content when expanded', async () => {
    mount(SessionInfoFolder, { row: { ...readyRow(), path: '/repo/b', primary: false }, worktree: worktree() });
    await nextTick();
    const heading = host!.querySelector<HTMLButtonElement>('.sif-heading')!;

    expect(heading.getAttribute('aria-expanded')).toBe('false');
    expect(host!.querySelector('.sif-primary')).toBeNull();
    expect(host!.querySelector('.sif-body')).toBeNull();
    heading.click();
    await nextTick();
    expect(heading.getAttribute('aria-expanded')).toBe('true');
    expect(host!.querySelector('.sif-branch')?.textContent).toBe('feat/session-info');
    expect(host!.querySelector('.sif-diff-button')).not.toBeNull();
    expect(host!.querySelector('.sif-pr')).not.toBeNull();
    expect(host!.querySelector('.sif-created')).toBeNull();
    heading.click();
    await nextTick();
    expect(heading.getAttribute('aria-expanded')).toBe('false');
    expect(host!.querySelector('.sif-body')).toBeNull();
  });

  it('shows skeleton rows and a loading status without fabricating Git data', async () => {
    mount(SessionInfoFolder, { row: { ...readyRow(), state: { status: 'loading' } } });
    await nextTick();

    expect(host!.querySelectorAll('.sif-loading .ui-skeleton')).toHaveLength(3);
    expect(host!.querySelector('.sif-loading')?.textContent).toBe('加载中');
    expect(host!.querySelector('.sif-branch')).toBeNull();
    expect(host!.querySelector('.sif-diff-button')).toBeNull();
    expect(host!.querySelector('.sif-pr')).toBeNull();
  });

  it('shows a spinner on the changes row only once the status has been loading for a while', async () => {
    vi.useFakeTimers();
    const row = reactive<SessionFolderInfoRow>({ ...readyRow(), statusLoading: true });
    await mountFolder({ row });

    expect(host!.querySelector('.sif-changes-loading')).toBeNull();
    await vi.advanceTimersByTimeAsync(399);
    expect(host!.querySelector('.sif-changes-loading')).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    await nextTick();
    expect(host!.querySelector('.sif-diff-button .sif-changes-loading')).not.toBeNull();
    expect(host!.querySelector('.sif-diff')?.textContent).toBe('+128-42');

    row.statusLoading = false;
    await nextTick();
    expect(host!.querySelector('.sif-changes-loading')).toBeNull();
  });

  it('keeps the PR placeholder until the pull request has been read', async () => {
    await mountFolder({ row: { ...readyRow({ pullRequest: null }), pullRequestLoading: true } });
    expect(host!.querySelector('.sif-pr-pending')).not.toBeNull();
  });

  it.each([
    [{ status: 'error' as const }, '信息加载失败。'],
    [{ status: 'non-git' as const }, '非 Git 目录'],
  ])('renders the %s state with the name but no git data', async (state, label) => {
    mount(SessionInfoFolder, { row: { ...readyRow(), state } });
    await nextTick();
    expect(host!.querySelector('.sif-name')?.textContent).toBe('a');
    expect(host!.textContent).toContain(label);
    expect(host!.querySelector('.sif-branch-line')).toBeNull();
    expect(host!.querySelector('.sif-diff-button')).toBeNull();
    expect(host!.querySelector('.sif-pr')).toBeNull();
  });

  it('shows the local branch a worktree was created from', async () => {
    await mountFolder({ row: readyRow(), worktree: worktree({ base: { ref: 'main', remote: false } }) });

    const created = host!.querySelector('.sif-created')!;
    expect(created.textContent).toBe('工作树-基于 main 创建');
    expect(created.querySelector('[data-worktree-icon]')?.getAttribute('data-worktree-icon')).toBe('git-fork');
  });

  it.each([
    { name: 'ready worktree', row: readyRow(), display: worktree() },
    { name: 'missing worktree', row: readyRow(), display: worktree({ missing: true }) },
  ])('uses the cloud-free branch icon for the branch row of a $name', async ({ row, display }) => {
    await mountFolder({ row, worktree: display });
    const branchIcon = host!.querySelector('.sif-branch-line svg')?.innerHTML;

    app!.unmount();
    host!.remove();
    const reference = mount(Icon, { name: 'worktree-branch', size: 'md' }).querySelector('svg')?.innerHTML;

    expect(branchIcon).toBeDefined();
    expect(branchIcon).toBe(reference);
  });

  it.each([
    { name: 'a worktree flagged missing', row: readyRow(), display: worktree({ missing: true }) },
    { name: 'a directory the store reported missing', row: { ...readyRow(), state: { status: 'missing' as const } }, display: worktree() },
  ])('marks $name: amber notice, branch kept, changes and PR hidden', async ({ row, display }) => {
    await mountFolder({ row, worktree: display });

    expect(host!.querySelector('.sif-missing')?.textContent).toBe('工作树目录不存在');
    expect(host!.querySelector('.sif-branch')?.textContent).toBe('kimi/1104-b8b6');
    expect(host!.querySelector('.sif-created')).toBeNull();
    expect(host!.querySelector('.sif-diff-button')).toBeNull();
    expect(host!.querySelector('.sif-pr')).toBeNull();
  });

  const statsOutput = Array.from({ length: 12 }, (_, index) => `fatal: line ${index + 1}`).join('\n');

  it.each([
    {
      name: 'change count',
      row: readyRow({ statsError: statsOutput }),
      badge: ['.sif-diff-button', '改动—', '.sif-diff'],
      trigger: '.sif-stats-error',
      title: '无法统计改动',
      body: '统计改动时出错，暂时无法显示改动行数。',
      output: statsOutput,
    },
    {
      name: 'PR read',
      row: readyRow({ pullRequest: null, pullRequestStatus: 'failed', pullRequestError: 'gh pr view timed out' }),
      badge: ['.sif-pr-failed', 'PR—', '.sif-pr'],
      trigger: '.sif-pr-error',
      title: 'PR 状态未更新',
      body: '读取 PR 状态超时，暂时无法显示 PR。',
      output: 'gh pr view timed out',
    },
  ])('explains a failed $name in a popover with retry and copy', async ({ row, badge: [badge, badgeText, hidden], trigger, title, body, output }) => {
    const retry = vi.fn();
    const writeClipboardText = vi.fn(async () => true);
    (window as { kimiDesktop?: unknown }).kimiDesktop = { writeClipboardText };
    await mountFolder({ row, onRetry: retry });

    expect(host!.querySelector(badge!)?.textContent).toBe(badgeText);
    expect(host!.querySelector(hidden!)).toBeNull();
    expect(popover()).toBeNull();

    const element = await openPopover(trigger);
    expect(element.querySelector('.sip-title')?.textContent).toBe(title);
    expect(element.querySelector('.sip-body')?.textContent).toBe(body);
    expect(element.querySelector('.sip-output')?.textContent).toBe(output);

    element.querySelector<HTMLButtonElement>('.sip-retry')!.click();
    expect(retry).toHaveBeenCalledOnce();
    element.querySelector<HTMLButtonElement>('.sip-copy')!.click();
    await vi.waitFor(() => expect(element.querySelector('.sip-copy')?.textContent?.trim()).toBe('已复制'));
    expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith(output);
  });

  it('closes the popover on Escape and on an outside press', async () => {
    await mountFolder({ row: readyRow({ statsError: 'boom' }) });

    await openPopover('.sif-stats-error');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await nextTick();
    expect(host!.querySelector('.sif-stats-error')?.getAttribute('aria-expanded')).toBe('false');

    const element = await openPopover('.sif-stats-error');
    element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await nextTick();
    expect(host!.querySelector('.sif-stats-error')?.getAttribute('aria-expanded')).toBe('true');
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await nextTick();
    expect(host!.querySelector('.sif-stats-error')?.getAttribute('aria-expanded')).toBe('false');
  });

});

describe('SessionInfoPanel', () => {
  it('observes folders while mounted, preserves row order and unobserves on unmount', async () => {
    const first = readyRow();
    const second = { ...readyRow(), path: '/repo/b', primary: false };
    store.rows.mockReturnValue([first, second]);
    const folders = [{ path: '/repo/a', primary: true }, { path: '/repo/b', primary: false }];
    store.foldersForSession.mockReturnValue(folders);

    const el = mount(SessionInfoPanel, { sessionId: 's1', mode: 'floating' });
    await nextTick();

    expect(store.foldersForSession).toHaveBeenCalledWith('s1');
    expect(store.observe).toHaveBeenCalledWith('s1', folders);
    expect(el.querySelector('.session-info')?.classList.contains('is-floating')).toBe(true);
    expect([...el.querySelectorAll('[data-folder]')].map(node => node.getAttribute('data-folder'))).toEqual(['/repo/a', '/repo/b']);
    app!.unmount();
    expect(store.unobserve).toHaveBeenCalledWith('s1');
  });

  it('renders tab shortcuts below folders and forwards their actions', async () => {
    const activate = vi.fn();
    const open = vi.fn();
    const showTabs = vi.fn();
    store.rows.mockReturnValue([readyRow()]);
    store.foldersForSession.mockReturnValue([{ path: '/repo/a', primary: true }]);
    const el = mount(SessionInfoPanel, {
      sessionId: 's1',
      mode: 'sidebar',
      tabs: Array.from({ length: 7 }, (_, index) => ({ id: `tab-${index + 1}`, type: 'diff', title: '改动' })),
      available: [{ type: 'term', icon: 'terminal', label: '终端', keys: [], disabled: false }],
      onActivate: activate,
      onOpen: open,
      onShowTabs: showTabs,
    });
    await nextTick();

    expect(el.querySelector('.si-folders + .sit')).not.toBeNull();
    el.querySelector<HTMLButtonElement>('.sit-opened')!.click();
    el.querySelector<HTMLButtonElement>('.sit-available')!.click();
    el.querySelector<HTMLButtonElement>('.sit-more')!.click();
    expect(activate).toHaveBeenCalledExactlyOnceWith('tab-1');
    expect(open).toHaveBeenCalledExactlyOnceWith('term');
    expect(showTabs).toHaveBeenCalledOnce();
  });

  it.each([1, 2])('shows %s non-git folder(s) with their name and state', async (count) => {
    const rows = Array.from({ length: count }, (_, index) => ({
      ...readyRow(),
      path: `/repo/${index}`,
      primary: index === 0,
      state: { status: 'non-git' as const },
    }));
    store.rows.mockReturnValue(rows);
    store.foldersForSession.mockReturnValue(rows.map(row => ({ path: row.path, primary: row.primary })));
    const el = mount(SessionInfoPanel, {
      sessionId: 's1',
      mode: 'sidebar',
      tabs: [{ id: 'tab-1', type: 'file', title: 'File 1.vue' }],
      available: [{ type: 'term', icon: 'terminal', label: '终端', keys: [], disabled: false }],
    });
    await nextTick();

    expect(el.querySelectorAll('[data-folder]')).toHaveLength(count);
    expect(el.querySelector('[data-folder="/repo/0"]')?.textContent).toContain('非 Git 目录');
    expect(el.querySelector('.sit-opened')?.textContent).toBe('File 1.vue');
    expect(el.querySelector('.sit-available')?.textContent).toBe('终端');
  });

  it('shows the loading skeleton after a short delay', async () => {
    vi.useFakeTimers();
    try {
      store.rows.mockReturnValue([{ ...readyRow(), state: { status: 'loading' as const } }]);
      store.foldersForSession.mockReturnValue([{ path: '/repo/a', primary: true }]);
      const el = mount(SessionInfoPanel, { sessionId: 's1', mode: 'sidebar' });
      await nextTick();

      expect(el.querySelector('.si-folders')).toBeNull();
      await vi.advanceTimersByTimeAsync(149);
      expect(el.querySelector('.si-folders')).toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      await nextTick();
      expect(el.querySelector('.si-folders')).not.toBeNull();
      expect(el.querySelectorAll('.sif-loading .ui-skeleton')).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows every folder and the non-git state when Git and non-git folders are mixed', async () => {
    const nonGit = { ...readyRow(), path: '/repo/b', primary: false, state: { status: 'non-git' as const } };
    store.rows.mockReturnValue([readyRow(), nonGit]);
    store.foldersForSession.mockReturnValue([{ path: '/repo/a', primary: true }, { path: '/repo/b', primary: false }]);
    const el = mount(SessionInfoPanel, { sessionId: 's1', mode: 'sidebar' });
    await nextTick();

    expect([...el.querySelectorAll('[data-folder]')].map(node => node.getAttribute('data-folder'))).toEqual(['/repo/a', '/repo/b']);
    el.querySelector<HTMLButtonElement>('[data-folder="/repo/b"] .sif-heading')!.click();
    await nextTick();
    expect(el.querySelector('[data-folder="/repo/b"]')?.textContent).toContain('非 Git 目录');
  });

  it('wires the overflow action to the right panel', () => {
    expect(conversationPaneSource).toContain('@show-tabs="emit(\'showTabs\')"');
    expect(conversationPaneSource).toContain('preserveDraft: true');
    expect(appSource).toContain('@show-tabs="panel.showPanel"');
    expect(appSource).not.toContain('commands.compactQueue.queued');
  });

  it('opens pull requests from the session info panel in the system browser', () => {
    expect(conversationPaneSource).toContain('@open-pr="(url) => emit(\'openPr\', url)"');
    expect(appSource).toContain('@open-pr="openPr"');
    const openPr = appSource.match(/function openPr\(url: string\): void \{([^}]*)\}/)?.[1] ?? '';
    expect(openPr).toContain("window.open(url, '_blank', 'noopener')");
    expect(openPr).not.toContain('openBrowserUrl');
  });

  it('uses the sidebar width for the floating panel', () => {
    const sidebarStyle = sessionInfoPanelSource.match(/\.session-info\.is-sidebar\s*\{([^}]*)\}/)?.[1];
    const floatingStyle = sessionInfoPanelSource.match(/\.session-info\.is-floating\s*\{([^}]*)\}/)?.[1];

    expect(sidebarStyle).toContain('width: 280px');
    expect(floatingStyle).toContain('width: 280px');
  });

  it('uses primary text for folder names and section labels, and tertiary text for overflow', () => {
    const headingStyle = sessionInfoHeadingSource.match(/\.si-heading\s*\{([^}]*)\}/)?.[1];
    const nameStyle = sessionInfoFolderSource.match(/^\.sif-name\s*\{([^}]*)\}/m)?.[1];
    const labelStyle = sessionInfoTabsSource.match(/\.sit-label\s*\{([^}]*)\}/)?.[1];
    const moreStyle = sessionInfoTabsSource.match(/\.sit-more\s*\{([^}]*)\}/)?.[1];

    expect(headingStyle).toContain('color: var(--color-text)');
    expect(nameStyle).toContain('font-size: var(--text-xs)');
    expect(nameStyle).toContain('font-weight: var(--weight-medium)');
    expect(labelStyle).toContain('color: var(--color-text)');
    expect(labelStyle).toContain('font-size: var(--text-xs)');
    expect(labelStyle).toContain('font-weight: var(--weight-regular)');
    expect(moreStyle).toContain('color: var(--color-text-faint)');
  });

  it('keeps the changes label muted like the other rows while preserving diff colors', () => {
    const lineStyle = sessionInfoFolderSource.match(/^\.sif-line\s*\{([^}]*)\}/m)?.[1];
    const changesStyle = sessionInfoFolderSource.match(/^\.sif-changes\s*\{([^}]*)\}/m)?.[1];
    const addStyle = sessionInfoFolderSource.match(/^\.sif-add\s*\{([^}]*)\}/m)?.[1];
    const delStyle = sessionInfoFolderSource.match(/^\.sif-del\s*\{([^}]*)\}/m)?.[1];

    expect(lineStyle).toContain('color: var(--color-text-muted)');
    expect(changesStyle).toBeDefined();
    expect(changesStyle).not.toMatch(/color:\s*var\(--color-text\)/);
    expect(addStyle).toContain('color: var(--color-diff-add-fg)');
    expect(delStyle).toContain('color: var(--color-diff-del-fg)');
  });

  it('uses the UI font for branch, PR number and counts while keeping diff numbers tabular', () => {
    const branchStyle = sessionInfoFolderSource.match(/^\.sif-branch\s*\{([^}]*)\}/m)?.[1];
    const prNumberStyle = sessionInfoFolderSource.match(/^\.sif-pr-number\s*\{([^}]*)\}/m)?.[1];
    const syncStyle = sessionInfoFolderSource.match(/^\.sif-sync\s*\{([^}]*)\}/m)?.[1];
    const diffStyle = sessionInfoFolderSource.match(/^\.sif-diff\s*\{([^}]*)\}/m)?.[1];

    expect(branchStyle).toContain('font-family: var(--font-ui)');
    expect(prNumberStyle).toContain('font-family: var(--font-ui)');
    expect(syncStyle).toContain('font-family: var(--font-ui)');
    expect(diffStyle).toContain('font-family: var(--font-ui)');
    expect(diffStyle).toContain('font-variant-numeric: tabular-nums');
  });

  it('keeps the PR status beside its number with smaller text', () => {
    const stateStyle = pullRequestStateSource.match(/\.spr-state\s*\{([^}]*)\}/)?.[1];

    expect(stateStyle).not.toContain('margin-left: auto');
    expect(pullRequestStateSource).toMatch(/<Badge[^>]*\bsize="sm"/);
  });

  it.each([
    { state: 'open' as const, label: 'Open' },
    { state: 'closed' as const, label: 'Closed' },
    { state: 'merged' as const, label: 'Merged' },
    { state: 'draft' as const, label: 'Draft' },
  ])('shows the PR state $state in English under the zh locale', async ({ state, label }) => {
    const row = readyRow();
    if (row.state.status !== 'ready' || row.state.value.pullRequest === null) throw new Error('Expected a PR');
    row.state.value.pullRequest.state = state;
    store.rows.mockReturnValue([row]);
    store.foldersForSession.mockReturnValue([{ path: '/repo/a', primary: true }]);
    const el = mount(SessionInfoPanel, { sessionId: 's1', mode: 'sidebar' });
    await nextTick();

    expect(el.querySelector('.sif-pr-state')?.textContent).toBe(label);
    expect(el.querySelector('.sif-pr-state')?.classList.contains(`pr-${state}`)).toBe(true);
  });

  it('uses different PR icons for open and merged states', async () => {
    const row = readyRow();
    store.rows.mockReturnValue([row]);
    store.foldersForSession.mockReturnValue([{ path: '/repo/a', primary: true }]);
    const openIcon = mount(SessionInfoPanel, { sessionId: 's1', mode: 'sidebar' }).querySelector('.sif-pr svg')?.outerHTML;
    app?.unmount();
    host?.remove();

    if (row.state.status !== 'ready' || row.state.value.pullRequest === null) throw new Error('Expected a PR');
    row.state.value.pullRequest.state = 'merged';
    const mergedIcon = mount(SessionInfoPanel, { sessionId: 's1', mode: 'sidebar' }).querySelector('.sif-pr svg')?.outerHTML;

    expect(openIcon).toBeDefined();
    expect(mergedIcon).toBeDefined();
    expect(mergedIcon).not.toBe(openIcon);
  });

  it('labels the primary folder between its name and chevron only when there are several folders', async () => {
    expect((await mountPanel()).querySelector('.sif-primary')).toBeNull();
    app!.unmount();
    host!.remove();

    const el = await mountPanel([readyRow(), { ...readyRow(), path: '/repo/b', primary: false }]);

    const name = el.querySelector('[data-folder="/repo/a"] .sif-name');
    const badge = el.querySelector('[data-folder="/repo/a"] .sif-primary');
    expect(badge?.textContent).toBe('主目录');
    expect(name?.nextElementSibling).toBe(badge);
    expect(badge?.nextElementSibling?.classList.contains('sif-chevron')).toBe(true);
    expect(el.querySelector('[data-folder="/repo/b"] .sif-primary')).toBeNull();
  });

  it('shows worktree information only on the main directory of a worktree session', async () => {
    sessionState.sessions = [worktreeSession()];
    const el = await mountPanel([readyRow(), { ...readyRow(), path: '/project', primary: false }]);

    expect(el.querySelector('[data-folder="/repo/a"] .sif-created')?.textContent).toBe('工作树-基于 origin/main 创建');
    expect(el.querySelector('[data-folder="/repo/a"] [data-worktree-icon="git-fork-cloud"]')).not.toBeNull();
    el.querySelector<HTMLButtonElement>('[data-folder="/project"] .sif-heading')!.click();
    await nextTick();
    expect(el.querySelector('[data-folder="/project"] .sif-created')).toBeNull();
    expect(el.querySelector('[data-folder="/project"] .sif-primary')).toBeNull();
  });

  it('leaves only Browser under Open In when the worktree is missing', async () => {
    sessionState.sessions = [worktreeSession({ missing: true })];
    const el = await mountPanel([{ ...readyRow(), state: { status: 'missing' } }], {
      available: [
        { type: 'browser', icon: 'browser', label: '浏览器', keys: [], disabled: false },
        { type: 'term', icon: 'terminal', label: '终端', keys: [], disabled: false },
        { type: 'file', icon: 'folder', label: '文件', keys: [], disabled: false },
        { type: 'sidechat', icon: 'side-chat', label: '侧边聊天', keys: [], disabled: false },
      ],
    });

    expect(el.querySelector('.sif-missing')?.textContent).toBe('工作树目录不存在');
    expect([...el.querySelectorAll('.sit-available')].map(node => node.textContent)).toEqual(['浏览器']);
  });

  it('refreshes when a session update marks the worktree missing or restored', async () => {
    const session = reactive(worktreeSession());
    sessionState.sessions = reactive([session]);
    const rows = reactive<SessionFolderInfoRow[]>([readyRow()]);
    await mountPanel(rows);
    expect(store.refresh).not.toHaveBeenCalled();

    session.worktree!.missing = true;
    await nextTick();
    expect(store.refresh).toHaveBeenCalledExactlyOnceWith('s1');

    rows[0]!.state = { status: 'missing' };
    session.worktree!.missing = false;
    await nextTick();
    expect(store.refresh).toHaveBeenCalledTimes(2);
  });

  it('does not refresh again when the store itself detected the missing worktree', async () => {
    const session = reactive(worktreeSession());
    sessionState.sessions = reactive([session]);
    const rows = reactive<SessionFolderInfoRow[]>([readyRow()]);
    await mountPanel(rows);

    rows[0]!.state = { status: 'missing' };
    session.worktree!.missing = true;
    await nextTick();
    expect(store.refresh).not.toHaveBeenCalled();
  });

  it('renders context composition, toggles collapse, and offers compact as the only context action', async () => {
    useContextInspector().setContextInspectorEnabled(true);
    const compact = vi.fn();
    store.rows.mockReturnValue([readyRow()]);
    store.foldersForSession.mockReturnValue([{ path: '/repo/a', primary: true }]);
    store.contextState.mockReturnValue({
      status: 'ready',
      value: {
        session_id: 's1',
        agent_id: 'main',
        captured_at: 1000,
        tokens: { used: 640000, max: 1048576 },
        groups: [
          { role: 'system', count: 1, tokens: 128000 },
          { role: 'definition', count: 10, tokens: 192000 },
          { role: 'user', count: 4, tokens: 320000 },
        ],
      },
    });

    host = document.createElement('div');
    document.body.append(host);
    app = createApp(SessionInfoPanel, {
      sessionId: 's1',
      mode: 'sidebar',
      onCompact: compact,
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
    app.mount(host);
    await nextTick();

    expect(store.observeContext).toHaveBeenCalledWith('s1');
    const section = host.querySelector<HTMLElement>('.si-context')!;
    expect(section).not.toBeNull();
    expect(section.querySelector('.sic-title')?.textContent).toBe('上下文');
    expect(section.querySelector('.sic-usage')?.textContent).toBe('已用 625k / 可用 245k');
    expect(section.querySelector('.ctx-usage')).toBeNull();
    const segWidths = Array.from(section.querySelectorAll<HTMLElement>('.ctx-composition-seg'))
      .map((seg) => Number.parseFloat(seg.style.width));
    expect(segWidths).toHaveLength(3);
    expect(segWidths[0]).toBeCloseTo((128000 / 1048576) * 100, 5);
    expect(segWidths[1]).toBeCloseTo((192000 / 1048576) * 100, 5);
    expect(segWidths[2]).toBeCloseTo((320000 / 1048576) * 100, 5);
    const rowText = (selector: string) => [...section.querySelectorAll(selector)].map((el) => el.textContent);
    expect(rowText('.ctx-role-name')).toEqual(['系统提示词', '工具定义', '用户消息']);
    expect(rowText('.ctx-role-tokens')).toEqual(['~125k', '~188k', '~313k']);
    expect(rowText('.ctx-role-share')).toEqual(['12.2%', '18.3%', '30.5%']);
    expect(rowText('.ctx-capacity-name')).toEqual(['可用空间', '自动压缩缓冲']);
    expect(rowText('.ctx-capacity-tokens')).toEqual(['~245k', '~154k']);
    expect(rowText('.ctx-capacity-share')).toEqual(['24.0%', '15.0%']);
    const bufferSeg = section.querySelector<HTMLElement>('.ctx-composition-buffer');
    expect(bufferSeg).not.toBeNull();
    expect(Number.parseFloat(bufferSeg!.style.width)).toBeCloseTo((157286 / 1048576) * 100, 3);

    vi.useFakeTimers();
    try {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
      section.querySelectorAll<HTMLElement>('.ctx-role-name')[1]!.focus();
      await vi.advanceTimersByTimeAsync(200);
      expect(document.querySelector('[role="tooltip"]')?.textContent?.trim()).toBe('10 个工具');
    } finally {
      vi.useRealTimers();
    }

    const actionButtons = section.querySelectorAll<HTMLButtonElement>('.ctx-summary-actions button');
    expect([...actionButtons].map((button) => button.textContent?.trim())).toEqual(['压缩上下文']);
    actionButtons[0]!.click();
    expect(compact).toHaveBeenCalledOnce();

    const heading = section.querySelector<HTMLButtonElement>('.sic-heading')!;
    heading.click();
    await nextTick();
    expect(heading.getAttribute('aria-expanded')).toBe('false');
    expect(section.querySelector('.ctx-summary')).toBeNull();
    expect(section.querySelector('.sic-usage')?.textContent).toBe('已用 625k / 可用 245k');

    app.unmount();
    expect(store.unobserveContext).toHaveBeenCalledWith('s1');
  });

  it('refreshes the context section when the model changes while idle', async () => {
    useContextInspector().setContextInspectorEnabled(true);
    store.rows.mockReturnValue([readyRow()]);
    store.foldersForSession.mockReturnValue([{ path: '/repo/a', primary: true }]);
    const props = reactive({
      sessionId: 's1',
      mode: 'sidebar' as const,
      ctxUsed: 1000,
      ctxMax: 10000,
      modelId: 'model-a',
      running: false,
    });
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({ render: () => h(SessionInfoPanel, props) });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
    app.mount(host);
    await nextTick();
    expect(store.refreshContext).not.toHaveBeenCalled();

    props.modelId = 'model-b';
    props.ctxMax = 20000;
    await nextTick();
    expect(store.refreshContext).toHaveBeenCalledExactlyOnceWith('s1');
  });

  it('skips the context section and its reads while the context inspector is off', async () => {
    store.rows.mockReturnValue([readyRow()]);
    store.foldersForSession.mockReturnValue([{ path: '/repo/a', primary: true }]);
    store.contextState.mockReturnValue({
      status: 'ready',
      value: {
        session_id: 's1',
        agent_id: 'main',
        captured_at: 1000,
        tokens: { used: 1000, max: 10000 },
        groups: [{ role: 'user', count: 1, tokens: 1000 }],
      },
    });
    const el = mount(SessionInfoPanel, {
      sessionId: 's1',
      mode: 'sidebar',
      available: [{ type: 'term', icon: 'terminal', label: '终端', keys: [], disabled: false }],
    });
    await nextTick();

    expect(el.querySelector('.si-context')).toBeNull();
    expect(el.querySelector('.si-folders + .sit')).not.toBeNull();
    expect(store.observeContext).not.toHaveBeenCalled();

    useContextInspector().setContextInspectorEnabled(true);
    await nextTick();
    expect(el.querySelector('.si-folders + .si-context + .sit')).not.toBeNull();
    expect(store.observeContext).toHaveBeenCalledWith('s1');

    useContextInspector().setContextInspectorEnabled(false);
    await nextTick();
    expect(el.querySelector('.si-context')).toBeNull();
    expect(store.unobserveContext).toHaveBeenCalledWith('s1');
  });

  it('shows skeleton placeholders and disables compact while initial context summary is loading', async () => {
    const compact = vi.fn();
    host = document.createElement('div');
    document.body.append(host);
    app = createApp(SessionInfoContext, {
      canCompact: true,
      ctxUsed: 76_400,
      ctxMax: 262_144,
      state: { status: 'loading' },
      onCompact: compact,
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
    app.mount(host);
    await nextTick();

    const loadingEl = host.querySelector('.ctx-summary-loading');
    expect(loadingEl).not.toBeNull();
    expect(loadingEl?.getAttribute('role')).toBe('status');
    expect(loadingEl?.querySelectorAll('.ui-skeleton').length).toBeGreaterThanOrEqual(4);
    expect(host.querySelector('.ui-spinner')).toBeNull();

    const buttons = host.querySelectorAll<HTMLButtonElement>('.ctx-summary-btn');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]!.disabled).toBe(true);
    buttons[0]!.click();
    expect(compact).not.toHaveBeenCalled();
  });

  it('offers View details next to compact only in debug mode and opens the context inspector panel', async () => {
    const openContextInspector = vi.fn();
    const mountWithDebug = async (debug: boolean): Promise<HTMLButtonElement[]> => {
      setDebugModeEnabled(debug);
      host = document.createElement('div');
      document.body.append(host);
      app = createApp(SessionInfoContext, {
        canCompact: true,
        state: {
          status: 'ready',
          value: {
            session_id: 's1',
            agent_id: 'main',
            captured_at: 1000,
            tokens: { used: 1000, max: 10000 },
            groups: [{ role: 'user', count: 1, tokens: 1000 }],
          },
        },
      });
      app.use(createKimiI18n({ locale: 'zh' }));
      app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
      app.provide(panelApiKey, { openContextInspector } as never);
      app.mount(host);
      await nextTick();
      return [...host.querySelectorAll<HTMLButtonElement>('.ctx-summary-btn')];
    };

    try {
      expect((await mountWithDebug(false)).map((button) => button.textContent?.trim())).toEqual(['压缩上下文']);
      app?.unmount();
      host?.remove();

      const buttons = await mountWithDebug(true);
      expect(buttons.map((button) => button.textContent?.trim())).toEqual(['压缩上下文', '查看详情']);
      buttons[1]!.click();
      expect(openContextInspector).toHaveBeenCalledTimes(1);
    } finally {
      setDebugModeEnabled(false);
    }
  });

  it('keeps showing the last summary without a stale notice after a refresh fails', async () => {
    mount(SessionInfoContext, {
      canCompact: true,
      state: {
        status: 'error',
        message: 'offline',
        value: {
          session_id: 's1',
          agent_id: 'main',
          captured_at: 1000,
          tokens: { used: 1000, max: 10000 },
          groups: [{ role: 'user', count: 1, tokens: 1000 }],
        },
      },
    });
    await nextTick();
    expect(host!.querySelectorAll('.ctx-role-row')).toHaveLength(1);
    expect(host!.querySelector('.ctx-summary-stale')).toBeNull();
    expect(host!.querySelector('.ctx-summary-error')).toBeNull();
  });

  it('shows token counts without window shares when the context limit is unknown', async () => {
    mount(SessionInfoContext, {
      state: {
        status: 'ready',
        value: {
          session_id: 's1',
          agent_id: 'main',
          captured_at: 1000,
          tokens: { used: 3000 },
          groups: [
            { role: 'user', count: 2, tokens: 1000 },
            { role: 'tool', count: 1, tokens: 2000 },
          ],
        },
      },
    });
    await nextTick();
    expect(host!.querySelector('.sic-usage')?.textContent).toBe('已用 2.9k');
    expect(host!.querySelector('.ctx-usage')).toBeNull();
    expect([...host!.querySelectorAll('.ctx-role-tokens')].map((el) => el.textContent)).toEqual(['~1000', '~2k']);
    expect(host!.querySelector('.ctx-role-share')).toBeNull();
    expect(host!.querySelector('.ctx-capacity-list')).toBeNull();
    expect(host!.querySelector('.ctx-composition-buffer')).toBeNull();
    const widths = [...host!.querySelectorAll<HTMLElement>('.ctx-composition-seg')]
      .map((seg) => Number.parseFloat(seg.style.width));
    expect(widths[0]).toBeCloseTo(100 / 3, 5);
    expect(widths[1]).toBeCloseTo(200 / 3, 5);
  });

  it('keeps compact clickable while a turn is running and reflects queued and compacting phases', async () => {
    useContextInspector().setContextInspectorEnabled(true);
    const compact = vi.fn();
    const cancelCompact = vi.fn();
    store.rows.mockReturnValue([readyRow()]);
    store.foldersForSession.mockReturnValue([{ path: '/repo/a', primary: true }]);
    store.contextState.mockReturnValue({
      status: 'ready',
      value: {
        session_id: 's1',
        agent_id: 'main',
        captured_at: 1000,
        tokens: { used: 120000, max: 1000000 },
        groups: [{ role: 'user', count: 2, tokens: 120000 }],
      },
    });
    const props = reactive({
      sessionId: 's1',
      mode: 'sidebar' as const,
      running: true,
      hasMessages: true,
      compactPhase: 'idle' as 'idle' | 'queued' | 'compacting',
    });
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({ render: () => h(SessionInfoPanel, { ...props, onCompact: compact, onCancelCompact: cancelCompact }) });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
    app.mount(host);
    await nextTick();

    const btn = () => host!.querySelector<HTMLButtonElement>('.ctx-summary-btn')!;
    expect(btn().disabled).toBe(false);
    expect(btn().textContent?.trim()).toBe('压缩上下文');
    btn().click();
    expect(compact).toHaveBeenCalledOnce();

    props.compactPhase = resolveCompactPhase(null, { promptId: 'p_compact' });
    await nextTick();
    expect(btn().disabled).toBe(false);
    expect(btn().textContent?.trim()).toBe('等待压缩');
    btn().click();
    expect(cancelCompact).toHaveBeenCalledOnce();
    expect(compact).toHaveBeenCalledOnce();

    props.compactPhase = resolveCompactPhase({ status: 'running' }, { promptId: 'p_compact' });
    await nextTick();
    expect(btn().disabled).toBe(true);
    expect(btn().getAttribute('aria-busy')).toBe('true');
    expect(btn().textContent?.trim()).toBe('正在压缩…');

    props.running = false;
    props.compactPhase = 'idle';
    await nextTick();
    expect(store.refreshContext).toHaveBeenCalledWith('s1');

    props.hasMessages = false;
    await nextTick();
    expect(btn().disabled).toBe(true);
  });

  it('computes free space and autocompact buffer across reserved size, custom trigger ratio, and over-threshold usage', async () => {
    const cap256k = resolveContextWindowCapacity(
      {
        session_id: 's1',
        agent_id: 'main',
        captured_at: 1000,
        tokens: { used: 100000, max: 262144 },
        groups: [{ role: 'user', count: 1, tokens: 100000 }],
      },
      undefined,
      undefined,
    );
    expect(cap256k).toEqual({
      used: 100000,
      max: 262144,
      freeSpace: 112144,
      autoCompactBuffer: 50000,
    });

    const capCustom = resolveContextWindowCapacity(
      {
        session_id: 's1',
        agent_id: 'main',
        captured_at: 1000,
        tokens: { used: 200000, max: 1000000 },
        groups: [{ role: 'user', count: 1, tokens: 200000 }],
      },
      undefined,
      undefined,
      { compaction_trigger_ratio: 0.8, reserved_context_size: 40000 },
    );
    expect(capCustom).toEqual({
      used: 200000,
      max: 1000000,
      freeSpace: 600000,
      autoCompactBuffer: 200000,
    });
    expect(
      resolveContextUsageParts(
        {
          session_id: 's1',
          agent_id: 'main',
          captured_at: 1000,
          tokens: { used: 200000, max: 1000000 },
          groups: [{ role: 'user', count: 1, tokens: 200000 }],
        },
        undefined,
        undefined,
        { compaction_trigger_ratio: 0.8, reserved_context_size: 40000 },
        { used: (n) => `used ${n}`, free: (n) => `free ${n}` },
      ),
    ).toEqual({ used: 'used 195k', free: 'free 586k' });

    const overThresholdEl = mount(ContextComposition, {
      snapshot: {
        session_id: 's1',
        agent_id: 'main',
        captured_at: 1000,
        tokens: { used: 920000, max: 1000000 },
        groups: [{ role: 'user', count: 10, tokens: 920000 }],
      },
    });
    await nextTick();
    expect(overThresholdEl.querySelector('.ctx-composition-free')).toBeNull();
    expect(overThresholdEl.querySelector('.ctx-composition-buffer.is-fill')).not.toBeNull();
    expect(
      [...overThresholdEl.querySelectorAll('.ctx-capacity-tokens')].map((el) => el.textContent),
    ).toEqual(['0', '~146k']);
  });
});

describe('ActivityNotice compaction timer', () => {
  it('displays elapsed duration once a second passes', async () => {
    vi.useFakeTimers();
    try {
      mount(ActivityNotice, {});
      await nextTick();
      expect(host!.querySelector('.activity-notice')).toBeNull();

      await vi.advanceTimersByTimeAsync(1000);
      await nextTick();
      expect(host!.querySelector('.activity-notice')?.textContent).toBe('1秒');

      await vi.advanceTimersByTimeAsync(2000);
      await nextTick();
      expect(host!.querySelector('.activity-notice')?.textContent).toBe('3秒');
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts from the provided start time immediately on mount', async () => {
    vi.useFakeTimers();
    try {
      const startedAt = Date.now() - 12_000;
      mount(ActivityNotice, { startedAt });
      await nextTick();
      expect(host!.querySelector('.activity-notice')?.textContent).toBe('12秒');

      await vi.advanceTimersByTimeAsync(1000);
      await nextTick();
      expect(host!.querySelector('.activity-notice')?.textContent).toBe('13秒');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Wide table session info layout', () => {
  it('leaves session info under user control while a table is expanded', () => {
    const source = conversationPaneSource;
    expect(source).toContain('v-if="sessionInfoVisible"');
    expect(source).toContain(':session-info-enabled="sessionInfoVisible"');
    expect(source).not.toContain('wideTableActive');
    expect(source).not.toContain('session-info-disabled');
    expect(chatHeaderSource).not.toContain('sessionInfoDisabled');
  });

  it('sizes expanded tables against the transcript column instead of the whole conversation', () => {
    const source = conversationPaneSource;
    expect(source).toMatch(/\.panes\.is-transcript \{\s*container-type: inline-size;/);
    expect(source).toContain("'is-transcript': !isEmptyDraft");
  });

  it('keeps the conversation directory in place while a table is expanded', () => {
    expect(conversationPaneSource).not.toContain('table-expanded');
    expect(conversationPaneSource).not.toContain('useWideTableToc');
  });

  it('reserves a symmetric gutter beside the transcript and the composer for the conversation outline', () => {
    expect(conversationPaneSource).toContain('--transcript-gutter: 36px;');
    expect(conversationPaneSource).toMatch(/\.con:not\(\.mobile\) \.panes\.is-transcript \{\s*padding-inline: var\(--transcript-gutter\);/);
    expect(chatDockSource).toContain('--dock-inline-left: calc(16px + var(--transcript-gutter, 0px));');
    expect(chatDockSource).toContain('--dock-inline-right: calc(16px + var(--transcript-gutter, 0px));');
    expect(chatDockSource).toContain('max-width: calc(var(--read-max) + var(--panes-scrollbar-width, 0px) + 2 * var(--transcript-gutter, 0px));');
  });

  it.each([
    { name: 'ChatPane', source: chatPaneSource },
    { name: 'TurnFold', source: turnFoldSource },
  ])('keeps the expanded minimum width within its maximum in $name', ({ source }) => {
    expect(source).toContain('<style scoped src="./markdown-wide-table.css"></style>');
    expect(source).not.toContain('--chat-table-inline-reserve');
    expect(markdownWideTableStyle).toContain('min-width: min(100%, var(--md-table-wide-width));');
    expect(markdownWideTableStyle).not.toContain('--chat-table-inline-reserve');
  });

  it('lets expanded tables and their actions escape the open fold clip boundary', () => {
    expect(turnFoldSource).toContain('.tf-body.open:has(.md-table-wide)');
    expect(turnFoldSource).toContain('.tf-body-inner:has(.md-table-wide)');
    expect(turnFoldSource).toMatch(/\.tf-body-inner:has\(\.md-table-wide\)\s*\{\s*overflow: visible;/);
  });
});
