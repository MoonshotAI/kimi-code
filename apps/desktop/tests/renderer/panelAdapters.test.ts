import { computed, ref, shallowRef } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSession, AppWorkspace } from '@moonshot-ai/app-core/api';
import type { FilePreviewPanelPreview } from '@moonshot-ai/app-components';
import type { PanelTab } from '@moonshot-ai/app-client/composables';
import { resetKimiClientDeps, setKimiClientDeps, initClientApi, resetClientApi } from '@moonshot-ai/app-client/client';
import { configStore, filesStore, sessionsStore, workspacesStore } from '@moonshot-ai/app-client/stores';
import { noopProductTracker, setProductTracker } from '@moonshot-ai/app-client/contracts';
import { createFakeKimiWebApi, appSession, sessionWorktree } from '@moonshot-ai/app-client/testing';
import { filePreviewPanelProps, panelTabProps, type FilePanelAdapterCtx, type PanelAdapterCtx } from '../../src/renderer/components/panel/panelAdapters';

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
    activeWorkspaceId: computed(() => workspacesStore().activeWorkspaceId),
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
    previewBlob: shallowRef<Blob | null>(null),
    previewRefreshError: ref<string | null>(null),
    previewAbsolutePath: ref(null),
    previewTarget: ref(null),
    previewExternalActions: ref(false),
    previewNormalizedPath: ref(null),
    previewRefreshing: ref(false),
    openPreviewInEditor: vi.fn(),
    revealPreviewFile: vi.fn(),
    refreshFilePreview: vi.fn(),
    downloadPreviewFile: vi.fn<() => Promise<Blob | null>>(),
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
  } as unknown as PanelAdapterCtx & FilePanelAdapterCtx;
  return { tab, panel, filePreview, ctx };
}

function treeProps(tab: PanelTab, ctx: FilePanelAdapterCtx): TreeProps {
  return (filePreviewPanelProps(tab, ctx) as { tree: TreeProps }).tree;
}

function previewProps(tab: PanelTab, ctx: FilePanelAdapterCtx): FilePreviewPanelPreview {
  return (filePreviewPanelProps(tab, ctx) as { preview: FilePreviewPanelPreview }).preview;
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
  configStore().resetConfig();
  workspacesStore().workspaces = [];
  workspacesStore().hiddenWorkspaceIds = [];
  workspacesStore().storedActiveWorkspaceId = null;
  sessionsStore().setActiveSessionId(undefined);
  sessionsStore().setSessions([]);
  filesStore().fileTreeRootByWorkspace = {};
  setProductTracker(noopProductTracker);
});

describe('desktop document preview panel adapter', () => {
  it.each([true, false, undefined])('preserves new file-tree tabs with retired host flag %s', async (enabled) => {
    const { tab, ctx, panel } = makeCtx();
    const defaultMeta = await createFakeKimiWebApi().getMeta();
    const experimentalFlags: Record<string, boolean> = enabled === undefined ? {} : { document_preview: enabled };
    initClientApi(createFakeKimiWebApi({
      getMeta: async () => ({ ...defaultMeta, experimentalFlags }),
    }));
    await configStore().refreshServerMeta();

    treeProps(tab, ctx).onSelectFile('next.txt');

    const target = { path: '/a/next.txt' };
    expect(ctx.openFile).toHaveBeenCalledExactlyOnceWith(target);
    expect(panel.openFilePreview).not.toHaveBeenCalled();
  });

  it('passes the preview blob, refresh failure and original download action to the file panel', async () => {
    const { tab, ctx, filePreview } = makeCtx();
    const blob = new Blob(['preview contents']);
    const original = new Blob(['complete original file']);
    filePreview.previewBlob.value = blob;
    filePreview.previewRefreshError.value = 'The host could not refresh this file';
    filePreview.downloadPreviewFile.mockResolvedValueOnce(original);

    const preview = previewProps(tab, ctx);

    expect(preview.documentBlob).toBe(blob);
    expect(preview.refreshError).toBe('The host could not refresh this file');
    await expect(preview.downloadFile?.()).resolves.toBe(original);
  });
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
    expect(ctx.openFile).toHaveBeenCalledExactlyOnceWith({ path: '/a/next.ts' });
    expect(panel.openFilePreview).not.toHaveBeenCalled();
    expect(panel.updateTabPayload).not.toHaveBeenCalled();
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
        fileDiff: ref([]),
        fileDiffTexts: ref(null),
        fileDiffEmptyFile: ref(false),
        selectedDiffPath: ref(null),
        fileDiffLoading: ref(false),
        fileDiffRefreshing: ref(false),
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
    expect(workspacesStore().activeWorkspaceId).toBeNull();
    const tree = treeProps(tab, ctx);
    expect(tree.roots).toEqual(['/a']);
    expect(tree.root).toBe('/a');
  });
});

describe('diff panel adapter workspace roots', () => {
  it('uses the selected root for status, file diff, refresh and file preview', () => {
    const adapter = panelTabProps;
    const status = { branch: 'feature', ahead: 2, behind: 1, entries: { 'src/a.ts': 'modified' }, additions: 3, deletions: 1, pullRequest: null };
    filesStore().gitStatusBySessionRoot = { s1: { '/b': status } };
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
      fileDiff: ref([]),
      fileDiffTexts: ref(null),
      fileDiffEmptyFile: ref(false),
      selectedDiffPath: ref('src/a.ts'),
      fileDiffLoading: ref(false),
      fileDiffLoadedSeq: ref(0),
      fileDiffLoadStartedSeq: ref(0),
      fileDiffRefreshing: ref(false),
      loadFileDiff: vi.fn(),
      clearFileDiff: vi.fn(),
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
    };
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
    expect(client.loadFileDiff).toHaveBeenCalledExactlyOnceWith('src/a.ts', { preserveCurrent: true, root: '/b' });
    expect(panel.openFilePreview).toHaveBeenCalledExactlyOnceWith({ path: '/b/src/a.ts' });
  });
});


it('binds the dashboard to the current project as conversations change', () => {
  const { ctx } = makeCtx();
  const dashboard: PanelTab = { id: 'dashboard-1', type: 'dashboard', title: 'Dashboard' };
  expect(panelTabProps(dashboard, ctx)).toEqual({ project: { workspaceId: 'wm_1' }, onSelectCard: expect.any(Function) });
  openSession('s2');
  expect(panelTabProps(dashboard, ctx)).toEqual({ project: { workspaceId: 'wm_2' }, onSelectCard: expect.any(Function) });
  ctx.client.activeWorkspaceId = ref(null);
  expect(panelTabProps(dashboard, ctx)).toEqual({ project: { workspaceId: null }, onSelectCard: expect.any(Function) });
});


it('uses only a matching project card target and writes project selections back to the same tab', () => {
  const { ctx, panel } = makeCtx();
  const dashboard: PanelTab = { id: 'dashboard-1', type: 'dashboard', title: 'Dashboard', payload: { workspaceId: 'wm_1', cardId: 'card-one' } };
  const bindings = panelTabProps(dashboard, ctx) as { project: { workspaceId: string; cardId?: string }; onSelectCard: (cardId?: string) => void };
  expect(bindings.project).toEqual({ workspaceId: 'wm_1', cardId: 'card-one' });
  bindings.onSelectCard('card-two');
  expect(panel.updateTabPayload).toHaveBeenLastCalledWith('dashboard-1', { workspaceId: 'wm_1', cardId: 'card-two' });
  bindings.onSelectCard();
  expect(panel.updateTabPayload).toHaveBeenLastCalledWith('dashboard-1', { workspaceId: 'wm_1' });
  panel.updateTabPayload.mockClear();
  openSession('s2');
  expect(panelTabProps(dashboard, ctx)?.project).toEqual({ workspaceId: 'wm_2' });
  bindings.onSelectCard('old-card');
  expect(panel.updateTabPayload).not.toHaveBeenCalled();
});

it.each([
  { cardId: 'card-one' },
  { workspaceId: 'wm_1', cardId: 42 },
  { workspaceId: 'wm_1', cardId: '' },
  { workspaceId: 'wm_2', cardId: 'card-one' },
])('does not open an invalid or foreign dashboard target %j', payload => {
  const { ctx } = makeCtx();
  const dashboard: PanelTab = { id: 'dashboard-1', type: 'dashboard', title: 'Dashboard', payload };
  expect(panelTabProps(dashboard, ctx)?.project).toEqual({ workspaceId: 'wm_1' });
});
