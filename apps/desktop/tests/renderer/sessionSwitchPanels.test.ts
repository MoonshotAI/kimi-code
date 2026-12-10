// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { buildWholeFileDiffLines, type ChatTurn } from '@moonshot-ai/app-core/client';
import type { FilePreviewPanelPreview, FilePreviewPanelTree } from '@moonshot-ai/app-components';
import { FetchTurnFileContentKey, ModelDisplayKey, SubagentEffortKey } from '@moonshot-ai/app-client/contracts';
import { panelApiKey } from '@moonshot-ai/app-client/panel';
import { usePanelTabs } from '@moonshot-ai/app-client/composables';
import { sessionsStore, workspacesStore } from '@moonshot-ai/app-client/stores';
import { initClientApi, resetClientApi } from '../../../../packages/app-client/src/client/api';
import { createFakeKimiWebApi } from '../../../../packages/app-client/src/testing/fakeKimiWebApi';

const mocks = vi.hoisted(() => ({
  client: null as unknown,
  agentMounts: 0,
  syncBounds: (() => {}) as () => void,
}));

vi.mock('@moonshot-ai/app-client/client', () => ({
  sessionObservationOptions: () => ({}),
  turnFileChangesFetcher: () => async () => [],
  useKimiWebClient: () => mocks.client,
}));

vi.mock('../../src/renderer/lib/browserOverlayMenu', () => ({
  registerBrowserOverlayMenu: () => ({ available: false, open: ref(false), close() {}, refresh() {}, toggle() {} }),
}));

vi.mock('../../src/renderer/composables/useNativeTerminal', () => ({
  useNativeTerminal: () => ({
    available: false,
    open: ref(false),
    allTabs: ref([]),
    inspect: () => ({}),
    panelTabOf: () => undefined,
    toggle: vi.fn(),
  }),
}));

vi.mock('../../src/renderer/components/chat/ChatDock.vue', () => ({
  default: { render: () => h('div', { class: 'chat-dock' }) },
}));

vi.mock('../../src/renderer/components/panel/PanelTabBar.vue', () => ({
  default: { render: () => h('div', { class: 'panel-tab-bar' }) },
}));

vi.mock('../../src/renderer/components/browser/PanelBrowserTab.vue', async () => {
  const { h } = await import('vue');
  return {
    default: {
      inheritAttrs: false,
      setup(_props: unknown, { expose }: { expose: (exposed: Record<string, unknown>) => void }) {
        expose({ syncBoundsNow: () => mocks.syncBounds(), navigateTo: async () => {}, focusAddress: async () => {}, reload: async () => {} });
        return () => h('div', { class: 'test-browser' });
      },
    },
  };
});

vi.mock('@moonshot-ai/app-markdown', () => ({
  Markdown: { render: () => null },
}));

vi.mock('@moonshot-ai/app-components', async (importOriginal) => {
  const { h, onMounted, ref } = await import('vue');
  return {
  ...(await importOriginal<typeof import('@moonshot-ai/app-components')>()),
  FilePreviewPanel: {
    props: ['preview', 'tree'],
    setup(props: { preview: FilePreviewPanelPreview; tree: FilePreviewPanelTree }) {
      const page = ref(1);
      return () => h('div', { class: 'test-file-preview', 'data-path': props.preview.file?.path, 'data-active': props.preview.active, 'data-line': props.preview.line, 'data-document-mime': props.preview.documentBlob?.type }, [
        h('div', { class: 'file-content' }, props.preview.file?.content ?? ''),
        h('div', { class: 'refresh-error' }, props.preview.refreshError ?? ''),
        h('button', { class: 'reopen-file', onClick: () => props.tree.onSelectFile(props.tree.selectedPath!) }, 'reopen'),
        h('button', { class: 'next-page', onClick: () => { page.value += 1; } }, String(page.value)),
        h('button', { class: 'next-file', onClick: () => props.tree.onSelectFile('second.mp4') }, 'second.mp4'),
        h('button', { class: 'first-file', onClick: () => props.tree.onSelectFile('first.mp4') }, 'first.mp4'),
        h('button', { class: 'close-file', onClick: props.preview.onClose }, 'close'),
        h('button', { class: 'open-external', onClick: props.preview.onOpenExternal }, 'open'),
      ]);
    },
  },
  AgentPanel: {
    setup() {
      onMounted(() => { mocks.agentMounts += 1; });
      const expanded = ref(false);
      return () => h('button', {
        class: 'test-agent-panel',
        'data-expanded': String(expanded.value),
        onClick: () => { expanded.value = !expanded.value; },
      });
    },
  },
  ChatPane: { render: () => h('div', { class: 'chat' }) },
  Composer: { render: () => null },
  ConversationToc: { render: () => null },
  KimiMascotPeek: { render: () => null },
  OpenInMenu: { render: () => null },
  WorkspaceRecentSessions: { render: () => null },
  WorkspaceTrustDialog: { render: () => null },
  };
});

vi.mock('@moonshot-ai/app-client/composables', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@moonshot-ai/app-client/composables')>()),
  useComposerAutoFocus: vi.fn(),
  useEscInterrupt: () => ({ armed: ref(false), press: vi.fn(), reset: vi.fn() }),
  useWorkspaceTrust: () => ({
    trustDenied: ref(false),
    trustReadPending: ref(false),
    trustRejected: ref(false),
    trustGateOpen: ref(false),
    busy: ref(false),
    trustWorkspace: vi.fn(),
    rejectTrust: vi.fn(),
    gateSubmitForTrust: () => true,
  }),
}));

import ConversationPane from '../../src/renderer/components/chat/ConversationPane.vue';
import PanelTabs from '../../src/renderer/components/panel/PanelTabs.vue';
import { useLayoutMotion } from '../../src/renderer/composables/useLayoutMotion';
import appSource from '../../src/renderer/App.vue?raw';
import chatHeaderSource from '../../src/renderer/components/chat/ChatHeader.vue?raw';

class TestWorker {
  onmessage: ((event: { data: { lines: ReturnType<typeof buildWholeFileDiffLines> } }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  terminate = vi.fn();
  postMessage(input: { before: string; after: string }): void {
    const lines = buildWholeFileDiffLines(input.before, input.after, () => {}, 20_000);
    queueMicrotask(() => this.onmessage?.({ data: { lines } }));
  }
}

let app: App | undefined;
let host: HTMLDivElement | undefined;
let activeSessionId: ReturnType<typeof ref<string | null>>;
let turns: ReturnType<typeof ref<ChatTurn[]>>;
let animationFrames: Map<number, FrameRequestCallback>;
let syncBounds: ReturnType<typeof vi.fn<() => void>>;
let nextFrameId: number;

function setViewportWidth(width: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
}

function finishPanelSlide(target: Element): void {
  const event = new Event('transitionend', { bubbles: true });
  Object.defineProperty(event, 'propertyName', { value: 'width' });
  target.dispatchEvent(event);
}

async function flushAnimationFrame(): Promise<void> {
  const pending = [...animationFrames.values()];
  animationFrames.clear();
  for (const cb of pending) cb(0);
  await nextTick();
}

async function settleTransitions(): Promise<void> {
  await flushAnimationFrame();
  await flushAnimationFrame();
  await flushAnimationFrame();
}

function createMockClient() {
  activeSessionId = ref<string | null>('session-a');
  turns = ref<ChatTurn[]>([{ id: 'turn-1', role: 'user', text: 'hello', sessionId: 'session-a' } as ChatTurn]);
  const status = ref({ cwd: '/repo', modelId: 'k2', ctxUsed: 1000, ctxMax: 10000 });
  return {
    turns,
    status,
    experimentalFlags: ref<Record<string, boolean>>({}),
    getFileDownloadUrl: vi.fn(() => '/download'),
    getFsHome: vi.fn(async () => ({ home: '/home/example', recentRoots: [] })),
    createWorkspaceFileMediaSource: vi.fn(async (path: string) => ({ url: `https://example.test/media/${path}`, mime: 'video/mp4', size: 100, release: vi.fn(async () => {}) })),
    createHostFileMediaSource: vi.fn(),
    readHostFileContent: vi.fn(),
    readFileContent: vi.fn(),
    readHostFileBlob: vi.fn(async () => new Blob(['%PDF-test'], { type: 'application/pdf' })),
    readWorkspaceFileBlob: vi.fn(async () => new Blob(['%PDF-test'], { type: 'application/pdf' })),
    openWorkspaceFile: vi.fn(async () => true),
    revealWorkspaceFile: vi.fn(async () => true),
    activeSessionId,
    mainView: ref('chat'),
    openDashboard: vi.fn(),
    activeWorkspaceId: ref<string | null>('ws-1'),
    activeAppTasks: ref([]),
    pendingApprovals: ref([]),
    tasks: ref([]),
    todos: ref([]),
    goal: ref(null),
    sessionPlans: ref({}),
    questions: ref([]),
    turnActive: ref(false),
    isStartingFirstPrompt: ref(false),
    sessionLoading: ref(false),
    compaction: ref(null),
    hasMoreMessages: ref(false),
    loadingMoreMessages: ref(false),
    workspacesView: ref([]),
    draftEntry: ref('newChat'),
    draftEntryNonce: ref(0),
    visibleWorkspace: ref(null),
    activeSessionArchived: ref(false),
    activeSessionWorktree: ref(undefined),
    activeSessionEnvironment: ref('local'),
    activeTurnError: ref(null),
    activeTurnRetry: ref(null),
    activeTurnEnd: ref(null),
    activity: ref('idle'),
    selectedDiffPath: ref(null),
    selectedDiffRoot: ref(undefined),
    fileDiffLoadStartedSeq: ref(0),
    fileDiffLoadedSeq: ref(0),
    auxiliaryConversations: {
      getEntry: () => undefined,
      activate: vi.fn(),
      deactivate: vi.fn(),
      loadOlder: vi.fn(),
    },
    recentSessionsForWorkspace: () => [],
    sideChatTargetsOfSession: () => [],
    sideChatRunningOf: () => false,
    sideChatSendingOf: () => false,
    sideChatTurnsOf: () => [],
    sideChatTurnErrorOf: () => null,
    getDraftPromotion: () => null,
    loadOlderMessages: vi.fn(),
    loadFileDiff: vi.fn(async () => {}),
    clearFileDiff: vi.fn(),
    reorderQueue: vi.fn(),
    unqueue: vi.fn(),
    forkSession: vi.fn(),
    respondQuestion: vi.fn(),
    respondApproval: vi.fn(),
  };
}

beforeEach(() => {
  localStorage.clear();
  initClientApi(createFakeKimiWebApi());
  vi.stubGlobal('Worker', TestWorker);
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  animationFrames = new Map();
  nextFrameId = 0;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    nextFrameId += 1;
    animationFrames.set(nextFrameId, cb);
    return nextFrameId;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { animationFrames.delete(id); });
  document.elementFromPoint = () => null;
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList.contains('con') ? 560 : 0;
    },
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const width = this.classList.contains('harness') ? 1200 : this.classList.contains('con') ? 560 : 0;
    return { top: 0, bottom: 0, left: 0, right: width, width, height: 0, x: 0, y: 0, toJSON() {} };
  });
  mocks.client = createMockClient();
  mocks.agentMounts = 0;
  syncBounds = vi.fn();
  mocks.syncBounds = syncBounds;
  setViewportWidth(1600);
  sessionsStore().setSessions([]);
  workspacesStore().workspaces = [];
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  vi.restoreAllMocks();
  workspacesStore().workspaces = [];
  workspacesStore().storedActiveWorkspaceId = null;
  resetClientApi();
  vi.unstubAllGlobals();
  delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  setViewportWidth(1024);
});

function mountShell(options: { withPanelTabs?: boolean; fetchContent?: (turnId: number, path: string, phase: 'start' | 'end', sessionId?: string) => Promise<{ version: number; content: string }> }) {
  host = document.createElement('div');
  document.body.append(host);
  let panel!: ReturnType<typeof usePanelTabs>;
  const client = mocks.client as ReturnType<typeof createMockClient>;
  app = createApp({
    setup() {
      panel = usePanelTabs({ client: client as never, fileRoot: ref('/repo'), sideWidth: ref(240), t: (key: string) => key });
      const motion = useLayoutMotion({
        mobile: ref(false),
        sidebarCollapsed: ref(false),
        panelVisible: panel.panelVisible,
        panelExpanded: panel.panelExpanded,
        panelMotion: panel.panelMotion,
        terminalContext: ref('session-a'),
        terminalOpen: ref(false),
        sidebarElement: () => null,
        panelElement: () => host?.querySelector('.global-preview'),
        terminalElement: () => null,
      });
      return () => h('div', { class: 'harness', onTransitionend: motion.onTransitionEnd }, [
        h(ConversationPane, {
          sessionId: activeSessionId.value ?? undefined,
          supportsReplyFeedback: false,
          status: client.status.value as never,
          rightPanelOpen: panel.panelVisible.value,
          conversationWidth: panel.conversationWidth.value,
          layoutMoving: motion.layoutMoving.value,
          mainView: 'chat',
          panelTabs: panel.panelTabs.value,
          availableTabs: [],
        }),
        options.withPanelTabs
          ? h(PanelTabs, {
              panel,
              layoutMoving: motion.layoutMoving.value,
              canOpenTerm: false,
              canOpenBrowser: false,
              browserOccluded: false,
              onOpenMedia: vi.fn(),
              onOpenBtw: vi.fn(),
              onOpenTerm: vi.fn(),
              onQuoteAction: vi.fn(),
            })
          : null,
      ]);
    },
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(panelApiKey, undefined);
  app.provide(ModelDisplayKey, (alias: string | undefined) => alias);
  app.provide(SubagentEffortKey, () => undefined);
  if (options.fetchContent) app.provide(FetchTurnFileContentKey, options.fetchContent);
  app.mount(host);
  return { panel, host };
}

describe('session switch panel transitions', () => {
  it('opens the current project dashboard from the right panel launcher while keeping the conversation visible', async () => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
    const card = { workspaceId: 'ws-1', cardId: 'project-one-card' };
    const listMarketCards = vi.fn(async () => [card]);
    const getMarketCard = vi.fn(async () => card);
    initClientApi(createFakeKimiWebApi({ listMarketCards, getMarketCard }));
    workspacesStore().workspaces = [
      { id: 'ws-1', root: '/repo', name: 'Project One', kind: 'managed', additionalDirs: [], sessionCount: 1 },
      { id: 'ws-2', root: '/other', name: 'Project Two', kind: 'managed', additionalDirs: [], sessionCount: 1 },
    ];
    workspacesStore().storedActiveWorkspaceId = 'ws-1';
    const client = mocks.client as ReturnType<typeof createMockClient>;
    const { panel, host } = mountShell({ withPanelTabs: true });
    panel.showPanel();
    await nextTick();

    const entry = [...host.querySelectorAll<HTMLButtonElement>('.pl [role="button"]')].find(button => button.textContent?.trim() === 'Dashboard');
    expect(entry).toBeDefined();
    entry!.click();

    await vi.waitFor(() => expect(host.querySelector('[data-workspace-id="ws-1"][data-card-id="project-one-card"]')).not.toBeNull());
    expect(panel.activeTab.value?.type).toBe('dashboard');
    expect(host.querySelector('.chat')).not.toBeNull();
    expect(listMarketCards).toHaveBeenCalledExactlyOnceWith('ws-1', { signal: expect.any(AbortSignal) });
    expect(host.querySelector('[data-workspace-id="ws-2"]')).toBeNull();
    host.querySelector<HTMLButtonElement>('.card-body')!.click();
    await vi.waitFor(() => expect(host.querySelector('.detail-content')).not.toBeNull());
    expect(getMarketCard).toHaveBeenCalledExactlyOnceWith('ws-1', 'project-one-card', { signal: expect.any(AbortSignal) });
    expect(client.mainView.value).toBe('chat');
    expect(client.openDashboard).not.toHaveBeenCalled();
    expect(activeSessionId.value).toBe('session-a');
  });

  it('retargets the same right-panel tab to an exact card and can reopen it after returning to the project list', async () => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
    const cards = ['one', 'two'].map(cardId => ({ workspaceId: 'ws-1', cardId }));
    const getMarketCard = vi.fn(async (_workspaceId: string, cardId: string) => cards.find(card => card.cardId === cardId)!);
    initClientApi(createFakeKimiWebApi({ listMarketCards: async () => cards, getMarketCard }));
    workspacesStore().workspaces = [{ id: 'ws-1', root: '/repo', name: 'Project One', kind: 'managed', additionalDirs: [], sessionCount: 1 }];
    workspacesStore().storedActiveWorkspaceId = 'ws-1';
    const { panel, host } = mountShell({ withPanelTabs: true });
    const tab = panel.openTab('dashboard', { workspaceId: 'ws-1', cardId: 'one' });
    await vi.waitFor(() => expect(host.querySelector('.detail .facts header strong')?.textContent).toBe('one'));
    panel.openTab('dashboard', { workspaceId: 'ws-1', cardId: 'two' });
    await vi.waitFor(() => expect(host.querySelector('.detail .facts header strong')?.textContent).toBe('two'));
    expect(panel.activeTabId.value).toBe(tab.id);
    expect(panel.panelTabs.value).toHaveLength(1);
    host.querySelector<HTMLButtonElement>('.detail-content > button')!.click();
    await nextTick();
    expect(panel.activeTab.value?.payload).toEqual({ workspaceId: 'ws-1' });
    expect(host.querySelector('.detail')).toBeNull();
    panel.openTab('dashboard', { workspaceId: 'ws-1', cardId: 'two' });
    await vi.waitFor(() => expect(host.querySelector('.detail .facts header strong')?.textContent).toBe('two'));
    expect(panel.activeTabId.value).toBe(tab.id);
    expect(activeSessionId.value).toBe('session-a');
    expect(host.querySelector('.chat')).not.toBeNull();
  });

  it.each([undefined, false])('loads document previews with retired host flag %s', async (enabled) => {
    workspacesStore().workspaces = [{ id: 'ws-1', root: '/repo', name: 'repo', kind: 'managed', additionalDirs: [], sessionCount: 1 }];
    workspacesStore().storedActiveWorkspaceId = 'ws-1';
    const client = mocks.client as ReturnType<typeof createMockClient>;
    client.experimentalFlags.value = enabled === undefined ? {} : { document_preview: enabled };
    const { panel, host } = mountShell({ withPanelTabs: true });

    panel.openFilePreview({ path: '/repo/report.pdf' });

    await vi.waitFor(() => expect(host.querySelector('[data-path="report.pdf"]')?.getAttribute('data-document-mime')).toBe('application/pdf'));
    expect(client.readWorkspaceFileBlob).toHaveBeenCalledOnce();
    expect(client.readFileContent).not.toHaveBeenCalled();
  });

  it('deactivates media previews on the global dashboard and retains their tab and reading position', async () => {
    workspacesStore().workspaces = [{ id: 'ws-1', root: '/repo', name: 'repo', kind: 'managed', additionalDirs: [], sessionCount: 1 }];
    workspacesStore().storedActiveWorkspaceId = 'ws-1';
    const client = mocks.client as ReturnType<typeof createMockClient>;
    const { panel, host } = mountShell({ withPanelTabs: true });
    panel.openFilePreview({ path: '/repo/first.mp4' });
    await vi.waitFor(() => expect(host.querySelector('[data-path="first.mp4"]')).not.toBeNull());
    const preview = host.querySelector<HTMLElement>('[data-path="first.mp4"]')!;
    const tabId = panel.activeTabId.value;
    preview.querySelector<HTMLButtonElement>('.next-page')!.click();
    expect(preview.dataset.active).toBe('true');

    client.mainView.value = 'dashboard';
    await nextTick();

    expect(preview.dataset.active).toBe('false');
    expect(panel.activeTabId.value).toBe(tabId);
    expect(panel.panelTabs.value).toHaveLength(1);
    const source = await client.createWorkspaceFileMediaSource.mock.results[0]!.value;
    expect(source.release).not.toHaveBeenCalled();

    client.mainView.value = 'chat';
    await nextTick();

    expect(host.querySelector('[data-path="first.mp4"]')).toBe(preview);
    expect(preview.dataset.active).toBe('true');
    expect(preview.querySelector('.next-page')?.textContent).toBe('2');
    expect(client.createWorkspaceFileMediaSource).toHaveBeenCalledOnce();
  });

  it('keeps each opened file and its reading position when switching tabs and releases the closed preview', async () => {
    workspacesStore().workspaces = [{ id: 'ws-1', root: '/repo', name: 'repo', kind: 'managed', additionalDirs: [], sessionCount: 1 }];
    workspacesStore().storedActiveWorkspaceId = 'ws-1';
    const { panel, host } = mountShell({ withPanelTabs: true });
    panel.openFilePreview({ path: '/repo/first.mp4' });
    await vi.waitFor(() => expect(host.querySelector('[data-path="first.mp4"]')).not.toBeNull());
    const first = host.querySelector<HTMLElement>('[data-path="first.mp4"]')!;
    const firstTabId = panel.activeTabId.value!;
    first.querySelector<HTMLButtonElement>('.next-page')!.click();
    first.querySelector<HTMLButtonElement>('.next-file')!.click();
    await vi.waitFor(() => expect(host.querySelector('[data-path="second.mp4"]')).not.toBeNull());
    const second = host.querySelector<HTMLElement>('[data-path="second.mp4"]')!;

    expect(panel.panelTabs.value.map(tab => tab.title)).toEqual(['first.mp4', 'second.mp4']);
    expect(first.style.display).toBe('none');
    expect(first.dataset.active).toBe('false');
    panel.activateTab(firstTabId);
    await nextTick();

    expect(host.querySelector('[data-path="first.mp4"]')).toBe(first);
    expect(first.querySelector('.next-page')?.textContent).toBe('2');
    expect(first.dataset.active).toBe('true');
    const client = mocks.client as ReturnType<typeof createMockClient>;
    expect(client.createWorkspaceFileMediaSource).toHaveBeenCalledTimes(2);
    const firstSource = await client.createWorkspaceFileMediaSource.mock.results[0]!.value;
    expect(firstSource.release).not.toHaveBeenCalled();
    first.querySelector<HTMLButtonElement>('.open-external')!.click();
    expect(client.openWorkspaceFile).toHaveBeenCalledWith('first.mp4', undefined);
    expect(panel.panelTabs.value).toHaveLength(2);
    first.querySelector<HTMLButtonElement>('.close-file')!.click();
    await nextTick();

    expect(host.querySelector('[data-path="first.mp4"]')).toBeNull();
    expect(second.dataset.active).toBe('true');
    expect(firstSource.release).toHaveBeenCalledOnce();
  });

  it.each([undefined, false, true])('keeps new file-tree tabs with retired document preview flag %s', async (enabled) => {
    workspacesStore().workspaces = [{ id: 'ws-1', root: '/repo', name: 'repo', kind: 'managed', additionalDirs: [], sessionCount: 1 }];
    workspacesStore().storedActiveWorkspaceId = 'ws-1';
    const client = mocks.client as ReturnType<typeof createMockClient>;
    client.experimentalFlags.value = enabled === undefined ? {} : { document_preview: enabled };
    client.readFileContent.mockImplementation(async (path: string) => ({ path, content: path, encoding: 'utf-8', mime: 'text/plain', isBinary: false, size: path.length }));
    const { panel, host } = mountShell({ withPanelTabs: true });
    panel.openFilePreview({ path: 'notes.txt' });
    await vi.waitFor(() => expect(host.querySelector('[data-path="notes.txt"]')).not.toBeNull());
    const tabId = panel.activeTabId.value!;

    host.querySelector<HTMLButtonElement>('.next-file')!.click();
    await vi.waitFor(() => expect(host.querySelector('[data-path="second.mp4"]')).not.toBeNull());
    expect(panel.panelTabs.value.map(tab => tab.title)).toEqual(['notes.txt', 'second.mp4']);
    expect(panel.activeTabId.value).not.toBe(tabId);
  });

  it.each([undefined, false, true])('rereads externally changed files with retired document preview flag %s', async (enabled) => {
    workspacesStore().workspaces = [{ id: 'ws-1', root: '/repo', name: 'repo', kind: 'managed', additionalDirs: [], sessionCount: 1 }];
    workspacesStore().storedActiveWorkspaceId = 'ws-1';
    const client = mocks.client as ReturnType<typeof createMockClient>;
    client.experimentalFlags.value = enabled === undefined ? {} : { document_preview: enabled };
    const file = { path: 'notes.txt', content: 'before external edit', encoding: 'utf-8', mime: 'text/plain', isBinary: false, size: 20 };
    client.readFileContent.mockResolvedValue(file);
    const { panel, host } = mountShell({ withPanelTabs: true });
    panel.openFilePreview({ path: 'notes.txt' });
    await vi.waitFor(() => expect(host.querySelector('.file-content')?.textContent).toBe('before external edit'));
    const preview = host.querySelector<HTMLElement>('.test-file-preview')!;
    const tabId = panel.activeTabId.value!;

    client.readFileContent.mockResolvedValue({ ...file, content: 'after external edit' });
    preview.querySelector<HTMLButtonElement>('.reopen-file')!.click();
    await vi.waitFor(() => expect(preview.querySelector('.file-content')?.textContent).toBe('after external edit'));
    expect(panel.activeTabId.value).toBe(tabId);
    expect(panel.panelTabs.value).toHaveLength(1);
    expect(host.querySelector('.test-file-preview')).toBe(preview);

    client.readFileContent.mockRejectedValue(new Error('temporarily unavailable'));
    panel.openFilePreview({ path: '/repo/notes.txt', line: 7 });
    await vi.waitFor(() => expect(preview.querySelector('.refresh-error')?.textContent).toBe('temporarily unavailable'));
    expect(preview.querySelector('.file-content')?.textContent).toBe('after external edit');
    expect(preview.dataset.line).toBe('7');
    preview.querySelector<HTMLButtonElement>('.open-external')!.click();
    expect(client.openWorkspaceFile).toHaveBeenCalledWith('notes.txt', 7);
    expect(client.readFileContent).toHaveBeenCalledTimes(3);
  });

  it('snaps session info across session switches and slides it with same-session panel toggles', async () => {
    const { panel, host } = mountShell({});
    panel.openFilesPanel();
    await nextTick();
    expect(host.querySelector('.session-info-slide-leave-active')).not.toBeNull();
    await settleTransitions();
    expect(host.querySelector('.session-info')).toBeNull();

    activeSessionId.value = 'session-b';
    await nextTick();
    expect(panel.panelVisible.value).toBe(false);
    expect(host.querySelector('.session-info.is-sidebar')).not.toBeNull();
    expect(host.querySelector('.session-info-slide-enter-active')).toBeNull();
    expect(host.querySelector('.session-info-slide-enter-from')).toBeNull();

    activeSessionId.value = 'session-a';
    await nextTick();
    expect(panel.panelVisible.value).toBe(true);
    expect(host.querySelector('.session-info')).toBeNull();
    expect(host.querySelector('.session-info-slide-leave-active')).toBeNull();

    activeSessionId.value = 'session-b';
    await nextTick();
    panel.openFilesPanel();
    await nextTick();
    expect(host.querySelector('.session-info-slide-leave-active')).not.toBeNull();
  });

  it('keeps one beside-the-panel session info choice across sessions', async () => {
    const { panel, host } = mountShell({});
    panel.openFilesPanel();
    await nextTick();
    await settleTransitions();
    expect(host.querySelector('.session-info')).toBeNull();
    host.querySelector<HTMLButtonElement>('.ch-session-info')!.click();
    await nextTick();
    expect(host.querySelector('.session-info.is-sidebar')).not.toBeNull();
    await settleTransitions();

    activeSessionId.value = 'session-b';
    await nextTick();
    expect(host.querySelector('.session-info.is-sidebar')).not.toBeNull();
    panel.openFilesPanel();
    await nextTick();
    await settleTransitions();
    expect(host.querySelector('.session-info.is-sidebar')).not.toBeNull();

    activeSessionId.value = 'session-a';
    await nextTick();
    expect(panel.panelVisible.value).toBe(true);
    expect(host.querySelector('.session-info.is-sidebar')).not.toBeNull();
    expect(host.querySelector('.session-info-slide-enter-active')).toBeNull();
  });

  it('keeps the floating session info open across session switches', async () => {
    setViewportWidth(1000);
    const { host } = mountShell({});
    await nextTick();
    host.querySelector<HTMLButtonElement>('.ch-session-info')!.click();
    await nextTick();
    expect(host.querySelector('.session-info.is-floating')).not.toBeNull();

    activeSessionId.value = 'session-b';
    await nextTick();
    expect(host.querySelector('.session-info.is-floating')).not.toBeNull();
    activeSessionId.value = 'session-a';
    await nextTick();
    expect(host.querySelector('.session-info.is-floating')).not.toBeNull();
  });

  it('keeps a closing panel’s content until its slide ends and drops it at once on a session switch', async () => {
    const realComputedStyle = window.getComputedStyle.bind(window);
    vi.stubGlobal('getComputedStyle', (element: Element) => element.classList.contains('global-preview')
      ? { transitionDuration: '0.26s' } as CSSStyleDeclaration
      : realComputedStyle(element));
    const { panel, host } = mountShell({ withPanelTabs: true });
    panel.openAgentPanel('agent-1');
    await nextTick();
    await nextTick();
    const preview = host.querySelector('.global-preview')!;
    expect(preview.classList.contains('moving')).toBe(true);
    finishPanelSlide(preview);
    await nextTick();
    expect(preview.classList.contains('moving')).toBe(false);

    panel.hidePanel();
    await nextTick();
    await nextTick();
    expect(preview.classList.contains('moving')).toBe(true);
    expect(host.querySelector('.test-agent-panel')).not.toBeNull();
    finishPanelSlide(preview);
    await nextTick();
    expect(host.querySelector('.test-agent-panel')).toBeNull();

    panel.showPanel();
    await nextTick();
    await nextTick();
    finishPanelSlide(preview);
    await nextTick();
    expect(host.querySelector('.test-agent-panel')).not.toBeNull();
    activeSessionId.value = 'session-b';
    await nextTick();
    expect(preview.classList.contains('moving')).toBe(false);
    expect(host.querySelector('.test-agent-panel')).toBeNull();
  });

  it('moves the native browser view with the panel on every frame of a slide', async () => {
    const realComputedStyle = window.getComputedStyle.bind(window);
    vi.stubGlobal('getComputedStyle', (element: Element) => element.classList.contains('global-preview')
      ? { transitionDuration: '0.26s' } as CSSStyleDeclaration
      : realComputedStyle(element));
    const { panel, host } = mountShell({ withPanelTabs: true });
    panel.openTab('browser', { browserId: 'browser-1' });
    await nextTick();
    await nextTick();
    const preview = host.querySelector('.global-preview')!;
    expect(preview.classList.contains('moving')).toBe(true);
    const followed = syncBounds.mock.calls.length;
    await flushAnimationFrame();
    await flushAnimationFrame();
    expect(syncBounds.mock.calls.length).toBe(followed + 2);

    finishPanelSlide(preview);
    await nextTick();
    await nextTick();
    const settled = syncBounds.mock.calls.length;
    expect(settled).toBeGreaterThan(followed + 2);
    await flushAnimationFrame();
    await flushAnimationFrame();
    expect(syncBounds.mock.calls.length).toBe(settled);
  });

  it('updates native browser bounds after applying changes to the chat dock height', async () => {
    let reportDockResize: (() => void) | undefined;
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly callback: () => void) {}
      observe(target: Element): void {
        if (target.classList.contains('pfc-host')) reportDockResize = this.callback;
      }
      unobserve(): void {}
      disconnect(): void {}
    });
    const { panel, host } = mountShell({ withPanelTabs: true });
    panel.openTab('browser', { browserId: 'browser-1' });
    panel.toggleExpanded();
    await nextTick();
    await nextTick();
    await settleTransitions();
    const dock = host.querySelector<HTMLElement>('.pfc-host')!;
    const shell = host.querySelector<HTMLElement>('.pt-shell')!;
    const syncedHeights: string[] = [];
    syncBounds.mockImplementation(() => syncedHeights.push(shell.style.getPropertyValue('--pfc-host-h')));
    expect(reportDockResize).toBeDefined();

    for (const height of [64, 520, 64, 0]) {
      syncedHeights.length = 0;
      Object.defineProperty(dock, 'offsetHeight', { configurable: true, value: height });
      reportDockResize!();
      await nextTick();
      await nextTick();
      expect(syncedHeights).toEqual([`${height}px`]);
    }
  });

  it('only transitions header padding while the layout is moving', () => {
    expect(appSource).toMatch(/\.app\.layout-moving:not\(\.mobile\) :deep\(\.chat-header\),\s*\.app\.layout-moving:not\(\.mobile\) :deep\(\.session-admin \.sa-head\)\s*\{\s*transition: padding-left var\(--motion-layout\), padding-right var\(--motion-layout\);\s*\}/);
    expect(appSource).not.toMatch(/\.app:not\(\.mobile\) :deep\(\.chat-header\)\s*\{\s*transition/);
    expect(chatHeaderSource).not.toMatch(/\.chat-header\)\s*\{\s*transition/);
  });

  it('does not evict cached agent panels when browsing more than six turn diffs', async () => {
    const fetchContent = vi.fn(async (_turnId: number, path: string, phase: 'start' | 'end') => ({
      version: 1,
      content: phase === 'start' ? '' : `${path}\n`,
    }));
    const { panel, host } = mountShell({ withPanelTabs: true, fetchContent });
    panel.openAgentPanel('agent-1');
    const agentTabId = panel.activeTabId.value!;
    await nextTick();
    const agentButton = host.querySelector<HTMLButtonElement>('.test-agent-panel')!;
    agentButton.click();
    await nextTick();
    expect(agentButton.getAttribute('data-expanded')).toBe('true');
    expect(mocks.agentMounts).toBe(1);

    for (let index = 0; index < 7; index += 1) {
      panel.openTurnDiff({
        turnId: 'turn-1',
        daemonTurnId: 1,
        sessionId: 'session-a',
        cwd: '/repo',
        change: { path: `src/file-${index}.ts`, added: 1, removed: 0 },
      });
      await vi.waitFor(() => expect(host.querySelector('.row-add .hl-text')?.textContent).toBe(`src/file-${index}.ts`));
    }

    panel.activateTab(agentTabId);
    await nextTick();
    expect(host.querySelector('.test-agent-panel')?.getAttribute('data-expanded')).toBe('true');
    expect(mocks.agentMounts).toBe(1);
  });

  it('keeps the rendered turn diff and its header actions when switching away and back', async () => {
    const fetchContent = vi.fn(async (_turnId: number, _path: string, phase: 'start' | 'end') => ({
      version: 1,
      content: phase === 'start' ? 'export const a = 1;\n' : 'export const a = 2;\n',
    }));
    const { panel, host } = mountShell({ withPanelTabs: true, fetchContent });
    panel.openTurnDiff({
      turnId: 'turn-1',
      daemonTurnId: 1,
      sessionId: 'session-a',
      cwd: '/repo',
      change: { path: 'src/index.ts', added: 1, removed: 1 },
    });
    await vi.waitFor(() => expect(host.querySelector('.row-add .hl-text')?.textContent).toBe('export const a = 2;'));
    const wrapButton = host.querySelector<HTMLButtonElement>('[aria-label="Enable word wrap"]')!;
    wrapButton.click();
    await nextTick();
    expect(wrapButton.getAttribute('aria-pressed')).toBe('true');
    expect(fetchContent).toHaveBeenCalledTimes(2);

    activeSessionId.value = 'session-b';
    await nextTick();
    activeSessionId.value = 'session-a';
    await nextTick();

    expect(host.textContent).not.toContain('Loading this turn’s changes…');
    expect(host.querySelector('.row-add .hl-text')?.textContent).toBe('export const a = 2;');
    expect(host.querySelector('[aria-label="Disable word wrap"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(fetchContent).toHaveBeenCalledTimes(2);
  });
});
