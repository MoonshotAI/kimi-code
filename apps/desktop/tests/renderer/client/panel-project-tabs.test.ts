import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, ref } from 'vue';
import type { AppSession } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { usePanelTabs } from '../../../src/renderer/client/composables/usePanelTabs';
import { openProjectThread, resetProjectPanes, useProjectPane } from '../../../src/renderer/client/composables/useProjectPane';
import { destroyPanelBtwTab, type PanelStorage } from '../../../src/renderer/client/panel/panelPersistence';
import { filesStore } from '../../../src/renderer/client/stores/files';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { appSession, createFakeKimiWebApi, memoryStorage, projectThreadFixture } from '../../../src/renderer/client/testing';
import { projectActions } from '../../../src/renderer/client/composables/projectActions';

const KEY = 'kimi-web.panel-tabs.v1:';
const project = appSession({ id: 'p1', projectId: 'atlas' });
const project2 = appSession({ id: 'p2', projectId: 'web' });
const ordinary = appSession({ id: 's1' });

let stored: Map<string, string>;
let scopes: ReturnType<typeof effectScope>[] = [];
const activeSessionId = ref<string | null>('p1');
const paneSession = ref<string | undefined>('p1');
const mainView = ref<'chat' | 'extensions'>('chat');

function storage(): PanelStorage {
  return {
    ...memoryStorage(stored),
    key: (index) => [...stored.keys()][index] ?? null,
    get length() {
      return stored.size;
    },
  };
}

function open(sessions: AppSession[] = [project, project2, ordinary]) {
  sessionsStore().sessions = sessions;
  const scope = effectScope();
  scopes.push(scope);
  const panel = scope.run(() =>
    usePanelTabs({
      client: {
        turns: ref([]),
        activeAppTasks: ref([]),
        activeSessionId,
        mainView,
        auxiliaryConversations: {
          getEntry: () => undefined,
          activate: () => {},
          deactivate: () => {},
          loadOlder: async () => {},
        },
        getFileUrl: (id) => id,
        getSessionMediaUrl: (_sid, id) => id,
        findBashCommandForTask: () => undefined,
        getDraftPromotion: () => null,
        startSessionAndOpenSideChat: async () => null,
        openSideChatOn: async () => ({ target: null, sent: false }),
        closeSideChat: () => {},
        sideChatTargetsOfSession: () => [],
      },
      sideWidth: ref(280),
      t: (key: string) => key,
      storage: storage(),
    }),
  );
  if (panel === undefined) throw new Error('the panel did not start');
  return panel;
}

const ids = (panel: ReturnType<typeof open>) => panel.panelTabs.value.map((tab) => tab.id);
const types = (panel: ReturnType<typeof open>) => panel.panelTabs.value.map((tab) => tab.type);

async function switchTo(sessionId: string): Promise<void> {
  activeSessionId.value = sessionId;
  await nextTick();
}

function restart(): void {
  for (const scope of scopes) scope.stop();
  scopes = [];
  resetProjectPanes();
}

beforeEach(() => {
  stored = new Map();
  vi.stubGlobal('localStorage', memoryStorage(stored));
  activeSessionId.value = 'p1';
  mainView.value = 'chat';
  resetProjectPanes();
  projectActions().resetProjects();
  initClientApi(createFakeKimiWebApi());
});

afterEach(() => {
  restart();
  sessionsStore().sessions = [];
  resetClientApi();
  vi.unstubAllGlobals();
});

describe('the fixed project tabs', () => {
  it('come first in a project session and are absent in an ordinary one', async () => {
    const panel = open();
    expect(ids(panel)).toEqual(['project-threads', 'project-details']);
    expect(panel.panelVisible.value).toBe(false);
    panel.showPanel();
    expect(panel.activeTab.value?.type).toBe('project-threads');

    await switchTo('s1');
    expect(ids(panel)).toEqual([]);
    expect(panel.panelVisible.value).toBe(false);
    expect(panel.activeTabId.value).toBeNull();
  });

  it('cannot be closed or moved, and nothing moves in front of them', () => {
    const panel = open();
    const files = panel.openTab('files', {});
    const browser = panel.openTab('browser', { browserId: 'b1' });
    panel.closeTab('project-threads');
    panel.moveTab('project-threads', 3);
    panel.moveTab(browser.id, 0);
    expect(ids(panel)).toEqual(['project-threads', 'project-details', browser.id, files.id]);
    panel.closeTabsToRight('project-details');
    expect(ids(panel)).toEqual(['project-threads', 'project-details']);
    panel.openTab('files', {});
    panel.closeAllTabs();
    expect(ids(panel)).toEqual(['project-threads', 'project-details']);
  });

  it('take over when the last other tab closes, and end the expanded panel', () => {
    const panel = open();
    panel.openTab('project-details');
    const files = panel.openTab('files', {});
    panel.toggleExpanded();
    expect(panel.panelExpanded.value).toBe(true);
    panel.closeTab(files.id);
    expect(panel.activeTabId.value).toBe('project-details');
    expect(panel.panelVisible.value).toBe(true);
    expect(panel.panelExpanded.value).toBe(false);
    expect(panel.cycleTab(1)).toBe(true);
    expect(panel.activeTabId.value).toBe('project-threads');
  });

  it('stay in front when a page opens in the background', () => {
    const panel = open();
    panel.addSessionBrowserTab('p1', { browserId: 'b1' });
    panel.showPanel();
    expect(panel.activeTabId.value).toBe('project-threads');
  });

  it('are restored per session, also when the session list arrives late', async () => {
    const first = open();
    first.openTab('files', {});
    first.openTab('project-details');
    await switchTo('p2');
    expect(first.panelVisible.value).toBe(false);
    first.openTab('project-threads');
    await switchTo('p1');
    expect(first.activeTabId.value).toBe('project-details');
    expect(first.panelVisible.value).toBe(true);
    await nextTick();
    restart();

    const second = open([]);
    expect(second.panelVisible.value).toBe(true);
    sessionsStore().sessions = [project];
    expect(second.activeTab.value?.id).toBe('project-details');
    expect(types(second)).toEqual(['project-threads', 'project-details', 'files']);
    expect(stored.get(`${KEY}p1`)).not.toContain('"type":"project');
  });

  it('give way when the project is deleted and the session stays', () => {
    const panel = open();
    const files = panel.openTab('files', {});
    panel.openTab('project-threads');
    sessionsStore().sessions = [{ ...project, projectId: undefined }];
    expect(ids(panel)).toEqual([files.id]);
    expect(panel.activeTabId.value).toBe(files.id);
  });

  it('keep the panel open when a stored side chat goes away', () => {
    stored.set(
      `${KEY}p1`,
      JSON.stringify({
        tabs: [{ type: 'btw', payload: { parentId: 'p1', agentId: 'a1', seq: 1 } }],
        activeIndex: null,
        activeFixed: 'project-threads',
        visible: true,
        expanded: false,
      }),
    );
    vi.stubGlobal('window', Object.assign(new EventTarget(), { localStorage: storage(), innerWidth: 1200 }));
    destroyPanelBtwTab('p1', 'a1');
    const panel = open();
    expect(panel.panelVisible.value).toBe(true);
    expect(panel.activeTabId.value).toBe('project-threads');
  });
});

describe('snapshots saved before the redesign', () => {
  const old = (tabs: unknown[], activeIndex: number | null) =>
    JSON.stringify({ tabs, activeIndex, visible: true, expanded: false });
  const oldTabs = [
    { type: 'project', payload: {}, pinned: true },
    { type: 'project-overview', payload: {}, pinned: true },
    { type: 'project-thread', payload: { sessionId: 'p1', threadId: 't1', title: 'Fix' } },
    { type: 'files', payload: {}, pinned: true },
  ];

  it('drop the removed tabs and keep the rest', () => {
    stored.set(`${KEY}p1`, old(oldTabs, 3));
    const panel = open();
    expect(types(panel)).toEqual(['project-threads', 'project-details', 'files']);
    expect(panel.activeTab.value?.type).toBe('files');
    expect(panel.panelTabs.value.some((tab) => 'pinned' in tab)).toBe(false);
  });

  it('open on the threads when nothing else is left', () => {
    stored.set(`${KEY}p1`, old(oldTabs.slice(0, 3), 2));
    const panel = open();
    expect(ids(panel)).toEqual(['project-threads', 'project-details']);
    expect(panel.activeTabId.value).toBe('project-threads');
    expect(panel.panelVisible.value).toBe(true);
  });

  it('ignore an unknown fixed tab', () => {
    stored.set(`${KEY}p1`, JSON.stringify({ tabs: [], activeIndex: null, activeFixed: 'files', visible: true }));
    expect(open().activeTabId.value).toBe('project-threads');
  });
});

describe('opening a thread', () => {
  it('brings the threads tab forward, each time', async () => {
    const panel = open();
    const pane = useProjectPane(paneSession);
    pane.openThread('t1');
    await nextTick();
    expect(panel.panelVisible.value).toBe(true);
    expect(panel.activeTabId.value).toBe('project-threads');

    panel.openTab('files', {});
    pane.openThread('t1');
    await nextTick();
    expect(panel.activeTabId.value).toBe('project-threads');
    pane.showDetails();
    await nextTick();
    expect(panel.activeTabId.value).toBe('project-details');
  });

  it('waits until the project is on screen', async () => {
    const panel = open();
    openProjectThread('p2', 't2');
    await nextTick();
    expect(panel.panelVisible.value).toBe(false);
    mainView.value = 'extensions';
    await switchTo('p2');
    expect(panel.panelVisible.value).toBe(false);
    mainView.value = 'chat';
    await nextTick();
    expect(panel.activeTabId.value).toBe('project-threads');
    expect(panel.panelVisible.value).toBe(true);
  });

  it('leaves the panel alone when a thread goes to the left or comes back', async () => {
    const panel = open();
    const pane = useProjectPane(paneSession);
    pane.expandThread('t1');
    pane.collapseThread();
    await nextTick();
    expect(panel.panelVisible.value).toBe(false);
  });
});

describe('the changes of a thread', () => {
  it('are read from the thread folder', async () => {
    sessionsStore().activeSessionId = 'p1';
    const getGitStatus = vi.fn(async () => ({ branch: 'kimi/1', files: [] }) as never);
    const getFileDiff = vi.fn(async (_sid: string, path: string) => ({ path, diff: '', truncated: false }));
    const readFile = vi.fn(async () => {
      throw new Error('not needed');
    });
    initClientApi(createFakeKimiWebApi({ getGitStatus, getFileDiff, readFile }));
    projectActions().setSessionThreads('p1', [
      projectThreadFixture({ id: 't1', workspace: { kind: 'main', path: '/thread-folder' } }),
    ]);
    const panel = open();
    panel.openDiffDetail(undefined, { agentId: 't1' });
    expect(filesStore().gitStatusLoadingForAgent('p1', 't1')).toBe(true);
    await vi.waitFor(() => {
      expect(filesStore().gitStatusForAgent('p1', 't1')?.branch).toBe('kimi/1');
    });
    expect(filesStore().gitStatusLoadingForAgent('p1', 't1')).toBe(false);
    expect(getGitStatus).toHaveBeenCalledWith('p1', { root: undefined, agentId: 't1' }, expect.anything());

    await panel.selectDiffFile('src/a.ts', undefined, 't1');
    expect(getFileDiff).toHaveBeenCalledWith('p1', 'src/a.ts', { root: undefined, agentId: 't1' }, expect.anything());
    expect(readFile).toHaveBeenCalledWith('p1', expect.objectContaining({ path: '/thread-folder/src/a.ts' }));
    expect(filesStore().selectedDiffAgentId).toBe('t1');
    sessionsStore().activeSessionId = null;
  });
});
