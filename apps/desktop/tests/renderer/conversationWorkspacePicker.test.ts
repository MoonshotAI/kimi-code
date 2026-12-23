// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';
import type { AppHost, AppWorkspace, WorkspaceGitBranches } from '../../src/renderer/core/api';
import { ModelDisplayKey, SubagentEffortKey } from '../../src/renderer/client/contracts';
import { hostsStore, workspacesStore } from '../../src/renderer/client/stores';
import { useNewSessionEnvironment } from '../../src/renderer/client/composables';
import { initClientApi } from '../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../src/renderer/client/testing/fakeKimiWebApi';

const mockTurns = ref<unknown[]>([]);
const mockEnvironment = ref<'local' | 'worktree' | 'settingUp' | 'invalid'>('local');
const mockTrustReadPending = ref(false);
const mockTurnEnd = ref<{ outcome: string; end_reason?: string } | null>(null);
const mockTurnError = ref<{ code?: string; message?: string; endReason?: string } | null>(null);

vi.mock('../../src/renderer/client/client', () => ({
  sessionObservationOptions: () => ({}),
  turnFileChangesFetcher: () => async () => [],
  useKimiWebClient: () => ({
    onboarded: ref(true),
    dangerousBypassAuth: ref(false),
    turns: mockTurns,
    pendingApprovals: ref([]),
    tasks: ref([]),
    todos: ref([]),
    goal: ref(null),
    questions: ref([]),
    turnActive: ref(false),
    isStartingFirstPrompt: ref(false),
    compaction: ref({ state: 'idle' }),
    sessionLoading: ref(false),
    hasMoreMessages: ref(false),
    loadingMoreMessages: ref(false),
    historyWindowState: ref({ startIndex: 0, totalCount: 0 }),
    sessionPlans: ref([]),
    draftEntry: ref('newChat'),
    draftEntryNonce: ref(0),
    status: ref({ cwd: '/work/local', modelId: 'k2', contextUsage: 0, tokenUsage: { input: 0, output: 0 } }),
    activeTurnError: mockTurnError,
    activeTurnRetry: ref(null),
    activeTurnEnd: mockTurnEnd,
    recentSessionsForWorkspace: () => [],
    activeSessionId: ref(undefined),
    activeSessionWorktree: ref(undefined),
    activeSessionEnvironment: mockEnvironment,
    sessionById: () => undefined,
    loadOlderMessages: vi.fn(),
    reorderQueuedPrompts: vi.fn(),
    editQueuedPrompt: vi.fn(),
    forkFromTurn: vi.fn(),
  }),
}));

vi.mock('../../src/renderer/client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/client/composables')>();
  return {
    ...actual,
    useComposerAutoFocus: vi.fn(),
    useWorkspaceTrust: () => ({
      trustDenied: ref(false),
      trustReadPending: mockTrustReadPending,
      trustRejected: ref(false),
      trustGateOpen: ref(false),
      busy: ref(false),
      trustWorkspace: vi.fn(),
      rejectTrust: vi.fn(),
      gateSubmitForTrust: () => true,
    }),
  };
});

vi.mock('../../src/renderer/markdown', () => ({
  Markdown: { render: () => null },
}));

vi.mock('../../src/renderer/features', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/features')>();
  const stub = { render: () => null };
  return {
    ...actual,
    ChatPane: stub,
    Composer: {
      props: { sessionSubmitBlockedReason: String },
      setup: (props: { sessionSubmitBlockedReason?: string }) => () =>
        h('div', { 'data-test-composer': '' }, props.sessionSubmitBlockedReason),
    },
    ConversationToc: stub,
    KimiCodeWordmark: stub,
    KimiMascotPeek: { setup: (_: unknown, { expose }: { expose: (api: unknown) => void }) => { expose({ playEntrance: vi.fn() }); return () => null; } },
    OpenInMenu: stub,
    WorkspaceRecentSessions: stub,
    WorkspaceTrustDialog: stub,
  };
});

vi.mock('../../src/renderer/components/chat/ChatDock.vue', () => ({
  default: {
    emits: ['toggle-dock-panel'],
    setup(_: unknown, { emit }: { emit: (event: 'toggle-dock-panel', panel: string) => void }) {
      return () => h('div', { class: 'chat-dock' }, [
        h('button', { class: 'dock-pill', 'data-panel': 'todos', onClick: () => emit('toggle-dock-panel', 'todos') }),
        h('button', { class: 'dock-pill', 'data-panel': 'bash', onClick: () => emit('toggle-dock-panel', 'bash') }),
        h('button', { class: 'dock-pill', 'data-panel': 'subagent', onClick: () => emit('toggle-dock-panel', 'subagent') }),
      ]);
    },
  },
}));

import DesktopConversationPane from '../../src/renderer/components/chat/ConversationPane.vue';

let app: App | undefined;
let host: HTMLDivElement | undefined;

beforeEach(() => {
  initClientApi(createFakeKimiWebApi());
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  mockTurns.value = [];
  mockEnvironment.value = 'local';
  mockTrustReadPending.value = false;
  mockTurnEnd.value = null;
  mockTurnError.value = null;
  workspacesStore().workspaces = [];
  workspacesStore().storedActiveWorkspaceId = null;
  useNewSessionEnvironment().reset();
  hostsStore().byId = {};
  hostsStore().loaded = true;
  hostsStore().connecting = {};
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  document.body.innerHTML = '';
});

function sshHost(id: string, extra: Partial<AppHost> = {}): AppHost {
  return { id, host: `${id}.example.test`, status: 'ready', ...extra };
}

function mountPane(component: unknown, props: Record<string, unknown> = {}) {
  const onSelectWorkspace = vi.fn();
  const onAddWorkspace = vi.fn();
  const onInterrupt = vi.fn();
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () =>
      h(component as never, {
        supportsReplyFeedback: false,
        status: { cwd: '/work/local', modelId: 'k2', contextUsage: 0, tokenUsage: { input: 0, output: 0 } },
        working: false,
        onSelectWorkspace,
        onAddWorkspace,
        onInterrupt,
        ...props,
      }),
  });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.provide(ModelDisplayKey, (alias: string | undefined) => alias);
  app.provide(SubagentEffortKey, () => undefined);
  app.mount(host);
  return { el: host, onSelectWorkspace, onAddWorkspace, onInterrupt };
}

const localWs: AppWorkspace = { id: 'ws-local', name: 'local-app', root: '/Users/me/local-app', kind: 'managed', additionalDirs: [], sessionCount: 1 };
const remoteWs: AppWorkspace = { id: 'ws-remote', name: 'trainer', root: '/home/ubuntu/trainer', hostId: 'host-gpu', kind: 'managed', additionalDirs: [], sessionCount: 1 };
const repo: WorkspaceGitBranches = {
  isRepo: true,
  remotes: ['origin'],
  headBranch: 'main',
  dirty: false,
  branches: [{ name: 'main', committedAt: '2026-11-18T00:00:00.000Z', remoteRef: 'origin/main' }],
};

function showProjects(): void {
  workspacesStore().workspaces = [localWs, remoteWs];
  workspacesStore().storedActiveWorkspaceId = 'ws-local';
}

function showLocalProject(): void {
  workspacesStore().workspaces = [localWs];
  workspacesStore().storedActiveWorkspaceId = 'ws-local';
}

function pressEscape(): void {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
}

describe.each([['desktop', DesktopConversationPane]])('%s ConversationPane project picker with SSH hosts', (_platform, Pane) => {
  it('passes the pending project trust reason to the new-session composer only while trust is being checked', async () => {
    showProjects();
    mockTrustReadPending.value = true;
    const { el } = mountPane(Pane);
    await nextTick();
    const composer = () => el.querySelector('[data-test-composer]');
    expect(composer()?.textContent).toBe('正在检查信任状态…');

    mockTrustReadPending.value = false;
    await nextTick();
    expect(composer()?.textContent).toBe('');
  });

  it('lists projects with their host and leaves SSH hosts out of the picker', async () => {
    hostsStore().byId = {
      'host-gpu': sshHost('host-gpu', { name: 'GPU 开发机', host: 'ubuntu@10.0.0.8', status: 'ready' }),
      'host-idle': sshHost('host-idle', { name: '空闲机' }),
    };
    showProjects();

    const { el, onSelectWorkspace } = mountPane(Pane);
    await nextTick();

    el.querySelector<HTMLButtonElement>('.ws-chip')!.click();
    await nextTick();

    const rows = [...el.querySelectorAll<HTMLButtonElement>('.ws-list .ws-row')];
    expect(rows.map((row) => row.querySelector('.ws-name')?.textContent)).toEqual(['local-app', 'trainer']);
    expect(rows[1]?.querySelector('.ui-menu-item__description')?.textContent).toBe('GPU 开发机 · /home/ubuntu/trainer');

    const search = el.querySelector<HTMLInputElement>('.ws-search input')!;
    search.value = '10.0.0.8';
    search.dispatchEvent(new Event('input'));
    await nextTick();

    const filtered = [...el.querySelectorAll<HTMLButtonElement>('.ws-list .ws-row')];
    expect(filtered.map((row) => row.querySelector('.ws-name')?.textContent)).toEqual(['trainer']);
    filtered[0]!.click();
    await nextTick();
    expect(onSelectWorkspace).toHaveBeenCalledExactlyOnceWith('ws-remote');
  });

  it('disables projects whose host failed to connect', async () => {
    hostsStore().byId = {
      'host-gpu': sshHost('host-gpu', { name: 'GPU 开发机', status: 'disconnected', connectError: 'Connection refused' }),
    };
    showProjects();

    const { el, onSelectWorkspace } = mountPane(Pane);
    await nextTick();

    el.querySelector<HTMLButtonElement>('.ws-chip')!.click();
    await nextTick();

    const remoteRow = el.querySelectorAll<HTMLButtonElement>('.ws-list .ws-row')[1]!;
    expect(remoteRow.disabled).toBe(true);
    expect(remoteRow.querySelector('.ui-menu-item__description')?.textContent).toContain('GPU 开发机 · /home/ubuntu/trainer');
    remoteRow.click();
    await nextTick();
    expect(onSelectWorkspace).not.toHaveBeenCalled();
    expect(el.querySelector('.ws-panel')).not.toBeNull();
  });

  it('offers only add project when no project exists, even with an SSH host configured', async () => {
    hostsStore().byId = {
      'host-dev': sshHost('host-dev', { name: 'devbox', host: 'devbox', status: 'ready' }),
    };

    const { el, onAddWorkspace } = mountPane(Pane);
    await nextTick();

    const chip = el.querySelector<HTMLButtonElement>('.ws-chip')!;
    chip.click();
    await nextTick();
    expect(onAddWorkspace).toHaveBeenCalledOnce();
    expect(el.querySelector('.ws-panel')).toBeNull();
  });
});

describe('floating ConversationPane without a conversation', () => {
  it.each(['open', 'collapsed'])('shows only the docked composer when %s, not the new session hero', async (floating) => {
    showProjects();
    const { el } = mountPane(DesktopConversationPane, { floating });
    await nextTick();

    expect(el.querySelector('.chat-dock')).not.toBeNull();
    expect(el.querySelector('.ws-chip')).toBeNull();
    expect(el.querySelector('.empty-hint')).toBeNull();
    expect(el.querySelector('.con')?.classList.contains('transcript-hidden')).toBe(true);
  });
});

describe('floating ConversationPane work pills', () => {
  it.each(['todos', 'bash', 'subagent'])('toggles the %s popover without expanding a collapsed card', async (panel) => {
    const onExpand = vi.fn();
    const { el } = mountPane(DesktopConversationPane, { floating: 'collapsed', onExpand });
    await nextTick();
    el.querySelector<HTMLButtonElement>(`.dock-pill[data-panel="${panel}"]`)!.click();
    await nextTick();
    expect(onExpand).not.toHaveBeenCalled();
    expect(el.querySelector('.con')?.classList.contains('transcript-hidden')).toBe(true);
    el.querySelector<HTMLButtonElement>(`.dock-pill[data-panel="${panel}"]`)!.click();
    await nextTick();
    expect(onExpand).not.toHaveBeenCalled();
    expect(el.querySelector('.con')?.classList.contains('transcript-hidden')).toBe(true);
  });

  it('leaves an open card alone', async () => {
    const onExpand = vi.fn();
    const { el } = mountPane(DesktopConversationPane, { floating: 'open', onExpand });
    await nextTick();
    el.querySelector<HTMLButtonElement>('.dock-pill')!.click();
    await nextTick();
    expect(onExpand).not.toHaveBeenCalled();
  });
});

describe('floating ConversationPane transcript scrollbar', () => {
  it('draws an overlay thumb instead of a native scrollbar that takes width', async () => {
    mockTurns.value = [{ id: 'turn-1' }];
    const { el } = mountPane(DesktopConversationPane, { floating: 'open' });
    await nextTick();
    const pane = el.querySelector<HTMLElement>('.chat-scroll')!;
    expect(el.querySelector('.chat-scroll-thumb')).toBeNull();

    Object.defineProperty(pane, 'clientHeight', { configurable: true, value: 200 });
    Object.defineProperty(pane, 'scrollHeight', { configurable: true, value: 800 });
    pane.scrollTop = 300;
    pane.dispatchEvent(new Event('scroll'));
    await nextTick();

    const thumb = el.querySelector<HTMLElement>('.chat-scroll-thumb')!;
    expect(thumb.classList.contains('visible')).toBe(true);
    expect(thumb.style.height).toBe('50px');
    expect(thumb.style.top).toBe('75px');
  });

  it('keeps the docked pane on its native scrollbar', async () => {
    mockTurns.value = [{ id: 'turn-1' }];
    const { el } = mountPane(DesktopConversationPane);
    await nextTick();
    const pane = el.querySelector<HTMLElement>('.chat-scroll')!;
    Object.defineProperty(pane, 'clientHeight', { configurable: true, value: 200 });
    Object.defineProperty(pane, 'scrollHeight', { configurable: true, value: 800 });
    pane.dispatchEvent(new Event('scroll'));
    await nextTick();
    expect(el.querySelector('.chat-scroll-thumb')).toBeNull();
  });
});

describe('desktop ConversationPane worktree create flow', () => {
  it('places the Environment button right of the project selector and the branch button after it', async () => {
    showLocalProject();
    const store = useNewSessionEnvironment();
    store.branchesByWorkspace = { 'ws-local': { status: 'ready', info: repo } };

    const { el } = mountPane(DesktopConversationPane);
    await nextTick();

    const row = el.querySelector<HTMLElement>('.ws-pill-row')!;
    expect([...row.children].map((child) => child.className.split(' ')[0])).toEqual(['ws-anchor', 'wce']);
    expect(row.querySelector('.wce-chip-name')?.textContent).toBe('本地');
    expect(row.querySelector('.wsb')).toBeNull();

    store.selectEnvironment('worktree');
    await nextTick();
    expect([...row.children].map((child) => child.className.split(' ')[0])).toEqual(['ws-anchor', 'wce', 'wsb']);
    expect(row.querySelector('.wce-chip-name')?.textContent).toBe('工作树');
    expect(row.querySelector('.wsb-chip-name')?.textContent).toBe('main');
  });

  it('hides both buttons when there is no project', async () => {
    const { el } = mountPane(DesktopConversationPane);
    await nextTick();
    expect(el.querySelector('.wce')).toBeNull();
    expect(el.querySelector('.wsb')).toBeNull();
  });

  it('stops worktree creation on a double Esc even though no turn is running', async () => {
    showLocalProject();
    const { onInterrupt } = mountPane(DesktopConversationPane);
    await nextTick();

    pressEscape();
    pressEscape();
    expect(onInterrupt).not.toHaveBeenCalled();

    mockEnvironment.value = 'settingUp';
    await nextTick();
    pressEscape();
    expect(onInterrupt).not.toHaveBeenCalled();
    pressEscape();
    expect(onInterrupt).toHaveBeenCalledTimes(1);
  });
});

describe('desktop ConversationPane blocked first prompt', () => {
  const reason = '当前分支禁止直接提交生产配置，请走审批流程。';

  it('shows the hook-blocked card between the project row and the empty composer', async () => {
    showLocalProject();
    mockTurnEnd.value = { outcome: 'failed', end_reason: 'blocked' };
    mockTurnError.value = { code: 'prompt.blocked', message: reason, endReason: 'blocked' };

    const { el } = mountPane(DesktopConversationPane);
    await nextTick();

    const card = el.querySelector<HTMLElement>('.empty-turn-failed');
    expect(card?.getAttribute('role')).toBe('alert');
    expect(card?.previousElementSibling?.classList.contains('ws-pill-row')).toBe(true);
    expect(card?.nextElementSibling?.hasAttribute('data-test-composer')).toBe(true);
    expect(card?.querySelector('.tf-title')?.textContent).toBe('提示词已被 Hook 拦截');
    expect(card?.querySelector('.tf-sub')?.textContent).toBe(reason);
    expect(card?.querySelector('.tf-meta')?.textContent).toBe('prompt.blocked');
    expect(card?.querySelector('button')).toBeNull();
  });

  it.each([
    ['no ended turn', null, null],
    ['a failed turn that was not blocked', { outcome: 'failed', end_reason: 'error' }, { code: 'provider.api_error', message: 'boom' }],
    ['a completed turn', { outcome: 'completed' }, null],
  ])('keeps the empty state without a card after %s', async (_case, end, error) => {
    showLocalProject();
    mockTurnEnd.value = end;
    mockTurnError.value = error;

    const { el } = mountPane(DesktopConversationPane);
    await nextTick();

    expect(el.querySelector('.turn-failed')).toBeNull();
    expect(el.querySelector('[data-test-composer]')).not.toBeNull();
  });
});
