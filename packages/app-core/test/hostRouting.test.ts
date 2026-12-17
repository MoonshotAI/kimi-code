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
      listSkillEntries: vi.fn(async () => []),
      setSkillEntryEnabled: vi.fn(async () => ({})),
      deleteSkillEntry: vi.fn(async () => ({ ok: true as const })),
      listMcpEntries: vi.fn(async () => []),
      readMcpEntry: vi.fn(async () => ({})),
      parseMcpEntries: vi.fn(async () => ({ servers: [], errors: [] })),
      testMcpEntry: vi.fn(async () => ({ status: 'connected', message: '' })),
      saveMcpEntries: vi.fn(async () => []),
      setMcpEntryEnabled: vi.fn(async () => ({})),
      deleteMcpEntry: vi.fn(async () => ({ ok: true as const })),
      listCapabilities: vi.fn(async () => []),
      getAuth: vi.fn(async () => ({})),
      getUserInfo: vi.fn(async () => ({})),
      listManagedWorkspaces: vi.fn(async () => ({ kind: 'ok', workspaces: [] })),
      switchManagedWorkspace: vi.fn(async () => ({ kind: 'ok', provider: 'kimi-code', target: { kind: 'personal' } })),
      getUsage: vi.fn(async () => ({})),
      deleteWorkspace: vi.fn(async () => undefined),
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

  it('takes the projects of every host from this machine as the server tagged them', async () => {
    const { api, remote } = await setup();
    const workspaces = await api.listWorkspaces();

    expect(workspaces.map((item) => [item.id, item.hostId])).toEqual([
      ['local-ws', undefined],
      ['remote-ws', 'dev'],
    ]);
    expect(remote.api.listWorkspaces).not.toHaveBeenCalled();
  });

  it('routes each call by what it targets, never by the open project', async () => {
    const { api, local, remote } = await setup();
    await api.listWorkspaces();

    await api.listModels();
    await api.readHostFileContent('/same/path');
    await api.uploadFile({ file: new Blob(['x']) });
    await api.getPluginInfo('plugin');
    await api.listSkillEntries({ sources: ['custom'], scopes: ['global'] });
    await api.setSkillEntryEnabled('/skills/notes/SKILL.md', false);
    await api.deleteSkillEntry('/skills/notes/SKILL.md');
    await api.listMcpEntries({ sources: ['custom'], scopes: ['global'] });
    await api.readMcpEntry({ scope: 'global' }, 'pg');
    await api.parseMcpEntries('{}');
    await api.testMcpEntry({ name: 'pg', entry: { command: 'npx' } });
    await api.saveMcpEntries({ scope: 'global' }, 'create', [{ name: 'pg', entry: { command: 'npx' } }]);
    await api.setMcpEntryEnabled({ scope: 'global' }, 'pg', false);
    await api.deleteMcpEntry({ scope: 'global' }, 'pg');
    await api.listCapabilities();
    await api.getAuth();
    await api.getUserInfo();
    await api.getUsage();
    await api.setConfig({ defaultModel: 'model' });
    await api.putHost('dev', { host: 'dev' });
    await api.testHost({ host: 'dev' });

    for (const method of ['listModels', 'readHostFileContent', 'uploadFile', 'getPluginInfo', 'listSkillEntries', 'setSkillEntryEnabled', 'deleteSkillEntry', 'listMcpEntries', 'readMcpEntry', 'parseMcpEntries', 'testMcpEntry', 'saveMcpEntries', 'setMcpEntryEnabled', 'deleteMcpEntry', 'listCapabilities', 'getAuth', 'getUserInfo', 'getUsage', 'setConfig', 'putHost', 'testHost'] as const) {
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
