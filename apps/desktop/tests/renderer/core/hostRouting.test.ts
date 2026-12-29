import { describe, expect, it, vi } from 'vitest';

import { HostRouter, type HostRoutingControls } from '../../../src/renderer/core/api/hostRouting';
import type { DaemonKimiWebApi } from '../../../src/renderer/core/api/daemon/client';
import type { AppHost, AppWorkspace, KimiEventHandlers, KimiWebApi } from '../../../src/renderer/core/api/types';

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
      checkPluginUpdate: vi.fn(async () => ({})),
      listSkillEntries: vi.fn(async () => []),
      setSkillEntryEnabled: vi.fn(async () => ({})),
      deleteSkillEntry: vi.fn(async () => ({ ok: true as const })),
      listMcpEntries: vi.fn(async () => []),
      readMcpEntry: vi.fn(async () => ({})),
      parseMcpEntries: vi.fn(async () => ({ servers: [], errors: [] })),
      testMcpEntry: vi.fn(async () => ({ status: 'connected', message: 'ok' })),
      saveMcpEntries: vi.fn(async () => []),
      setMcpEntryEnabled: vi.fn(async () => ({})),
      deleteMcpEntry: vi.fn(async () => ({ ok: true as const })),
      listCapabilities: vi.fn(async () => []),
      getAuth: vi.fn(async () => ({})),
      getUserInfo: vi.fn(async () => ({})),
      listManagedWorkspaces: vi.fn(async () => ({ kind: 'ok', workspaces: [] })),
      switchManagedWorkspace: vi.fn(async () => ({ kind: 'ok', provider: 'kimi-code', target: { kind: 'personal' } })),
      listQuotaResetCards: vi.fn(async () => ({ kind: 'ok', availableCards: [], historyCards: [] })),
      getQuotaResetCardEligibility: vi.fn(async () => ({
        kind: 'ok',
        usable: true,
        reason: 'none',
        isLegacyPlan: false,
        resetCode5h: true,
        resetCode7d: false,
      })),
      useQuotaResetCard: vi.fn(async () => ({ kind: 'error', message: 'unused' })),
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
    await api.checkPluginUpdate('plugin');
    await api.listSkillEntries({ sources: ['custom'], scopes: ['global'] });
    await api.setSkillEntryEnabled('/skills/notes/SKILL.md', false);
    await api.deleteSkillEntry('/skills/notes/SKILL.md');
    await api.listMcpEntries({ sources: ['custom'], scopes: ['global'] });
    await api.readMcpEntry({ scope: 'global' }, 'pg');
    await api.parseMcpEntries('{}');
    await api.testMcpEntry('pg', { command: 'npx' });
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

    for (const method of ['listModels', 'readHostFileContent', 'uploadFile', 'getPluginInfo', 'checkPluginUpdate', 'listSkillEntries', 'setSkillEntryEnabled', 'deleteSkillEntry', 'listMcpEntries', 'readMcpEntry', 'parseMcpEntries', 'testMcpEntry', 'saveMcpEntries', 'setMcpEntryEnabled', 'deleteMcpEntry', 'listCapabilities', 'getAuth', 'getUserInfo', 'getUsage', 'setConfig', 'putHost', 'testHost'] as const) {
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

function eventHandlers() {
  return { onEvent: vi.fn(), onError: vi.fn(), onConnectionChange: vi.fn() } satisfies KimiEventHandlers;
}

function streamHandlers(target: ReturnType<typeof client>, index = 0): KimiEventHandlers {
  return (target.api.connectEvents.mock.calls as unknown as [KimiEventHandlers][])[index]![0];
}

async function setupHosts(ids: readonly string[] = ['dev', 'lab']) {
  const extra = () => ({
    getWorkspaceTrust: vi.fn(async () => ({ trusted: true })),
    trustWorkspace: vi.fn(async () => undefined),
    getWorkspaceGitBranches: vi.fn(async () => ({ branches: [] })),
    listWorkspaceDirectory: vi.fn(async () => []),
    listSkillsForWorkspace: vi.fn(async () => []),
    searchFiles: vi.fn(async () => []),
    suggestFiles: vi.fn(async () => []),
    updateWorkspace: vi.fn(async (id: string) => workspace(id)),
    setWorkspacePrimary: vi.fn(async (id: string, root: string) => workspace(id, root)),
    listSessionIds: vi.fn(async () => ({ items: [], hasMore: false, nextPageToken: null, total: 0 })),
    forkSession: vi.fn(async () => ({ id: 'fork' })),
    openFile: vi.fn(async () => undefined),
    revealFile: vi.fn(async () => undefined),
  });
  const local = client([workspace('local-ws'), ...ids.map((id) => ({ ...workspace(`${id}-ws`), hostId: id }))], extra());
  local.api.listHosts.mockResolvedValue(ids.map((id) => host(id)));
  local.api.findSession.mockImplementation(async (id: string) => {
    const owner = ids.find((hostId) => id.startsWith(`${hostId}-`));
    return owner === undefined ? { id } : { id, hostId: owner };
  });
  const remotes: Record<string, ReturnType<typeof client>> = {};
  const remote = (id: string) => (remotes[id] ??= client([workspace(`${id}-ws`)], extra()));
  const createHostClient = vi.fn((id: string) => remote(id).api as unknown as DaemonKimiWebApi);
  const router = new HostRouter(local.api as unknown as DaemonKimiWebApi, createHostClient);
  const api = router.createApi() as KimiWebApi & HostRoutingControls;
  await api.listWorkspaces();
  return { api, createHostClient, local, remote };
}

function changeHosts(local: ReturnType<typeof client>, hosts: AppHost[]): void {
  streamHandlers(local).onEvent({ type: 'hostsChanged', hosts }, { sessionId: '' });
}

describe('HostRouter with several machines', () => {
  it('keeps this machine\'s host list when a remote machine reports the hosts it knows', async () => {
    const { api, remote } = await setupHosts();
    const handlers = eventHandlers();
    api.connectEvents(handlers);
    handlers.onEvent.mockClear();

    streamHandlers(remote('dev')).onEvent({ type: 'hostsChanged', hosts: [host('behind-dev')] }, { sessionId: '' });

    expect(handlers.onEvent).not.toHaveBeenCalled();
    expect(remote('dev').stream.close).not.toHaveBeenCalled();
    expect(remote('dev').api.dispose).not.toHaveBeenCalled();
    expect(remote('lab').api.dispose).not.toHaveBeenCalled();
    expect(() => api.deviceApi('lab')).not.toThrow();
    expect(() => api.deviceApi('behind-dev')).toThrow('not configured');
  });

  it('keeps using the same client while the status of a machine changes', async () => {
    const { api, createHostClient, local } = await setupHosts();
    api.connectEvents(eventHandlers());

    changeHosts(local, [host('dev', 'disconnected'), host('lab')]);
    changeHosts(local, [host('dev'), host('lab')]);

    expect(createHostClient.mock.calls).toEqual([['dev'], ['lab']]);
  });

  it('forgets what a removed host owned and keeps what the other machines own', async () => {
    const { api, local, remote } = await setupHosts();
    for (const id of ['dev', 'lab']) {
      remote(id).api.uploadFile.mockResolvedValue({ id: `${id}-file` });
      await api.uploadFile({ file: new Blob(['x']), hostId: id });
      await api.submitPrompt(`${id}-session`, {} as never);
    }
    await api.submitPrompt('own-session', {} as never);
    local.api.findSession.mockClear();
    local.api.listHosts.mockResolvedValue([host('lab')]);

    await api.listHosts();

    expect(remote('dev').api.dispose).toHaveBeenCalledTimes(1);
    expect(remote('lab').api.dispose).not.toHaveBeenCalled();
    await api.getWorkspaceTrust('lab-ws');
    await api.getWorkspaceTrust('dev-ws');
    expect(remote('lab').api.getWorkspaceTrust).toHaveBeenCalledExactlyOnceWith('lab-ws');
    expect(local.api.getWorkspaceTrust).toHaveBeenCalledExactlyOnceWith('dev-ws');
    api.getFileUrl('lab-file');
    api.getFileUrl('dev-file');
    expect(remote('lab').api.getFileUrl).toHaveBeenCalledExactlyOnceWith('lab-file');
    expect(local.api.getFileUrl).toHaveBeenCalledExactlyOnceWith('dev-file');
    await api.submitPrompt('lab-session', {} as never);
    await api.submitPrompt('own-session', {} as never);
    expect(local.api.findSession).not.toHaveBeenCalled();
    local.api.findSession.mockRejectedValueOnce(new Error('unknown session'));
    await expect(api.submitPrompt('dev-session', {} as never)).rejects.toThrow('unknown session');
  });

  it('asks for the host list again after the first request failed', async () => {
    const { local, api } = await setup();
    local.api.listHosts.mockRejectedValueOnce(new Error('starting up'));

    await expect(api.listWorkspaces()).rejects.toThrow('starting up');

    await expect(api.listWorkspaces()).resolves.toHaveLength(2);
  });

  it.each([
    'getWorkspaceTrust', 'trustWorkspace', 'getWorkspaceGitBranches', 'listWorkspaceDirectory',
    'listSkillsForWorkspace', 'searchFiles', 'suggestFiles',
  ] as const)('runs %s on the machine that owns the project', async (method) => {
    const { api, local, remote } = await setupHosts();
    const call = api[method] as unknown as (id: string, detail: string) => Promise<unknown>;

    await call('dev-ws', 'detail');
    expect(remote('dev').api[method as keyof ReturnType<typeof client>['api']]).toHaveBeenCalledExactlyOnceWith('dev-ws', 'detail');
    expect(local.api[method as keyof ReturnType<typeof client>['api']]).not.toHaveBeenCalled();

    await call('local-ws', 'detail');
    expect(local.api[method as keyof ReturnType<typeof client>['api']]).toHaveBeenCalledExactlyOnceWith('local-ws', 'detail');
  });

  it('opens files of a session on this machine even when hosts are configured', async () => {
    const { api, local } = await setupHosts();

    await api.openInApp('own-session', 'editor', '/file');

    expect(local.api.openInApp).toHaveBeenCalledExactlyOnceWith('own-session', 'editor', '/file');
  });

  it('keeps a fork on the machine of the session it was forked from', async () => {
    const { api, local, remote } = await setupHosts();
    remote('dev').api.forkSession.mockResolvedValue({ id: 'remote-fork' });
    local.api.forkSession.mockResolvedValue({ id: 'local-fork' });

    await api.forkSession('dev-session');
    await api.forkSession('own-session');
    local.api.findSession.mockClear();
    await api.submitPrompt('remote-fork', {} as never);
    await api.submitPrompt('local-fork', {} as never);

    expect(remote('dev').api.submitPrompt).toHaveBeenCalledExactlyOnceWith('remote-fork', {});
    expect(local.api.submitPrompt).toHaveBeenCalledExactlyOnceWith('local-fork', {});
    expect(local.api.findSession).not.toHaveBeenCalled();
  });

  it('names the machine on remote sessions and projects and leaves local ones unnamed', async () => {
    const { api } = await setupHosts();

    expect(await api.createSession({ workspaceId: 'dev-ws' })).toEqual({ id: 'new-session', hostId: 'dev' });
    expect(await api.createSession({ workspaceId: 'local-ws' })).toEqual({ id: 'new-session' });
    expect((await api.updateWorkspace('dev-ws', { name: 'Renamed' })).hostId).toBe('dev');
    expect((await api.updateWorkspace('local-ws', { name: 'Renamed' })).hostId).toBeUndefined();
  });

  it('changes and deletes a remote project on its own machine', async () => {
    const { api, local, remote } = await setupHosts();

    await api.updateWorkspace('dev-ws', { name: 'Renamed' });
    expect((await api.setWorkspacePrimary('dev-ws', '/moved')).hostId).toBe('dev');
    await api.deleteWorkspace('dev-ws');

    expect(remote('dev').api.updateWorkspace).toHaveBeenCalledExactlyOnceWith('dev-ws', { name: 'Renamed' });
    expect(remote('dev').api.setWorkspacePrimary).toHaveBeenCalledExactlyOnceWith('dev-ws', '/moved');
    expect(remote('dev').api.deleteWorkspace).toHaveBeenCalledExactlyOnceWith('dev-ws');
    for (const method of ['updateWorkspace', 'setWorkspacePrimary', 'deleteWorkspace'] as const) {
      expect(local.api[method]).not.toHaveBeenCalled();
    }
  });

  it('lists the sessions of a remote project on its machine and names it on every row', async () => {
    const { api, local, remote } = await setupHosts();
    await api.listSessions();
    expect(local.api.listSessions).toHaveBeenCalledOnce();
    local.api.listSessions.mockClear();
    remote('dev').api.listSessions.mockResolvedValue({ items: [{ id: 'row' }], hasMore: false, nextPageToken: null, total: 1 } as never);

    const page = await api.listSessions({ workspaceId: 'dev-ws' });
    await api.submitPrompt('row', {} as never);

    expect(page.items).toEqual([{ id: 'row', hostId: 'dev' }]);
    expect(local.api.listSessions).not.toHaveBeenCalled();
    expect(remote('dev').api.submitPrompt).toHaveBeenCalledExactlyOnceWith('row', {});
  });

  it('routes sessions known only from the id list to the machine the server named', async () => {
    const { api, local, remote } = await setupHosts();
    local.api.listSessionIds.mockResolvedValue({
      items: [{ id: 'row-1', host_id: 'lab' }, { id: 'row-2' }], hasMore: false, nextPageToken: null, total: 2,
    } as never);

    await api.listSessionIds({});
    await api.submitPrompt('row-1', {} as never);
    await api.submitPrompt('row-2', {} as never);

    expect(remote('lab').api.submitPrompt).toHaveBeenCalledExactlyOnceWith('row-1', {});
    expect(local.api.submitPrompt).toHaveBeenCalledExactlyOnceWith('row-2', {});
    expect(local.api.findSession).not.toHaveBeenCalled();
  });

  it('returns the outcome of every session in a batch that spans machines', async () => {
    const { api, remote } = await setupHosts();
    remote('lab').api.archiveSessions.mockResolvedValue({ results: [{ id: 'lab-session', ok: false }] });

    const { results } = await api.archiveSessions(['dev-session', 'own-session', 'lab-session']);

    expect(results).toHaveLength(3);
    expect(results).toEqual(expect.arrayContaining([
      { id: 'dev-session', ok: true }, { id: 'own-session', ok: true }, { id: 'lab-session', ok: false },
    ]));
  });

  it.each([
    { type: 'sessionCreated', session: { id: 'fresh' } },
    ...['sessionArchived', 'sessionRestored', 'sessionWorkChanged', 'sessionMetaUpdated', 'approvalRequested', 'questionRequested', 'interactionsReset']
      .map((type) => ({ type, sessionId: 'fresh' })),
  ])('learns from $type which machine owns the session', async (event) => {
    const { api, local, remote } = await setupHosts();
    api.connectEvents(eventHandlers());

    streamHandlers(remote('dev')).onEvent(event as never, { sessionId: 'fresh' });
    await api.submitPrompt('fresh', {} as never);

    expect(remote('dev').api.submitPrompt).toHaveBeenCalledExactlyOnceWith('fresh', {});
    expect(local.api.findSession).not.toHaveBeenCalled();
  });

  it('looks a session up again after its machine reported it deleted', async () => {
    const { api, local, remote } = await setupHosts();
    api.connectEvents(eventHandlers());
    await api.submitPrompt('dev-session', {} as never);
    local.api.findSession.mockClear();

    streamHandlers(remote('dev')).onEvent({ type: 'sessionDeleted', sessionId: 'dev-session' }, { sessionId: 'dev-session' });
    await api.submitPrompt('dev-session', {} as never);

    expect(local.api.findSession).toHaveBeenCalledExactlyOnceWith('dev-session');
  });

  it.each(['workspaceCreated', 'workspaceUpdated'] as const)('takes a project reported by %s as one on that machine', async (type) => {
    const { api, local, remote } = await setupHosts();
    const handlers = eventHandlers();
    api.connectEvents(handlers);

    streamHandlers(remote('dev')).onEvent({ type, workspace: workspace('fresh-ws') }, { sessionId: '' });

    expect(handlers.onEvent).toHaveBeenLastCalledWith(
      { type, workspace: { ...workspace('fresh-ws'), hostId: 'dev' } },
      { sessionId: '', hostId: 'dev' },
    );
    await api.getWorkspaceTrust('fresh-ws');
    expect(remote('dev').api.getWorkspaceTrust).toHaveBeenCalledExactlyOnceWith('fresh-ws');
    expect(local.api.getWorkspaceTrust).not.toHaveBeenCalled();
  });

  it('stops sending calls for a project to the machine that deleted it', async () => {
    const { api, local, remote } = await setupHosts();
    api.connectEvents(eventHandlers());

    streamHandlers(remote('dev')).onEvent({ type: 'workspaceDeleted', workspaceId: 'dev-ws', root: '/dev-ws' }, { sessionId: '' });
    await api.getWorkspaceTrust('dev-ws');

    expect(remote('dev').api.getWorkspaceTrust).not.toHaveBeenCalled();
    expect(local.api.getWorkspaceTrust).toHaveBeenCalledExactlyOnceWith('dev-ws');
  });
});

describe('HostRouter event streams of several machines', () => {
  it('moves only the session whose machine became known', async () => {
    const { api, local, remote } = await setupHosts();
    const events = api.connectEvents(eventHandlers());
    for (const id of ['dev-session', 'other-session']) {
      events.subscribeConversation(id, 'main');
      events.watchTaskOutput(id, 'main', 'task');
    }
    expect(local.stream.subscribeConversation.mock.calls).toEqual([['dev-session', 'main'], ['other-session', 'main']]);

    await api.submitPrompt('dev-session', {} as never);

    expect(remote('dev').stream.subscribeConversation.mock.calls).toEqual([['dev-session', 'main']]);
    expect(remote('dev').stream.watchTaskOutput.mock.calls).toEqual([['dev-session', 'main', 'task']]);
    expect(remote('lab').stream.subscribeConversation).not.toHaveBeenCalled();
    expect(remote('lab').stream.watchTaskOutput).not.toHaveBeenCalled();
  });

  it('leaves the other machine connected and gives a returning one only its own sessions', async () => {
    const { api, local, remote } = await setupHosts();
    const events = api.connectEvents(eventHandlers());
    for (const id of ['dev-session', 'lab-session', 'own-session']) {
      await api.submitPrompt(id, {} as never);
      events.subscribeConversation(id, 'main');
      events.watchTaskOutput(id, 'main', 'task');
    }
    for (const id of ['dev', 'lab']) {
      remote(id).stream.subscribeConversation.mockClear();
      remote(id).stream.watchTaskOutput.mockClear();
    }

    changeHosts(local, [host('dev', 'disconnected'), host('lab')]);
    changeHosts(local, [host('dev'), host('lab')]);

    expect(remote('dev').stream.close).toHaveBeenCalledTimes(1);
    expect(remote('dev').api.connectEvents).toHaveBeenCalledTimes(2);
    expect(remote('dev').stream.subscribeConversation.mock.calls).toEqual([['dev-session', 'main']]);
    expect(remote('dev').stream.watchTaskOutput.mock.calls).toEqual([['dev-session', 'main', 'task']]);
    expect(remote('lab').stream.close).not.toHaveBeenCalled();
    expect(remote('lab').api.connectEvents).toHaveBeenCalledTimes(1);
    expect(remote('lab').stream.subscribeConversation).not.toHaveBeenCalled();
  });

  it('stops and backgrounds a task on the machine that runs it', async () => {
    const { api, local, remote } = await setupHosts();
    const events = api.connectEvents(eventHandlers());
    await api.submitPrompt('dev-session', {} as never);

    void events.stopTask('dev-session', 'main', 'task-1');
    void events.backgroundTask('dev-session', 'main', 'task-2');
    expect(remote('dev').stream.stopTask).toHaveBeenCalledExactlyOnceWith('dev-session', 'main', 'task-1');
    expect(remote('dev').stream.backgroundTask).toHaveBeenCalledExactlyOnceWith('dev-session', 'main', 'task-2');
    expect(local.stream.stopTask).not.toHaveBeenCalled();
    expect(local.stream.backgroundTask).not.toHaveBeenCalled();

    void events.stopTask('own-session', 'main', 'task-3');
    expect(local.stream.stopTask).toHaveBeenCalledExactlyOnceWith('own-session', 'main', 'task-3');
  });

  it('follows a conversation on this machine once it is known to run here', async () => {
    const { api, local, remote } = await setupHosts();
    const connection = api.connectEvents(eventHandlers());
    await api.submitPrompt('own-session', {} as never);

    connection.subscribeConversation('own-session', 'main');
    connection.watchTaskOutput('own-session', 'main', 't1');

    expect(local.stream.subscribeConversation).toHaveBeenCalledExactlyOnceWith('own-session', 'main');
    expect(local.stream.watchTaskOutput).toHaveBeenCalledExactlyOnceWith('own-session', 'main', 't1');
    expect(remote('dev').stream.subscribeConversation).not.toHaveBeenCalled();
  });

  it('lists an open session whose machine went offline before its owner was known', async () => {
    const { api, local, remote } = await setupHosts();
    const connection = api.connectEvents(eventHandlers());
    connection.subscribeConversation('dev-session', 'main');
    changeHosts(local, [host('dev', 'disconnected'), host('lab')]);
    const page = { items: [{ id: 'dev-session', hostId: 'dev' }], hasMore: false, nextPageToken: null, total: 1 };
    local.api.listSessions.mockResolvedValueOnce(page as never);

    await expect(api.listSessions()).resolves.toMatchObject({ items: [{ id: 'dev-session', hostId: 'dev' }] });
    changeHosts(local, [host('dev'), host('lab')]);
    expect(remote('dev').stream.subscribeConversation).toHaveBeenCalledExactlyOnceWith('dev-session', 'main');
  });

  it('accepts closing conversations and task output of a machine that is not connected', async () => {
    const { api, local } = await setupHosts();
    const connection = api.connectEvents(eventHandlers());
    await api.submitPrompt('dev-session', {} as never);
    changeHosts(local, [host('dev', 'disconnected'), host('lab')]);

    expect(() => {
      connection.watchTaskOutput('dev-session', 'main', 't1');
      connection.unwatchTaskOutput('dev-session', 'main', 't1');
      connection.unsubscribeConversation('dev-session');
      connection.unsubscribeConversation('never-opened', ['main']);
    }).not.toThrow();
    expect(local.stream.unsubscribeConversation).toHaveBeenCalledExactlyOnceWith('never-opened', ['main']);
  });

  it('does not bring closed conversations back when a machine reconnects', async () => {
    const { api, local, remote } = await setupHosts();
    const events = api.connectEvents(eventHandlers());
    for (const id of ['dev-kept', 'dev-closed', 'dev-emptied']) {
      await api.submitPrompt(id, {} as never);
      events.subscribeConversation(id, 'main');
      events.subscribeConversation(id, 'sub');
      events.watchTaskOutput(id, 'main', 'task');
    }
    const { stream } = remote('dev');

    events.unsubscribeConversation('dev-kept', ['sub']);
    events.unsubscribeConversation('dev-closed');
    events.unsubscribeConversation('dev-emptied', ['main', 'sub']);
    events.unwatchTaskOutput('dev-closed', 'main', 'task');
    expect(stream.unsubscribeConversation.mock.calls).toEqual([
      ['dev-kept', ['sub']], ['dev-closed', undefined], ['dev-emptied', ['main', 'sub']],
    ]);
    expect(stream.unwatchTaskOutput.mock.calls).toEqual([['dev-closed', 'main', 'task']]);
    expect(local.stream.unsubscribeConversation).not.toHaveBeenCalled();
    stream.subscribeConversation.mockClear();
    stream.watchTaskOutput.mockClear();

    changeHosts(local, [host('dev', 'disconnected'), host('lab')]);
    changeHosts(local, [host('dev'), host('lab')]);

    expect(stream.subscribeConversation.mock.calls).toEqual([['dev-kept', 'main']]);
    expect(stream.watchTaskOutput.mock.calls).toEqual([['dev-kept', 'main', 'task'], ['dev-emptied', 'main', 'task']]);
  });

  it('reconnects every machine and reports the health of the connection to this one', async () => {
    const { api, local, remote } = await setupHosts();
    local.stream.health.mockReturnValue({ connected: false, open: false, stale: true });
    const events = api.connectEvents(eventHandlers());

    events.reconnect();

    expect(events.health()).toEqual({ connected: false, open: false, stale: true });
    for (const stream of [local.stream, remote('dev').stream, remote('lab').stream]) expect(stream.reconnect).toHaveBeenCalledTimes(1);
  });

  it('stops following hosts and sessions once the stream is closed', async () => {
    const { api, local, remote } = await setupHosts();
    const handlers = eventHandlers();
    const events = api.connectEvents(handlers);
    events.subscribeConversation('dev-session', 'main');

    events.close();
    for (const stream of [local.stream, remote('dev').stream, remote('lab').stream]) expect(stream.close).toHaveBeenCalledTimes(1);
    handlers.onEvent.mockClear();
    local.api.listHosts.mockResolvedValue([host('dev', 'disconnected'), host('lab')]);
    await api.listHosts();
    local.api.listHosts.mockResolvedValue([host('dev'), host('lab')]);
    await api.listHosts();
    await api.submitPrompt('dev-session', {} as never);

    expect(handlers.onEvent).not.toHaveBeenCalled();
    expect(remote('dev').api.connectEvents).toHaveBeenCalledTimes(1);
    expect(remote('dev').stream.subscribeConversation).not.toHaveBeenCalled();
  });

  it('releases every machine when the client is disposed', async () => {
    const { api, local, remote } = await setupHosts();
    const handlers = eventHandlers();
    api.connectEvents(handlers);

    api.dispose();

    for (const target of [local, remote('dev'), remote('lab')]) expect(target.api.dispose).toHaveBeenCalledTimes(1);
    expect(() => api.deviceApi('dev')).toThrow('not configured');
  });

  it('reads the host list again when a connection comes up, not when it goes down', async () => {
    const { api, local } = await setupHosts();
    const handlers = eventHandlers();
    api.connectEvents(handlers);
    handlers.onEvent.mockClear();
    local.api.listHosts.mockClear();

    streamHandlers(local).onConnectionChange(false);
    expect(local.api.listHosts).not.toHaveBeenCalled();
    local.api.listHosts.mockResolvedValue([host('dev'), host('lab'), host('new')]);
    streamHandlers(local).onConnectionChange(true);

    await vi.waitFor(() => expect(handlers.onEvent).toHaveBeenCalledWith(
      { type: 'hostsChanged', hosts: [host('dev'), host('lab'), host('new')] }, { sessionId: '' },
    ));
  });

  it('does not report an empty host list before the list was read', async () => {
    const { api, local } = await setup();
    let answer!: (hosts: AppHost[]) => void;
    local.api.listHosts.mockReturnValue(new Promise((resolve) => { answer = resolve; }) as never);
    const handlers = eventHandlers();

    api.connectEvents(handlers);
    expect(handlers.onEvent).not.toHaveBeenCalled();
    answer([host('dev')]);

    await vi.waitFor(() => expect(handlers.onEvent.mock.calls).toEqual([
      [{ type: 'hostsChanged', hosts: [host('dev')] }, { sessionId: '' }],
    ]));
  });
});
