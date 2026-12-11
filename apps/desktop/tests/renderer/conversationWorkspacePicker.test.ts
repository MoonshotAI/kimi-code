// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App, type Ref } from 'vue';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import type { AppHost, AppWorkspace, WorkspaceGitBranches } from '@moonshot-ai/app-core/api';
import { isPurePreviewFile } from '@moonshot-ai/app-core/lib';
import type { ApprovalBlock, ChatTurn, WorkspaceView } from '@moonshot-ai/app-core/client/types';
import { ModelDisplayKey, SubagentEffortKey } from '@moonshot-ai/app-client/contracts';
import { panelApiKey, type PanelApi, type PanelTabType } from '@moonshot-ai/app-client/panel';
import { hostsStore, workspacesStore } from '@moonshot-ai/app-client/stores';
import { useNewSessionEnvironment } from '@moonshot-ai/app-client/composables';
import { initClientApi } from '../../../../packages/app-client/src/client/api';
import { createFakeKimiWebApi } from '../../../../packages/app-client/src/testing/fakeKimiWebApi';

const mockWorkspacesView = ref<WorkspaceView[]>([]);
const mockActiveWorkspaceId = ref<string | null>(null);
const mockVisibleWorkspace = ref<WorkspaceView | null>(null);
const mockEnvironment = ref<'local' | 'worktree' | 'settingUp' | 'invalid'>('local');
const mockTrustReadPending = ref(false);
const mockTrustGate = vi.fn(() => true);
const mockTurns = ref<ChatTurn[]>([]);
const mockExperimentalFlags = ref<Record<string, boolean>>({});
const mockActiveSessionId = ref<string | undefined>(undefined);
const mockPendingApprovals = ref<Array<{ approvalId: string; block: ApprovalBlock }>>([]);
const mockRespondApproval = vi.fn();
const mockHasMoreMessages = ref(false);
const mockLoadOlderMessages = vi.fn<(sessionId: string) => Promise<void>>();

vi.mock('@moonshot-ai/app-client/client', () => ({
  sessionObservationOptions: () => ({}),
  turnFileChangesFetcher: () => async () => [],
  useKimiWebClient: () => ({
    onboarded: ref(true),
    mainView: ref('chat'),
    dangerousBypassAuth: ref(false),
    turns: mockTurns,
    pendingApprovals: mockPendingApprovals,
    experimentalFlags: mockExperimentalFlags,
    tasks: ref([]),
    todos: ref([]),
    goal: ref(null),
    questions: ref([]),
    turnActive: ref(false),
    isStartingFirstPrompt: ref(false),
    compaction: ref({ state: 'idle' }),
    sessionLoading: ref(false),
    hasMoreMessages: mockHasMoreMessages,
    loadingMoreMessages: ref(false),
    historyWindowState: ref({ startIndex: 0, totalCount: 0 }),
    sessionPlans: ref([]),
    workspacesView: mockWorkspacesView,
    activeWorkspaceId: mockActiveWorkspaceId,
    draftEntry: ref('newChat'),
    draftEntryNonce: ref(0),
    visibleWorkspace: mockVisibleWorkspace,
    status: ref({ cwd: '/work/local', modelId: 'k2', contextUsage: 0, tokenUsage: { input: 0, output: 0 } }),
    activeTurnError: ref(null),
    activeTurnRetry: ref(null),
    activeTurnEnd: ref(null),
    recentSessionsForWorkspace: () => [],
    activeSessionId: mockActiveSessionId,
    activeSessionWorktree: ref(undefined),
    activeSessionEnvironment: mockEnvironment,
    sessionById: () => undefined,
    loadOlderMessages: mockLoadOlderMessages,
    reorderQueuedPrompts: vi.fn(),
    editQueuedPrompt: vi.fn(),
    forkFromTurn: vi.fn(),
    planMode: ref(false),
    planArmed: ref(false),
    pendingTaskCancellations: ref({}),
    respondApproval: mockRespondApproval,
  }),
  getClientApi: () => ({ listWorkspaceDirectory: async () => ({ items: [], truncated: false }) }),
}));

vi.mock('@moonshot-ai/app-client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-client/composables')>();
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
      gateSubmitForTrust: () => mockTrustGate(),
    }),
  };
});

vi.mock('@moonshot-ai/app-markdown', () => ({
  Markdown: { render: () => null },
}));

vi.mock('@moonshot-ai/app-components', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-components')>();
  const stub = { render: () => null };
  return {
    ...actual,
    ChatPane: {
      props: ['turns', 'hasMoreMessages'],
      emits: ['loadOlderMessages'],
      setup: (props: { turns: ChatTurn[]; hasMoreMessages: boolean }, { emit }: { emit: (event: 'loadOlderMessages') => void }) => () => h('div', { 'data-test-chat': '', class: 'chat' }, [
        props.hasMoreMessages ? h('button', { type: 'button', 'aria-label': 'Load older messages', onClick: () => emit('loadOlderMessages') }) : null,
        ...props.turns.map(turn => h('div', { 'data-turn-id': turn.id }, turn.text)),
      ]),
    },
    Composer: {
      props: { sessionSubmitBlockedReason: String, beforeSubmit: Function },
      emits: ['submit'],
      setup(props: { sessionSubmitBlockedReason?: string; beforeSubmit?: () => boolean }, { emit, expose }: { emit: (event: 'submit', payload: unknown) => void; expose: (api: unknown) => void }) {
        const draft = ref('');
        const input = ref<HTMLTextAreaElement | null>(null);
        const submit = () => {
          if (props.sessionSubmitBlockedReason || props.beforeSubmit?.() === false) return;
          emit('submit', { text: draft.value, attachments: [] });
        };
        expose({
          focus: () => input.value?.focus(),
          loadForEdit: (value: string) => { draft.value = value; },
          insertPrompt: (value: string) => { draft.value += value; return true; },
          submit,
          clearAfterDispatch: () => { draft.value = ''; },
          isEmpty: () => draft.value.length === 0,
          anyPopupOpen: false,
        });
        return () => h('form', {
          'data-test-composer': '',
          onSubmit: (event: Event) => {
            event.preventDefault();
            submit();
          },
        }, [
          props.sessionSubmitBlockedReason,
          h('textarea', { ref: input, 'aria-label': 'Test prompt', value: draft.value, onInput: (event: Event) => { draft.value = (event.target as HTMLTextAreaElement).value; } }),
          h('button', { type: 'submit', 'aria-label': 'Send test prompt' }),
        ]);
      },
    },
    ConversationToc: stub,
    KimiCodeWordmark: stub,
    KimiMascotPeek: { setup: (_: unknown, { expose }: { expose: (api: unknown) => void }) => { expose({ playEntrance: vi.fn() }); return () => null; } },
    OpenInMenu: stub,
    WorkspaceRecentSessions: stub,
    WorkspaceTrustDialog: stub,
  };
});

import DesktopConversationPane from '../../src/renderer/components/chat/ConversationPane.vue';
import { useSecurities } from '../../src/renderer/components/securities/useSecurities';

let app: App | undefined;
let host: HTMLDivElement | undefined;

beforeEach(() => {
  initClientApi(createFakeKimiWebApi());
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  mockWorkspacesView.value = [];
  mockActiveWorkspaceId.value = null;
  mockVisibleWorkspace.value = null;
  mockEnvironment.value = 'local';
  mockTrustReadPending.value = false;
  mockTrustGate.mockReset().mockReturnValue(true);
  mockTurns.value = [];
  mockExperimentalFlags.value = {};
  mockActiveSessionId.value = undefined;
  mockPendingApprovals.value = [];
  mockRespondApproval.mockReset();
  mockHasMoreMessages.value = false;
  mockLoadOlderMessages.mockReset().mockResolvedValue(undefined);
  workspacesStore().workspaces = [];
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

function mountPane(component: unknown, options: { panel?: PanelApi; mobile?: boolean; mainView?: Ref<'chat' | 'taskCenter'> } = {}) {
  const onSelectWorkspace = vi.fn();
  const onAddWorkspace = vi.fn();
  const onInterrupt = vi.fn();
  const onSubmit = vi.fn();
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () =>
      h(component as never, {
        supportsReplyFeedback: false,
        status: { cwd: '/work/local', modelId: 'k2', contextUsage: 0, tokenUsage: { input: 0, output: 0 } },
        working: false,
        mobile: options.mobile,
        mainView: options.mainView?.value,
        sessionId: mockActiveSessionId.value,
        onSelectWorkspace,
        onAddWorkspace,
        onInterrupt,
        onSubmit,
      }),
  });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.provide(ModelDisplayKey, (alias: string | undefined) => alias);
  app.provide(SubagentEffortKey, () => undefined);
  if (options.panel !== undefined) app.provide(panelApiKey, options.panel);
  app.mount(host);
  return { el: host, onSelectWorkspace, onAddWorkspace, onInterrupt, onSubmit };
}

it('switches pending approval shortcuts with the active main view', async () => {
  showLocalProject();
  mockActiveSessionId.value = 'session-example';
  mockTurns.value = [{ id: 'example', role: 'user', no: 1, text: 'example' }];
  mockPendingApprovals.value = [{ approvalId: 'pending', block: { kind: 'generic', summary: 'example' } }];
  const mainView = ref<'chat' | 'taskCenter'>('chat');
  const { el } = mountPane(DesktopConversationPane, { mainView });
  await nextTick();
  expect(el.querySelector('.dock-approval')).not.toBeNull();
  mainView.value = 'taskCenter';
  await nextTick();
  const press = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true, cancelable: true }));
  expect(press()).toBe(true);
  expect(mockRespondApproval).not.toHaveBeenCalled();
  mainView.value = 'chat';
  await nextTick();
  expect(press()).toBe(false);
  expect(mockRespondApproval).toHaveBeenCalledExactlyOnceWith('pending', { decision: 'approved', scope: 'session' });
});

const localWs: WorkspaceView = { id: 'ws-local', name: 'local-app', root: '/Users/me/local-app', shortPath: '~/local-app', additionalDirs: [], sessionCount: 1 };
const remoteWs: WorkspaceView = { id: 'ws-remote', name: 'trainer', root: '/home/ubuntu/trainer', shortPath: '/home/ubuntu/trainer', hostId: 'host-gpu', additionalDirs: [], sessionCount: 1 };

const registeredLocalWs: AppWorkspace = { id: 'ws-local', name: 'local-app', root: '/Users/me/local-app', kind: 'managed', additionalDirs: [], sessionCount: 1 };
const repo: WorkspaceGitBranches = {
  isRepo: true,
  remotes: ['origin'],
  headBranch: 'main',
  dirty: false,
  branches: [{ name: 'main', committedAt: '2026-11-18T00:00:00.000Z', remoteRef: 'origin/main' }],
};

function showProjects(): void {
  mockWorkspacesView.value = [localWs, remoteWs];
  mockActiveWorkspaceId.value = 'ws-local';
  mockVisibleWorkspace.value = localWs;
}

function showLocalProject(): void {
  mockWorkspacesView.value = [localWs];
  mockActiveWorkspaceId.value = 'ws-local';
  mockVisibleWorkspace.value = localWs;
  workspacesStore().workspaces = [registeredLocalWs];
}

function pressEscape(): void {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
}

function createPreviewPanel() {
  const expanded = ref(false);
  const tab = ref<{ id: string; type: PanelTabType }>({ id: 'first-file', type: 'file' });
  const target = document.createElement('div');
  document.body.append(target);
  const api: PanelApi = {
    openFile: vi.fn(),
    openAgent: vi.fn(),
    openTurnDiff: vi.fn(),
    openDiff: vi.fn(),
    openBtw: vi.fn(),
    openTerm: vi.fn(),
    isVisible: () => true,
    isExpanded: () => expanded.value,
    activeTabType: () => tab.value.type,
    activeTabPurePreview: () => true,
    pfcHost: () => target,
    togglePanel: vi.fn(),
  };
  return { api, expanded, tab, target };
}

it.each([false, true])('sends a securities recommendation on click with workspace selected %s', async (withWorkspace) => {
  if (withWorkspace) showLocalProject();
  mockExperimentalFlags.value = { securities_workspace: true };
  useSecurities().selectRole('research');
  const { el, onSubmit } = mountPane(DesktopConversationPane);
  await nextTick();
  el.querySelector<HTMLButtonElement>('.home-recommendation')!.click();
  await nextTick();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    text: expect.stringContaining('根据已选行情准备一份晨会简报'),
  }));
  expect(el.querySelector('.securities-context')?.textContent).toContain('晨会简报');
  expect([...el.querySelectorAll('.securities-context button')].map((item) => item.textContent?.trim())).toEqual([
    '新建项目', '插件', '资料库', '证券分析师 · 晨会简报',
  ]);
  expect(el.querySelector('.ws-pill-row')).toBeNull();
  el.querySelector<HTMLButtonElement>('[aria-label="查看工作上下文"]')!.click();
  await nextTick();
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('当前工作台与已添加材料');
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('晨会简报');
});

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

describe('desktop ConversationPane expanded preview conversation', () => {
  it.each([undefined, false, true])('keeps the same draft through preview expansion and file switches with retired flag %s', async (enabled) => {
    showLocalProject();
    mockExperimentalFlags.value = enabled === undefined ? {} : { document_preview: enabled };
    const panel = createPreviewPanel();
    const { el } = mountPane(DesktopConversationPane, { panel: panel.api });
    await nextTick();

    const input = el.querySelector<HTMLTextAreaElement>('textarea[aria-label="Test prompt"]')!;
    input.value = '请检查文档中的表格';
    input.dispatchEvent(new Event('input'));
    await nextTick();

    panel.expanded.value = true;
    await nextTick();
    const launcher = panel.target.querySelector<HTMLButtonElement>('button[aria-label="告诉 Kimi 要做什么"]')!;
    const surface = panel.target.querySelector<HTMLElement>('[role="region"][aria-label="当前对话"]')!;
    expect(panel.target.querySelector('textarea')).toBe(input);
    expect(el.contains(input)).toBe(false);
    expect(document.querySelectorAll('textarea[aria-label="Test prompt"]')).toHaveLength(1);
    expect(surface.style.display).toBe('none');
    expect(launcher.getAttribute('aria-expanded')).toBe('false');

    launcher.click();
    await nextTick();
    expect(surface.getAttribute('data-preview-chat-open')).toBe('true');
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('请检查文档中的表格');

    panel.target.querySelector<HTMLButtonElement>('button[aria-label="收起对话"]')!.click();
    await nextTick();
    expect(surface.style.display).toBe('none');
    expect(document.activeElement).toBe(launcher);
    expect(panel.target.querySelector('textarea')).toBe(input);

    launcher.click();
    await nextTick();
    panel.tab.value = { id: 'second-file', type: 'file' };
    await nextTick();
    expect(panel.target.querySelector('textarea')).toBe(input);
    expect(surface.getAttribute('data-preview-chat-open')).toBe('true');
    panel.tab.value = { id: 'file-browser', type: 'files' };
    await nextTick();
    expect(panel.target.querySelector('textarea')).toBe(input);
    expect(input.value).toBe('请检查文档中的表格');

    panel.expanded.value = false;
    await nextTick();
    expect(el.querySelector('textarea')).toBe(input);
    expect(panel.target.contains(input)).toBe(false);
    expect(input.value).toBe('请检查文档中的表格');
    expect(document.querySelectorAll('textarea[aria-label="Test prompt"]')).toHaveLength(1);
    expect(el.querySelector('[data-preview-chat-open]')).toBeNull();
  });

  it.each<PanelTabType>(['browser', 'term', 'diff', 'turn-diff', 'dashboard', 'agent', 'compaction', 'inspector', 'context'])(
    'keeps the main conversation and draft available in the expanded %s preview', async (type) => {
      showLocalProject();
      mockActiveSessionId.value = 'session-example';
      mockTurns.value = [{ id: 'earlier-reply', role: 'assistant', no: 1, text: '之前的回复' }];
      const panel = createPreviewPanel();
      panel.tab.value = { id: 'other-preview', type };
      const { el, onSubmit } = mountPane(DesktopConversationPane, { panel: panel.api });
      await nextTick();
      const input = el.querySelector<HTMLTextAreaElement>('textarea[aria-label="Test prompt"]')!;
      input.value = '请继续处理当前预览';
      input.dispatchEvent(new Event('input'));
      const chat = el.querySelector('[data-test-chat]');

      panel.expanded.value = true;
      await nextTick();
      const launcher = panel.target.querySelector<HTMLButtonElement>('.preview-chat-launcher');
      expect(launcher).not.toBeNull();
      launcher!.click();
      await nextTick();
      const surface = panel.target.querySelector<HTMLElement>('[data-preview-chat-open="true"]');
      expect(surface).not.toBeNull();
      expect(surface!.querySelector('textarea')).toBe(input);
      expect(surface!.querySelector('[data-test-chat]')).toBe(chat);
      expect(chat?.textContent).toContain('之前的回复');
      expect(input.value).toBe('请继续处理当前预览');
      expect(document.querySelectorAll('textarea[aria-label="Test prompt"]')).toHaveLength(1);
      surface!.querySelector<HTMLButtonElement>('button[aria-label="Send test prompt"]')!.click();
      await nextTick();
      expect(onSubmit).toHaveBeenCalledExactlyOnceWith({ text: '请继续处理当前预览', attachments: [] });

      panel.tab.value = { id: 'file-preview', type: 'file' };
      await nextTick();
      expect(panel.target.querySelector('[data-preview-chat-open="true"]')).toBe(surface);
      panel.tab.value = { id: 'other-preview', type };
      await nextTick();
      expect(panel.target.querySelector('[data-preview-chat-open="true"]')).toBe(surface);
      expect(surface!.querySelector('textarea')).toBe(input);
      expect(input.value).toBe('请继续处理当前预览');
      panel.expanded.value = false;
      await nextTick();
      expect(el.querySelector('textarea')).toBe(input);
      expect(el.querySelector('[data-test-chat]')).toBe(chat);
      expect(input.value).toBe('请继续处理当前预览');
    },
  );

  it('leaves the main conversation outside an expanded side chat', async () => {
    showLocalProject();
    const panel = createPreviewPanel();
    panel.tab.value = { id: 'side-chat', type: 'btw' };
    const { el } = mountPane(DesktopConversationPane, { panel: panel.api });
    await nextTick();
    const input = el.querySelector('textarea');
    panel.expanded.value = true;
    await nextTick();
    expect(panel.target.querySelector('.preview-chat-overlay')).toBeNull();
    expect(panel.target.querySelector('textarea')).toBeNull();
    expect(el.querySelector('textarea')).toBe(input);
  });

  it('sends the preview draft through the existing submit event only after the trust gate permits it', async () => {
    showLocalProject();
    const panel = createPreviewPanel();
    panel.expanded.value = true;
    const { onSubmit } = mountPane(DesktopConversationPane, { panel: panel.api });
    await nextTick();
    panel.target.querySelector<HTMLButtonElement>('button[aria-label="告诉 Kimi 要做什么"]')!.click();
    await nextTick();
    const input = panel.target.querySelector<HTMLTextAreaElement>('textarea[aria-label="Test prompt"]')!;
    input.value = '总结当前文档';
    input.dispatchEvent(new Event('input'));
    await nextTick();

    mockTrustGate.mockReturnValue(false);
    panel.target.querySelector<HTMLButtonElement>('button[aria-label="Send test prompt"]')!.click();
    await nextTick();
    expect(mockTrustGate).toHaveBeenCalledOnce();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(input.value).toBe('总结当前文档');

    mockTrustGate.mockReturnValue(true);
    panel.target.querySelector<HTMLButtonElement>('button[aria-label="Send test prompt"]')!.click();
    await nextTick();
    expect(mockTrustGate).toHaveBeenCalledTimes(2);
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({ text: '总结当前文档', attachments: [] });
  });

  it('keeps the normal composer when the pane is mobile', async () => {
    showLocalProject();
    const panel = createPreviewPanel();
    panel.expanded.value = true;
    const { el } = mountPane(DesktopConversationPane, { panel: panel.api, mobile: true });
    await nextTick();
    expect(el.querySelector('textarea[aria-label="Test prompt"]')).not.toBeNull();
    expect(panel.target.querySelector('textarea')).toBeNull();
    expect(document.querySelector('.preview-chat-overlay')).toBeNull();
    expect(document.querySelectorAll('textarea[aria-label="Test prompt"]')).toHaveLength(1);
  });

  it.each<{ path: string; mime: string; flags: Record<string, boolean> }>([
    { path: '/work/clip.mp4', mime: 'video/mp4', flags: {} },
    { path: '/work/recording.mp3', mime: 'audio/mpeg', flags: { document_preview: false } },
    { path: '/work/recording', mime: 'audio/wav', flags: {} },
  ])('keeps the same composer in the expanded $path conversation without an opt-in', async ({ path, mime, flags }) => {
    showLocalProject();
    mockExperimentalFlags.value = flags;
    mockActiveSessionId.value = 'session-example';
    mockTurns.value = [{ id: 'existing-message', role: 'user', no: 1, text: '检查这个文件' }];
    const panel = createPreviewPanel();
    panel.api.activeTabPurePreview = () => isPurePreviewFile(path, mime);
    const { el, onSubmit } = mountPane(DesktopConversationPane, { panel: panel.api });
    await nextTick();
    const input = el.querySelector<HTMLTextAreaElement>('textarea[aria-label="Test prompt"]')!;
    input.value = '继续处理媒体文件';
    input.dispatchEvent(new Event('input'));
    panel.expanded.value = true;
    await nextTick();

    expect(panel.target.querySelector('textarea')).toBe(input);
    expect(el.contains(input)).toBe(false);
    expect(panel.target.querySelector('.preview-chat-overlay')).not.toBeNull();
    expect(input.value).toBe('继续处理媒体文件');
    panel.target.querySelector<HTMLButtonElement>('button[aria-label="告诉 Kimi 要做什么"]')!.click();
    await nextTick();
    expect(panel.target.querySelector('[data-preview-chat-open="true"] textarea')).toBe(input);
    panel.target.querySelector<HTMLButtonElement>('button[aria-label="Send test prompt"]')!.click();
    await nextTick();
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({ text: '继续处理媒体文件', attachments: [] });

    mockExperimentalFlags.value = { document_preview: true };
    await nextTick();
    expect(panel.target.querySelector('[data-preview-chat-open="true"] textarea')).toBe(input);
    expect(document.querySelectorAll('textarea[aria-label="Test prompt"]')).toHaveLength(1);

    mockExperimentalFlags.value = { document_preview: false };
    await nextTick();
    expect(panel.target.querySelector('textarea')).toBe(input);
    expect(panel.target.querySelector('[data-preview-chat-open="true"] textarea')).toBe(input);
    panel.expanded.value = false;
    await nextTick();
    expect(el.querySelector('textarea')).toBe(input);
    expect(input.value).toBe('继续处理媒体文件');
  });

  it('shows all loaded conversation history without replacing the chat or composer', async () => {
    showLocalProject();
    mockActiveSessionId.value = 'session-example';
    mockTurns.value = [
      { id: 'earlier-user', role: 'user', no: 1, text: '先看摘要' },
      { id: 'earlier-reply', role: 'assistant', no: 1, text: '这是摘要' },
      { id: 'current-user', role: 'user', no: 2, text: '检查表格' },
      { id: 'current-reply', role: 'assistant', no: 2, text: '正在检查' },
      { id: 'current-steer', role: 'user', no: 2, text: '也检查总计', steered: true, steerPhase: 'injected' },
      { id: 'continued-reply', role: 'assistant', no: 2, text: '总计正确' },
    ];
    const panel = createPreviewPanel();
    const { el } = mountPane(DesktopConversationPane, { panel: panel.api });
    await nextTick();
    const chat = el.querySelector('[data-test-chat]')!;
    const input = el.querySelector<HTMLTextAreaElement>('textarea[aria-label="Test prompt"]')!;
    input.value = '下一步检查幻灯片';
    input.dispatchEvent(new Event('input'));
    await nextTick();

    panel.expanded.value = true;
    await nextTick();
    panel.target.querySelector<HTMLButtonElement>('button[aria-label="告诉 Kimi 要做什么"]')!.click();
    await nextTick();
    expect(panel.target.querySelector('[data-test-chat]')).toBe(chat);
    expect(panel.target.querySelector('textarea')).toBe(input);
    expect([...chat.querySelectorAll('[data-turn-id]')].map(turn => turn.getAttribute('data-turn-id'))).toEqual([
      'earlier-user', 'earlier-reply', 'current-user', 'current-reply', 'current-steer', 'continued-reply',
    ]);

    mockTurns.value.push({ id: 'streamed-reply', role: 'assistant', no: 2, text: '进一步核对中' });
    await nextTick();
    expect(chat.textContent).toContain('进一步核对中');
    expect(chat.querySelector('[data-turn-id="current-reply"]')?.textContent).toBe('正在检查');

    panel.expanded.value = false;
    await nextTick();
    expect(el.querySelector('[data-test-chat]')).toBe(chat);
    expect(el.querySelector('textarea')).toBe(input);
    expect(input.value).toBe('下一步检查幻灯片');
    expect([...chat.querySelectorAll('[data-turn-id]')].map(turn => turn.getAttribute('data-turn-id'))).toEqual(mockTurns.value.map(turn => turn.id));
  });

  it('loads older messages through the existing session client and keeps subsequent replies visible in the preview', async () => {
    showLocalProject();
    mockActiveSessionId.value = 'session-example';
    mockHasMoreMessages.value = true;
    mockTurns.value = [
      { id: 'current-user', role: 'user', no: 2, text: '检查表格' },
      { id: 'current-reply', role: 'assistant', no: 2, text: '正在检查' },
    ];
    mockLoadOlderMessages.mockImplementation(async () => {
      mockTurns.value = [
        { id: 'earlier-user', role: 'user', no: 1, text: '先看摘要' },
        { id: 'earlier-reply', role: 'assistant', no: 1, text: '这是摘要' },
        ...mockTurns.value,
      ];
      mockHasMoreMessages.value = false;
    });
    const panel = createPreviewPanel();
    panel.expanded.value = true;
    mountPane(DesktopConversationPane, { panel: panel.api });
    await nextTick();
    panel.target.querySelector<HTMLButtonElement>('button[aria-label="告诉 Kimi 要做什么"]')!.click();
    await nextTick();
    const chat = panel.target.querySelector('[data-test-chat]')!;
    const loadMore = chat.querySelector<HTMLButtonElement>('button[aria-label="Load older messages"]');
    expect(loadMore).not.toBeNull();
    loadMore!.click();
    await nextTick();

    expect(mockLoadOlderMessages).toHaveBeenCalledExactlyOnceWith('session-example');
    expect([...chat.querySelectorAll('[data-turn-id]')].map(turn => turn.getAttribute('data-turn-id'))).toEqual([
      'earlier-user', 'earlier-reply', 'current-user', 'current-reply',
    ]);
    expect(chat.querySelector('button[aria-label="Load older messages"]')).toBeNull();
    mockTurns.value.find(turn => turn.id === 'current-reply')!.text = '表格检查完成';
    mockTurns.value.push({ id: 'continued-reply', role: 'assistant', no: 2, text: '进一步核对中' });
    await nextTick();
    expect(panel.target.querySelector('[data-test-chat]')).toBe(chat);
    expect(chat.querySelector('[data-turn-id="earlier-reply"]')?.textContent).toBe('这是摘要');
    expect(chat.querySelector('[data-turn-id="current-reply"]')?.textContent).toBe('表格检查完成');
    expect(chat.querySelector('[data-turn-id="continued-reply"]')?.textContent).toBe('进一步核对中');
  });

  it.each(['file', 'browser', 'term'] as const)('automatically reveals a pending approval in the %s preview and keeps the draft after it is resolved', async (type) => {
    showLocalProject();
    mockActiveSessionId.value = 'session-example';
    mockTurns.value = [{ id: 'current-user', role: 'user', no: 1, text: '更新文档' }];
    const panel = createPreviewPanel();
    panel.tab.value = { id: 'approval-preview', type };
    const { el } = mountPane(DesktopConversationPane, { panel: panel.api });
    await nextTick();
    const input = el.querySelector<HTMLTextAreaElement>('textarea[aria-label="Test prompt"]')!;
    input.value = '继续检查附件';
    input.dispatchEvent(new Event('input'));
    panel.expanded.value = true;
    await nextTick();
    const surface = panel.target.querySelector<HTMLElement>('[role="region"][aria-label="当前对话"]')!;
    expect(surface.style.display).toBe('none');

    mockPendingApprovals.value = [{ approvalId: 'approval-example', block: { kind: 'generic', summary: '允许更新示例文档' } }];
    await nextTick();
    expect(surface.getAttribute('data-preview-chat-open')).toBe('true');
    expect(surface.querySelector('[role="status"]')?.textContent).toBe('等待你处理');
    expect(surface.querySelector('.dock-approval')?.textContent).toContain('允许更新示例文档');
    expect(surface.querySelector<HTMLButtonElement>('button[aria-label="收起对话"]')!.disabled).toBe(true);
    expect(panel.target.querySelector('textarea[aria-label="Test prompt"]')).toBe(input);
    expect(input.value).toBe('继续检查附件');

    surface.querySelector<HTMLButtonElement>('.dock-approval button.amain')!.click();
    await nextTick();
    expect(mockRespondApproval).toHaveBeenCalledExactlyOnceWith('approval-example', { decision: 'approved' });

    mockPendingApprovals.value = [];
    await nextTick();
    expect(surface.getAttribute('data-preview-chat-open')).toBe('true');
    expect(surface.querySelector('.dock-approval')).toBeNull();
    expect(surface.querySelector<HTMLButtonElement>('button[aria-label="收起对话"]')!.disabled).toBe(false);
    expect(panel.target.querySelector('textarea[aria-label="Test prompt"]')).toBe(input);
    expect(input.closest<HTMLElement>('[data-test-composer]')!.style.display).not.toBe('none');
    expect(input.value).toBe('继续检查附件');
  });
});
