import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import {
  dropRemovedThreads,
  projectPaneReveal,
  resetProjectPanes,
  useProjectPane,
} from '../../../src/renderer/client/composables/useProjectPane';
import { destroyPanelContext } from '../../../src/renderer/client/panel/panelPersistence';
import {
  createFakeKimiWebApi,
  createFakeProjects,
  memoryStorage,
  PROJECT_FIXTURE_SESSION_ID,
} from '../../../src/renderer/client/testing';
import { projectActions } from '../../../src/renderer/client/composables/projectActions';

const KEY = 'kimi-web.project-pane.v1:s1';
let stored: Map<string, string>;

beforeEach(() => {
  stored = new Map();
  vi.stubGlobal('localStorage', memoryStorage(stored));
  resetProjectPanes();
  projectActions().resetProjects();
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetClientApi();
});

describe('useProjectPane', () => {
  it('shares one state per session and keeps sessions apart', () => {
    const shell = useProjectPane(ref('s1'));
    const pane = useProjectPane(ref('s1'));
    const other = useProjectPane(ref('s2'));
    shell.openThread('t1');
    expect(pane.state.value).toMatchObject({ view: 'threads', threadId: 't1' });
    expect(other.state.value.threadId).toBeUndefined();
  });

  it('survives a restart, except for the search text and the message to show', () => {
    const pane = useProjectPane(ref('s1'));
    pane.openThread('t1', { messageId: 'm1' });
    pane.expandThread('t2');
    pane.state.value.listFolded['done'] = true;
    pane.state.value.search = 'coupon';
    pane.showDetails({ section: 'files', fileId: 'f1', path: 'a/b' });
    resetProjectPanes();

    const restored = useProjectPane(ref('s1'));
    expect(restored.state.value).toEqual({
      view: 'details',
      threadId: 't1',
      expandedThreadId: 't2',
      detailsPath: { section: 'files', fileId: 'f1', path: 'a/b' },
      listFolded: { done: true },
      search: '',
    });
    expect(restored.request.value).toBeUndefined();
  });

  it('starts fresh when the stored state is not readable', () => {
    for (const raw of ['{', '[]', '{"view":7,"threadId":{},"listFolded":{"done":"yes"},"detailsPath":{"section":"x"}}']) {
      stored.set(KEY, raw);
      resetProjectPanes();
      expect(useProjectPane(ref('s1')).state.value).toEqual({
        view: 'threads',
        threadId: undefined,
        expandedThreadId: undefined,
        detailsPath: undefined,
        listFolded: {},
        search: '',
      });
    }
  });

  it('moves a thread to the left and back', () => {
    const pane = useProjectPane(ref('s1'));
    pane.openThread('t1');
    pane.expandThread('t1');
    expect(pane.state.value).toMatchObject({ threadId: undefined, expandedThreadId: 't1' });
    pane.openThread('t1', { messageId: 'm1' });
    expect(pane.state.value).toMatchObject({ threadId: undefined, expandedThreadId: 't1' });
    expect(pane.request.value).toEqual({ threadId: 't1', messageId: 'm1', focus: undefined });
    pane.clearRequest();
    expect(pane.request.value).toBeUndefined();
    const revealed = projectPaneReveal.value;
    pane.collapseThread();
    expect(projectPaneReveal.value).toBe(revealed);
    expect(pane.state.value).toMatchObject({ threadId: 't1', expandedThreadId: undefined });
  });

  it('reveals the pane again when the same thread is opened twice', () => {
    const pane = useProjectPane(ref('s1'));
    pane.openThread('t1');
    const first = projectPaneReveal.value;
    pane.openThread('t1');
    expect(projectPaneReveal.value).toEqual({ sessionId: 's1', view: 'threads' });
    expect(projectPaneReveal.value).not.toBe(first);
  });

  it('is forgotten with its session', () => {
    const pane = useProjectPane(ref('s1'));
    pane.openThread('t1');
    expect(pane.state.value.threadId).toBe('t1');
    destroyPanelContext('s1');
    expect(stored.has(KEY)).toBe(false);
    expect(pane.state.value.threadId).toBeUndefined();
  });

  it('closes a thread that was deleted, but not one the list does not know yet', async () => {
    const backend = createFakeProjects();
    initClientApi(createFakeKimiWebApi({}, { projects: backend }));
    const pane = useProjectPane(ref(PROJECT_FIXTURE_SESSION_ID));
    await projectActions().loadSessionThreads(PROJECT_FIXTURE_SESSION_ID);

    pane.openThread('thread-just-created');
    await projectActions().loadSessionThreads(PROJECT_FIXTURE_SESSION_ID);
    expect(pane.state.value.threadId).toBe('thread-just-created');

    pane.openThread('tests');
    await projectActions().deleteThread(PROJECT_FIXTURE_SESSION_ID, 'tests');
    expect(pane.state.value.threadId).toBeUndefined();
  });

  it('leaves no trace for sessions whose pane was never used', () => {
    dropRemovedThreads('s9', () => false);
    expect([...stored.keys()]).toEqual([]);
  });
});
