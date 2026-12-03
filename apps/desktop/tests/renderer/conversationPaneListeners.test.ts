// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import type { WorkspaceView } from '@moonshot-ai/app-core/client/types';
import { ModelDisplayKey, SubagentEffortKey } from '@moonshot-ai/app-client/contracts';
import type { ExternalSessionOwner } from '@moonshot-ai/app-core/api';
import { hostsStore, workspacesStore } from '@moonshot-ai/app-client/stores';

const mockWorkspacesView = ref<WorkspaceView[]>([]);
const mockActiveWorkspaceId = ref<string | null>(null);
const mockVisibleWorkspace = ref<WorkspaceView | null>(null);
const mockExternalOwner = ref<ExternalSessionOwner | undefined>(undefined);
const mockExternalSyncEnabled = ref(true);
const mockSetExternalSyncEnabled = vi.fn<(enabled: boolean) => void>((enabled) => {
  mockExternalSyncEnabled.value = enabled;
});

vi.mock('@moonshot-ai/app-client/client', () => ({
  sessionObservationOptions: () => ({}),
  turnFileChangesFetcher: () => async () => [],
  toast: () => {},
  useKimiWebClient: () => ({
    onboarded: ref(true),
    dangerousBypassAuth: ref(false),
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
    workspacesView: mockWorkspacesView,
    activeWorkspaceId: mockActiveWorkspaceId,
    draftEntry: ref('newChat'),
    draftEntryNonce: ref(0),
    visibleWorkspace: mockVisibleWorkspace,
    status: ref({ cwd: '/work/local', modelId: 'k2', contextUsage: 0, tokenUsage: { input: 0, output: 0 } }),
    activeTurnError: ref(null),
    activeTurnRetry: ref(null),
    activeTurnEnd: ref(null),
    planMode: ref(false),
    planArmed: ref(false),
    goalModeAvailable: ref(false),
    activeExternalOwner: mockExternalOwner,
    externalSessionSyncEnabled: mockExternalSyncEnabled,
    setExternalSessionSyncEnabled: mockSetExternalSyncEnabled,
    takeoverExternalSession: vi.fn<() => Promise<boolean>>(() => Promise.resolve(true)),
    recentSessionsForWorkspace: () => [],
    activeSessionId: ref('s1'),
    sessionById: () => undefined,
    loadOlderMessages: vi.fn(),
    reorderQueuedPrompts: vi.fn(),
    editQueuedPrompt: vi.fn(),
    forkFromTurn: vi.fn(),
  }),
}));

vi.mock('@moonshot-ai/app-client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-client/composables')>();
  return {
    ...actual,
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
    ChatPane: stub,
    Composer: stub,
    ConversationToc: stub,
    KimiCodeWordmark: stub,
    KimiMascotPeek: { setup: (_: unknown, { expose }: { expose: (api: unknown) => void }) => { expose({ playEntrance: vi.fn() }); return () => null; } },
    OpenInMenu: stub,
    WorkspaceRecentSessions: stub,
    WorkspaceTrustDialog: stub,
  };
});

import DesktopConversationPane from '../../src/renderer/components/chat/ConversationPane.vue';

interface Registration {
  type: string;
  listener: unknown;
  capture: boolean;
}

function captureFlag(options: unknown): boolean {
  if (typeof options === 'boolean') return options;
  if (typeof options === 'object' && options !== null) {
    return (options as { capture?: boolean }).capture === true;
  }
  return false;
}

function trackDocumentListeners() {
  const live: Registration[] = [];
  const added: Registration[] = [];
  const originalAdd = document.addEventListener.bind(document);
  const originalRemove = document.removeEventListener.bind(document);
  document.addEventListener = ((type: string, listener: unknown, options?: unknown) => {
    const entry = { type, listener, capture: captureFlag(options) };
    added.push(entry);
    live.push(entry);
    (originalAdd as (...args: unknown[]) => void)(type, listener, options);
  }) as typeof document.addEventListener;
  document.removeEventListener = ((type: string, listener: unknown, options?: unknown) => {
    const index = live.findIndex(
      (entry) => entry.type === type && entry.listener === listener && entry.capture === captureFlag(options),
    );
    if (index !== -1) live.splice(index, 1);
    (originalRemove as (...args: unknown[]) => void)(type, listener, options);
  }) as typeof document.removeEventListener;
  return {
    live,
    added,
    restore: () => {
      document.addEventListener = originalAdd;
      document.removeEventListener = originalRemove;
    },
  };
}

let app: App | undefined;
let host: HTMLDivElement | undefined;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  mockWorkspacesView.value = [];
  mockActiveWorkspaceId.value = null;
  mockVisibleWorkspace.value = null;
  mockExternalOwner.value = undefined;
  mockExternalSyncEnabled.value = true;
  mockSetExternalSyncEnabled.mockClear();
  workspacesStore().workspaces = [];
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

function mountPane(component: unknown): void {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () =>
      h(component as never, {
        status: { cwd: '/work/local', modelId: 'k2', contextUsage: 0, tokenUsage: { input: 0, output: 0 } },
      }),
  });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.provide(ModelDisplayKey, (alias: string | undefined) => alias);
  app.provide(SubagentEffortKey, () => undefined);
  app.mount(host);
}

describe('ConversationPane document listeners', () => {
  it('registers the transcript listeners and removes every one of them on unmount', async () => {
    const tracker = trackDocumentListeners();
    try {
      mountPane(DesktopConversationPane);
      await nextTick();
      const types = tracker.live.map((entry) => entry.type);
      expect(types).toContain('keydown');
      expect(types).toContain('pointerdown');
      expect(types).toContain('compositionstart');
      expect(types).toContain('compositionend');

      app?.unmount();
      app = undefined;
      await nextTick();
      expect(tracker.live.map((entry) => entry.type)).toEqual([]);
    } finally {
      tracker.restore();
    }
  });

  it('registers nothing when the pane unmounts before its next tick', async () => {
    const tracker = trackDocumentListeners();
    try {
      mountPane(DesktopConversationPane);
      app?.unmount();
      app = undefined;
      await nextTick();
      await nextTick();
      expect(tracker.live.map((entry) => entry.type)).toEqual([]);
    } finally {
      tracker.restore();
    }
  });

  it('shows the external session notice in the empty session state and pauses sync from it', async () => {
    mockExternalOwner.value = { clientIdentity: 'kimi_code_cli', clientDisplayName: 'Kimi Code CLI', pid: 7 };
    mountPane(DesktopConversationPane);
    await nextTick();

    const notice = document.querySelector('.empty-external-sync-notice');
    expect(notice).not.toBeNull();
    expect(notice?.querySelector('.external-sync-notice__copy')?.textContent).toBe(
      '正在从 Kimi Code CLI (PID 7) 同步实时会话（只读）',
    );

    notice?.querySelector<HTMLButtonElement>('.external-sync-notice__action')?.click();
    await nextTick();
    expect(mockSetExternalSyncEnabled).toHaveBeenCalledExactlyOnceWith(false);
    expect(notice?.querySelector<HTMLButtonElement>('.external-sync-notice__action')?.textContent?.trim()).toBe(
      '开启同步',
    );
  });
});
