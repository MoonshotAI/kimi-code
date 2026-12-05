/* oxlint-disable import/first, jest/no-conditional-in-test, typescript/consistent-type-imports, typescript/no-confusing-void-expression, typescript/no-unnecessary-type-arguments, unicorn/prefer-dom-node-dataset, vitest/require-mock-type-parameters -- ported upstream suite; the fork's frozen test rules differ. */
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { buildWholeFileDiffLines, type ChatTurn } from '@moonshot-ai/app-core/client';
import { FetchTurnFileContentKey, ModelDisplayKey, SubagentEffortKey } from '@moonshot-ai/app-client/contracts';
import { panelApiKey } from '@moonshot-ai/app-client/panel';
import { usePanelTabs } from '@moonshot-ai/app-client/composables';
import { sessionsStore, workspacesStore } from '@moonshot-ai/app-client/stores';

const mocks = vi.hoisted(() => ({
  client: null as unknown,
  agentMounts: 0,
}));

vi.mock('@moonshot-ai/app-client/client', () => ({
  sessionObservationOptions: () => ({}),
  turnFileChangesFetcher: () => () => Promise.resolve([]),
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

vi.mock('@moonshot-ai/app-markdown', () => ({
  Markdown: { render: () => null },
}));

vi.mock('@moonshot-ai/app-components', async (importOriginal) => {
  const { h, onMounted, ref } = await import('vue');
  return {
  ...(await importOriginal<typeof import('@moonshot-ai/app-components')>()),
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
import appSource from '../../src/renderer/App.vue?raw';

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
let nextFrameId: number;

async function flushAnimationFrame(): Promise<void> {
  const pending = [...animationFrames.values()];
  animationFrames.clear();
  for (const cb of pending) cb(0);
  await nextTick();
}

function createMockClient() {
  activeSessionId = ref<string | null>('session-a');
  turns = ref<ChatTurn[]>([{ id: 'turn-1', role: 'user', text: 'hello', sessionId: 'session-a' } as ChatTurn]);
  const status = ref({ cwd: '/repo', modelId: 'k2', ctxUsed: 1000, ctxMax: 10000 });
  return {
    turns,
    status,
    activeSessionId,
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

function createFilePreviewMock() {
  return {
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
    previewLoadStartedSeq: ref(0),
    previewLoadedSeq: ref(0),
    openPreviewInEditor: vi.fn(),
    openFilePreview: vi.fn(),
    closeFilePreview: vi.fn(),
  };
}

beforeEach(() => {
  localStorage.clear();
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
  sessionsStore().setSessions([]);
  workspacesStore().workspaces = [];
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
});

function mountShell(options: { withPanelTabs?: boolean; fetchContent?: (turnId: number, path: string, phase: 'start' | 'end', sessionId?: string) => Promise<{ version: number; content: string }> }) {
  host = document.createElement('div');
  document.body.append(host);
  let panel!: ReturnType<typeof usePanelTabs>;
  const client = mocks.client as ReturnType<typeof createMockClient>;
  const filePreview = createFilePreviewMock();
  app = createApp({
    setup() {
      panel = usePanelTabs({ client: client as never, sideWidth: ref(240), t: (key: string) => key });
      return () => h('div', { class: 'harness' }, [
        h(ConversationPane, {
          sessionId: activeSessionId.value ?? undefined,
          supportsReplyFeedback: false,
          status: client.status.value as never,
          rightPanelOpen: panel.panelVisible.value,
          mainView: 'chat',
          panelTabs: panel.panelTabs.value,
          availableTabs: [],
        }),
        options.withPanelTabs
          ? h(PanelTabs, {
              panel,
              sidebarCollapsed: false,
              filePreview: filePreview as never,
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
  it('settles session info immediately across session switches while keeping same-session slide transitions', async () => {
    const { panel, host } = mountShell({});
    panel.openFilesPanel();
    await nextTick();
    await nextTick();
    expect(host.querySelector('.session-info')).toBeNull();

    activeSessionId.value = 'session-b';
    await nextTick();
    expect(panel.panelVisible.value).toBe(false);
    expect(host.querySelector('.session-info.is-sidebar')).not.toBeNull();
    expect(host.querySelector('.session-info-slide-enter-active')).toBeNull();
    expect(host.querySelector('.session-info-slide-enter-from')).toBeNull();

    await flushAnimationFrame();
    await flushAnimationFrame();
    activeSessionId.value = 'session-a';
    await nextTick();
    expect(panel.panelVisible.value).toBe(true);
    expect(host.querySelector('.session-info')).toBeNull();
    expect(host.querySelector('.session-info-slide-leave-active')).toBeNull();

    await flushAnimationFrame();
    await flushAnimationFrame();
    activeSessionId.value = 'session-b';
    await nextTick();
    await flushAnimationFrame();
    await flushAnimationFrame();
    panel.openFilesPanel();
    await nextTick();
    expect(host.querySelector('.session-info-slide-leave-active')).not.toBeNull();
  });

  it('suppresses header padding-right transitions during the panel context switch frame only', () => {
    expect(appSource).toContain('useContextSwitchFrame(() => client.activeSessionId.value ?? client.activeWorkspaceId.value)');
    expect(appSource).toContain("'panel-context-switching': panelContextSwitching,");
    expect(appSource).toMatch(/\.app:not\(\.mobile\)\.panel-context-switching :deep\(\.chat-header\)\s*\{\s*transition: padding-left [^;]+;\s*\}/);
    expect(appSource).toMatch(/\.app:not\(\.mobile\)\.panel-context-switching :deep\(\.session-admin \.sa-head\)\s*\{\s*transition: none;\s*\}/);
    expect(appSource).toMatch(/\.app:not\(\.mobile\) :deep\(\.chat-header\)\s*\{\s*transition: padding-left [^;]+, padding-right var\(--duration-slow\) var\(--ease-in-out\);\s*\}/);
  });

  it('does not evict cached agent panels when browsing more than six turn diffs', async () => {
    const fetchContent = vi.fn((_turnId: number, path: string, phase: 'start' | 'end') => Promise.resolve({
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
    const fetchContent = vi.fn((_turnId: number, _path: string, phase: 'start' | 'end') => Promise.resolve({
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
