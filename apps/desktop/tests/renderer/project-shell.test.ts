import { computed, effectScope, nextTick, reactive, ref, shallowRef, type EffectScope } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppProjectThread, AppSession } from '../../src/renderer/core/api';

const fakes = vi.hoisted(() => ({ store: null as never as Record<string, unknown>, pane: null as never as Record<string, unknown>, sessions: null as never as Record<string, unknown>, revealThread: vi.fn() }));

vi.mock('../../src/renderer/client/stores', () => ({
  projectsStore: () => fakes.store,
  sessionsStore: () => fakes.sessions,
  projectWorktreesStore: () => ({ mergePreviewById: { p1: { targetBranch: 'main', mainFolderDirtyFiles: [], items: [] } } }),
}));
vi.mock('../../src/renderer/client/composables', async () => {
  const vue = await import('vue');
  return {
    useProjectPane: () => fakes.pane,
    projectActions: () => fakes.store,
    openProjectThread: fakes.revealThread,
    useProject: (session: { value?: { id: string; projectId?: string } }) => ({
      projectId: vue.computed(() => session.value?.projectId),
      sessionId: vue.computed(() => session.value?.id),
      project: vue.computed(() => (fakes.store.detailById as Record<string, unknown>)[session.value?.projectId ?? '']),
      threads: vue.computed(() => (fakes.store.threadsBySession as Record<string, unknown[]>)[session.value?.id ?? ''] ?? []),
    }),
  };
});

import { PROJECT_PANEL_BESIDE_MIN, useProjectShell } from '../../src/renderer/components/projects/useProjectShell';
import { projectEntryPath } from '../../src/renderer/components/projects/useProjectFilePreview';

interface PaneState { view: string; threadId?: string; expandedThreadId?: string }

let scope: EffectScope;
afterEach(() => scope.stop());

const thread = (id: string, extra: Partial<AppProjectThread> = {}) => ({ id, title: id, status: 'working', ...extra }) as AppProjectThread;
const coordinator = { id: 's1', projectId: 'p1' } as AppSession;

function setup(options: { session?: AppSession; threads?: AppProjectThread[]; width?: number; mobile?: boolean; expanded?: string; tab?: string | null; visible?: boolean } = {}) {
  const state = ref<PaneState>({ view: 'threads', ...(options.expanded ? { expandedThreadId: options.expanded } : {}) });
  const patch = (next: Partial<PaneState>) => { state.value = { ...state.value, ...next }; };
  fakes.pane = {
    state,
    showThreads: () => patch({ view: 'threads', threadId: undefined }),
    showDetails: () => patch({ view: 'details' }),
    closeThread: () => patch({ threadId: undefined }),
    openThread: vi.fn((id: string, o?: { expand?: boolean }) => patch(o?.expand ? { expandedThreadId: id } : { view: 'threads', threadId: id })),
    expandThread: (id: string) => patch({ expandedThreadId: id, threadId: undefined }),
    collapseThread: () => patch({ threadId: state.value.threadId ?? state.value.expandedThreadId, expandedThreadId: undefined }),
  };
  const threadsBySession = ref<Record<string, AppProjectThread[]>>(options.threads ? { s1: options.threads } : {});
  fakes.store = {
    projects: [{ id: 'p1', name: 'Atlas', coordinatorSessionId: 's1' }, { id: 'p2', name: 'Site', coordinatorSessionId: 's2' }, { id: 'p3', name: 'New' }],
    detailById: { p1: { name: 'Atlas', roles: [{ id: 'reviewer', name: 'Reviewer' }] } },
    get threadsBySession() { return threadsBySession.value; },
    fetchProjectSession: vi.fn(async (id: string) => ({ id, projectId: 'p2' })),
    createProjectSession: vi.fn(async () => ({ session: { id: 's-new' } })),
    archiveProject: vi.fn(async () => undefined),
    updateProject: vi.fn(async () => undefined),
    renameProject: vi.fn(async () => { throw new Error('offline'); }),
  };
  fakes.sessions = { sessions: [coordinator], upsertSessionSorted: vi.fn() };
  const activeType = ref<string | null>(options.tab ?? null);
  const panelVisible = ref(options.visible ?? false);
  const panel = {
    activeTab: computed(() => (activeType.value === null ? null : { type: activeType.value })),
    panelTabs: ref([]), panelVisible, panelExpanded: ref(false), toggleExpanded: vi.fn(), showPanel: vi.fn(), openDiffDetail: vi.fn(),
    openTab: vi.fn((type: string) => { activeType.value = type; panelVisible.value = true; }),
    hidePanel: vi.fn(() => { panelVisible.value = false; }),
  };
  const chat = reactive({ appendToComposer: vi.fn(), revealMessage: vi.fn(), send: vi.fn(), sendBlocked: false, loading: false });
  const details = { editRole: vi.fn() };
  const activeSession = shallowRef<AppSession | undefined>(options.session ?? coordinator);
  const calls = { selectSession: vi.fn<(id: string) => void>(), leaveSession: vi.fn(), pickFolder: vi.fn(async (): Promise<string | undefined> => '/moved/atlas'), notifyError: vi.fn(), notifyWarning: vi.fn(), modelName: (id: string) => id };
  scope = effectScope();
  const shell = scope.run(() => useProjectShell({
    activeSession, panel: panel as never, areaWidth: ref(options.width ?? 1171), mobile: ref(options.mobile ?? false),
    chat: () => chat, details: () => details, locale: ref('en'),
    t: (key, params) => (params ? `${key} ${JSON.stringify(params)}` : key), ...calls,
  }))!;
  return { shell, state, threadsBySession, panel, panelVisible, activeType, chat, details, activeSession, ...calls };
}

beforeEach(() => vi.clearAllMocks());

describe('the panel of a project', () => {
  it('opens on Threads when the first thread starts, and not when a project with threads is opened', async () => {
    const fresh = setup({ threads: [] });
    fresh.threadsBySession.value = { s1: [thread('t1')] };
    await nextTick();
    expect(fresh.panel.openTab).toHaveBeenCalledWith('project-threads');
    scope.stop();

    const old = setup();
    old.threadsBySession.value = { s1: [thread('t1')] };
    await nextTick();
    expect(old.panel.openTab).not.toHaveBeenCalled();
  });

  it('stays closed when the user is in another session and leaves an open panel alone', async () => {
    const plain = setup({ session: { id: 's1' } as AppSession, threads: [] });
    plain.threadsBySession.value = { s1: [thread('t1')] };
    await nextTick();
    expect(plain.panel.openTab).not.toHaveBeenCalled();
    scope.stop();

    const open = setup({ threads: [], tab: 'project-details', visible: true });
    open.threadsBySession.value = { s1: [thread('t1')] };
    await nextTick();
    expect(open.activeType.value).toBe('project-details');
  });

  it('covers the chat only in a narrow window of a project', () => {
    expect(setup({ width: PROJECT_PANEL_BESIDE_MIN - 1, visible: true }).shell.covering.value).toBe(true);
    scope.stop();
    expect(setup({ width: PROJECT_PANEL_BESIDE_MIN, visible: true }).shell.covering.value).toBe(false);
    scope.stop();
    expect(setup({ width: 500, visible: true, session: { id: 's1' } as AppSession }).shell.covering.value).toBe(false);
  });
});

describe('threads', () => {
  it('open beside the chat; an expanded thread takes the left and another one opens beside it', () => {
    const { shell, state, panel } = setup({ threads: [thread('t1'), thread('t2')] });
    shell.openThread('t1', 'm1');
    expect(panel.openTab).toHaveBeenCalledWith('project-threads');
    expect(fakes.pane.openThread).toHaveBeenCalledWith('t1', { messageId: 'm1', focus: undefined });
    shell.expandThread('t1');
    expect(shell.expandedThreadId.value).toBe('t1');
    shell.openThread('t2');
    expect(shell.expandedThreadId.value).toBe('t1');
    expect(state.value.threadId).toBe('t2');
  });

  it('go back beside the chat when a link leads to the project chat, which then shows the message', async () => {
    const { shell, state, chat } = setup({ threads: [thread('t1')], tab: 'diff', visible: true });
    shell.expandThread('t1');
    shell.openThread('main', 'report:t1:2');
    await nextTick();
    expect(shell.expandedThreadId.value).toBeUndefined();
    expect(state.value.threadId).toBe('t1');
    expect(chat.revealMessage).toHaveBeenCalledWith('report:t1:2');
  });

  it('never take the place of the chat on a phone, also when one was expanded on a wide screen', () => {
    const { shell, state } = setup({ threads: [thread('t1')], mobile: true, expanded: 't1' });
    expect(shell.expandedThreadId.value).toBeUndefined();
    expect(state.value).toMatchObject({ threadId: 't1', expandedThreadId: undefined });
  });

  it('that no longer exist give the chat its place back', async () => {
    const { shell, threadsBySession } = setup({ threads: [thread('t1')] });
    shell.expandThread('t1');
    threadsBySession.value = { s1: [] };
    await nextTick();
    expect(shell.expandedThreadId.value).toBeUndefined();
  });

  it('decide which folder Changes reads: the open thread with its own worktree, else the project', () => {
    const own = thread('t1', { workspace: { kind: 'worktree', worktreeId: 'w', path: '/w/t1', baseRef: 'main', baseCommit: 'c', link: 'attached' } });
    const { shell } = setup({ threads: [own, thread('t2')] });
    expect(shell.changes.value).toBeUndefined();
    shell.openThread('t1');
    expect(shell.changes.value).toEqual({ agentId: 't1', path: '/w/t1' });
    shell.openThread('t2');
    expect(shell.changes.value).toBeUndefined();
  });
});

describe('closing with the keyboard', () => {
  it('closes the panel on Threads or Details, then returns an expanded thread to the chat, then does nothing special', () => {
    const { shell, panelVisible } = setup({ threads: [thread('t1')], tab: 'project-details', visible: true });
    shell.expandThread('t1');
    expect(shell.closeActiveView()).toBe(true);
    expect(panelVisible.value).toBe(false);
    expect(shell.expandedThreadId.value).toBe('t1');
    expect(shell.closeActiveView()).toBe(true);
    expect(shell.expandedThreadId.value).toBeUndefined();
    expect(shell.closeActiveView()).toBe(false);
  });

  it('leaves ordinary tabs and ordinary sessions to the existing handling', () => {
    expect(setup({ tab: 'diff', visible: true }).shell.closeActiveView()).toBe(false);
    scope.stop();
    expect(setup({ session: { id: 's1' } as AppSession, tab: 'files', visible: true }).shell.closeActiveView()).toBe(false);
  });
});

describe('projects', () => {
  it('open their chat, fetching or creating it when it is not loaded', async () => {
    const { shell, selectSession } = setup();
    await shell.openProject('p2');
    expect(fakes.store.fetchProjectSession).toHaveBeenCalledWith('s2');
    await shell.openProject('p3');
    expect(fakes.store.createProjectSession).toHaveBeenCalledWith('p3', { setAsPrimary: true, locale: 'en' });
    expect(selectSession.mock.calls).toEqual([['s2'], ['s-new']]);
  });

  it('open at a thread, also when their chat is not on screen yet', async () => {
    const { shell, state, selectSession } = setup();
    await shell.openProjectThread('p2', 't9');
    expect(fakes.revealThread).toHaveBeenCalledWith('s2', 't9');
    expect(selectSession).toHaveBeenCalledWith('s2');
    expect(state.value.threadId).toBeUndefined();
    await shell.openProjectThread('p1', 't1');
    expect(state.value.threadId).toBe('t1');
  });

  it('open at a thread also when their own chat is active behind another main view', async () => {
    const { shell, selectSession, panel } = setup();
    selectSession.mockImplementation(() => { expect(panel.openTab).not.toHaveBeenCalled(); });
    await shell.openProjectThread('p1', 't1');
    expect(selectSession).toHaveBeenCalledWith('s1');
    expect(panel.openTab).toHaveBeenCalledWith('project-threads');
  });

  it('show what a sub-session has that main does not, also when it is done', async () => {
    const at = (link: string) => ({ workspace: { kind: 'worktree', link, path: '/w/1' } }) as Partial<AppProjectThread>;
    const { shell, panel } = setup({ threads: [thread('t1', at('attached')), thread('t2', at('released'))] });
    shell.showChanges('t1');
    shell.showChanges('t2');
    await nextTick();
    const branch = { scope: 'branch', baseRef: 'main' };
    expect(panel.openDiffDetail.mock.calls).toEqual([[undefined, { agentId: 't1', ...branch }], ['/w/1', { agentId: 't2', ...branch }]]);
  });

  it('ask about a sub-session in the chat, not while a turn runs', async () => {
    const { shell, chat } = setup({ threads: [thread('t1')] });
    shell.expandThread('t1');
    chat.sendBlocked = true;
    shell.askAbout('Fix login');
    expect(chat.send).not.toHaveBeenCalled();
    chat.sendBlocked = false;
    shell.askAbout('Fix login');
    expect(chat.send.mock.calls).toEqual([['projectWorktrees.notInMain.question {"title":"Fix login"}']]);
    expect(shell.expandedThreadId.value).toBeUndefined();
  });

  it('ask in the chat of another project once it has loaded, and only write the question while its turn runs', async () => {
    const { shell, chat, selectSession, activeSession } = setup();
    selectSession.mockImplementation((id: string) => { activeSession.value = { id, projectId: id === 's1' ? 'p1' : 'p2' } as AppSession; });
    chat.loading = true;
    const asked = shell.askInProject('p2', 'Fix login');
    await vi.waitFor(() => { expect(shell.projectId.value).toBe('p2'); });
    expect(chat.send).not.toHaveBeenCalled();
    chat.loading = false;
    await asked;
    expect(chat.send).toHaveBeenCalledOnce();
    chat.sendBlocked = true;
    await shell.askInProject('p1', 'Fix login');
    expect(chat.send).toHaveBeenCalledOnce();
    expect(chat.appendToComposer).toHaveBeenCalledWith('projectWorktrees.notInMain.question {"title":"Fix login"}');
  });

  it('are left when they are archived or deleted while open, and a failure is reported', async () => {
    const { shell, leaveSession, notifyError } = setup();
    await shell.archiveProject('p2');
    expect(leaveSession).not.toHaveBeenCalled();
    await shell.archiveProject('p1');
    shell.onDeleted('p1');
    expect(leaveSession).toHaveBeenCalledTimes(2);
    await shell.renameProject('p1', 'Other');
    expect(notifyError).toHaveBeenCalledWith('sidebar.projectRenameFailed', expect.any(Error));
  });

  it('come back from the archive, and get another folder when theirs is gone', async () => {
    const { shell, pickFolder, leaveSession } = setup();
    await shell.restoreProject('p1');
    expect(fakes.store.archiveProject).toHaveBeenCalledWith('p1', false);
    expect(leaveSession).not.toHaveBeenCalled();
    await shell.locateProject('p1');
    pickFolder.mockResolvedValueOnce(undefined);
    await shell.locateProject('p2');
    expect((fakes.store.updateProject as ReturnType<typeof vi.fn>).mock.calls).toEqual([['p1', { workspacePath: '/moved/atlas' }]]);
  });

  it('put a role request into the project chat, also while a thread is expanded', async () => {
    const { shell, chat } = setup({ threads: [thread('t1')] });
    shell.expandThread('t1');
    shell.requestRolePrompt({ roleId: 'reviewer', mode: 'change' });
    await nextTick();
    expect(shell.expandedThreadId.value).toBeUndefined();
    expect(chat.appendToComposer).toHaveBeenCalledWith('projectDetails.rolePrompt.change {"name":"Reviewer"}');
  });

});

it('joins a path inside a folder entry with the separator of its platform', () => {
  expect(projectEntryPath('/a/docs/', 'x/y.md')).toBe('/a/docs/x/y.md');
  expect(projectEntryPath('C:\\docs', 'x/y.md')).toBe('C:\\docs\\x\\y.md');
  expect(projectEntryPath('/a/file.md')).toBe('/a/file.md');
});
