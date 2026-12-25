import { computed, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSession, AppWorkspace } from '../../src/renderer/core/api';
import { useWorkspaceViews, type PanelTab } from '../../src/renderer/client/composables';
import { resetKimiClientDeps, setKimiClientDeps, initClientApi, resetClientApi } from '../../src/renderer/client/client';
import { filesStore, sessionsStore, workspacesStore } from '../../src/renderer/client/stores';
import { noopProductTracker, setProductTracker } from '../../src/renderer/client/contracts';
import { createFakeKimiWebApi, appSession, sessionWorktree } from '../../src/renderer/client/testing';
import { panelTabProps, type PanelAdapterCtx } from '../../src/renderer/components/panel/panelAdapters';

const trust = vi.hoisted(() => ({ gateSubmitForTrust: vi.fn(() => true) }));

vi.mock('../../src/renderer/client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/client/composables')>();
  return { ...actual, useWorkspaceTrust: () => trust };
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
  it('forwards inline diff comments to the composer quote action with file and line provenance', () => {
    const onQuoteAction = vi.fn();
    const tab = { id: 'diff-1', type: 'diff', payload: { root: '/b' } } as PanelTab;
    const ctx = {
      panel: { openDiffDetail: vi.fn(), openFilePreview: vi.fn() },
      client: { ...storeBackedClient(), turns: ref([]) },
      filePreview: {},
      previewStale: ref(false),
      diffStale: ref(false),
      onOpenMedia: vi.fn(),
      onQuoteAction,
      openFile: vi.fn(),
    } as unknown as PanelAdapterCtx;

    const props = panelTabProps(tab, ctx) as {
      onAttachComment: (payload: { path: string; line: number; side: 'old' | 'new'; code: string; comment: string; outdated?: boolean }) => void;
    };
    props.onAttachComment({ path: 'src/a.ts', line: 12, side: 'new', code: 'const x = 1;', comment: 'rename this' });

    expect(onQuoteAction).toHaveBeenCalledExactlyOnceWith(
      { action: 'comment', quote: 'const x = 1;', comment: 'rename this' },
      '/b/src/a.ts:L12',
    );

    props.onAttachComment({ path: 'src/a.ts', line: 9, side: 'old', code: 'gone();', comment: 'why?' });
    expect(onQuoteAction).toHaveBeenLastCalledWith(
      { action: 'comment', quote: 'gone();', comment: 'why?' },
      '/b/src/a.ts:L9 (deleted line; the number is from the old side of the diff, not the current file)',
    );
    props.onAttachComment({ path: 'src/a.ts', line: 7, side: 'new', code: 'x();', comment: 'hm', outdated: true });
    expect(onQuoteAction).toHaveBeenLastCalledWith(
      { action: 'comment', quote: 'x();', comment: 'hm' },
      '/b/src/a.ts:L7 (the file changed since; this line is no longer in the diff)',
    );
  });

  it('names the whole range and its side when a diff comment covers several lines', () => {
    const onQuoteAction = vi.fn();
    const tab = { id: 'diff-1', type: 'diff', payload: { root: '/b' } } as PanelTab;
    const ctx = { client: { ...storeBackedClient(), turns: ref([]) }, onQuoteAction } as unknown as PanelAdapterCtx;
    const props = panelTabProps(tab, ctx) as { onAttachComment: (payload: unknown) => void };
    const sourceOf = (over: object): string => {
      props.onAttachComment({ path: 'src/a.ts', line: 9, side: 'new', code: 'a\nb', comment: 'why?', ...over });
      expect(onQuoteAction.mock.lastCall![0]).toEqual({ action: 'comment', quote: 'a\nb', comment: 'why?' });
      return onQuoteAction.mock.lastCall![1] as string;
    };

    expect(sourceOf({ range: { side: 'new', newLines: [4, 9] } })).toBe('/b/src/a.ts:L4-L9');
    expect(sourceOf({ side: 'old', range: { side: 'old', oldLines: [4, 9] } })).toBe(
      '/b/src/a.ts:L4-L9 (old side of the diff; the numbers are from before the change, not the current file)',
    );
    expect(sourceOf({ range: { side: 'both', oldLines: [5, 6], newLines: [4, 9] }, outdated: true })).toBe(
      '/b/src/a.ts:L4-L9 (quoted as a diff: "-" lines are deleted and were L5-L6 before the change, "+" lines are added; the file changed since; these lines are no longer in the diff)',
    );
  });

  it('passes the selected root, latest assistant turn and file preview opener to the Changes panel', () => {
    const adapter = panelTabProps;
    const tab = { id: 'diff-1', type: 'diff', payload: { root: '/b' } } as PanelTab;
    const panel = {
      openDiffDetail: vi.fn(),
      openFilePreview: vi.fn(),
    };
    const client = {
      ...storeBackedClient(),
      turns: ref([
        { id: 'u1', role: 'user' },
        { id: 'a1', role: 'assistant', daemonTurnId: 4 },
        { id: 'a2', role: 'assistant', daemonTurnId: 9 },
      ]),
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
      root: string;
      turnNumber: number | null;
      onSelectRoot: (root: string) => void;
      onOpenFile: (path: string) => void;
    };
    expect(props.roots).toEqual(['/a', '/b']);
    expect(props.cwd).toBe('/b');
    expect(props.root).toBe('/b');
    expect(props.turnNumber).toBe(9);

    props.onSelectRoot('/a');
    props.onOpenFile('src/a.ts');
    expect(panel.openDiffDetail).toHaveBeenCalledExactlyOnceWith('/a');
    expect(panel.openFilePreview).toHaveBeenCalledExactlyOnceWith({ path: '/b/src/a.ts' });
  });

  it('reads and opens the files of a thread in its own worktree', () => {
    const status = { branch: 'kimi/fix', ahead: 1, behind: 0, entries: { 'src/a.ts': 'modified' }, additions: 1, deletions: 0, pullRequest: null };
    filesStore().setAgentGitStatus('s1', 't1', status as never);
    filesStore().selectedDiffPath = 'src/a.ts';
    const panel = { detailDiffMode: ref('list'), detailDiffPath: ref(null), selectDiffFile: vi.fn(), openFilePreview: vi.fn() };
    const ctx = {
      panel, client: { ...storeBackedClient(), changes: ref([{ path: 'other.ts', status: 'added' }]), gitInfo: ref(null) },
      filePreview: {}, previewStale: ref(false), diffStale: ref(false),
      project: () => ({ projectId: 'p1', changes: { agentId: 't1', path: '/worktrees/fix' } }),
    } as unknown as PanelAdapterCtx;
    fileDiffs.loadFileDiff.mockClear();

    const props = panelTabProps({ id: 'd', type: 'diff', title: '', payload: { agentId: 't1' } }, ctx) as Record<string, any>;
    expect(props['changes']).toEqual([{ path: 'src/a.ts', status: 'modified' }]);
    expect(props['cwd']).toBe('/worktrees/fix');
    expect(props['roots']).toEqual(['/worktrees/fix']);
    props['onOpen']('src/a.ts');
    props['onRefresh']();
    props['onOpenFile']('src/a.ts');
    expect(panel.selectDiffFile).toHaveBeenCalledExactlyOnceWith('src/a.ts', undefined, 't1');
    expect(fileDiffs.loadFileDiff).toHaveBeenCalledExactlyOnceWith('src/a.ts', { preserveCurrent: true, agentId: 't1' });
    expect(panel.openFilePreview).toHaveBeenCalledExactlyOnceWith({ path: '/worktrees/fix/src/a.ts' });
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
