import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DaemonApiError,
  type AppProjectChangeArea,
  type AppProjectSummary,
  type KimiWebApi,
  type SessionThreadsSnapshot,
} from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { handleProjectPushEvent } from '../../../src/renderer/client/composables/projectEvents';
import { agentStatesStore } from '../../../src/renderer/client/stores/agentStates';
import { projectsStore } from '../../../src/renderer/client/stores/projects';
import {
  createFakeKimiWebApi,
  createFakeProjects,
  PROJECT_FIXTURE_ID as ID,
  PROJECT_FIXTURE_SESSION_ID as SID,
  projectDetailFixture,
  projectSummaryOf,
  projectThreadFixture,
} from '../../../src/renderer/client/testing';
import { projectActions } from '../../../src/renderer/client/composables/projectActions';
import { projectWorktreeActions } from '../../../src/renderer/client/composables/projectWorktreeActions';

const store = projectsStore();

function start(overrides: Partial<KimiWebApi> = {}, options: { events?: boolean } = {}) {
  const backend = createFakeProjects();
  if (options.events !== false) backend.onEvent((event) => void handleProjectPushEvent(event));
  const api = createFakeKimiWebApi(overrides, { projects: backend });
  initClientApi(api);
  return { backend, api };
}

const updated = (projectId: string, ...areas: AppProjectChangeArea[]) =>
  handleProjectPushEvent({ type: 'projectUpdated', projectId, areas });

const summary = (id: string, patch: Partial<AppProjectSummary> = {}): AppProjectSummary => ({
  ...projectSummaryOf(projectDetailFixture({ id, name: id })),
  ...patch,
});

function deferredCalls<T>() {
  const calls: PromiseWithResolvers<T>[] = [];
  return {
    calls,
    next: (): Promise<T> => {
      const call = Promise.withResolvers<T>();
      calls.push(call);
      return call.promise;
    },
  };
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
}

beforeEach(() => {
  projectActions().resetProjects();
  projectWorktreeActions().reset();
});

afterEach(() => {
  projectActions().resetProjects();
  projectWorktreeActions().reset();
  resetClientApi();
});

describe('sidebar projects', () => {
  it('list archived ones too, with the number that wait on the user', async () => {
    start();
    await projectActions().loadProjects();
    await projectActions().archiveProject('billing', true);
    await projectActions().renameProject('web', 'Website');
    const times = { createdAt: expect.any(String), lastActivityAt: expect.any(String), recentFinishes: expect.any(Array) };
    expect(store.sidebarProjects).toEqual([
      { id: 'atlas', name: 'Atlas Reader', icon: 'file-text', color: 'indigo', waiting: 3, ...times, archived: false, coordinatorSessionId: SID },
      { id: 'web', name: 'Website', icon: undefined, color: undefined, waiting: 1, ...times, archived: false, coordinatorSessionId: 'session_web' },
      { id: 'billing', name: 'Billing API v2', icon: undefined, color: undefined, waiting: 0, ...times, archived: true, coordinatorSessionId: 'session_billing' },
    ]);
    await projectActions().archiveProject('billing', false);
    expect(store.sidebarProjects[2]?.archived).toBe(false);
  });

  it('keep the count when a project answers without one', async () => {
    const { api } = start();
    await projectActions().loadProjects();
    const detail = await api.getProject('web');
    initClientApi(createFakeKimiWebApi({ getProject: async () => ({ ...detail, threadCounts: undefined }) }));
    await projectActions().loadProject('web');
    expect(store.sidebarProjects.find((project) => project.id === 'web')?.waiting).toBe(1);
  });
});

describe('a failed load', () => {
  it('of the list is not an empty list, and is tried again after a reconnect', async () => {
    const listProjects = vi.fn<KimiWebApi['listProjects']>().mockRejectedValueOnce(new Error('Offline'));
    start({ listProjects });
    projectActions().refreshLoaded();
    expect(listProjects).not.toHaveBeenCalled();
    await expect(projectActions().loadProjects()).rejects.toThrow('Offline');
    expect(store.listLoaded).toBe(false);
    listProjects.mockResolvedValue([summary('atlas')]);
    projectActions().refreshLoaded();
    await vi.waitFor(() => expect(store.listLoaded).toBe(true));
    expect(store.sidebarProjects.map((project) => project.id)).toEqual(['atlas']);
  });

  it('is an error, not an empty project, and clears on the next success', async () => {
    const getProject = vi.fn<KimiWebApi['getProject']>().mockRejectedValueOnce(new Error('The file is damaged'));
    start({ getProject });
    await expect(projectActions().loadProject(ID)).resolves.toBeNull();
    expect(store.loadErrorById[ID]).toBe('The file is damaged');
    expect(store.detailLoadingById[ID]).toBeUndefined();
    getProject.mockResolvedValueOnce(projectDetailFixture({ id: ID }));
    await projectActions().loadProject(ID);
    expect(store.loadErrorById[ID]).toBeUndefined();
  });

  it('keeps what was on screen, unless the project is gone', async () => {
    const { backend } = start();
    await projectActions().loadProject(ID);
    initClientApi(createFakeKimiWebApi({ getProject: async () => Promise.reject(new Error('Offline')) }));
    await projectActions().loadProject(ID, { background: true });
    expect(store.detailById[ID]?.name).toBe('Atlas Reader');
    backend.projects.delete(ID);
    initClientApi(createFakeKimiWebApi({}, { projects: backend }));
    await projectActions().loadProject(ID, { background: true });
    expect(store.detailById[ID]).toBeUndefined();
  });
});

describe('events refetch only what they name', () => {
  const table: [AppProjectChangeArea, string[]][] = [
    ['meta', ['listProjects', 'getProject']],
    ['files', ['listProjects', 'getProject']],
    ['instructions', ['getProject']],
    ['memory', ['getProject']],
    ['outputs', ['getProject']],
    ['roles', ['getProject']],
    ['threads', ['listProjects']],
    ['usage', ['getProjectUsage']],
    ['worktrees', ['getProjectWorktrees', 'getProjectMergePreview', 'getProjectFreeSpacePlan']],
    ['scripts', ['getProjectScripts']],
  ];
  const names = [...new Set(table.flatMap(([, list]) => list))] as (keyof KimiWebApi)[];

  it.each(table)('%s', async (area, expected) => {
    const { api } = start({}, { events: false });
    await Promise.all([
      projectActions().loadProjects(),
      projectActions().loadProject(ID),
      projectActions().loadUsage(ID),
      projectWorktreeActions().load(ID),
      projectWorktreeActions().loadMergePreview(ID),
      projectWorktreeActions().loadFreeSpace(ID),
      projectWorktreeActions().loadScripts(ID),
    ]);
    const called: string[] = [];
    const counting = Object.fromEntries(
      names.map((name) => [
        name,
        (...args: unknown[]) => {
          called.push(name);
          return (api[name] as (...input: unknown[]) => unknown)(...args);
        },
      ]),
    ) as Partial<KimiWebApi>;
    initClientApi(createFakeKimiWebApi(counting));
    updated(ID, area);
    updated('another', area);
    await settle();
    const own = called.filter((name) => name !== 'listProjects');
    expect(own.toSorted()).toEqual(expected.filter((name) => name !== 'listProjects').toSorted());
    expect(called.includes('listProjects')).toBe(expected.includes('listProjects'));
  });

  it('and nothing that is not on screen', async () => {
    const listProjects = vi.fn(async () => []);
    start({ listProjects }, { events: false });
    updated(ID, 'meta', 'usage', 'worktrees', 'scripts');
    await settle();
    expect(listProjects).not.toHaveBeenCalled();
    expect(store.detailById).toEqual({});
  });
});

describe('events during a refetch', () => {
  const snapshot = (...titles: string[]): SessionThreadsSnapshot => ({
    threads: titles.map((title) => projectThreadFixture({ id: title, title })),
    pendingMessages: [],
  });

  it('a burst leads to one more request, which wins', async () => {
    const { calls, next } = deferredCalls<SessionThreadsSnapshot>();
    start({ listSessionThreadsSnapshot: next }, { events: false });
    const event = { type: 'sessionThreadsUpdated', sessionId: SID } as const;
    const first = projectActions().loadSessionThreads(SID);
    for (let count = 0; count < 5; count += 1) handleProjectPushEvent(event);
    const afterEvents = projectActions().loadSessionThreads(SID);
    calls[0]?.resolve(snapshot('old'));
    await first;
    expect(store.threadsFor(SID).map((thread) => thread.title)).toEqual(['old']);
    await settle();
    expect(calls).toHaveLength(2);
    calls[1]?.resolve(snapshot('new'));
    expect((await afterEvents).map((thread) => thread.title)).toEqual(['new']);
    expect(store.threadsFor(SID).map((thread) => thread.title)).toEqual(['new']);
  });

  it('an answer from before a change of our own is not shown', async () => {
    const { calls, next } = deferredCalls<SessionThreadsSnapshot>();
    start({ listSessionThreadsSnapshot: next }, { events: false });
    projectActions().setSessionThreads(SID, snapshot('a', 'b').threads);
    const load = projectActions().loadSessionThreads(SID, { background: true });
    projectActions().setSessionThreads(SID, snapshot('a').threads);
    calls[0]?.resolve(snapshot('a', 'b'));
    await settle();
    expect(store.threadsFor(SID)).toHaveLength(1);
    calls[1]?.resolve(snapshot('a'));
    await load;
    expect(store.threadsFor(SID)).toHaveLength(1);
  });

  it('an older thread never replaces a newer one', async () => {
    const at = (minute: string) => `2026-12-24T10:${minute}:00.000Z`;
    const answer = projectThreadFixture({ id: 't1', status: 'working', updatedAt: at('01') });
    start({ updateSessionThread: async () => answer });
    projectActions().setSessionThreads(SID, [projectThreadFixture({ id: 't1', status: 'failed', updatedAt: at('02') })]);
    await projectActions().retryThread(SID, 't1');
    expect(store.threadsFor(SID)[0]?.status).toBe('failed');
  });

  it('a deleted project does not come back with a late answer', async () => {
    const lists = deferredCalls<AppProjectSummary[]>();
    const details = deferredCalls<ReturnType<typeof projectDetailFixture>>();
    start({ listProjects: lists.next, getProject: details.next }, { events: false });
    const list = projectActions().loadProjects();
    const detail = projectActions().loadProject('p1');
    updated('p1', 'deleted');
    details.calls[0]?.resolve(projectDetailFixture({ id: 'p1' }));
    lists.calls[0]?.resolve([summary('p1'), summary('p2')]);
    await detail;
    await settle();
    expect(store.projects).toEqual([]);
    lists.calls[1]?.resolve([summary('p2')]);
    await list;
    expect(store.projects.map((project) => project.id)).toEqual(['p2']);
    expect(store.detailById['p1']).toBeUndefined();
  });

  it('a failed request does not stop the next one', async () => {
    const { calls, next } = deferredCalls<SessionThreadsSnapshot>();
    start({ listSessionThreadsSnapshot: next }, { events: false });
    const first = projectActions().loadSessionThreads(SID);
    const second = projectActions().loadSessionThreads(SID);
    calls[0]?.reject(new Error('Offline'));
    await expect(first).resolves.toEqual([]);
    await settle();
    calls[1]?.resolve(snapshot('new'));
    await expect(second).resolves.toHaveLength(1);
  });

  it('several open projects do not mix', async () => {
    start();
    await Promise.all([projectActions().loadSessionThreads(SID), projectActions().loadSessionThreads('session_web')]);
    expect(store.threadsFor(SID)).toHaveLength(128);
    expect(store.threadsFor('session_web').map((thread) => thread.id)).toEqual(['img', 'font']);
    expect(store.mainFolderUsersBySession['session_web']).toEqual([{ threadId: 'img', title: 'Shrink the hero images' }]);
    projectActions().$resetSession('session_web');
    expect(store.threadsFor('session_web')).toEqual([]);
    expect(store.threadsFor(SID)).toHaveLength(128);
  });

  it('after a reconnect everything on screen is read again', async () => {
    const { backend } = start({}, { events: false });
    await Promise.all([projectActions().loadProjects(), projectActions().loadProject(ID), projectActions().loadSessionThreads(SID)]);
    backend.setThread(SID, 'tests', { status: 'waiting_on_you' });
    backend.projects.get(ID)!.detail.instructions = 'Changed elsewhere';
    projectActions().refreshLoaded();
    await vi.waitFor(() => {
      expect(store.detailById[ID]?.instructions).toBe('Changed elsewhere');
      expect(store.sidebarProjects[0]?.waiting).toBe(4);
      expect(store.threadsFor(SID).find((thread) => thread.id === 'tests')?.status).toBe('waiting_on_you');
    });
  });
});

describe('project actions', () => {
  it('roles, files and folders', async () => {
    start();
    await projectActions().loadProject(ID);
    const { role, created } = await projectActions().putRole(ID, 'new', { name: 'Tester', prompt: 'Try it' });
    expect(created).toBe(true);
    expect(store.detailById[ID]?.roles.at(-1)?.id).toBe(role.id);
    const { changes } = await projectActions().putRole(ID, role.id, { name: 'QA' });
    expect(changes).toEqual([{ field: 'name', before: 'Tester', after: 'QA' }]);
    await projectActions().deleteRole(ID, role.id);
    expect(store.detailById[ID]?.roles).toHaveLength(4);

    expect(store.detailById[ID]?.files.find((file) => file.id === 'f3')?.missing).toBe(true);
    await projectActions().relocateFile(ID, 'f3', '/home/user/exports');
    expect(store.detailById[ID]?.files.find((file) => file.id === 'f3')).toMatchObject({ path: '/home/user/exports' });
    expect(store.detailById[ID]?.files.find((file) => file.id === 'f3')?.missing).toBeUndefined();
    expect((await projectActions().loadFolder(ID, 'f1')).map((entry) => entry.name).slice(0, 2)).toEqual(['figures', 'survey']);
    expect(await projectActions().searchFiles(ID, 'answers')).toHaveLength(2);
    const head = await projectActions().downloadFile(ID, 'f4', { head: 14 });
    expect(await head.text()).toBe('# Architecture');

    const [path = ''] = store.detailById[ID]?.authorizedPaths ?? [];
    await projectActions().revokeFileAccess(ID, path);
    expect(store.detailById[ID]?.authorizedPaths).not.toContain(path);
    expect((await projectActions().loadUsage(ID)).threads).toHaveLength(128);
    expect(store.usageById[ID]?.threadsDone).toBe(86);
  });

  it('threads', async () => {
    const { backend } = start();
    await projectActions().loadSessionThreads(SID);
    const status = (id: string) => store.threadsFor(SID).find((thread) => thread.id === id)?.status;
    await projectActions().stopThread(SID, 'tests');
    expect(status('tests')).toBe('stopped');
    await projectActions().retryThread(SID, 'i22');
    expect(status('i22')).toBe('working');
    await projectActions().continueInterrupted(SID, ['i16']);
    expect([status('i16'), status('i18')]).toEqual(['working', 'interrupted']);
    await projectActions().continueInterrupted(SID);
    expect(status('i18')).toBe('working');

    await projectActions().setThreadBrowser(SID, 'queue', { browserId: 'b9', control: 'user' });
    expect(backend.projects.get(ID)?.threads.find((thread) => thread.id === 'queue')?.browser?.control).toBe('user');
    await projectActions().setThreadBrowser(SID, 'queue', null);
    expect(store.threadsFor(SID).find((thread) => thread.id === 'queue')?.browser).toBeUndefined();
    await expect(projectActions().setThreadBrowser(SID, 'gone', null)).rejects.toMatchObject({ code: 40425 });

    expect(store.pendingMessagesFor(SID)).toHaveLength(1);
    await projectActions().sendPendingNow(SID, 'pm-queue-1');
    expect(store.pendingMessagesFor(SID)).toEqual([]);
    expect((await projectActions().deleteThread(SID, 'w9')).worktree?.state).toBe('spare');
    expect(status('w9')).toBeUndefined();
  });

  it('a replaced model is told to the caller and not kept on the thread', async () => {
    const modelFallback = { setting: 'default_thread_model', requested: 'old', used: 'new' } as const;
    start({ createSessionThread: async () => ({ ...projectThreadFixture({ id: 't-new' }), modelFallback }) }, { events: false });
    projectActions().setSessionThreads(SID, []);
    const created = await projectActions().createThread(SID, { title: 'T', brief: 'B' });
    expect(created.modelFallback).toEqual(modelFallback);
    expect(store.threadsFor(SID)).toHaveLength(1);
    expect(store.threadsFor(SID)[0]).not.toHaveProperty('modelFallback');
  });

  it('sending a queued prompt now is quiet when no turn runs, and only then', async () => {
    const error = (code: number) => new DaemonApiError({ code, msg: 'no', requestId: 'r' });
    const sendQueuedPromptNow = vi
      .fn<KimiWebApi['sendQueuedPromptNow']>()
      .mockRejectedValueOnce(error(40901))
      .mockRejectedValueOnce(error(40401));
    start({ sendQueuedPromptNow });
    await expect(projectActions().sendQueuedNow(SID, 'main', 'q1')).resolves.toBeUndefined();
    await expect(projectActions().sendQueuedNow(SID, 'main', 'q1')).rejects.toMatchObject({ code: 40401 });
  });

  it.each([
    ['a sub-session at rest', false, 'turn', true, true],
    ['a working sub-session', true, 'queue', false, false],
    ['a sub-session that came to rest in the meantime', true, 'turn', false, true],
  ] as const)('a message to %s shows in the conversation only when it does not wait', async (_name, working, acceptedAs, atOnce, afterwards) => {
    const answer = Promise.withResolvers<{ acceptedAs: 'turn' | 'queue' }>();
    start({ submitPrompt: (() => answer.promise) as never });
    agentStatesStore().setState(SID, 't1', { status: working ? 'running' : 'idle', compacting: false, planMode: false, swarmMode: false, towerMode: false });
    const shown = () => projectActions().mergedThreadTurns(SID, 't1', []).length > 0;
    const sent = projectActions().submitThreadPrompt(SID, { promptId: 'p1', agentId: 't1', content: [{ type: 'text', text: 'Add a table.' }] });
    expect(shown()).toBe(atOnce);
    answer.resolve({ acceptedAs });
    await sent;
    expect(shown()).toBe(afterwards);
    agentStatesStore().$resetSession(SID);
  });
});
