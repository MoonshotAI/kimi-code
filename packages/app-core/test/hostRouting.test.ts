import { describe, expect, it, vi } from 'vitest';

import { HostRouter, type HostRoutingControls } from '../src/api/hostRouting';
import type { DaemonKimiWebApi } from '../src/api/daemon/client';
import type { AppHost, AppWorkspace, KimiEventHandlers, KimiWebApi } from '../src/api/types';

function workspace(id: string, root = `/${id}`): AppWorkspace {
  return {
    id,
    root,
    name: id,
    kind: 'managed',
    additionalDirs: [],
    sessionCount: 0,
  } as AppWorkspace;
}

function connection() {
  return {
    subscribeConversation: vi.fn(),
    unsubscribeConversation: vi.fn(),
    setDebugContext: vi.fn(),
    watchTaskOutput: vi.fn(),
    unwatchTaskOutput: vi.fn(),
    stopTask: vi.fn(),
    backgroundTask: vi.fn(),
    health: vi.fn(() => ({ connected: true, open: true, stale: false })),
    reconnect: vi.fn(),
    close: vi.fn(),
  };
}

function client(workspaces: AppWorkspace[], overrides: Record<string, unknown> = {}) {
  const stream = connection();
  return {
    stream,
    api: {
      listHosts: vi.fn(async () => [] as AppHost[]),
      listHostSshConfig: vi.fn(async () => ({ configPath: '', exists: false, hosts: [] })),
      connectHost: vi.fn(async () => undefined),
      listWorkspaces: vi.fn(async () => workspaces),
      listModels: vi.fn(async () => [{ id: 'model' }]),
      readHostFileContent: vi.fn(async () => ({ content: 'file' })),
      uploadFile: vi.fn(async () => ({ id: 'file' })),
      createFeedback: vi.fn(async () => ({ feedback_id: 1 })),
      updateFeedback: vi.fn(async () => ({ feedback_id: 1 })),
      uploadFeedbackAttachment: vi.fn(async () => ({ upload_id: 2 })),
      uploadFeedbackSession: vi.fn(async () => ({ upload_id: 3 })),
      getFileUrl: vi.fn(() => 'url'),
      putHost: vi.fn(async () => undefined),
      testHost: vi.fn(async () => ({ connected: true })),
      submitPrompt: vi.fn(async () => ({})),
      updateSession: vi.fn(async () => ({})),
      getPluginInfo: vi.fn(async () => ({})),
      listCapabilities: vi.fn(async () => []),
      getAuth: vi.fn(async () => ({})),
      getUserInfo: vi.fn(async () => ({})),
      listManagedWorkspaces: vi.fn(async () => ({ kind: 'ok', workspaces: [] })),
      switchManagedWorkspace: vi.fn(async () => ({ kind: 'ok', provider: 'kimi-code', target: { kind: 'personal' } })),
      getUsage: vi.fn(async () => ({})),
      deleteWorkspace: vi.fn(async () => undefined),
      updateWorkspace: vi.fn(async (id: string) => workspace(id)),
      setWorkspacePrimary: vi.fn(async (id: string) => workspace(id)),
      listSkillsForWorkspace: vi.fn(async () => []),
      listWorkspaceDirectory: vi.fn(async () => ({ items: [], truncated: false })),
      searchFiles: vi.fn(async () => ({ items: [], truncated: false })),
      suggestFiles: vi.fn(async () => ({ items: [], truncated: false })),
      getWorkspaceTrust: vi.fn(async () => ({ trusted: false })),
      trustWorkspace: vi.fn(async () => ({ trusted: true })),
      getWorkspaceGitBranches: vi.fn(async () => ({ branches: [] })),
      openInApp: vi.fn(async () => undefined),
      getConfig: vi.fn(async () => ({ providers: {}, defaultModel: 'local-model' })),
      setConfig: vi.fn(async () => ({ providers: {} })),
      addWorkspace: vi.fn(async () => workspace('created', '/created')),
      browseFs: vi.fn(async () => ({ path: '/', parent: null, entries: [] })),
      createSession: vi.fn(async () => ({ id: 'new-session' })),
      getSession: vi.fn(async (id: string) => ({ id })),
      findSession: vi.fn(async (id: string): Promise<{ id: string; hostId?: string }> => ({ id })),
      listSessions: vi.fn(async () => ({ items: [], hasMore: false, nextPageToken: null, total: 0 })),
      archiveSessions: vi.fn(async (ids: string[]) => ({ results: ids.map((id) => ({ id, ok: true })) })),
      restoreSessions: vi.fn(async (ids: string[]) => ({ results: ids.map((id) => ({ id, ok: true })) })),
      getSessionMediaUrl: vi.fn(() => 'local-media-url'),
      connectEvents: vi.fn(() => stream),
      dispose: vi.fn(),
      ...overrides,
    },
  };
}

function host(id: string, status: AppHost['status'] = 'ready', extra: Partial<AppHost> = {}): AppHost {
  return { id, host: id, status, ...extra };
}

async function setup(records: AppHost[] = [host('dev')], remoteWorkspaces = [workspace('remote-ws')]) {
  const local = client([workspace('local-ws'), ...remoteWorkspaces.map((item) => ({ ...item, hostId: 'dev' }))]);
  local.api.listHosts.mockResolvedValue(records);
  const remote = client(remoteWorkspaces);
  const router = new HostRouter(local.api as unknown as DaemonKimiWebApi, () => remote.api as unknown as DaemonKimiWebApi);
  const api = router.createApi() as KimiWebApi & HostRoutingControls;
  return { local, remote, api };
}

describe('HostRouter', () => {
  describe.each(['local-last', 'remote-last'] as const)('workspace ownership (%s)', (order) => {
    it.each([
      { method: 'createSession', call: (api, id) => api.createSession({ workspaceId: id }) },
      { method: 'listSessions', call: (api, id) => api.listSessions({ workspaceId: id }) },
      { method: 'updateWorkspace', call: (api, id) => api.updateWorkspace(id, { name: 'Updated' }) },
      { method: 'deleteWorkspace', call: (api, id) => api.deleteWorkspace(id) },
      { method: 'setWorkspacePrimary', call: (api, id) => api.setWorkspacePrimary(id, '/primary') },
      { method: 'listSkillsForWorkspace', call: (api, id) => api.listSkillsForWorkspace(id) },
      { method: 'listWorkspaceDirectory', call: (api, id) => api.listWorkspaceDirectory(id, {}) },
      { method: 'searchFiles', call: (api, id) => api.searchFiles(id, { query: 'file' }) },
      { method: 'suggestFiles', call: (api, id) => api.suggestFiles(id, { query: 'file' }) },
      { method: 'getWorkspaceTrust', call: (api, id) => api.getWorkspaceTrust(id) },
      { method: 'trustWorkspace', call: (api, id) => api.trustWorkspace(id) },
      { method: 'getWorkspaceGitBranches', call: (api, id) => api.getWorkspaceGitBranches(id) },
    ] satisfies { method: keyof KimiWebApi; call: (api: KimiWebApi, id: string) => Promise<unknown> }[])(
      'refuses $method for shared workspace IDs without calling either host',
      async ({ method, call }) => {
        const shared = { ...workspace('implicit-same-path'), kind: 'implicit' } as AppWorkspace;
        const { api, local, remote } = await setup([host('dev')], [shared]);
        await api.listWorkspaces();
        await call(api, shared.id);
        expect(remote.api[method]).toHaveBeenCalledTimes(1);
        expect(local.api[method]).not.toHaveBeenCalled();
        remote.api[method].mockClear();

        const events = api.connectEvents({ onEvent: vi.fn(), onError: vi.fn(), onConnectionChange: vi.fn() });
        try {
          const remoteEvents = (remote.api.connectEvents.mock.calls as unknown as [KimiEventHandlers][])[0]![0];
          const localEvents = (local.api.connectEvents.mock.calls as unknown as [KimiEventHandlers][])[0]![0];
          const observeRemote = () => remoteEvents.onEvent({ type: 'workspaceUpdated', workspace: shared }, { sessionId: '' });
          if (order === 'local-last') observeRemote();
          localEvents.onEvent({ type: 'workspaceUpdated', workspace: shared }, { sessionId: '' });
          if (order === 'remote-last') observeRemote();

          await expect(call(api, shared.id)).rejects.toThrow(/ambiguous workspace/i);
          expect(local.api[method]).not.toHaveBeenCalled();
          expect(remote.api[method]).not.toHaveBeenCalled();

          await call(api.deviceApi('dev'), shared.id);
          await call(api.deviceApi(undefined), shared.id);
          expect(remote.api[method]).toHaveBeenCalledTimes(1);
          expect(local.api[method]).toHaveBeenCalledTimes(1);
          remote.api[method].mockClear();
          local.api[method].mockClear();

          const removedEvents = order === 'local-last' ? localEvents : remoteEvents;
          const remainingApi = order === 'local-last' ? remote.api : local.api;
          const removedApi = order === 'local-last' ? local.api : remote.api;
          removedEvents.onEvent({ type: 'workspaceDeleted', workspaceId: shared.id, root: shared.root }, { sessionId: '' });
          await call(api, shared.id);
          expect(remainingApi[method]).toHaveBeenCalledTimes(1);
          expect(removedApi[method]).not.toHaveBeenCalled();
        } finally {
          events.close();
        }
      },
    );
  });

  it.each(['local', 'remote'] as const)('removes stale %s ownership after a successful inventory refresh', async (removed) => {
    const shared = workspace('shared');
    const tagged = { ...shared, hostId: 'dev' };
    const { api, local, remote } = await setup([host('dev')], [shared]);
    local.api.listWorkspaces.mockResolvedValue([shared, tagged]);
    await api.listWorkspaces();
    await expect(api.createSession({ workspaceId: shared.id })).rejects.toThrow(/ambiguous/i);

    local.api.listWorkspaces.mockResolvedValue(removed === 'local' ? [tagged] : [shared, tagged]);
    remote.api.listWorkspaces.mockResolvedValue(removed === 'remote' ? [] : [shared]);

    expect(await api.listWorkspaces()).toEqual(removed === 'local' ? [tagged] : [shared]);
    await api.createSession({ workspaceId: shared.id });
    await api.listWorkspaceDirectory(shared.id, {});
    const remaining = removed === 'local' ? remote.api : local.api;
    const stale = removed === 'local' ? local.api : remote.api;
    expect(remaining.createSession).toHaveBeenCalledExactlyOnceWith({ workspaceId: shared.id });
    expect(remaining.listWorkspaceDirectory).toHaveBeenCalledExactlyOnceWith(shared.id, {});
    expect(stale.createSession).not.toHaveBeenCalled();
    expect(stale.listWorkspaceDirectory).not.toHaveBeenCalled();
  });

  it('preserves an unreachable host owner until that host confirms its workspace was removed', async () => {
    const shared = workspace('shared');
    const { api, local, remote } = await setup([host('dev')], [shared]);
    local.api.listWorkspaces.mockResolvedValue([shared, { ...shared, hostId: 'dev' }]);
    await api.listWorkspaces();
    local.api.listWorkspaces.mockResolvedValue([shared]);
    remote.api.listWorkspaces.mockRejectedValueOnce(new Error('Host unavailable'));

    expect(await api.listWorkspaces()).toEqual([shared]);
    expect(remote.api.listWorkspaces).toHaveBeenLastCalledWith({ strict: true, signal: expect.any(AbortSignal) });
    await expect(api.createSession({ workspaceId: shared.id })).rejects.toThrow(/ambiguous/i);
    await expect(api.listWorkspaceDirectory(shared.id, {})).rejects.toThrow(/ambiguous/i);
    expect(local.api.createSession).not.toHaveBeenCalled();
    expect(remote.api.createSession).not.toHaveBeenCalled();

    remote.api.listWorkspaces.mockResolvedValue([]);
    await api.listWorkspaces();
    await api.createSession({ workspaceId: shared.id });
    await api.listWorkspaceDirectory(shared.id, {});
    expect(local.api.createSession).toHaveBeenCalledExactlyOnceWith({ workspaceId: shared.id });
    expect(local.api.listWorkspaceDirectory).toHaveBeenCalledExactlyOnceWith(shared.id, {});
    expect(remote.api.createSession).not.toHaveBeenCalled();
    expect(remote.api.listWorkspaceDirectory).not.toHaveBeenCalled();
  });

  it('keeps existing ownership when the aggregate inventory fails instead of treating its fallback as empty', async () => {
    const shared = workspace('shared');
    const { api, local, remote } = await setup([host('dev')], [shared]);
    local.api.listWorkspaces.mockResolvedValue([shared, { ...shared, hostId: 'dev' }]);
    await api.listWorkspaces();
    local.api.listWorkspaces.mockRejectedValueOnce(new Error('Inventory unavailable'));
    remote.api.listWorkspaces.mockResolvedValue([]);

    await expect(api.listWorkspaces()).resolves.toEqual([]);
    expect(local.api.listWorkspaces).toHaveBeenLastCalledWith({ strict: true });
    await expect(api.createSession({ workspaceId: shared.id })).rejects.toThrow(/ambiguous/i);
    await expect(api.listWorkspaceDirectory(shared.id, {})).rejects.toThrow(/ambiguous/i);
    expect(local.api.createSession).not.toHaveBeenCalled();
    expect(remote.api.createSession).not.toHaveBeenCalled();
  });

  it('keeps a remote-only workspace routed remotely when both its row and its host inventory are unavailable', async () => {
    const { api, local, remote } = await setup();
    await api.listWorkspaces();
    local.api.listWorkspaces.mockResolvedValue([]);
    remote.api.listWorkspaces.mockRejectedValue(new Error('Host inventory unavailable'));

    expect(await api.listWorkspaces()).toEqual([]);
    await api.createSession({ workspaceId: 'remote-ws' });
    await api.listWorkspaceDirectory('remote-ws', {});
    expect(remote.api.createSession).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'remote-ws' });
    expect(remote.api.listWorkspaceDirectory).toHaveBeenCalledExactlyOnceWith('remote-ws', {});
    expect(local.api.createSession).not.toHaveBeenCalled();
    expect(local.api.listWorkspaceDirectory).not.toHaveBeenCalled();
  });

  it('does not apply part of an inventory when the request is canceled', async () => {
    const shared = workspace('shared');
    const tagged = { ...shared, hostId: 'dev' };
    const { api, local, remote } = await setup([host('dev')], [shared]);
    local.api.listWorkspaces.mockResolvedValue([shared, tagged]);
    await api.listWorkspaces();
    local.api.listWorkspaces.mockResolvedValue([tagged]);
    const snapshot = Promise.withResolvers<AppWorkspace[]>();
    const entered = Promise.withResolvers<void>();
    remote.api.listWorkspaces.mockImplementationOnce(() => {
      entered.resolve();
      return snapshot.promise;
    });
    const controller = new AbortController();
    const pending = (api as unknown as DaemonKimiWebApi).listWorkspaces({ signal: controller.signal });
    await entered.promise;
    controller.abort(new Error('Inventory canceled'));
    snapshot.resolve([shared]);
    await expect(pending).rejects.toThrow('Inventory canceled');
    expect(local.api.listWorkspaces).toHaveBeenLastCalledWith({ strict: true, signal: controller.signal });
    expect(remote.api.listWorkspaces).toHaveBeenLastCalledWith({ strict: true, signal: expect.any(AbortSignal) });
    await expect(api.createSession({ workspaceId: shared.id })).rejects.toThrow(/ambiguous/i);
    expect(local.api.createSession).not.toHaveBeenCalled();
    expect(remote.api.createSession).not.toHaveBeenCalled();
  });

  it('keeps the latest successful inventory when an earlier request finishes later', async () => {
    const shared = workspace('shared');
    const tagged = { ...shared, hostId: 'dev' };
    const { api, local, remote } = await setup([host('dev')], [shared]);
    local.api.listWorkspaces.mockResolvedValue([shared, tagged]);
    await api.listWorkspaces();
    const older = Promise.withResolvers<AppWorkspace[]>();
    const entered = Promise.withResolvers<void>();
    local.api.listWorkspaces.mockImplementationOnce(() => {
      entered.resolve();
      return older.promise;
    }).mockResolvedValue([tagged]);
    const first = api.listWorkspaces();
    await entered.promise;
    expect(await api.listWorkspaces()).toEqual([tagged]);
    older.resolve([shared, tagged]);
    expect(await first).toEqual([tagged]);

    await api.createSession({ workspaceId: shared.id });
    await api.listWorkspaceDirectory(shared.id, {});
    expect(remote.api.createSession).toHaveBeenCalledExactlyOnceWith({ workspaceId: shared.id });
    expect(remote.api.listWorkspaceDirectory).toHaveBeenCalledExactlyOnceWith(shared.id, {});
    expect(local.api.createSession).not.toHaveBeenCalled();
    expect(local.api.listWorkspaceDirectory).not.toHaveBeenCalled();
  });

  it('does not restore an owner deleted by an event during an inventory read', async () => {
    const shared = workspace('shared');
    const tagged = { ...shared, hostId: 'dev' };
    const { api, local, remote } = await setup([host('dev')], [shared]);
    local.api.listWorkspaces.mockResolvedValue([tagged]);
    await api.listWorkspaces();
    const events = api.connectEvents({ onEvent: vi.fn(), onError: vi.fn(), onConnectionChange: vi.fn() });
    const localEvents = (local.api.connectEvents.mock.calls as unknown as [KimiEventHandlers][])[0]![0];
    const snapshot = Promise.withResolvers<AppWorkspace[]>();
    const entered = Promise.withResolvers<void>();
    local.api.listWorkspaces.mockImplementationOnce(() => {
      entered.resolve();
      return snapshot.promise;
    }).mockResolvedValue([tagged]);
    const pending = api.listWorkspaces();
    await entered.promise;
    localEvents.onEvent({ type: 'workspaceDeleted', workspaceId: shared.id, root: shared.root }, { sessionId: '' });
    snapshot.resolve([shared, tagged]);
    expect(await pending).toEqual([tagged]);
    await api.createSession({ workspaceId: shared.id });
    expect(remote.api.createSession).toHaveBeenCalledExactlyOnceWith({ workspaceId: shared.id });
    expect(local.api.createSession).not.toHaveBeenCalled();
    events.close();
  });

  it('does not restore ownership from a host removed during an inventory read', async () => {
    const shared = workspace('shared');
    const tagged = { ...shared, hostId: 'dev' };
    const { api, local } = await setup([host('dev')], [shared]);
    local.api.listWorkspaces.mockResolvedValue([tagged]);
    await api.listWorkspaces();
    const events = api.connectEvents({ onEvent: vi.fn(), onError: vi.fn(), onConnectionChange: vi.fn() });
    const localEvents = (local.api.connectEvents.mock.calls as unknown as [KimiEventHandlers][])[0]![0];
    const snapshot = Promise.withResolvers<AppWorkspace[]>();
    const entered = Promise.withResolvers<void>();
    local.api.listWorkspaces.mockImplementationOnce(() => {
      entered.resolve();
      return snapshot.promise;
    }).mockResolvedValue([]);
    const pending = api.listWorkspaces();
    await entered.promise;
    localEvents.onEvent({ type: 'hostsChanged', hosts: [] }, { sessionId: '' });
    local.api.listHosts.mockResolvedValue([]);
    snapshot.resolve([tagged]);
    expect(await pending).toEqual([]);
    await expect(api.listMarketCards(shared.id)).rejects.toThrow('Unknown workspace');
    events.close();
  });

  it('keeps newly observed host projects visible without routing them locally before host discovery', async () => {
    const { api, local, remote } = await setup();
    await api.listWorkspaces();
    const added = { ...workspace('new-project'), hostId: 'new-host' };
    local.api.listWorkspaces.mockResolvedValue([added]);

    expect(await api.listWorkspaces()).toContainEqual(added);
    await expect(api.createSession({ workspaceId: added.id })).rejects.toThrow('SSH host "new-host" is not configured');
    await expect(api.listWorkspaceDirectory(added.id, {})).rejects.toThrow('SSH host "new-host" is not configured');
    expect(local.api.createSession).not.toHaveBeenCalled();
    expect(local.api.listWorkspaceDirectory).not.toHaveBeenCalled();
    expect(remote.api.createSession).not.toHaveBeenCalled();
    expect(remote.api.listWorkspaceDirectory).not.toHaveBeenCalled();

    local.api.listHosts.mockResolvedValue([host('dev'), host('new-host')]);
    await api.listHosts();
    await api.createSession({ workspaceId: added.id });
    expect(remote.api.createSession).toHaveBeenCalledExactlyOnceWith({ workspaceId: added.id });
  });

  it('clears an observed but unconfigured owner when a successful host inventory confirms its absence', async () => {
    const shared = workspace('shared');
    const { api, local, remote } = await setup();
    await api.listWorkspaces();
    local.api.listWorkspaces.mockResolvedValue([shared, { ...shared, hostId: 'new-host' }]);
    await api.listWorkspaces();
    await expect(api.createSession({ workspaceId: shared.id })).rejects.toThrow(/ambiguous/i);

    await api.listHosts();
    await api.createSession({ workspaceId: shared.id });
    await api.listWorkspaceDirectory(shared.id, {});
    expect(local.api.createSession).toHaveBeenCalledExactlyOnceWith({ workspaceId: shared.id });
    expect(local.api.listWorkspaceDirectory).toHaveBeenCalledExactlyOnceWith(shared.id, {});
    expect(remote.api.createSession).not.toHaveBeenCalled();
    expect(remote.api.listWorkspaceDirectory).not.toHaveBeenCalled();
  });

  it('bounds a stalled host inventory and preserves its last known owner after the deadline', async () => {
    const { api, local, remote } = await setup();
    await api.listWorkspaces();
    local.api.listWorkspaces.mockResolvedValue([]);
    const snapshot = Promise.withResolvers<AppWorkspace[]>();
    const entered = Promise.withResolvers<void>();
    remote.api.listWorkspaces.mockImplementationOnce(() => {
      entered.resolve();
      return snapshot.promise;
    });
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
    try {
      const pending = api.listWorkspaces();
      await entered.promise;
      expect(timeout).toHaveBeenCalledExactlyOnceWith(5_000);
      deadline.abort(new DOMException('Inventory deadline expired', 'TimeoutError'));
      expect(await pending).toEqual([]);
      snapshot.resolve([]);
      await snapshot.promise;

      await api.createSession({ workspaceId: 'remote-ws' });
      await api.listWorkspaceDirectory('remote-ws', {});
      expect(remote.api.createSession).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'remote-ws' });
      expect(remote.api.listWorkspaceDirectory).toHaveBeenCalledExactlyOnceWith('remote-ws', {});
      expect(local.api.createSession).not.toHaveBeenCalled();
      expect(local.api.listWorkspaceDirectory).not.toHaveBeenCalled();
    } finally {
      snapshot.resolve([]);
      timeout.mockRestore();
    }
  });

  it('sends reply feedback and session archives to the owning host while keeping desktop media local', async () => {
    const { api, local, remote } = await setup();
    local.api.findSession.mockResolvedValue({ id: 'remote-session', hostId: 'dev' });
    const global = { kind: 'global', source: 'sidebar', category: 'bug', content: 'Issue', session_id: 'remote-session' } as const;
    const turn = { kind: 'turn', session_id: 'remote-session', turn_id: 'turn', reply_id: 'reply', rating: 'down' } as const;
    const media = { kind: 'media', file: new Blob(['image']), fileName: 'image.png' } as const;
    const signal = new AbortController().signal;

    await api.createFeedback(global);
    await api.createFeedback(turn);
    await api.updateFeedback(1, { kind: 'cancel' }, 'remote-session');
    await api.uploadFeedbackAttachment(1, media);
    await api.uploadFeedbackSession(1, 'remote-session', signal);
    await api.uploadFeedbackSession(1, 'remote-session', signal, { hostId: 'dev' });

    expect(local.api.createFeedback).toHaveBeenCalledExactlyOnceWith(global);
    expect(local.api.uploadFeedbackAttachment).toHaveBeenCalledExactlyOnceWith(1, media);
    expect(local.api.uploadFeedbackSession).toHaveBeenCalledExactlyOnceWith(1, 'remote-session', signal, { hostId: 'dev' });
    expect(remote.api.createFeedback).toHaveBeenCalledExactlyOnceWith(turn);
    expect(remote.api.updateFeedback).toHaveBeenCalledExactlyOnceWith(1, { kind: 'cancel' });
    expect(remote.api.uploadFeedbackSession).toHaveBeenCalledExactlyOnceWith(1, 'remote-session', signal);
  });

  it('sends plain calls to this machine without waiting for host discovery', async () => {
    const { api, local } = await setup();
    local.api.listHosts.mockReturnValue(new Promise(() => undefined) as never);

    await api.readHostFileContent('/file');

    expect(local.api.readHostFileContent).toHaveBeenCalledWith('/file');
  });

  it('confirms each remote host inventory and preserves its project tags', async () => {
    const { api, remote } = await setup();
    const workspaces = await api.listWorkspaces();

    expect(workspaces.map((item) => [item.id, item.hostId])).toEqual([
      ['local-ws', undefined],
      ['remote-ws', 'dev'],
    ]);
    expect(remote.api.listWorkspaces).toHaveBeenCalledExactlyOnceWith({ strict: true, signal: expect.any(AbortSignal) });
  });

  it('routes each call by what it targets, never by the open project', async () => {
    const { api, local, remote } = await setup();
    await api.listWorkspaces();

    await api.listModels();
    await api.readHostFileContent('/same/path');
    await api.uploadFile({ file: new Blob(['x']) });
    await api.getPluginInfo('plugin');
    await api.listCapabilities();
    await api.getAuth();
    await api.getUserInfo();
    await api.getUsage();
    await api.setConfig({ defaultModel: 'model' });
    await api.putHost('dev', { host: 'dev' });
    await api.testHost({ host: 'dev' });

    for (const method of ['listModels', 'readHostFileContent', 'uploadFile', 'getPluginInfo', 'listCapabilities', 'getAuth', 'getUserInfo', 'getUsage', 'setConfig', 'putHost', 'testHost'] as const) {
      expect(local.api[method]).toHaveBeenCalledTimes(1);
      expect(remote.api[method]).not.toHaveBeenCalled();
    }
  });

  it('keeps an uploaded file on the host it was uploaded to', async () => {
    const { api, local, remote } = await setup();
    await api.listWorkspaces();
    remote.api.uploadFile.mockResolvedValue({ id: 'remote-file' });

    const uploaded = await api.uploadFile({ file: new Blob(['x']), hostId: 'dev' });
    api.getFileUrl(uploaded.id);
    api.getFileUrl('local-file');

    expect(remote.api.uploadFile).toHaveBeenCalledWith({ file: expect.any(Blob) });
    expect(remote.api.getFileUrl).toHaveBeenCalledWith('remote-file');
    expect(local.api.getFileUrl).toHaveBeenCalledWith('local-file');
  });

  it('keeps a session on its host after the active project changes', async () => {
    const { api, remote, local } = await setup();
    await api.listWorkspaces();
    const session = await api.createSession({ workspaceId: 'remote-ws' });

    await api.submitPrompt(session.id, {} as never);

    expect(remote.api.submitPrompt).toHaveBeenCalledTimes(1);
    expect(local.api.submitPrompt).not.toHaveBeenCalled();
  });

  it('creates remote projects on the host as local projects there', async () => {
    const { api, remote } = await setup();
    await api.listWorkspaces();

    const created = await api.addWorkspace({ root: '/created', idempotencyKey: 'key', hostId: 'dev' });

    expect(remote.api.addWorkspace).toHaveBeenCalledWith({ root: '/created', idempotencyKey: 'key' });
    expect(created.hostId).toBe('dev');
  });

  it('forgets a removed host', async () => {
    const { api, local } = await setup();
    await api.listWorkspaces();
    local.api.listHosts.mockResolvedValue([]);

    await api.listHosts();

    expect(() => api.deviceApi('dev')).toThrow('not configured');
  });

  it('does not create a host when connecting', async () => {
    const { api, local } = await setup();
    local.api.connectHost.mockResolvedValue(host('dev') as never);

    await expect(api.connectHost('dev')).resolves.toMatchObject({ id: 'dev' });
    expect(local.api.connectHost).toHaveBeenCalledWith('dev');
    expect(local.api.putHost).not.toHaveBeenCalled();
  });

  it('hands out the API of an explicitly picked device', async () => {
    const { api, local, remote } = await setup();
    await api.listWorkspaces();

    await api.deviceApi('dev').browseFs('/srv');
    await api.deviceApi(undefined).browseFs('/home');

    expect(remote.api.browseFs).toHaveBeenCalledWith('/srv');
    expect(local.api.browseFs).toHaveBeenCalledWith('/home');
  });

  it('creates host sessions with exactly the input it is given', async () => {
    const { api, local, remote } = await setup();
    await api.listWorkspaces();

    await api.createSession({ workspaceId: 'remote-ws', planMode: true });
    await api.createSession({ workspaceId: 'local-ws' });

    expect(remote.api.createSession).toHaveBeenCalledWith({ workspaceId: 'remote-ws', planMode: true });
    expect(local.api.createSession).toHaveBeenCalledWith({ workspaceId: 'local-ws' });
    expect(local.api.getConfig).not.toHaveBeenCalled();
  });

  it('reports the host list whenever it changes', async () => {
    const { api, local } = await setup([host('dev', 'pending')]);
    local.api.connectHost.mockResolvedValue(host('dev', 'pending') as never);
    await api.listWorkspaces();
    const handlers = { onEvent: vi.fn(), onError: vi.fn(), onConnectionChange: vi.fn() } as unknown as KimiEventHandlers;
    api.connectEvents(handlers);
    const changes = () => (handlers.onEvent as ReturnType<typeof vi.fn>).mock.calls.map(([event]) => event);

    local.api.listHosts.mockResolvedValue([host('dev', 'ready')]);
    await api.listHosts();
    await api.listHosts();
    local.api.listHosts.mockResolvedValue([]);
    await api.listHosts();

    expect(changes()).toEqual([
      { type: 'hostsChanged', hosts: [expect.objectContaining({ status: 'pending' })] },
      { type: 'hostsChanged', hosts: [expect.objectContaining({ status: 'ready' })] },
      { type: 'hostsChanged', hosts: [] },
    ]);
  });

  it('leaves connecting pending hosts to the server', async () => {
    const { api, local } = await setup([host('dev', 'pending')]);
    await api.listHosts();

    expect(local.api.connectHost).not.toHaveBeenCalled();
  });

  it('rejects actions that would run on the wrong machine for remote sessions', async () => {
    const { api, remote } = await setup();
    await api.listWorkspaces();
    const session = await api.createSession({ workspaceId: 'remote-ws' });

    await expect(api.openInApp(session.id, 'editor', '/file')).rejects.toThrow('remote host');
    expect(remote.api.openInApp).not.toHaveBeenCalled();
  });

  it('splits batch operations by host', async () => {
    const { api, local, remote } = await setup();
    await api.listWorkspaces();
    const session = await api.createSession({ workspaceId: 'remote-ws' });
    const response = await api.archiveSessions(['local-session', session.id]);

    expect(local.api.archiveSessions).toHaveBeenCalledWith(['local-session']);
    expect(remote.api.archiveSessions).toHaveBeenCalledWith([session.id]);
    expect(response.results).toHaveLength(2);
  });

  it('does not send a batch operation to this machine when the owner cannot be determined', async () => {
    const { api, local } = await setup();
    const unavailable = Object.assign(new Error('host offline'), { code: 50005 });
    local.api.findSession.mockRejectedValue(unavailable);

    await expect(api.archiveSessions(['remote-session'])).rejects.toBe(unavailable);
    await expect(api.restoreSessions(['remote-session'])).rejects.toBe(unavailable);
    expect(local.api.archiveSessions).not.toHaveBeenCalled();
    expect(local.api.restoreSessions).not.toHaveBeenCalled();
  });

  it('returns session URLs synchronously and uses the owning host once it is known', async () => {
    const { api, local, remote } = await setup();
    local.api.findSession.mockResolvedValue({ id: 'remote-session', hostId: 'dev' });
    remote.api.getSessionMediaUrl.mockReturnValue('remote-media-url');
    Object.assign(local.api, { getFileDownloadUrl: vi.fn(() => 'local-download-url') });

    expect(api.getSessionMediaUrl('remote-session', 'image.png')).toBe('local-media-url');
    expect(api.getFileDownloadUrl('unknown-session', 'a.md')).toBe('local-download-url');

    await vi.waitFor(() => expect(api.getSessionMediaUrl('remote-session', 'image.png')).toBe('remote-media-url'));
    expect(remote.api.getSessionMediaUrl).toHaveBeenCalledWith('remote-session', 'image.png');
  });

  it('asks this machine which host owns a session it has not seen yet', async () => {
    const { api, local, remote } = await setup();
    local.api.findSession.mockResolvedValue({ id: 'pinned', hostId: 'dev' });

    const [session] = await Promise.all([api.getSession('pinned'), api.submitPrompt('pinned', {} as never)]);
    await api.updateSession('pinned', {});

    expect(session).toEqual({ id: 'pinned', hostId: 'dev' });
    expect(local.api.findSession).toHaveBeenCalledTimes(1);
    expect(local.api.getSession).not.toHaveBeenCalled();
    expect(remote.api.submitPrompt).toHaveBeenCalledWith('pinned', {});
    expect(remote.api.updateSession).toHaveBeenCalledWith('pinned', {});
  });

  it('reports an unreachable owner instead of treating the session as local', async () => {
    const { api, local } = await setup();
    const unavailable = Object.assign(new Error('host offline'), { code: 50005 });
    local.api.findSession.mockRejectedValueOnce(unavailable).mockResolvedValueOnce({ id: 'pinned' });

    await expect(api.submitPrompt('pinned', {} as never)).rejects.toBe(unavailable);
    expect(local.api.submitPrompt).not.toHaveBeenCalled();
    await api.submitPrompt('pinned', {} as never);
    expect(local.api.findSession).toHaveBeenCalledTimes(2);
    expect(local.api.submitPrompt).toHaveBeenCalledWith('pinned', {});
  });

  it('sends sessions straight to this machine when no host is configured', async () => {
    const { api, local } = await setup([]);

    await api.getSession('plain');

    expect(local.api.findSession).not.toHaveBeenCalled();
    expect(local.api.getSession).toHaveBeenCalledWith('plain');
  });

  it('lists sessions of every host through this machine and routes them by the host the server named', async () => {
    const { api, local, remote } = await setup();
    await api.listWorkspaces();
    local.api.listSessions.mockResolvedValue({
      items: [{ id: 'listed-remote', hostId: 'dev' }, { id: 'listed-local' }],
      hasMore: true,
      nextPageToken: 'merged',
      total: 2,
    } as never);

    const page = await api.listSessions({ pageToken: 'previous' });
    await api.submitPrompt('listed-remote', {} as never);
    await api.submitPrompt('listed-local', {} as never);

    expect(page.nextPageToken).toBe('merged');
    expect(local.api.listSessions).toHaveBeenCalledWith({ pageToken: 'previous' });
    expect(remote.api.listSessions).not.toHaveBeenCalled();
    expect(remote.api.submitPrompt).toHaveBeenCalledWith('listed-remote', {});
    expect(local.api.submitPrompt).toHaveBeenCalledWith('listed-local', {});
  });

  it('routes grouped sessions by the host the server named', async () => {
    const { api, local, remote } = await setup();
    local.api.listSessionGroups = vi.fn(async () => ({
      groups: [{ workspaceId: 'remote-ws', sessions: [{ id: 'grouped-remote', hostId: 'dev' }], total: 1 }],
      hasMore: false,
      nextPageToken: null,
      total: 1,
    }));

    await api.listSessionGroups({ groupPageSize: 5 }, { background: true });
    await api.submitPrompt('grouped-remote', {} as never);

    expect(remote.api.submitPrompt).toHaveBeenCalledWith('grouped-remote', {});
    expect(local.api.submitPrompt).not.toHaveBeenCalled();
  });

  it('applies a host status event without polling', async () => {
    const { api, local } = await setup([host('dev', 'pending')]);
    await api.listWorkspaces();
    let captured: KimiEventHandlers | undefined;
    local.api.connectEvents.mockImplementation((next: KimiEventHandlers) => {
      captured = next;
      return local.stream;
    });
    const handlers = { onEvent: vi.fn(), onError: vi.fn(), onConnectionChange: vi.fn() } as unknown as KimiEventHandlers;
    api.connectEvents(handlers);
    (handlers.onEvent as ReturnType<typeof vi.fn>).mockClear();
    const listCalls = local.api.listHosts.mock.calls.length;

    captured!.onEvent({ type: 'hostsChanged', hosts: [host('dev', 'ready')] }, { sessionId: '' });

    expect(handlers.onEvent).toHaveBeenCalledWith(
      { type: 'hostsChanged', hosts: [expect.objectContaining({ status: 'ready' })] },
      { sessionId: '' },
    );
    expect(local.api.listHosts.mock.calls.length).toBe(listCalls);
  });

  it('forwards remote account and plugin events tagged with their host', async () => {
    const { api, remote } = await setup();
    await api.listWorkspaces();
    const handlers = { onEvent: vi.fn(), onError: vi.fn(), onConnectionChange: vi.fn() } as unknown as KimiEventHandlers;
    api.connectEvents(handlers);
    const hostHandlers = (remote.api.connectEvents.mock.calls as unknown as [KimiEventHandlers][])[0]![0];

    hostHandlers.onEvent({ type: 'configChanged', changedFields: ['providers'], config: { providers: {} } }, { sessionId: '' });
    hostHandlers.onEvent({ type: 'modelCatalogChanged', changed: [], unchanged: [], failed: [] }, { sessionId: '' });
    hostHandlers.onEvent({ type: 'pluginsChanged' }, { sessionId: '' });
    hostHandlers.onEvent({ type: 'capabilityChanged', capabilityId: 'notify', install: true }, { sessionId: '' });

    expect(handlers.onEvent.mock.calls.slice(1).map(([event, meta]) => [event.type, meta.hostId])).toEqual([
      ['configChanged', 'dev'],
      ['modelCatalogChanged', 'dev'],
      ['pluginsChanged', 'dev'],
      ['capabilityChanged', 'dev'],
    ]);
  });

  it('reports the first connect of a host stream so late hosts get loaded', async () => {
    const { api, remote } = await setup();
    await api.listWorkspaces();
    const handlers = { onEvent: vi.fn(), onError: vi.fn(), onConnectionChange: vi.fn() } as unknown as KimiEventHandlers;

    api.connectEvents(handlers);
    const hostHandlers = (remote.api.connectEvents.mock.calls as unknown as [KimiEventHandlers][])[0]![0];
    hostHandlers.onConnectionChange(true);
    hostHandlers.onConnectionChange(true);
    expect(handlers.onConnectionChange).toHaveBeenCalledTimes(1);

    hostHandlers.onConnectionChange(false);
    hostHandlers.onConnectionChange(true);
    expect(handlers.onConnectionChange).toHaveBeenCalledTimes(2);
    expect(handlers.onConnectionChange).not.toHaveBeenCalledWith(false);
  });

  it('names the host whose stream connected and leaves the local stream unnamed', async () => {
    const { api, local, remote } = await setup();
    await api.listWorkspaces();
    const handlers = { onEvent: vi.fn(), onError: vi.fn(), onConnectionChange: vi.fn() } as unknown as KimiEventHandlers;

    api.connectEvents(handlers);
    const hostHandlers = (remote.api.connectEvents.mock.calls as unknown as [KimiEventHandlers][])[0]![0];
    hostHandlers.onConnectionChange(false);
    hostHandlers.onConnectionChange(true);
    expect(handlers.onConnectionChange).toHaveBeenLastCalledWith(true, 'dev');

    const localHandlers = (local.api.connectEvents.mock.calls as unknown as [KimiEventHandlers][])[0]![0];
    localHandlers.onConnectionChange(true);
    expect(handlers.onConnectionChange).toHaveBeenLastCalledWith(true, undefined);
  });

  it('dispatches conversation subscriptions to the stream of the session host', async () => {
    const { api, local, remote } = await setup();
    await api.listWorkspaces();
    const session = await api.createSession({ workspaceId: 'remote-ws' });
    const handlers = { onEvent: vi.fn(), onError: vi.fn(), onConnectionChange: vi.fn() } as unknown as KimiEventHandlers;
    let hostHandlers: KimiEventHandlers | undefined;
    remote.api.connectEvents.mockImplementation((next: KimiEventHandlers) => {
      hostHandlers = next;
      return remote.stream;
    });

    const events = api.connectEvents(handlers);
    hostHandlers!.onEvent({ type: 'sessionMetaUpdated', sessionId: session.id, title: 'Remote session' }, { sessionId: session.id });
    await api.submitPrompt(session.id, {} as never);
    expect(remote.api.submitPrompt).toHaveBeenCalledTimes(1);
    events.subscribeConversation(session.id, 'main');
    events.subscribeConversation('local-session', 'main');

    expect(remote.stream.subscribeConversation).toHaveBeenCalledWith(session.id, 'main');
    expect(local.stream.subscribeConversation).toHaveBeenCalledWith('local-session', 'main');
  });

  it('closes the stream of a disconnected host without surfacing WebSocket errors and resubscribes once ready', async () => {
    const { api, local, remote } = await setup();
    await api.listWorkspaces();
    const session = await api.createSession({ workspaceId: 'remote-ws' });
    const handlers = { onEvent: vi.fn(), onError: vi.fn(), onConnectionChange: vi.fn() } as unknown as KimiEventHandlers;
    let localHandlers: KimiEventHandlers | undefined;
    let hostHandlers: KimiEventHandlers | undefined;
    local.api.connectEvents.mockImplementation((next: KimiEventHandlers) => {
      localHandlers = next;
      return local.stream;
    });
    remote.api.connectEvents.mockImplementation((next: KimiEventHandlers) => {
      hostHandlers = next;
      return remote.stream;
    });

    const events = api.connectEvents(handlers);
    events.subscribeConversation(session.id, 'main');
    events.watchTaskOutput(session.id, 'main', 'task-1');
    hostHandlers!.onError(0, 'WebSocket error', false);
    expect(handlers.onError).not.toHaveBeenCalled();

    localHandlers!.onEvent(
      { type: 'hostsChanged', hosts: [{ id: 'dev', host: 'dev.example.test', status: 'disconnected', connectError: 'Connection reset' }] },
      { sessionId: '' },
    );
    expect(remote.stream.close).toHaveBeenCalledTimes(1);

    remote.stream.subscribeConversation.mockClear();
    remote.stream.watchTaskOutput.mockClear();
    local.stream.subscribeConversation.mockClear();
    events.subscribeConversation(session.id, 'sub-1');
    expect(local.stream.subscribeConversation).not.toHaveBeenCalled();

    localHandlers!.onEvent(
      { type: 'hostsChanged', hosts: [{ id: 'dev', host: 'dev.example.test', status: 'ready' }] },
      { sessionId: '' },
    );
    expect(remote.api.connectEvents).toHaveBeenCalledTimes(2);
    expect(remote.stream.subscribeConversation).toHaveBeenCalledWith(session.id, 'main');
    expect(remote.stream.subscribeConversation).toHaveBeenCalledWith(session.id, 'sub-1');
    expect(remote.stream.watchTaskOutput).toHaveBeenCalledWith(session.id, 'main', 'task-1');

    remote.stream.subscribeConversation.mockClear();
    remote.stream.watchTaskOutput.mockClear();
    localHandlers!.onEvent(
      { type: 'hostsChanged', hosts: [] },
      { sessionId: '' },
    );
    local.api.listWorkspaces.mockResolvedValue([workspace('local-ws'), { ...workspace('remote-ws'), hostId: 'dev-readded' }]);
    remote.api.listSessions.mockResolvedValue({ items: [{ id: session.id }], hasMore: false, nextPageToken: null, total: 1 } as never);
    localHandlers!.onEvent(
      { type: 'hostsChanged', hosts: [{ id: 'dev-readded', host: 'dev.example.test', status: 'ready' }] },
      { sessionId: '' },
    );
    await api.listWorkspaces();
    await api.listSessions({ workspaceId: 'remote-ws' });
    expect(remote.stream.subscribeConversation).toHaveBeenCalledWith(session.id, 'main');
    expect(remote.stream.subscribeConversation).toHaveBeenCalledWith(session.id, 'sub-1');
    expect(remote.stream.watchTaskOutput).toHaveBeenCalledWith(session.id, 'main', 'task-1');
  });

  it('asks every host stream for the debug context, including one that reconnects later', async () => {
    const { api, local, remote } = await setup();
    await api.listWorkspaces();
    const handlers = { onEvent: vi.fn(), onError: vi.fn(), onConnectionChange: vi.fn() } as unknown as KimiEventHandlers;
    let localHandlers: KimiEventHandlers | undefined;
    local.api.connectEvents.mockImplementation((next: KimiEventHandlers) => {
      localHandlers = next;
      return local.stream;
    });

    const events = api.connectEvents(handlers);
    events.setDebugContext(true);
    expect(local.stream.setDebugContext).toHaveBeenCalledExactlyOnceWith(true);
    expect(remote.stream.setDebugContext).toHaveBeenCalledExactlyOnceWith(true);

    localHandlers!.onEvent(
      { type: 'hostsChanged', hosts: [{ id: 'dev', host: 'dev.example.test', status: 'disconnected', connectError: 'Connection reset' }] },
      { sessionId: '' },
    );
    remote.stream.setDebugContext.mockClear();
    localHandlers!.onEvent(
      { type: 'hostsChanged', hosts: [{ id: 'dev', host: 'dev.example.test', status: 'ready' }] },
      { sessionId: '' },
    );
    expect(remote.stream.setDebugContext).toHaveBeenCalledExactlyOnceWith(true);

    events.setDebugContext(false);
    expect(local.stream.setDebugContext).toHaveBeenLastCalledWith(false);
    expect(remote.stream.setDebugContext).toHaveBeenLastCalledWith(false);
  });
});

it('discovers the market workspace owner on first access and rejects unknown or canceled requests', async () => {
  const { api, local, remote } = await setup();
  const localList = vi.fn(async () => []);
  const remoteList = vi.fn(async () => []);
  Object.assign(local.api, { listMarketCards: localList });
  Object.assign(remote.api, { listMarketCards: remoteList });
  await api.listMarketCards('remote-ws');
  expect(remoteList).toHaveBeenCalledExactlyOnceWith('remote-ws');
  await expect(api.listMarketCards('missing')).rejects.toThrow('Unknown workspace');
  const controller = new AbortController();
  const canceled = api.listMarketCards('local-ws', { signal: controller.signal });
  controller.abort();
  await expect(canceled).rejects.toThrow();
  expect(localList).not.toHaveBeenCalled();
  await api.listMarketCards('local-ws');
  expect(localList).toHaveBeenCalledExactlyOnceWith('local-ws');
});

it.each(['event-first', 'list-first'])('refuses ambiguous market mutations across workspace owners (%s)', async (order) => {
  const shared = { ...workspace('implicit-same-path'), kind: 'implicit' } as AppWorkspace;
  const { api, local, remote } = await setup();
  const localCreate = vi.fn();
  const remoteCreate = vi.fn();
  Object.assign(local.api, { createMarketCard: localCreate });
  Object.assign(remote.api, { createMarketCard: remoteCreate });
  await api.listWorkspaces();
  const connection = api.connectEvents({ onEvent: vi.fn(), onError: vi.fn(), onConnectionChange: vi.fn() });
  const remoteEvents = (remote.api.connectEvents.mock.calls as unknown as [KimiEventHandlers][])[0]![0];
  const localEvents = (local.api.connectEvents.mock.calls as unknown as [KimiEventHandlers][])[0]![0];
  local.api.listWorkspaces.mockResolvedValue([shared]);
  remote.api.listWorkspaces.mockResolvedValue([shared]);
  const observeRemote = () => remoteEvents.onEvent({ type: 'workspaceCreated', workspace: shared }, { sessionId: '' });
  if (order === 'event-first') observeRemote();
  await api.listWorkspaces();
  if (order === 'list-first') observeRemote();
  const create = () => api.createMarketCard(shared.id, {
    securityCode: 'EX', requestedDate: '2026-12-07', adjustment: 'unadjusted', idempotencyKey: 'create',
  });
  await expect(create()).rejects.toThrow(/ambiguous/i);
  localEvents.onEvent({ type: 'workspaceUpdated', workspace: shared }, { sessionId: '' });
  await expect(create()).rejects.toThrow(/ambiguous/i);
  expect(localCreate).not.toHaveBeenCalled();
  expect(remoteCreate).not.toHaveBeenCalled();
  const deleted = order === 'event-first' ? remoteEvents : localEvents;
  const remainingCreate = order === 'event-first' ? localCreate : remoteCreate;
  (order === 'event-first' ? remote : local).api.listWorkspaces.mockResolvedValue([]);
  deleted.onEvent({ type: 'workspaceDeleted', workspaceId: shared.id, root: shared.root }, { sessionId: '' });
  await create();
  expect(remainingCreate).toHaveBeenCalledTimes(1);
  localCreate.mockClear();
  remoteCreate.mockClear();
  local.api.listWorkspaces.mockResolvedValue([shared]);
  localEvents.onEvent({ type: 'workspaceCreated', workspace: shared }, { sessionId: '' });
  remoteEvents.onEvent({ type: 'workspaceUpdated', workspace: shared }, { sessionId: '' });
  local.api.listHosts.mockResolvedValue([]);
  localEvents.onEvent({ type: 'hostsChanged', hosts: [] }, { sessionId: '' });
  await create();
  expect(localCreate).toHaveBeenCalledTimes(1);
  expect(remoteCreate).not.toHaveBeenCalled();
  connection.close();
});

it('cancels a single market waiter while shared host initialization continues', async () => {
  const { api, local } = await setup();
  const gate = Promise.withResolvers<AppHost[]>();
  local.api.listHosts.mockImplementation(() => gate.promise);
  const controller = new AbortController();
  const reason = new Error('Read canceled');
  const rejected = vi.fn();
  const request = api.listMarketCards('missing', { signal: controller.signal }).catch(rejected);
  const survivor = api.listWorkspaces();
  controller.abort(reason);
  try {
    await vi.waitFor(() => expect(rejected).toHaveBeenCalledWith(reason));
    expect(local.api.listWorkspaces).not.toHaveBeenCalled();
  } finally {
    gate.resolve([]);
    await Promise.all([request, survivor]);
  }
  expect(local.api.listHosts).toHaveBeenCalledTimes(1);
  expect(local.api.listWorkspaces).toHaveBeenCalledTimes(1);
});

it('cancels market workspace discovery before a slow inventory settles', async () => {
  const { api, local } = await setup();
  const gate = Promise.withResolvers<AppWorkspace[]>();
  const entered = Promise.withResolvers<void>();
  const localList = vi.fn();
  Object.assign(local.api, { listMarketCards: localList });
  local.api.listWorkspaces.mockImplementation(() => {
    entered.resolve();
    return gate.promise;
  });
  const controller = new AbortController();
  const reason = new Error('Inventory canceled');
  const rejected = vi.fn();
  const request = api.listMarketCards('ws', { signal: controller.signal }).catch(rejected);
  await entered.promise;
  controller.abort(reason);
  try {
    await vi.waitFor(() => expect(rejected).toHaveBeenCalledWith(reason));
    expect(local.api.listWorkspaces).toHaveBeenCalledWith({ strict: true, signal: controller.signal });
  } finally {
    gate.reject(new Error('Late discovery failure'));
    await request;
  }
  expect(localList).not.toHaveBeenCalled();
});

it('requires complete discovery even with cached ownership and a superseding best-effort list', async () => {
  const { api, local, remote } = await setup();
  const run = vi.fn();
  const wrongHost = vi.fn();
  Object.assign(remote.api, { runWorkspaceTask: run });
  Object.assign(local.api, { runWorkspaceTask: wrongHost });
  const ref = { workspaceId: 'remote-ws', sessionId: 'session', taskId: 'task' };
  const input = { idempotencyKey: 'example' };
  await api.listWorkspaces();
  await api.runWorkspaceTask(ref, input);
  expect(run).toHaveBeenCalledExactlyOnceWith(ref, input);
  const entered = Promise.withResolvers<void>();
  const delayed = Promise.withResolvers<AppWorkspace[]>();
  remote.api.listWorkspaces.mockImplementationOnce(() => {
    entered.resolve();
    return delayed.promise;
  }).mockRejectedValue(new Error('offline'));
  const pending = api.runWorkspaceTask(ref, input);
  await entered.promise;
  expect(await api.listWorkspaces()).toContainEqual(expect.objectContaining({ id: 'local-ws' }));
  delayed.resolve([workspace('remote-ws')]);
  await expect(pending).rejects.toThrow('incomplete');
  await expect(api.runWorkspaceTask(ref, input)).rejects.toThrow('incomplete');
  expect(run).toHaveBeenCalledTimes(1);
  expect(wrongHost).not.toHaveBeenCalled();
});

it('refuses a cached local owner when a newly configured host is missing from the aggregate workspace list', async () => {
  const { api, local, remote } = await setup([], []);
  const localRun = vi.fn();
  const remoteRun = vi.fn();
  Object.assign(local.api, { runWorkspaceTask: localRun });
  Object.assign(remote.api, { runWorkspaceTask: remoteRun });
  await api.listWorkspaces();
  local.api.listHosts.mockResolvedValue([host('new', 'disconnected')]);
  remote.api.listWorkspaces.mockRejectedValue(new Error('offline'));
  const run = () => api.runWorkspaceTask({ workspaceId: 'local-ws', sessionId: 'session', taskId: 'task' }, { idempotencyKey: 'key' });
  await expect(run()).rejects.toThrow('incomplete');
  expect(remote.api.listWorkspaces).toHaveBeenCalledTimes(1);
  local.api.listHosts.mockRejectedValue(new Error('host configuration unavailable'));
  await expect(run()).rejects.toThrow('host configuration unavailable');
  expect(localRun).not.toHaveBeenCalled();
  expect(remoteRun).not.toHaveBeenCalled();
});

it('uses the latest host configuration when an earlier host list returns during strict workspace discovery', async () => {
  const { api, local, remote } = await setup([], []);
  await api.listWorkspaces();
  const entered = Promise.withResolvers<void>();
  const stale = Promise.withResolvers<AppHost[]>();
  local.api.listHosts.mockImplementationOnce(() => {
    entered.resolve();
    return stale.promise;
  }).mockResolvedValue([host('new')]);
  const older = api.listHosts();
  await entered.promise;
  const inventory = Promise.withResolvers<AppWorkspace[]>();
  const scanning = Promise.withResolvers<void>();
  remote.api.listWorkspaces.mockImplementationOnce(() => {
    scanning.resolve();
    return inventory.promise;
  });
  const localRun = vi.fn();
  const remoteRun = vi.fn();
  Object.assign(local.api, { runWorkspaceTask: localRun });
  Object.assign(remote.api, { runWorkspaceTask: remoteRun });
  const run = api.runWorkspaceTask({ workspaceId: 'local-ws', sessionId: 'session', taskId: 'task' }, { idempotencyKey: 'key' });
  try {
    await Promise.race([scanning.promise, run.then(() => { throw new Error('Dispatched before checking the new host'); })]);
    stale.resolve([]);
    expect(await older).toEqual([host('new')]);
    inventory.resolve([workspace('local-ws')]);
    await expect(run).rejects.toThrow(/ambiguous/i);
    expect(localRun).not.toHaveBeenCalled();
    expect(remoteRun).not.toHaveBeenCalled();
  } finally {
    stale.resolve([]);
    inventory.resolve([]);
    await Promise.allSettled([older, run]);
  }
});

it('verifies the host configuration after a delayed event arrives during a strict host read', async () => {
  const { api, local, remote } = await setup([], []);
  await api.listWorkspaces();
  const events = api.connectEvents({ onEvent: vi.fn(), onError: vi.fn(), onConnectionChange: vi.fn() });
  const localEvents = (local.api.connectEvents.mock.calls as unknown as [KimiEventHandlers][])[0]![0];
  const gate = Promise.withResolvers<AppHost[]>();
  const records = [host('new', 'disconnected')];
  local.api.listHosts.mockImplementationOnce(() => gate.promise).mockResolvedValue(records);
  remote.api.listWorkspaces.mockRejectedValue(new Error('offline'));
  const localRun = vi.fn();
  const remoteRun = vi.fn();
  Object.assign(local.api, { runWorkspaceTask: localRun });
  Object.assign(remote.api, { runWorkspaceTask: remoteRun });
  const pending = api.runWorkspaceTask({ workspaceId: 'local-ws', sessionId: 'session', taskId: 'task' }, { idempotencyKey: 'key' });
  localEvents.onEvent({ type: 'hostsChanged', hosts: [] }, { sessionId: '' });
  gate.resolve(records);
  try {
    await expect(pending).rejects.toThrow('incomplete');
    expect(remote.api.listWorkspaces).toHaveBeenCalledTimes(1);
    expect(localRun).not.toHaveBeenCalled();
    expect(remoteRun).not.toHaveBeenCalled();
  } finally {
    events.close();
  }
});

it.each(['moved', 'shared', 'partial'])('keeps selected task operations on the original host when ownership is %s', async change => {
  const { api, remote, local } = await setup();
  const workspaceId = 'remote-ws';
  const ref = { workspaceId, sessionId: 'source', taskId: 'task' };
  const options = { expectedHostId: 'dev', signal: new AbortController().signal };
  const spy = vi.fn();
  for (const daemon of [local, remote]) Object.assign(daemon.api, {
    listWorkspaceTasks: spy, getWorkspaceTask: spy, listWorkspaceTaskRuns: spy, getWorkspaceTaskRun: spy,
    runWorkspaceTask: spy, cancelWorkspaceTask: spy, getMarketCardRun: spy, readMarketCardArtifact: spy,
  });
  await api.listWorkspaceTasks(workspaceId, {}, options);
  expect(spy).toHaveBeenCalledOnce();
  spy.mockClear();
  local.api.listWorkspaces.mockResolvedValue([workspace(workspaceId)]);
  if (change === 'moved') remote.api.listWorkspaces.mockResolvedValue([]);
  if (change === 'partial') remote.api.listWorkspaces.mockRejectedValue(new Error('Offline'));
  const operations = [
    () => api.listWorkspaceTasks(workspaceId, { before: 'next' }, options),
    () => api.getWorkspaceTask(ref, options), () => api.listWorkspaceTaskRuns(ref, {}, options),
    () => api.getWorkspaceTaskRun({ ...ref, executionId: 'run' }, options),
    () => api.runWorkspaceTask(ref, { idempotencyKey: 'key' }, options), () => api.cancelWorkspaceTask(ref, options),
    () => api.getMarketCardRun(workspaceId, 'card', 'run', options),
    () => api.readMarketCardArtifact(workspaceId, 'card', 'run', 'table', options),
  ];
  for (const call of operations) await expect(call()).rejects.toThrow();
  expect(spy).not.toHaveBeenCalled();
  local.api.listWorkspaces.mockResolvedValue([]);
  remote.api.listWorkspaces.mockResolvedValue([workspace(workspaceId)]);
  await expect(api.cancelWorkspaceTask(ref, { ...options, expectedHostId: null })).rejects.toThrow();
  expect(spy).not.toHaveBeenCalled();
});

it.each(['inventory', 'socket', 'removed'])('blocks a later host collision before reading, subscribing or sending from an open task conversation (%s)', async event => {
  const { api, local, remote } = await setup();
  const source = { sessionId: 'same', workspaceId: 'remote-ws', expectedHostId: 'dev' };
  const ids = vi.fn().mockResolvedValue({ items: [], nextPageToken: null });
  Object.assign(local.api, { listSessionIds: ids });
  const conversation = vi.fn();
  const notice = vi.fn();
  const connection = api.connectEvents({ onEvent: vi.fn(), onConversation: conversation, onError: vi.fn(), onConnectionChange: vi.fn() });
  const bind = await api.prepareTaskSource(source);
  const release = bind(notice);
  try {
    connection.subscribeConversation('same', 'main');
    expect(remote.stream.subscribeConversation).toHaveBeenCalledOnce();
    await api.submitPrompt('same', { content: [{ type: 'text', text: 'original' }] });
    expect(remote.api.submitPrompt).toHaveBeenCalledOnce();
    const socket = (local.api.connectEvents.mock.calls as unknown as [KimiEventHandlers][])[0]![0];
    if (event === 'inventory') {
      ids.mockResolvedValue({ items: [{ id: 'same' }], nextPageToken: null });
      await api.listSessionIds();
    } else if (event === 'removed') {
      local.api.listHosts.mockResolvedValue([]);
      await api.listHosts();
    } else socket.onEvent({ type: 'sessionMetaUpdated', sessionId: 'same', title: 'Other host' }, { sessionId: 'same' });
    socket.onConversation?.('same', 'main', { type: 'turns', turns: [], has_more: false });
    expect(notice).toHaveBeenCalledOnce();
    expect(conversation).not.toHaveBeenCalled();
    await expect(api.getSession('same')).rejects.toThrow();
    await expect(api.submitPrompt('same', { content: [{ type: 'text', text: 'later' }] })).rejects.toThrow();
    const turn = { kind: 'turn', session_id: 'same', turn_id: 'turn', reply_id: 'reply', rating: 'down' } as const;
    const failures = await Promise.allSettled([
      api.createFeedback(turn), api.updateFeedback(1, { kind: 'cancel' }, 'same'), api.uploadFeedbackSession(1, 'same'),
      api.archiveSessions(['ordinary', 'same']), api.restoreSessions(['ordinary', 'same']),
    ]);
    expect(failures.map(result => result.status)).toEqual(Array(5).fill('rejected'));
    for (const { api: device } of [local, remote]) {
      for (const method of ['createFeedback', 'updateFeedback', 'uploadFeedbackSession', 'archiveSessions', 'restoreSessions'] as const) {
        expect(device[method]).not.toHaveBeenCalled();
      }
    }
    connection.subscribeConversation('same', 'main');
    expect(local.api.getSession).not.toHaveBeenCalled();
    expect(local.api.submitPrompt).not.toHaveBeenCalled();
    expect(local.stream.subscribeConversation).not.toHaveBeenCalled();
    expect(remote.stream.subscribeConversation).toHaveBeenCalledOnce();
  } finally { release(); connection.close(); }
});

it('rejects a cached wrong owner and a second same-ID session without reading either transcript', async () => {
  const { api, local, remote } = await setup();
  const ids = vi.fn().mockResolvedValue({ items: [{ id: 'same' }], nextPageToken: null });
  Object.assign(local.api, { listSessionIds: ids });
  const source = { sessionId: 'same', workspaceId: 'remote-ws', expectedHostId: 'dev' };
  await expect(api.prepareTaskSource(source)).rejects.toThrow();
  await api.listSessionIds();
  ids.mockResolvedValue({ items: [], nextPageToken: null });
  const bind = await api.prepareTaskSource(source);
  expect(() => bind(vi.fn())).toThrow();
  expect(local.api.getSession).not.toHaveBeenCalled();
  expect(remote.api.getSession).not.toHaveBeenCalled();
  expect(local.api.findSession).not.toHaveBeenCalled();
  const fresh = new HostRouter(local.api as unknown as DaemonKimiWebApi, () => remote.api as unknown as DaemonKimiWebApi).createApi();
  const bindAfterReload = await fresh.prepareTaskSource(source);
  const release = bindAfterReload(vi.fn());
  try {
    await fresh.getSession('same');
    expect(remote.api.getSession).toHaveBeenCalledOnce();
    expect(local.api.getSession).not.toHaveBeenCalled();
  } finally { release(); }
});

it('checks all session destinations again after the final member of a batch resolves', async () => {
  const { api, local, remote } = await setup();
  Object.assign(local.api, { listSessionIds: vi.fn().mockResolvedValue({ items: [], nextPageToken: null }) });
  const bind = await api.prepareTaskSource({ sessionId: 'selected', workspaceId: 'remote-ws', expectedHostId: 'dev' });
  const release = bind(vi.fn());
  const lookup = Promise.withResolvers<{ id: string }>();
  local.api.findSession.mockReturnValue(lookup.promise);
  try {
    const writes = Promise.allSettled([api.archiveSessions(['selected', 'other']), api.restoreSessions(['selected', 'other'])]);
    await vi.waitFor(() => expect(local.api.findSession).toHaveBeenCalledWith('other'));
    local.api.listHosts.mockResolvedValue([]);
    await api.listHosts();
    lookup.resolve({ id: 'other' });
    expect((await writes).map(result => result.status)).toEqual(['rejected', 'rejected']);
    for (const { api: device } of [local, remote]) {
      expect(device.archiveSessions).not.toHaveBeenCalled();
      expect(device.restoreSessions).not.toHaveBeenCalled();
    }
  } finally { release(); }
});

it('retains the source of pending session writes across an immediate navigation away', async () => {
  const { api, local, remote } = await setup();
  Object.assign(local.api, { listSessionIds: vi.fn().mockResolvedValue({ items: [], nextPageToken: null }) });
  const bind = await api.prepareTaskSource({ sessionId: 'selected', workspaceId: 'remote-ws', expectedHostId: 'dev' });
  const release = bind(vi.fn());
  const turn = { kind: 'turn', session_id: 'selected', turn_id: 'turn', reply_id: 'reply', rating: 'up' } as const;
  const pending = Promise.allSettled([
    api.createFeedback(turn), api.updateFeedback(1, { kind: 'cancel' }, 'selected'), api.uploadFeedbackSession(1, 'selected'),
    api.archiveSessions(['selected']), api.restoreSessions(['selected']),
  ]);
  release();
  expect((await pending).map(result => result.status)).toEqual(Array(5).fill('rejected'));
  for (const { api: device } of [local, remote]) {
    for (const method of ['createFeedback', 'updateFeedback', 'uploadFeedbackSession', 'archiveSessions', 'restoreSessions'] as const) {
      expect(device[method]).not.toHaveBeenCalled();
    }
  }
});
