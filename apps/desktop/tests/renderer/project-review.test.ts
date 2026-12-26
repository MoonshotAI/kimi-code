// @vitest-environment jsdom
import { computed, createApp, effectScope, h, nextTick, ref, shallowRef, type App, type EffectScope } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DaemonApiError, type AppApprovalRequest, type AppSession, type KimiWebApi } from '../../src/renderer/core/api';
import { buildApprovalBlock } from '../../src/renderer/core/client';
import { createKimiI18n } from '../../src/renderer/i18n';
import { initClientApi, resetClientApi } from '../../src/renderer/client/client';
import { resetProjectPanes } from '../../src/renderer/client/composables';
import { approvalsStore, projectsStore, sessionsStore } from '../../src/renderer/client/stores';
import { atlasProjectFixture, createFakeKimiWebApi } from '../../src/renderer/client/testing';

vi.mock('../../src/renderer/markdown', () => ({ Markdown: { template: '<div />' }, createHistoryImageCache: () => ({}), HistoryImageCacheKey: Symbol('cache') }));
vi.mock('../../src/renderer/client/client', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    useKimiWebClient: () => ({
      activeSessionId: vue.ref('session_atlas'),
      pendingApprovals: vue.computed(() => (approvalsStore().approvalsBySession['session_atlas'] ?? [])
        .map((request) => ({ approvalId: request.approvalId, block: buildApprovalBlock(request) }))),
    }),
  };
});

import ProjectDock from '../../src/renderer/components/projects/ProjectDock.vue';
import { ProjectShellKey, useProjectShell, type ProjectShell } from '../../src/renderer/components/projects/useProjectShell';
import { projectActions } from '../../src/renderer/client/composables/projectActions';

const fixture = atlasProjectFixture();
const { sessionId } = fixture;
let api: KimiWebApi;
let scope: EffectScope | undefined;
let app: App | undefined;
let host: HTMLDivElement | undefined;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  api = createFakeKimiWebApi({}, { projects: true });
  initClientApi(api);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  scope?.stop();
  approvalsStore().approvalsBySession = {};
  sessionsStore().sessions = [];
  sessionsStore().activeSessionId = undefined;
  projectActions().resetProjects();
  resetProjectPanes();
  resetClientApi();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

const session = (id: string, projectId?: string): AppSession => ({ id, title: id, projectId, cwd: '/tmp/atlas', updatedAt: '2026-12-24T00:00:00.000Z' }) as AppSession;

function dock(request: Partial<AppApprovalRequest>, beside?: string) {
  projectActions().setSessionThreads(sessionId, fixture.threads);
  approvalsStore().approvalsBySession = {
    [sessionId]: [{
      approvalId: 'approval-1', sessionId, toolCallId: 'call-1', toolName: 'Bash', action: 'Run a command',
      toolInputDisplay: { kind: 'command', command: 'npm publish' }, createdAt: '2026-12-24T00:00:00.000Z', ...request,
    } as AppApprovalRequest],
  };
  const threads = computed(() => projectsStore().threadsFor(sessionId));
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(ProjectDock) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(ProjectShellKey, {
    projectId: ref('atlas'), sessionId: ref(sessionId), threads, besideThreadId: ref(beside), openThread: vi.fn(), showChanges: vi.fn(),
  } as unknown as ProjectShell);
  app.mount(host);
}

function shell() {
  sessionsStore().sessions = [session('open', 'p0')];
  projectsStore().projects = [
    { id: 'slow', name: 'Slow', coordinatorSessionId: 'chat-slow' },
    { id: 'fast', name: 'Fast', coordinatorSessionId: 'chat-fast' },
  ] as never;
  const selected: string[] = [];
  const notifyError = vi.fn();
  const notifyWarning = vi.fn();
  scope = effectScope();
  const made = scope.run(() => useProjectShell({
    activeSession: shallowRef<AppSession | undefined>(undefined),
    panel: { activeTab: ref(null), panelTabs: ref([]), panelVisible: ref(false), panelExpanded: ref(false), openTab: vi.fn(), hidePanel: vi.fn(), showPanel: vi.fn(), openDiffDetail: vi.fn(), toggleExpanded: vi.fn() } as never,
    areaWidth: ref(1200), mobile: ref(false),
    chat: () => ({ appendToComposer: vi.fn(), revealMessage: vi.fn(), send: vi.fn(), sendBlocked: false, loading: false }), details: () => null,
    selectSession: (id) => selected.push(id), leaveSession: vi.fn(), pickFolder: async () => undefined, notifyError, notifyWarning, modelName: (id) => id.toUpperCase(), locale: ref('en'), t: (key, params) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }))!;
  return { made, selected, notifyError, notifyWarning };
}

describe('review: requests shown above the project chat', () => {
  it('shows an approval a thread asks for', async () => {
    dock({ agentId: 'tests' });
    await settle();
    expect(host!.querySelector('.qs')).not.toBeNull();
  });

  it('shows an approval asked for by a helper of a thread, which would otherwise wait forever', async () => {
    dock({ agentId: 'agent-helper-of-tests' });
    await settle();
    expect(host!.querySelector('.qs')).not.toBeNull();
  });
});

describe('a request by the helper of a thread, which carries the id of the thread', () => {
  it('names the thread', async () => {
    dock({ agentId: 'agent-helper-of-tests', threadId: 'tests' });
    await settle();
    expect(host!.querySelector('.qs')?.textContent).toContain('Fix checkout tests');
  });

  it('is not repeated above the chat while the thread is open beside it', async () => {
    dock({ agentId: 'agent-helper-of-tests', threadId: 'tests' }, 'tests');
    await settle();
    expect(host!.querySelector('.qs')).toBeNull();
  });
});

describe('review: opening projects from the sidebar', () => {
  it('ends on the project clicked last when the first one is slow to open', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    vi.spyOn(api, 'getSession').mockImplementation(async (id) => {
      if (id === 'chat-slow') await held;
      return session(id, id === 'chat-slow' ? 'slow' : 'fast');
    });
    const { made, selected } = shell();
    const first = made.openProject('slow');
    await made.openProject('fast');
    release();
    await first;
    expect(selected.at(-1)).toBe('chat-fast');
  });

  it('does not replace the chat of a project because the server could not be reached for a moment', async () => {
    vi.spyOn(api, 'getSession').mockRejectedValue(new TypeError('Failed to fetch'));
    const create = vi.spyOn(api, 'createProjectSession').mockResolvedValue({
      session: session('chat-new', 'fast'), project: { id: 'fast', name: 'Fast', coordinatorSessionId: 'chat-new' },
    } as never);
    const { made } = shell();
    await made.openProject('fast');
    expect(create).not.toHaveBeenCalled();
  });

  it('replaces the chat of a project only when the server says it no longer exists', async () => {
    vi.spyOn(api, 'getSession').mockRejectedValue(new DaemonApiError({ code: 40401, msg: 'gone', requestId: 'r' }));
    const create = vi.spyOn(api, 'createProjectSession').mockResolvedValue({
      session: session('chat-new', 'fast'), project: { id: 'fast', name: 'Fast', coordinatorSessionId: 'chat-new' },
    } as never);
    const { made, selected } = shell();
    await made.openProject('fast');
    expect(create).toHaveBeenCalledTimes(1);
    expect(selected).toEqual(['chat-new']);
  });

  it('offers to try again after a failure, and then opens the chat', async () => {
    const get = vi.spyOn(api, 'getSession').mockRejectedValueOnce(new TypeError('Failed to fetch'));
    get.mockResolvedValue(session('chat-fast', 'fast'));
    const { made, selected, notifyError } = shell();
    await made.openProject('fast');
    expect(selected).toEqual([]);
    const retry = notifyError.mock.calls[0]![2] as () => void;
    retry();
    await vi.waitFor(() => expect(selected).toEqual(['chat-fast']));
  });

  it('creates one chat when a project without a chat is clicked twice', async () => {
    const create = vi.spyOn(api, 'createProjectSession').mockImplementation(async () => ({
      session: session('chat-new', 'bare'), project: { id: 'bare', name: 'Bare', coordinatorSessionId: 'chat-new' },
    }) as never);
    const { made } = shell();
    projectsStore().projects = [{ id: 'bare', name: 'Bare' }] as never;
    await Promise.all([made.openProject('bare'), made.openProject('bare')]);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ requested: 'old', used: 'new' }, 'sidebar.projectModelReplaced {"requested":"OLD","used":"NEW"}'],
    [{ requested: 'old' }, 'sidebar.projectModelMissing {"requested":"OLD"}'],
    [{ requested: 'old', used: 'old', droppedThinking: 'high' }, 'sidebar.projectEffortDropped {"model":"OLD"}'],
  ])('says once which model the new chat uses when the stored one cannot be used: %o', async (fallback, text) => {
    vi.spyOn(api, 'createProjectSession').mockResolvedValue({
      session: session('chat-new', 'bare'), project: { id: 'bare', name: 'Bare', coordinatorSessionId: 'chat-new' },
      modelFallback: { setting: 'coordinator_model', ...fallback },
    } as never);
    const { made, notifyWarning } = shell();
    projectsStore().projects = [{ id: 'bare', name: 'Bare' }] as never;
    await Promise.all([made.openProject('bare'), made.openProject('bare')]);
    expect(notifyWarning.mock.calls).toEqual([[text]]);
  });
});
