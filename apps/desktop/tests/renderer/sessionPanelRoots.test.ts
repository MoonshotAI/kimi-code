// @vitest-environment jsdom
import { computed, createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../src/renderer/i18n';
import { useSidebarTabs } from '../../src/renderer/core/composables';
import type { AppSession, AppWorkspace } from '../../src/renderer/core/api';
import type { ConversationStatus } from '../../src/renderer/core/client/types';
import type { PanelTab } from '../../src/renderer/client/composables';
import { panelApiKey } from '../../src/renderer/client/panel';
import { ModelDisplayKey, noopProductTracker, setProductTracker, SubagentEffortKey } from '../../src/renderer/client/contracts';
import { filesStore, sessionsStore, workspacesStore } from '../../src/renderer/client/stores';
import { initClientApi, resetClientApi } from '../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../src/renderer/client/testing/fakeKimiWebApi';
import ChatHeader from '../../src/renderer/components/chat/ChatHeader.vue';
import ConversationPane from '../../src/renderer/components/chat/ConversationPane.vue';
import { panelTabProps, type PanelAdapterCtx } from '../../src/renderer/components/panel/panelAdapters';

const mocks = vi.hoisted(() => ({
  client: {} as Record<string, unknown>,
  terminalToggle: null as unknown as ReturnType<typeof vi.fn>,
}));

vi.mock('../../src/renderer/client/composables/useOnboarding', () => ({
  useOnboarding: () => ({ onboarded: ref(true), setOnboarded: vi.fn() }),
}));
vi.mock('../../src/renderer/client/stores', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../src/renderer/client/stores')>()),
    sessionShellStore: () => vue.reactive({ sessionLoading: mocks.client.sessionLoading }),
    promptStore: () => vue.reactive({ draftEntryNonce: mocks.client.draftEntryNonce, draftEntry: mocks.client.draftEntry }),
  };
});
vi.mock('../../src/renderer/client/client', () => ({
  sessionObservationOptions: () => ({}),
  turnFileChangesFetcher: () => async () => [],
}));
vi.mock('../../src/renderer/lib/browserOverlayMenu', () => ({
  registerBrowserOverlayMenu: () => ({ available: false, open: ref(false), close() {}, refresh() {}, toggle() {} }),
}));
vi.mock('../../src/renderer/composables/useNativeTerminal', () => ({
  useNativeTerminal: () => ({ available: true, open: ref(false), toggle: mocks.terminalToggle }),
}));
vi.mock('../../src/renderer/features', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/renderer/features')>()),
  ChatPane: { render: () => null },
  Composer: { render: () => null },
  ConversationToc: { render: () => null },
  KimiMascotPeek: { render: () => null },
  OpenInMenu: {
    props: ['workDir'],
    render(this: { workDir: string }) {
      return h('div', { class: 'open-in', 'data-work-dir': this.workDir });
    },
  },
  WorkspaceRecentSessions: { render: () => null },
  WorkspaceTrustDialog: { render: () => null },
}));
vi.mock('../../src/renderer/client/composables', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/renderer/client/composables')>()),
  useComposerAutoFocus: vi.fn(),
  useEscInterrupt: () => ({ armed: ref(false), reset: vi.fn() }),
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
  useSidebarSessionLists: () => ({ recentSessionsForWorkspace: mocks.client.recentSessionsForWorkspace }),
  useSessionViews: () => ({ activeSessionArchived: mocks.client.activeSessionArchived }),
  useConversationStatus: () => ({
      changes: mocks.client.changes,
      gitInfo: mocks.client.gitInfo,
      status: mocks.client.status,
    }),
  useCompactionStatus: () => ({ compaction: mocks.client.compaction }),
  useConversationViews: () => ({
      loadingMoreMessages: mocks.client.loadingMoreMessages,
      loadOlderMessages: mocks.client.loadOlderMessages,
      sessionPlans: mocks.client.sessionPlans,
      todos: mocks.client.todos,
      goal: mocks.client.goal,
      hasMoreMessages: mocks.client.hasMoreMessages,
    }),
  usePendingInteractions: () => ({ questions: mocks.client.questions, pendingApprovals: mocks.client.pendingApprovals }),
  useMainTranscript: () => ({ turns: mocks.client.turns }),
  useSessionActivity: () => ({
      turnActive: mocks.client.turnActive,
      activeTurnEnd: mocks.client.activeTurnEnd,
      isStartingFirstPrompt: mocks.client.isStartingFirstPrompt,
      activeTurnRetry: mocks.client.activeTurnRetry,
      activeTurnError: mocks.client.activeTurnError,
    }),
  useTaskViews: () => ({ tasks: mocks.client.tasks }),
  useActiveSession: () => ({ activeSessionEnvironment: mocks.client.activeSessionEnvironment, activeSessionId: mocks.client.activeSessionId }),
}));
vi.mock('../../src/renderer/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/renderer/ui')>()),
  Icon: { render: () => null },
  IconButton: {
    render(this: { $slots: { default?: () => ReturnType<typeof h>[] } }) {
      return h('button', this.$slots.default?.());
    },
  },
  Menu: { render: () => null },
  MenuItem: { render: () => null },
  Tooltip: {
    render(this: { $slots: { default?: () => ReturnType<typeof h>[] } }) {
      return h('span', this.$slots.default?.());
    },
  },
}));

interface RootsSeen {
  fileTree: { root: string; cwd: string; roots: readonly string[] };
  diffPicker: { cwd: string; roots: readonly string[] };
  terminal: unknown;
  openIn: string | null | undefined;
}

const repo: AppWorkspace = {
  id: 'wd_repo',
  root: '/repo',
  name: 'repo',
  kind: 'implicit',
  additionalDirs: ['/shared'],
  sessionCount: 2,
};

function session(id: string, cwd: string): AppSession {
  return { id, title: id, workspaceId: repo.id, cwd, createdAt: '', updatedAt: '' } as AppSession;
}

let app: App | null = null;
let host: HTMLDivElement;

function mountHeader(): void {
  mocks.client = {
    activeSessionId: computed(() => sessionsStore().activeSessionId ?? ''),
    activeSessionArchived: ref(false),
    activeSessionEnvironment: ref('local'),
  };
  app = createApp({ render: () => h(ChatHeader) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(panelApiKey, undefined);
  app.mount(host);
}

function mountEmptyConversation(): void {
  const status = computed(() => ({
    cwd: sessionsStore().sessions.find((item) => item.id === sessionsStore().activeSessionId)?.cwd ?? '',
  }) as ConversationStatus);
  mocks.client = {
    turns: ref([]),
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
    draftEntry: ref('workspace'),
    draftEntryNonce: ref(0),
    status,
    activeTurnError: ref(null),
    activeTurnRetry: ref(null),
    activeTurnEnd: ref(null),
    recentSessionsForWorkspace: () => [],
    activeSessionId: computed(() => sessionsStore().activeSessionId ?? ''),
    sessionById: () => undefined,
    loadOlderMessages: vi.fn(),
    reorderQueuedPrompts: vi.fn(),
    editQueuedPrompt: vi.fn(),
    forkFromTurn: vi.fn(),
  };
  app = createApp({ render: () => h(ConversationPane, { status: status.value, supportsReplyFeedback: false }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(panelApiKey, undefined);
  app.provide(ModelDisplayKey, (alias: string | undefined) => alias);
  app.provide(SubagentEffortKey, () => undefined);
  app.mount(host);
}

interface EmptyConversationSeen {
  paths: (string | null)[];
  terminal: unknown;
  openIn: string | null | undefined;
}

function emptyConversationSeen(): EmptyConversationSeen {
  mocks.terminalToggle.mockClear();
  host.querySelector<HTMLButtonElement>('.ws-home-action')!.click();
  return {
    paths: [...host.querySelectorAll('.ws-home-path')].map((path) => path.textContent),
    terminal: mocks.terminalToggle.mock.lastCall?.[0],
    openIn: host.querySelector('.ws-home .open-in')?.getAttribute('data-work-dir'),
  };
}

function panelCtx(): PanelAdapterCtx {
  return {
    panel: {
      panelTabs: ref([]),
      detailDiffMode: ref('list'),
      detailDiffPath: ref(null),
    },
    client: {
      activeSessionId: computed(() => sessionsStore().activeSessionId ?? null),
      status: computed(() => ({
        cwd: sessionsStore().sessions.find((item) => item.id === sessionsStore().activeSessionId)?.cwd ?? '',
      })),
      changes: ref([]),
      gitInfo: ref(null),
    },
    filePreview: {
      previewFile: ref(null),
      previewLoading: ref(false),
      previewError: ref(null),
      previewDownloadUrl: ref(null),
      previewMediaUrl: ref(null),
      previewAbsolutePath: ref(null),
      previewTarget: ref(null),
      previewExternalActions: ref(false),
      previewNormalizedPath: ref(null),
      previewRefreshing: ref(false),
    },
    previewStale: ref(false),
    diffStale: ref(false),
    onOpenMedia: vi.fn(),
    openFile: vi.fn(),
  } as unknown as PanelAdapterCtx;
}

function rootsSeen(): RootsSeen {
  const ctx = panelCtx();
  const fileTab = { id: 'file-1', type: 'file', payload: { path: 'README.md' } } as PanelTab;
  const diffTab = { id: 'diff-1', type: 'diff', payload: {} } as PanelTab;
  const { tree } = panelTabProps(fileTab, ctx) as { tree: RootsSeen['fileTree'] };
  const diff = panelTabProps(diffTab, ctx) as RootsSeen['diffPicker'];
  mocks.terminalToggle.mockClear();
  host.querySelector<HTMLButtonElement>('.ch-terminal')!.click();
  return {
    fileTree: { root: tree.root, cwd: tree.cwd, roots: tree.roots },
    diffPicker: { cwd: diff.cwd, roots: diff.roots },
    terminal: mocks.terminalToggle.mock.lastCall?.[0],
    openIn: host.querySelector('.open-in')?.getAttribute('data-work-dir'),
  };
}

function sameRootEverywhere(root: string, roots: readonly string[]): RootsSeen {
  return {
    fileTree: { root, cwd: root, roots },
    diffPicker: { cwd: root, roots },
    terminal: root,
    openIn: root,
  };
}

beforeAll(() => {
  useSidebarTabs().setSidebarTabs(true);
});

beforeEach(() => {
  vi.stubGlobal('WebSocket', undefined);
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  initClientApi(createFakeKimiWebApi());
  setProductTracker(noopProductTracker);
  mocks.terminalToggle = vi.fn();
  host = document.createElement('div');
  document.body.append(host);
  workspacesStore().workspaces = [repo];
  workspacesStore().hiddenWorkspaceIds = [];
  workspacesStore().sessionsHasMoreByWorkspace = {};
  sessionsStore().setSessions([session('wt', '/repo-wt'), session('main', '/repo')]);
  workspacesStore().selectWorkspace(repo.id);
  filesStore().fileTreeRootByWorkspace = {};
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  sessionsStore().setActiveSessionId(undefined);
  sessionsStore().setSessions([]);
  workspacesStore().workspaces = [];
  workspacesStore().storedActiveWorkspaceId = null;
  filesStore().fileTreeRootByWorkspace = {};
  resetClientApi();
});

describe('session panel roots', () => {
  it('gives the file tree, diff picker, terminal and Open In the same root for each session', async () => {
    sessionsStore().setActiveSessionId('wt');
    mountHeader();
    await nextTick();
    expect(rootsSeen()).toEqual(sameRootEverywhere('/repo-wt', ['/repo-wt', '/shared']));

    sessionsStore().setActiveSessionId('main');
    await nextTick();
    expect(rootsSeen()).toEqual(sameRootEverywhere('/repo', ['/repo', '/shared']));
  });

  it('shows the same root on the page of a session without turns', async () => {
    sessionsStore().setActiveSessionId('wt');
    mountEmptyConversation();
    await nextTick();
    expect(emptyConversationSeen()).toEqual({ paths: ['/repo-wt', '/shared'], terminal: '/repo-wt', openIn: '/repo-wt' });

    sessionsStore().setActiveSessionId('main');
    await nextTick();
    expect(emptyConversationSeen()).toEqual({ paths: ['/repo', '/shared'], terminal: '/repo', openIn: '/repo' });

    sessionsStore().setActiveSessionId(undefined);
    await nextTick();
    expect(emptyConversationSeen()).toEqual({ paths: ['/repo', '/shared'], terminal: '/repo', openIn: '/repo' });
  });

  it('gives every panel the project primary directory on the draft page', async () => {
    mountHeader();
    await nextTick();
    expect(rootsSeen()).toEqual(sameRootEverywhere('/repo', ['/repo', '/shared']));
  });
});
