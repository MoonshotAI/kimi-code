import { computed, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSession, AppWorkspace } from '../../src/renderer/core/api';
import { useWorkspaceViews, type PanelTab } from '../../src/renderer/client/composables';
import { resetKimiClientDeps, setKimiClientDeps, initClientApi, resetClientApi } from '../../src/renderer/client/client';
import { filesStore, sessionsStore, workspacesStore } from '../../src/renderer/client/stores';
import { noopProductTracker, setProductTracker } from '../../src/renderer/client/contracts';
import { createFakeKimiWebApi, appSession, sessionWorktree } from '../../src/renderer/client/testing';
import { panelTabProps, type PanelAdapterCtx } from '../../src/renderer/components/panel/panelAdapters';

const fileDiffs = vi.hoisted(() => ({ loadFileDiff: vi.fn() }));
const trust = vi.hoisted(() => ({ gateSubmitForTrust: vi.fn(() => true) }));

vi.mock('../../src/renderer/client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/client/composables')>();
  return {
    ...actual,
    useFileDiffs: () => ({ ...actual.useFileDiffs(), loadFileDiff: fileDiffs.loadFileDiff }),
    useWorkspaceTrust: () => trust,
  };
});

interface TreeProps {
  roots: readonly string[];
  root: string;
  cwd: string;
  sessionId: string | null;
  onSelectRoot: (root: string) => void;
  onSelectFile: (path: string) => void;
}

function makeWorkspace(id: string, root: string, additionalDirs: string[]): AppWorkspace {
  return { id, root, name: id, kind: 'managed', additionalDirs, sessionCount: 0 };
}

function makeSession(id: string, workspaceId: string, cwd: string): AppSession {
  return { id, workspaceId, cwd } as AppSession;
}

function openSession(id: string): void {
  sessionsStore().setActiveSessionId(id);
  const session = sessionsStore().sessions.find((item) => item.id === id);
  if (session !== undefined) workspacesStore().selectWorkspace(workspacesStore().workspaceIdForSession(session));
}

function storeBackedClient() {
  return {
    activeSessionId: computed(() => sessionsStore().activeSessionId ?? null),
    status: computed(() => ({
      cwd: sessionsStore().sessions.find((item) => item.id === sessionsStore().activeSessionId)?.cwd ?? '',
    })),
  };
}

function makeCtx() {
  const tab = { id: 'file-1', type: 'file', payload: { path: '/a/file.ts' } } as PanelTab;
  const panel = {
    panelTabs: ref([tab]),
    closeTab: vi.fn(),
    activateTab: vi.fn(),
    updateTabPayload: vi.fn(),
    openFilePreview: vi.fn(),
  };
  const filePreview = {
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
    openPreviewInEditor: vi.fn(),
    revealPreviewFile: vi.fn(),
    refreshFilePreview: vi.fn(),
  };
  const client = storeBackedClient();
  const ctx = {
    panel,
    client,
    filePreview,
    previewStale: ref(false),
    diffStale: ref(false),
    onOpenMedia: vi.fn(),
    openFile: vi.fn(),
  } as unknown as PanelAdapterCtx;
  return { tab, panel, ctx };
}

function treeProps(tab: PanelTab, ctx: PanelAdapterCtx): TreeProps {
  return (panelTabProps(tab, ctx) as { tree: TreeProps }).tree;
}

beforeEach(() => {
  vi.stubGlobal('WebSocket', undefined);
  initClientApi(createFakeKimiWebApi({ getWorkspaceTrust: async () => ({ trusted: true }) } as never));
  setKimiClientDeps({
    t: (key) => key,
  });
  workspacesStore().workspaces = [
    makeWorkspace('wm_1', '/a', ['/b']),
    makeWorkspace('wm_2', '/x', ['/y']),
  ];
  workspacesStore().hiddenWorkspaceIds = [];
  workspacesStore().sessionsHasMoreByWorkspace = {};
  sessionsStore().setSessions([makeSession('s1', 'wm_1', '/a'), makeSession('s2', 'wm_2', '/x')]);
  openSession('s1');
  filesStore().fileTreeRootByWorkspace = {};
  filesStore().selectedDiffPath = null;
  setProductTracker(noopProductTracker);
});

afterEach(() => {
  resetClientApi();
  resetKimiClientDeps();
  workspacesStore().workspaces = [];
  workspacesStore().hiddenWorkspaceIds = [];
  workspacesStore().storedActiveWorkspaceId = null;
  sessionsStore().setActiveSessionId(undefined);
  sessionsStore().setSessions([]);
  filesStore().fileTreeRootByWorkspace = {};
  setProductTracker(noopProductTracker);
});

describe('desktop file preview panel adapter workspace roots', () => {
  it('provides and shares roots without changing the file payload on root selection', () => {
    const { tab, panel, ctx } = makeCtx();
    let tree = treeProps(tab, ctx);
    expect(tree.roots).toEqual(['/a', '/b']);
    expect(tree.root).toBe('/a');
    expect(tree.cwd).toBe('/a');
    expect(tree.sessionId).toBe('s1');

    tree.onSelectRoot('/b');
    expect(treeProps(tab, ctx).root).toBe('/b');
    expect(panel.updateTabPayload).not.toHaveBeenCalled();

    openSession('s2');
    expect(treeProps(tab, ctx).root).toBe('/x');
    treeProps(tab, ctx).onSelectRoot('/y');
    openSession('s1');
    expect(treeProps(tab, ctx).root).toBe('/b');

    workspacesStore().workspaces[0]!.additionalDirs = [];
    expect(treeProps(tab, ctx).root).toBe('/a');

    treeProps(tab, ctx).onSelectFile('/a/next.ts');
    expect(panel.updateTabPayload).toHaveBeenCalledWith('file-1', { path: '/a/next.ts' });
  });

  it('roots a worktree session at its worktree directory instead of the project root', () => {
    sessionsStore().setSessions([
      appSession({ id: 's1', cwd: '/wt/a', workspaceId: 'wm_1', worktree: sessionWorktree('ready', { path: '/wt/a' }) }),
    ]);
    openSession('s1');
    const { tab, ctx } = makeCtx();

    const tree = treeProps(tab, ctx);
    expect(tree.roots).toEqual(['/wt/a', '/b']);
    expect(tree.root).toBe('/wt/a');

    const diffTab = { id: 'diff-1', type: 'diff', payload: {} } as PanelTab;
    const diffCtx = {
      panel: { detailDiffMode: ref('list'), detailDiffPath: ref(null) },
      client: {
        ...storeBackedClient(),
        changes: ref([]),
        gitInfo: ref(null),
      },
      diffStale: ref(false),
    } as unknown as PanelAdapterCtx;
    expect((panelTabProps(diffTab, diffCtx) as { roots: string[] }).roots).toEqual(['/wt/a', '/b']);
  });

  it('falls back for a single root and no registered workspace', () => {
    workspacesStore().workspaces = [makeWorkspace('wm_single', '/single', [])];
    sessionsStore().setSessions([makeSession('s1', 'wm_single', '/single'), makeSession('s2', 'wm_gone', '/a')]);
    openSession('s1');
    const { tab, ctx } = makeCtx();
    expect(treeProps(tab, ctx).roots).toEqual(['/single']);
    expect(treeProps(tab, ctx).root).toBe('/single');

    workspacesStore().hiddenWorkspaceIds = ['wm_single', 'wm_gone'];
    openSession('s2');
    const { activeWorkspaceId } = useWorkspaceViews();
    expect(activeWorkspaceId.value).toBeNull();
    const tree = treeProps(tab, ctx);
    expect(tree.roots).toEqual(['/a']);
    expect(tree.root).toBe('/a');
  });
});

describe('diff panel adapter workspace roots', () => {
  it.each([undefined, '/b'])('tells the panel how reading the git status is going (root %s)', (root) => {
    const tab = { id: 'diff-1', type: 'diff', payload: root === undefined ? {} : { root } } as PanelTab;
    const ctx = {
      panel: { detailDiffMode: ref('list'), detailDiffPath: ref(null) },
      client: { ...storeBackedClient(), changes: ref([]), gitInfo: ref(null) },
      diffStale: ref(false),
    } as unknown as PanelAdapterCtx;
    const reading = (): unknown => (panelTabProps(tab, ctx) as { reading: string }).reading;
    const key = root === undefined ? 's1' : `s1\0${root}`;
    filesStore().clearSessionGitStatus('s1');

    expect(reading()).toBe('loading');
    filesStore().setGitStatusProblem(key, 'failed');
    expect(reading()).toBe('failed');
    filesStore().setGitStatusProblem(key, 'unavailable');
    expect(reading()).toBe('unavailable');
    filesStore().clearSessionGitStatus('s1');
  });

  it('uses the selected root for status, file diff, refresh and file preview', () => {
    const adapter = panelTabProps;
    const status = { branch: 'feature', ahead: 2, behind: 1, entries: { 'src/a.ts': 'modified' }, additions: 3, deletions: 1, pullRequest: null };
    filesStore().gitStatusBySessionRoot = { s1: { '/b': status } };
    filesStore().selectedDiffPath = 'src/a.ts';
    const tab = { id: 'diff-1', type: 'diff', payload: { root: '/b' } } as PanelTab;
    const panel = {
      detailDiffMode: ref('list'),
      detailDiffPath: ref(null),
      openDiffDetail: vi.fn(),
      selectDiffFile: vi.fn(),
      openFilePreview: vi.fn(),
    };
    const client = {
      ...storeBackedClient(),
      changes: ref([]),
      gitInfo: ref(null),
    };
    const ctx = {
      panel,
      client,
      filePreview: {},
      previewStale: ref(false),
      diffStale: ref(false),
      onOpenMedia: vi.fn(),
      openFile: vi.fn(),
    } as unknown as PanelAdapterCtx;

    const props = adapter(tab, ctx) as {
      roots: string[];
      cwd: string;
      changes: { path: string; status: string }[];
      gitInfo: { branch: string };
      onSelectRoot: (root: string) => void;
      onOpen: (path: string) => void;
      onRefresh: () => void;
      onOpenFile: (path: string) => void;
      reading: string;
      onReload: () => void;
    };
    expect(props.reading).toBe('ready');
    expect(props.roots).toEqual(['/a', '/b']);
    expect(props.cwd).toBe('/b');
    expect(props.gitInfo.branch).toBe('feature');
    expect(props.changes).toEqual([{ path: 'src/a.ts', status: 'modified' }]);

    props.onSelectRoot('/a');
    props.onOpen('src/a.ts');
    props.onRefresh();
    props.onOpenFile('src/a.ts');
    expect(panel.openDiffDetail).toHaveBeenCalledExactlyOnceWith('/a');
    expect(panel.selectDiffFile).toHaveBeenCalledExactlyOnceWith('src/a.ts', '/b');
    expect(fileDiffs.loadFileDiff).toHaveBeenCalledExactlyOnceWith('src/a.ts', { preserveCurrent: true, root: '/b' });
    expect(panel.openFilePreview).toHaveBeenCalledExactlyOnceWith({ path: '/b/src/a.ts' });

    const getGitStatus = vi.fn().mockResolvedValue(status);
    initClientApi(createFakeKimiWebApi({ getGitStatus } as never));
    props.onReload();
    expect(getGitStatus).toHaveBeenCalledExactlyOnceWith('s1', { root: '/b' }, { root: '/b' });
  });
});

describe('choosing a file in the tree next to an open file', () => {
  it.each([
    ['the same path', '/a', 'src/x.ts', 'src/x.ts', true],
    ['its full path', '/a', '/a/src/x.ts', 'src/x.ts', true],
    ['its path inside the project', '/a', 'src/x.ts', '/a/src/x.ts', true],
    ['another spelling on Windows', 'C:\\Work', 'C:\\Work\\SRC\\X.ts', 'src/x.ts', true],
    ['another spelling elsewhere', '/a', 'src/X.ts', 'src/x.ts', false],
    ['the same name in another folder', '/a', '/b/src/x.ts', 'src/x.ts', false],
  ])('shows the tab that already has the file under %s, or reuses this one', (_name, cwd, openPath, picked, shared) => {
    sessionsStore().setSessions([makeSession('s1', 'wm_1', cwd)]);
    openSession('s1');
    const { tab, panel, ctx } = makeCtx();
    panel.panelTabs.value.push(
      { id: 'files-1', type: 'files' } as PanelTab,
      { id: 'file-2', type: 'file', payload: { path: openPath } } as PanelTab,
    );
    treeProps(tab, ctx).onSelectFile(picked);
    expect(panel.activateTab.mock.calls).toEqual(shared ? [['file-2']] : []);
    expect(panel.updateTabPayload.mock.calls).toEqual(shared ? [] : [['file-1', { path: picked }]]);
  });
});

it('returns from one change to the list of changes', () => {
  filesStore().selectedDiffPath = 'src/a.ts';
  const panel = { detailDiffMode: ref('detail'), detailDiffPath: ref<string | null>('src/a.ts') };
  const props = panelTabProps({ id: 'diff-1', type: 'diff', payload: {} } as PanelTab, {
    panel,
    client: { ...storeBackedClient(), changes: ref([]), gitInfo: ref(null) },
    diffStale: ref(false),
  } as unknown as PanelAdapterCtx) as { onBack: () => void };
  props.onBack();
  expect(panel.detailDiffMode.value).toBe('list');
  expect(panel.detailDiffPath.value).toBeNull();
  expect(filesStore().selectedDiffPath).toBeNull();
});

it.each([
  ['is being sent', { running: false, sending: true, error: 'overloaded' }, false],
  ['is being answered', { running: true, sending: false, error: 'overloaded' }, false],
  ['could not be answered', { running: false, sending: false, error: 'overloaded' }, true],
  ['was answered', { running: false, sending: false, error: null }, false],
])('shows a side question that %s with its error only after it stopped', (_name, { running, sending, error }, failed) => {
  const of = <T>(value: T) => (agentId: string) => (agentId === 'side-1' ? value : undefined);
  const props = panelTabProps({ id: 'btw-1', type: 'btw', payload: { parentId: 's2', agentId: 'side-1', seq: 1 } } as PanelTab, {
    panel: {},
    client: {
      ...storeBackedClient(),
      sideChatRunningOf: of(running),
      sideChatSendingOf: of(sending),
      sideChatTurnErrorOf: of(error),
      sideChatTurnsOf: () => [],
    },
  } as unknown as PanelAdapterCtx);
  expect(props).toMatchObject({ running, sending, turnFailed: failed, turnError: error });
});

it('sends and stops a side chat of its own conversation, and only in a trusted project', async () => {
  const send = vi.fn(async () => true);
  const cancel = vi.fn(async () => true);
  const props = panelTabProps({ id: 'btw-1', type: 'btw', payload: { parentId: 's2', agentId: 'side-1', seq: 1 } } as PanelTab, {
    panel: {},
    client: {
      ...storeBackedClient(),
      sideChatRunningOf: () => false,
      sideChatSendingOf: () => false,
      sideChatTurnErrorOf: () => null,
      sideChatTurnsOf: () => [],
      sendSideChatPromptOn: send,
      cancelSideChatOn: cancel,
    },
  } as unknown as PanelAdapterCtx) as { onSend: (text: string) => Promise<boolean>; onInterrupt: () => void };

  trust.gateSubmitForTrust.mockReturnValueOnce(false);
  expect(await props.onSend('why?')).toBe(false);
  expect(send).not.toHaveBeenCalled();
  expect(await props.onSend('why?')).toBe(true);
  expect(send).toHaveBeenCalledExactlyOnceWith('s2', 'side-1', { text: 'why?', attachments: undefined, snapshot: undefined });
  props.onInterrupt();
  expect(cancel).toHaveBeenCalledExactlyOnceWith('s2', 'side-1');
});
