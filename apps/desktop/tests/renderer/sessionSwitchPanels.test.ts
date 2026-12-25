// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import { createKimiI18n } from '../../src/renderer/i18n';
import { buildWholeFileDiffLines, type ChatTurn, type QueuedPromptView } from '../../src/renderer/core/client';
import { draftStorageKey } from '../../src/renderer/core/lib';
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { FetchTurnFileContentKey, ModelDisplayKey, SubagentEffortKey } from '../../src/renderer/client/contracts';
import { panelApiKey } from '../../src/renderer/client/panel';
import { usePanelTabs } from '../../src/renderer/client/composables';
import { sessionsStore, workspacesStore } from '../../src/renderer/client/stores';
import { showOnlyWorkspace } from '../../src/renderer/client/testing';

interface QueueActions {
  queued?: QueuedPromptView[];
  onEditQueued: (promptId: string) => Promise<void>;
  onReorderQueue: (move: { from: number; to: number }) => void;
}

const mocks = vi.hoisted(() => ({
  client: {} as Record<string, unknown>,
  queueActions: null as QueueActions | null,
  composer: {} as Record<string, unknown>,
  agentMounts: 0,
  syncBounds: (() => {}) as () => void,
}));

vi.mock('../../src/renderer/client/stores', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../src/renderer/client/stores')>()),
    sessionShellStore: () => vue.reactive({ sessionLoading: mocks.client.sessionLoading, mainView: mocks.client.mainView }),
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
  default: {
    setup(_props: unknown, { expose }: { expose: (exposed: Record<string, unknown>) => void }) {
      expose(mocks.composer);
      return () => h('div', { class: 'chat-dock' });
    },
  },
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

vi.mock('../../src/renderer/markdown', () => ({
  Markdown: { render: () => null },
}));

vi.mock('../../src/renderer/features', async (importOriginal) => {
  const { h, onMounted, ref } = await import('vue');
  return {
  ...(await importOriginal<typeof import('../../src/renderer/features')>()),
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
  ChatPane: {
    props: ['queued', 'onEditQueued', 'onReorderQueue'],
    setup(props: QueueActions) {
      mocks.queueActions = props;
      return () => h('div', { class: 'chat' });
    },
  },
  Composer: { render: () => null },
  ConversationToc: { render: () => null },
  KimiMascotPeek: { render: () => null },
  OpenInMenu: { render: () => null },
  WorkspaceRecentSessions: { render: () => null },
  WorkspaceTrustDialog: { render: () => null },
  };
});

vi.mock('../../src/renderer/client/composables', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/renderer/client/composables')>()),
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
  useSessionActions: () => ({ forkSession: mocks.client.forkSession }),
  useSidebarSessionLists: () => ({ recentSessionsForWorkspace: mocks.client.recentSessionsForWorkspace }),
  useSessionViews: () => ({ activeSessionArchived: mocks.client.activeSessionArchived }),
  useConversationStatus: () => ({ status: mocks.client.status }),
  useQueuedPrompts: () => ({ queued: mocks.client.queued }),
  useSideChat: () => ({
    sideChatRunningOf: mocks.client.sideChatRunningOf,
    sideChatSendingOf: mocks.client.sideChatSendingOf,
    sideChatTargetsOfSession: mocks.client.sideChatTargetsOfSession,
    sideChatTurnsOf: mocks.client.sideChatTurnsOf,
    sideChatTurnErrorOf: mocks.client.sideChatTurnErrorOf,
  }),
  usePromptPipeline: () => ({ reorderQueue: mocks.client.reorderQueue, unqueue: mocks.client.unqueue }),
  useCompactionStatus: () => ({ compaction: mocks.client.compaction }),
  useSessionActivity: () => ({
      activity: mocks.client.activity,
      turnActive: mocks.client.turnActive,
      activeTurnEnd: mocks.client.activeTurnEnd,
      isStartingFirstPrompt: mocks.client.isStartingFirstPrompt,
      activeTurnRetry: mocks.client.activeTurnRetry,
      activeTurnError: mocks.client.activeTurnError,
    }),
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
  useConversations: () => ({ auxiliaryConversations: mocks.client.auxiliaryConversations }),
  useTaskViews: () => ({ activeAppTasks: mocks.client.activeAppTasks, tasks: mocks.client.tasks }),
  useActiveSession: () => ({
      activeSessionEnvironment: mocks.client.activeSessionEnvironment,
      activeSessionWorktree: mocks.client.activeSessionWorktree,
      activeSessionId: mocks.client.activeSessionId,
    }),
}));

import ConversationPane from '../../src/renderer/components/chat/ConversationPane.vue';
import PanelTabs from '../../src/renderer/components/panel/PanelTabs.vue';
import { useLayoutMotion } from '../../src/renderer/composables/useLayoutMotion';
import appSource from '../../src/renderer/App.vue?raw';
import conversationPaneSource from '../../src/renderer/components/chat/ConversationPane.vue?raw';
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
    activeSessionId,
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
    draftEntry: ref('newChat'),
    draftEntryNonce: ref(0),
    activeSessionArchived: ref(false),
    activeSessionWorktree: ref(undefined),
    activeSessionEnvironment: ref('local'),
    activeTurnError: ref(null),
    activeTurnRetry: ref(null),
    activeTurnEnd: ref(null),
    activity: ref('idle'),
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
    reorderQueue: vi.fn(),
    unqueue: vi.fn(),
    forkSession: vi.fn(),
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
  mocks.composer = {};
  showOnlyWorkspace('ws-1');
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
  mocks.queueActions = null;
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
  vi.unstubAllGlobals();
  delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  setViewportWidth(1024);
});

function mountShell(options: {
  withPanelTabs?: boolean;
  queued?: QueuedPromptView[];
  fetchContent?: (turnId: number, path: string, phase: 'start' | 'end', sessionId?: string) => Promise<{ version: number; content: string }>;
}) {
  host = document.createElement('div');
  document.body.append(host);
  let panel!: ReturnType<typeof usePanelTabs>;
  let motion!: ReturnType<typeof useLayoutMotion>;
  const client = mocks.client as ReturnType<typeof createMockClient>;
  const filePreview = createFilePreviewMock();
  app = createApp({
    setup() {
      panel = usePanelTabs({ client: client as never, sideWidth: ref(240), t: (key: string) => key });
      motion = useLayoutMotion({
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
          queued: activeSessionId.value === 'session-a' ? options.queued : undefined,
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
              activeProjectId: undefined,
              project: undefined,
              panel,
              layoutMoving: motion.layoutMoving.value,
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
  return { panel, host, motion };
}

describe('session switch panel transitions', () => {
  it('moves the first prompt into the middle before the remaining last prompt', () => {
    const client = mocks.client as ReturnType<typeof createMockClient>;
    mountShell({
      queued: ['a', 'b', 'c'].map(id => ({ id, text: 'same', attachmentCount: 0 })),
    });

    mocks.queueActions!.onReorderQueue({ from: 0, to: 1 });
    expect(client.reorderQueue).toHaveBeenCalledExactlyOnceWith('a', 'c');
  });

  it.each([true, false])('restores a queued edit only to its original session after switching (withdrawn: %s)', async (withdrawn) => {
    const client = mocks.client as ReturnType<typeof createMockClient>;
    const withdrawal = deferred<boolean>();
    client.unqueue.mockReturnValueOnce(withdrawal.promise);
    mountShell({
      queued: [
        { id: 'first', text: 'first prompt', attachmentCount: 0 },
        { id: 'second', text: 'expanded prompt', editText: 'original draft', attachmentCount: 0 },
      ],
    });
    const actions = mocks.queueActions;
    const prompt = actions?.queued?.find(item => item.text === 'expanded prompt');
    if (!actions || !prompt) throw new Error('Missing queued prompt');
    const editing = actions.onEditQueued(prompt.id);
    await vi.waitFor(() => expect(client.unqueue).toHaveBeenCalledExactlyOnceWith('second'));
    activeSessionId.value = 'session-b';
    await nextTick();
    expect(localStorage.getItem(draftStorageKey('session-a'))).toBeNull();

    withdrawal.resolve(withdrawn);
    await editing;
    expect(client.unqueue).toHaveBeenCalledExactlyOnceWith('second');
    expect(localStorage.getItem(draftStorageKey('session-a'))).toBe(withdrawn ? 'original draft' : null);
    expect(localStorage.getItem(draftStorageKey('session-b'))).toBeNull();
  });

  it('takes a queued message back into the composer together with its attachments', async () => {
    const client = mocks.client as ReturnType<typeof createMockClient>;
    client.unqueue.mockResolvedValueOnce(true);
    const composer = { loadForEdit: vi.fn(), loadAttachmentsForEdit: vi.fn(), focus: vi.fn() };
    mocks.composer = composer;
    const attachments = [{ kind: 'file' as const, url: '', fileId: 'notes-file', name: 'notes.txt' }];
    mountShell({ queued: [{ id: 'first', text: 'Read the notes', attachmentCount: 1, attachments }] });

    await mocks.queueActions!.onEditQueued('first');
    expect(composer.loadForEdit).toHaveBeenCalledExactlyOnceWith('Read the notes', undefined);
    expect(composer.loadAttachmentsForEdit).toHaveBeenCalledExactlyOnceWith(attachments);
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

  it('starts the session info slide together with the panel, before the next frame', async () => {
    const { panel, host } = mountShell({ withPanelTabs: true });
    panel.openFilesPanel();
    await nextTick();
    expect(host.querySelector('.global-preview.open.moving')).not.toBeNull();
    expect(host.querySelector('.session-info-slide-leave-active.is-sidebar')).not.toBeNull();
    expect(conversationPaneSource).toMatch(/\.session-info-slide-leave-active\.is-sidebar \{\s*width: 0;\s*\}/);
    await settleTransitions();
    finishPanelSlide(host.querySelector('.global-preview')!);
    await nextTick();

    panel.closeAllTabs();
    await nextTick();
    expect(host.querySelector('.global-preview.moving:not(.open)')).not.toBeNull();
    expect(host.querySelector('.session-info-slide-enter-active.is-sidebar')).not.toBeNull();
    expect(host.querySelector('.session-info-slide-enter-from')).toBeNull();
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

  it('waits for a lagging panel transition before reporting the slide settled', async () => {
    const realComputedStyle = window.getComputedStyle.bind(window);
    vi.stubGlobal('getComputedStyle', (element: Element) => element.classList.contains('global-preview')
      ? { transitionDuration: '0.26s' } as CSSStyleDeclaration
      : realComputedStyle(element));
    const { panel, host, motion } = mountShell({ withPanelTabs: true });
    const tab = panel.addSessionBrowserTab('session-a', { browserId: 'browser-1' });
    await nextTick();
    const preview = host.querySelector('.global-preview')!;
    let transitioning = true;
    Object.defineProperty(preview, 'getAnimations', {
      configurable: true,
      value: () => transitioning ? [{ transitionProperty: 'width', playState: 'running' }] : [],
    });
    panel.activateTab(tab.id);
    await nextTick();
    await nextTick();
    let settled = false;
    void motion.whenLayoutSettled().then(() => { settled = true; });
    finishPanelSlide(preview);
    await settleTransitions();
    expect(settled).toBe(false);
    transitioning = false;
    await settleTransitions();
    expect(settled).toBe(true);
    const syncedAtSettled = syncBounds.mock.calls.length;
    await settleTransitions();
    expect(syncBounds.mock.calls.length).toBe(syncedAtSettled);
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
