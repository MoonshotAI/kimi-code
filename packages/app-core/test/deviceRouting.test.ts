import { describe, expect, it, vi } from 'vitest';

import { DeviceRouter, type DeviceRoutingControls } from '../src/api/deviceRouting';
import type { DaemonKimiWebApi } from '../src/api/daemon/client';
import type { AppDevice, AppWorkspace, KimiEventHandlers, KimiWebApi } from '../src/api/types';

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
      listDevices: vi.fn(async () => [] as AppDevice[]),
      listDeviceSshConfig: vi.fn(async () => ({ configPath: '', exists: false, hosts: [] })),
      connectDevice: vi.fn(async () => undefined),
      listWorkspaces: vi.fn(async () => workspaces),
      listModels: vi.fn(async () => [{ id: 'model' }]),
      readHostFileContent: vi.fn(async () => ({ content: 'file' })),
      uploadFile: vi.fn(async () => ({ id: 'file' })),
      createFeedback: vi.fn(async () => ({ feedback_id: 1 })),
      updateFeedback: vi.fn(async () => ({ feedback_id: 1 })),
      uploadFeedbackAttachment: vi.fn(async () => ({ upload_id: 2 })),
      uploadFeedbackSession: vi.fn(async () => ({ upload_id: 3 })),
      getFileUrl: vi.fn(() => 'url'),
      putDevice: vi.fn(async () => undefined),
      testDevice: vi.fn(async () => ({ connected: true })),
      upgradeDevice: vi.fn(async () => ({ status: 'started' })),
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
      openInApp: vi.fn(async () => undefined),
      getConfig: vi.fn(async () => ({ providers: {}, defaultModel: 'local-model' })),
      setConfig: vi.fn(async () => ({ providers: {} })),
      addWorkspace: vi.fn(async () => workspace('created', '/created')),
      browseFs: vi.fn(async () => ({ path: '/', parent: null, entries: [] })),
      createSession: vi.fn(async () => ({ id: 'new-session' })),
      getSession: vi.fn(async (id: string) => ({ id })),
      findSession: vi.fn(async (id: string): Promise<{ id: string; deviceId?: string }> => ({ id })),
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

function device(id: string, status: AppDevice['status'] = 'ready', extra: Partial<AppDevice> = {}): AppDevice {
  return { id, connection: 'ssh', host: id, status, ...extra };
}

async function setup(records: AppDevice[] = [device('dev')], remoteWorkspaces = [workspace('remote-ws')]) {
  const local = client([workspace('local-ws'), ...remoteWorkspaces.map((item) => ({ ...item, deviceId: 'dev' }))]);
  local.api.listDevices.mockResolvedValue(records);
  const remote = client(remoteWorkspaces);
  const router = new DeviceRouter(local.api as unknown as DaemonKimiWebApi, () => remote.api as unknown as DaemonKimiWebApi);
  const api = router.createApi() as KimiWebApi & DeviceRoutingControls;
  return { local, remote, api };
}

describe('DeviceRouter', () => {
  it('sends reply feedback and session archives to the owning device while keeping desktop media local', async () => {
    const { api, local, remote } = await setup();
    local.api.findSession.mockResolvedValue({ id: 'remote-session', deviceId: 'dev' });
    const global = { kind: 'global', source: 'sidebar', category: 'bug', content: 'Issue', session_id: 'remote-session' } as const;
    const turn = { kind: 'turn', session_id: 'remote-session', turn_id: 'turn', reply_id: 'reply', rating: 'down' } as const;
    const media = { kind: 'media', file: new Blob(['image']), fileName: 'image.png' } as const;
    const signal = new AbortController().signal;

    await api.createFeedback(global);
    await api.createFeedback(turn);
    await api.updateFeedback(1, { kind: 'cancel' }, 'remote-session');
    await api.uploadFeedbackAttachment(1, media);
    await api.uploadFeedbackSession(1, 'remote-session', signal);
    await api.uploadFeedbackSession(1, 'remote-session', signal, { deviceId: 'dev' });

    expect(local.api.createFeedback).toHaveBeenCalledExactlyOnceWith(global);
    expect(local.api.uploadFeedbackAttachment).toHaveBeenCalledExactlyOnceWith(1, media);
    expect(local.api.uploadFeedbackSession).toHaveBeenCalledExactlyOnceWith(1, 'remote-session', signal, { deviceId: 'dev' });
    expect(remote.api.createFeedback).toHaveBeenCalledExactlyOnceWith(turn);
    expect(remote.api.updateFeedback).toHaveBeenCalledExactlyOnceWith(1, { kind: 'cancel' });
    expect(remote.api.uploadFeedbackSession).toHaveBeenCalledExactlyOnceWith(1, 'remote-session', signal);
  });

  it('sends plain calls to this machine without waiting for device discovery', async () => {
    const { api, local } = await setup();
    local.api.listDevices.mockReturnValue(new Promise(() => undefined) as never);

    await api.readHostFileContent('/file');

    expect(local.api.readHostFileContent).toHaveBeenCalledWith('/file');
  });

  it('takes the projects of every device from this machine as the server tagged them', async () => {
    const { api, remote } = await setup();
    const workspaces = await api.listWorkspaces();

    expect(workspaces.map((item) => [item.id, item.deviceId])).toEqual([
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
    await api.listCapabilities();
    await api.getAuth();
    await api.getUserInfo();
    await api.getUsage();
    await api.setConfig({ defaultModel: 'model' });
    await api.putDevice('dev', { connection: 'ssh', host: 'dev' });
    await api.testDevice({ connection: 'ssh', host: 'dev' });
    await api.upgradeDevice('dev');

    for (const method of ['listModels', 'readHostFileContent', 'uploadFile', 'getPluginInfo', 'listCapabilities', 'getAuth', 'getUserInfo', 'getUsage', 'setConfig', 'putDevice', 'testDevice', 'upgradeDevice'] as const) {
      expect(local.api[method]).toHaveBeenCalledTimes(1);
      expect(remote.api[method]).not.toHaveBeenCalled();
    }
  });

  it('keeps an uploaded file on the device it was uploaded to', async () => {
    const { api, local, remote } = await setup();
    await api.listWorkspaces();
    remote.api.uploadFile.mockResolvedValue({ id: 'remote-file' });

    const uploaded = await api.uploadFile({ file: new Blob(['x']), deviceId: 'dev' });
    api.getFileUrl(uploaded.id);
    api.getFileUrl('local-file');

    expect(remote.api.uploadFile).toHaveBeenCalledWith({ file: expect.any(Blob) });
    expect(remote.api.getFileUrl).toHaveBeenCalledWith('remote-file');
    expect(local.api.getFileUrl).toHaveBeenCalledWith('local-file');
  });

  it('keeps a session on its device after the active project changes', async () => {
    const { api, remote, local } = await setup();
    await api.listWorkspaces();
    const session = await api.createSession({ workspaceId: 'remote-ws' });

    await api.submitPrompt(session.id, {} as never);

    expect(remote.api.submitPrompt).toHaveBeenCalledTimes(1);
    expect(local.api.submitPrompt).not.toHaveBeenCalled();
  });

  it('creates remote projects on the device as local projects there', async () => {
    const { api, remote } = await setup();
    await api.listWorkspaces();

    const created = await api.addWorkspace({ root: '/created', idempotencyKey: 'key', deviceId: 'dev' });

    expect(remote.api.addWorkspace).toHaveBeenCalledWith({ root: '/created', idempotencyKey: 'key' });
    expect(created.deviceId).toBe('dev');
  });

  it('forgets a removed device', async () => {
    const { api, local } = await setup();
    await api.listWorkspaces();
    local.api.listDevices.mockResolvedValue([]);

    await api.listDevices();

    expect(() => api.deviceApi('dev')).toThrow('not configured');
  });

  it('does not create a device when connecting', async () => {
    const { api, local } = await setup();
    local.api.connectDevice.mockResolvedValue(device('dev') as never);

    await expect(api.connectDevice('dev')).resolves.toMatchObject({ id: 'dev' });
    expect(local.api.connectDevice).toHaveBeenCalledWith('dev');
    expect(local.api.putDevice).not.toHaveBeenCalled();
  });

  it('hands out the API of an explicitly picked device', async () => {
    const { api, local, remote } = await setup();
    await api.listWorkspaces();

    await api.deviceApi('dev').browseFs('/srv');
    await api.deviceApi(undefined).browseFs('/home');

    expect(remote.api.browseFs).toHaveBeenCalledWith('/srv');
    expect(local.api.browseFs).toHaveBeenCalledWith('/home');
  });

  it('creates device sessions with exactly the input it is given', async () => {
    const { api, local, remote } = await setup();
    await api.listWorkspaces();

    await api.createSession({ workspaceId: 'remote-ws', planMode: true });
    await api.createSession({ workspaceId: 'local-ws' });

    expect(remote.api.createSession).toHaveBeenCalledWith({ workspaceId: 'remote-ws', planMode: true });
    expect(local.api.createSession).toHaveBeenCalledWith({ workspaceId: 'local-ws' });
    expect(local.api.getConfig).not.toHaveBeenCalled();
  });

  it('keeps the same directory on this machine and on a device apart and sends the device its own id', async () => {
    const id = 'wd_app_0123456789ab';
    const onDevice = `${id}@dev`;
    const implicit = { ...workspace(id, '/srv/app'), kind: 'implicit' } as AppWorkspace;
    const local = client([implicit, { ...implicit, id: onDevice, deviceId: 'dev' }], {
      getWorkspaceTrust: vi.fn(async () => ({ trusted: false })),
    });
    local.api.listDevices.mockResolvedValue([device('dev')]);
    const remote = client([implicit], {
      getWorkspaceTrust: vi.fn(async () => ({ trusted: true })),
      createSession: vi.fn(async () => ({ id: 'remote-session', workspaceId: id })),
      getSession: vi.fn(async (sessionId: string) => ({ id: sessionId, workspaceId: id })),
      listSessions: vi.fn(async () => ({ items: [{ id: 'remote-session', workspaceId: id }], hasMore: false, nextPageToken: null, total: 1 })),
    });
    const api = new DeviceRouter(local.api as unknown as DaemonKimiWebApi, () => remote.api as unknown as DaemonKimiWebApi)
      .createApi() as KimiWebApi & DeviceRoutingControls;

    expect((await api.listWorkspaces()).map((item) => [item.id, item.deviceId])).toEqual([[id, undefined], [onDevice, 'dev']]);

    await expect(api.getWorkspaceTrust(onDevice)).resolves.toEqual({ trusted: true });
    await expect(api.getWorkspaceTrust(id)).resolves.toEqual({ trusted: false });
    expect(remote.api.getWorkspaceTrust).toHaveBeenCalledExactlyOnceWith(id);
    expect(local.api.getWorkspaceTrust).toHaveBeenCalledExactlyOnceWith(id);

    await expect(api.createSession({ workspaceId: onDevice })).resolves.toMatchObject({ id: 'remote-session', workspaceId: onDevice, deviceId: 'dev' });
    expect(remote.api.createSession).toHaveBeenCalledWith({ workspaceId: id });
    expect(local.api.createSession).not.toHaveBeenCalled();

    const page = await api.listSessions({ workspaceId: onDevice });
    expect(remote.api.listSessions).toHaveBeenCalledWith({ workspaceId: id });
    expect(page.items).toEqual([expect.objectContaining({ id: 'remote-session', workspaceId: onDevice, deviceId: 'dev' })]);

    await expect(api.getSession('remote-session')).resolves.toMatchObject({ workspaceId: onDevice, deviceId: 'dev' });
  });

  it('names the directories in events from a device after that device', async () => {
    const id = 'wd_app_0123456789ab';
    const { api, remote } = await setup();
    await api.listWorkspaces();
    const handlers = { onEvent: vi.fn(), onError: vi.fn(), onConnectionChange: vi.fn() } as unknown as KimiEventHandlers;
    api.connectEvents(handlers);
    const deviceHandlers = (remote.api.connectEvents.mock.calls as unknown as [KimiEventHandlers][])[0]![0];
    const session = { id: 'remote-session', workspaceId: id } as never;

    deviceHandlers.onEvent({ type: 'workspaceCreated', workspace: { ...workspace(id, '/srv/app'), kind: 'implicit' } }, { sessionId: '' });
    deviceHandlers.onEvent({ type: 'sessionCreated', session }, { sessionId: 'remote-session' });
    deviceHandlers.onEvent({ type: 'sessionWorkChanged', sessionId: 'remote-session', busy: true, session }, { sessionId: 'remote-session' });
    deviceHandlers.onEvent({ type: 'sessionArchived', sessionId: 'remote-session', workspaceId: id }, { sessionId: 'remote-session' });
    deviceHandlers.onEvent({ type: 'workspaceDeleted', workspaceId: id, root: '/srv/app' }, { sessionId: '' });

    const events = (handlers.onEvent.mock.calls as unknown as [Record<string, unknown>][]).map(([event]) => event);
    expect(events.find((event) => event['type'] === 'workspaceCreated')).toMatchObject({ workspace: { id: `${id}@dev`, deviceId: 'dev' } });
    expect(events.find((event) => event['type'] === 'sessionCreated')).toMatchObject({ session: { workspaceId: `${id}@dev`, deviceId: 'dev' } });
    expect(events.find((event) => event['type'] === 'sessionWorkChanged')).toMatchObject({ session: { workspaceId: `${id}@dev` } });
    expect(events.find((event) => event['type'] === 'sessionArchived')).toMatchObject({ workspaceId: `${id}@dev` });
    expect(events.find((event) => event['type'] === 'workspaceDeleted')).toMatchObject({ workspaceId: `${id}@dev` });
  });

  it('reports the device list whenever it changes', async () => {
    const { api, local } = await setup([device('dev', 'pending')]);
    local.api.connectDevice.mockResolvedValue(device('dev', 'pending') as never);
    await api.listWorkspaces();
    const handlers = { onEvent: vi.fn(), onError: vi.fn(), onConnectionChange: vi.fn() } as unknown as KimiEventHandlers;
    api.connectEvents(handlers);
    const changes = () => (handlers.onEvent as ReturnType<typeof vi.fn>).mock.calls.map(([event]) => event);

    local.api.listDevices.mockResolvedValue([device('dev', 'ready')]);
    await api.listDevices();
    await api.listDevices();
    local.api.listDevices.mockResolvedValue([]);
    await api.listDevices();

    expect(changes()).toEqual([
      { type: 'devicesChanged', devices: [expect.objectContaining({ status: 'pending' })] },
      { type: 'devicesChanged', devices: [expect.objectContaining({ status: 'ready' })] },
      { type: 'devicesChanged', devices: [] },
    ]);
  });

  it('leaves connecting pending devices to the server', async () => {
    const { api, local } = await setup([device('dev', 'pending')]);
    await api.listDevices();

    expect(local.api.connectDevice).not.toHaveBeenCalled();
  });

  it('rejects actions that would run on the wrong machine for remote sessions', async () => {
    const { api, remote } = await setup();
    await api.listWorkspaces();
    const session = await api.createSession({ workspaceId: 'remote-ws' });

    await expect(api.openInApp(session.id, 'editor', '/file')).rejects.toThrow('remote device');
    expect(remote.api.openInApp).not.toHaveBeenCalled();
  });

  it('splits batch operations by device', async () => {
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
    const unavailable = Object.assign(new Error('device offline'), { code: 50005 });
    local.api.findSession.mockRejectedValue(unavailable);

    await expect(api.archiveSessions(['remote-session'])).rejects.toBe(unavailable);
    await expect(api.restoreSessions(['remote-session'])).rejects.toBe(unavailable);
    expect(local.api.archiveSessions).not.toHaveBeenCalled();
    expect(local.api.restoreSessions).not.toHaveBeenCalled();
  });

  it('returns session URLs synchronously and uses the owning host once it is known', async () => {
    const { api, local, remote } = await setup();
    local.api.findSession.mockResolvedValue({ id: 'remote-session', deviceId: 'dev' });
    remote.api.getSessionMediaUrl.mockReturnValue('remote-media-url');
    Object.assign(local.api, { getFileDownloadUrl: vi.fn(() => 'local-download-url') });

    expect(api.getSessionMediaUrl('remote-session', 'image.png')).toBe('local-media-url');
    expect(api.getFileDownloadUrl('unknown-session', 'a.md')).toBe('local-download-url');

    await vi.waitFor(() => expect(api.getSessionMediaUrl('remote-session', 'image.png')).toBe('remote-media-url'));
    expect(remote.api.getSessionMediaUrl).toHaveBeenCalledWith('remote-session', 'image.png');
  });

  it('asks this machine which device owns a session it has not seen yet', async () => {
    const { api, local, remote } = await setup();
    local.api.findSession.mockResolvedValue({ id: 'pinned', deviceId: 'dev' });

    const [session] = await Promise.all([api.getSession('pinned'), api.submitPrompt('pinned', {} as never)]);
    await api.updateSession('pinned', {});

    expect(session).toEqual({ id: 'pinned', deviceId: 'dev' });
    expect(local.api.findSession).toHaveBeenCalledTimes(1);
    expect(local.api.getSession).not.toHaveBeenCalled();
    expect(remote.api.submitPrompt).toHaveBeenCalledWith('pinned', {});
    expect(remote.api.updateSession).toHaveBeenCalledWith('pinned', {});
  });

  it('reports an unreachable owner instead of treating the session as local', async () => {
    const { api, local } = await setup();
    const unavailable = Object.assign(new Error('device offline'), { code: 50005 });
    local.api.findSession.mockRejectedValueOnce(unavailable).mockResolvedValueOnce({ id: 'pinned' });

    await expect(api.submitPrompt('pinned', {} as never)).rejects.toBe(unavailable);
    expect(local.api.submitPrompt).not.toHaveBeenCalled();
    await api.submitPrompt('pinned', {} as never);
    expect(local.api.findSession).toHaveBeenCalledTimes(2);
    expect(local.api.submitPrompt).toHaveBeenCalledWith('pinned', {});
  });

  it('sends sessions straight to this machine when no device is configured', async () => {
    const { api, local } = await setup([]);

    await api.getSession('plain');

    expect(local.api.findSession).not.toHaveBeenCalled();
    expect(local.api.getSession).toHaveBeenCalledWith('plain');
  });

  it('lists sessions of every device through this machine and routes them by the device the server named', async () => {
    const { api, local, remote } = await setup();
    await api.listWorkspaces();
    local.api.listSessions.mockResolvedValue({
      items: [{ id: 'listed-remote', deviceId: 'dev' }, { id: 'listed-local' }],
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

  it('routes grouped sessions by the device the server named', async () => {
    const { api, local, remote } = await setup();
    local.api.listSessionGroups = vi.fn(async () => ({
      groups: [{ workspaceId: 'remote-ws', sessions: [{ id: 'grouped-remote', deviceId: 'dev' }], total: 1 }],
      hasMore: false,
      nextPageToken: null,
      total: 1,
    }));

    await api.listSessionGroups({ groupPageSize: 5 }, { background: true });
    await api.submitPrompt('grouped-remote', {} as never);

    expect(remote.api.submitPrompt).toHaveBeenCalledWith('grouped-remote', {});
    expect(local.api.submitPrompt).not.toHaveBeenCalled();
  });

  it('applies a device status event without polling', async () => {
    const { api, local } = await setup([device('dev', 'pending')]);
    await api.listWorkspaces();
    let captured: KimiEventHandlers | undefined;
    local.api.connectEvents.mockImplementation((next: KimiEventHandlers) => {
      captured = next;
      return local.stream;
    });
    const handlers = { onEvent: vi.fn(), onError: vi.fn(), onConnectionChange: vi.fn() } as unknown as KimiEventHandlers;
    api.connectEvents(handlers);
    (handlers.onEvent as ReturnType<typeof vi.fn>).mockClear();
    const listCalls = local.api.listDevices.mock.calls.length;

    captured!.onEvent({ type: 'devicesChanged', devices: [device('dev', 'ready')] }, { sessionId: '' });

    expect(handlers.onEvent).toHaveBeenCalledWith(
      { type: 'devicesChanged', devices: [expect.objectContaining({ status: 'ready' })] },
      { sessionId: '' },
    );
    expect(local.api.listDevices.mock.calls.length).toBe(listCalls);
  });

  it('forwards remote account and plugin events tagged with their device', async () => {
    const { api, remote } = await setup();
    await api.listWorkspaces();
    const handlers = { onEvent: vi.fn(), onError: vi.fn(), onConnectionChange: vi.fn() } as unknown as KimiEventHandlers;
    api.connectEvents(handlers);
    const deviceHandlers = (remote.api.connectEvents.mock.calls as unknown as [KimiEventHandlers][])[0]![0];

    deviceHandlers.onEvent({ type: 'configChanged', changedFields: ['providers'], config: { providers: {} } }, { sessionId: '' });
    deviceHandlers.onEvent({ type: 'modelCatalogChanged', changed: [], unchanged: [], failed: [] }, { sessionId: '' });
    deviceHandlers.onEvent({ type: 'pluginsChanged' }, { sessionId: '' });
    deviceHandlers.onEvent({ type: 'capabilityChanged', capabilityId: 'notify', install: true }, { sessionId: '' });

    expect(handlers.onEvent.mock.calls.slice(1).map(([event, meta]) => [event.type, meta.deviceId])).toEqual([
      ['configChanged', 'dev'],
      ['modelCatalogChanged', 'dev'],
      ['pluginsChanged', 'dev'],
      ['capabilityChanged', 'dev'],
    ]);
  });

  it('reports the first connect of a device stream so late devices get loaded', async () => {
    const { api, remote } = await setup();
    await api.listWorkspaces();
    const handlers = { onEvent: vi.fn(), onError: vi.fn(), onConnectionChange: vi.fn() } as unknown as KimiEventHandlers;

    api.connectEvents(handlers);
    const deviceHandlers = (remote.api.connectEvents.mock.calls as unknown as [KimiEventHandlers][])[0]![0];
    deviceHandlers.onConnectionChange(true);
    deviceHandlers.onConnectionChange(true);
    expect(handlers.onConnectionChange).toHaveBeenCalledTimes(1);

    deviceHandlers.onConnectionChange(false);
    deviceHandlers.onConnectionChange(true);
    expect(handlers.onConnectionChange).toHaveBeenCalledTimes(2);
    expect(handlers.onConnectionChange).not.toHaveBeenCalledWith(false);
  });

  it('names the device whose stream connected and leaves the local stream unnamed', async () => {
    const { api, local, remote } = await setup();
    await api.listWorkspaces();
    const handlers = { onEvent: vi.fn(), onError: vi.fn(), onConnectionChange: vi.fn() } as unknown as KimiEventHandlers;

    api.connectEvents(handlers);
    const deviceHandlers = (remote.api.connectEvents.mock.calls as unknown as [KimiEventHandlers][])[0]![0];
    deviceHandlers.onConnectionChange(false);
    deviceHandlers.onConnectionChange(true);
    expect(handlers.onConnectionChange).toHaveBeenLastCalledWith(true, 'dev');

    const localHandlers = (local.api.connectEvents.mock.calls as unknown as [KimiEventHandlers][])[0]![0];
    localHandlers.onConnectionChange(true);
    expect(handlers.onConnectionChange).toHaveBeenLastCalledWith(true, undefined);
  });

  it('dispatches conversation subscriptions to the stream of the session device', async () => {
    const { api, local, remote } = await setup();
    await api.listWorkspaces();
    const session = await api.createSession({ workspaceId: 'remote-ws' });
    const handlers = { onEvent: vi.fn(), onError: vi.fn(), onConnectionChange: vi.fn() } as unknown as KimiEventHandlers;
    let deviceHandlers: KimiEventHandlers | undefined;
    remote.api.connectEvents.mockImplementation((next: KimiEventHandlers) => {
      deviceHandlers = next;
      return remote.stream;
    });

    const events = api.connectEvents(handlers);
    deviceHandlers!.onEvent({ type: 'sessionMetaUpdated', sessionId: session.id, title: 'Remote session' }, { sessionId: session.id });
    await api.submitPrompt(session.id, {} as never);
    expect(remote.api.submitPrompt).toHaveBeenCalledTimes(1);
    events.subscribeConversation(session.id, 'main');
    events.subscribeConversation('local-session', 'main');

    expect(remote.stream.subscribeConversation).toHaveBeenCalledWith(session.id, 'main');
    expect(local.stream.subscribeConversation).toHaveBeenCalledWith('local-session', 'main');
  });

  it('refuses task controls for a session whose device is disconnected instead of sending them to this machine', async () => {
    const { api, local, remote } = await setup();
    await api.listWorkspaces();
    const session = await api.createSession({ workspaceId: 'remote-ws' });
    let localHandlers: KimiEventHandlers | undefined;
    local.api.connectEvents.mockImplementation((next: KimiEventHandlers) => {
      localHandlers = next;
      return local.stream;
    });
    const events = api.connectEvents({ onEvent: vi.fn(), onError: vi.fn(), onConnectionChange: vi.fn() } as unknown as KimiEventHandlers);
    localHandlers!.onEvent(
      { type: 'devicesChanged', devices: [{ id: 'dev', connection: 'ssh', host: 'dev.example.test', status: 'connecting' }] },
      { sessionId: '' },
    );

    await expect(events.stopTask(session.id, 'main', 'task-1')).rejects.toThrow('Device "dev" is not connected');
    await expect(events.backgroundTask(session.id, 'main', 'task-1')).rejects.toThrow('Device "dev" is not connected');
    expect(local.stream.stopTask).not.toHaveBeenCalled();
    expect(local.stream.backgroundTask).not.toHaveBeenCalled();

    localHandlers!.onEvent(
      { type: 'devicesChanged', devices: [{ id: 'dev', connection: 'ssh', host: 'dev.example.test', status: 'ready' }] },
      { sessionId: '' },
    );
    await events.stopTask(session.id, 'main', 'task-1');
    expect(remote.stream.stopTask).toHaveBeenCalledWith(session.id, 'main', 'task-1');
  });

  it('closes the stream of a disconnected device without surfacing WebSocket errors and resubscribes once ready', async () => {
    const { api, local, remote } = await setup();
    await api.listWorkspaces();
    const session = await api.createSession({ workspaceId: 'remote-ws' });
    const handlers = { onEvent: vi.fn(), onError: vi.fn(), onConnectionChange: vi.fn() } as unknown as KimiEventHandlers;
    let localHandlers: KimiEventHandlers | undefined;
    let deviceHandlers: KimiEventHandlers | undefined;
    local.api.connectEvents.mockImplementation((next: KimiEventHandlers) => {
      localHandlers = next;
      return local.stream;
    });
    remote.api.connectEvents.mockImplementation((next: KimiEventHandlers) => {
      deviceHandlers = next;
      return remote.stream;
    });

    const events = api.connectEvents(handlers);
    events.subscribeConversation(session.id, 'main');
    events.watchTaskOutput(session.id, 'main', 'task-1');
    deviceHandlers!.onError(0, 'WebSocket error', false);
    expect(handlers.onError).not.toHaveBeenCalled();

    localHandlers!.onEvent(
      { type: 'devicesChanged', devices: [{ id: 'dev', connection: 'ssh', host: 'dev.example.test', status: 'disconnected', connectError: 'Connection reset' }] },
      { sessionId: '' },
    );
    expect(remote.stream.close).toHaveBeenCalledTimes(1);

    remote.stream.subscribeConversation.mockClear();
    remote.stream.watchTaskOutput.mockClear();
    local.stream.subscribeConversation.mockClear();
    events.subscribeConversation(session.id, 'sub-1');
    expect(local.stream.subscribeConversation).not.toHaveBeenCalled();

    localHandlers!.onEvent(
      { type: 'devicesChanged', devices: [{ id: 'dev', connection: 'ssh', host: 'dev.example.test', status: 'ready' }] },
      { sessionId: '' },
    );
    expect(remote.api.connectEvents).toHaveBeenCalledTimes(2);
    expect(remote.stream.subscribeConversation).toHaveBeenCalledWith(session.id, 'main');
    expect(remote.stream.subscribeConversation).toHaveBeenCalledWith(session.id, 'sub-1');
    expect(remote.stream.watchTaskOutput).toHaveBeenCalledWith(session.id, 'main', 'task-1');

    remote.stream.subscribeConversation.mockClear();
    remote.stream.watchTaskOutput.mockClear();
    localHandlers!.onEvent(
      { type: 'devicesChanged', devices: [] },
      { sessionId: '' },
    );
    local.api.listWorkspaces.mockResolvedValue([workspace('local-ws'), { ...workspace('remote-ws'), deviceId: 'dev-readded' }]);
    remote.api.listSessions.mockResolvedValue({ items: [{ id: session.id }], hasMore: false, nextPageToken: null, total: 1 } as never);
    localHandlers!.onEvent(
      { type: 'devicesChanged', devices: [{ id: 'dev-readded', connection: 'ssh', host: 'dev.example.test', status: 'ready' }] },
      { sessionId: '' },
    );
    await api.listWorkspaces();
    await api.listSessions({ workspaceId: 'remote-ws' });
    expect(remote.stream.subscribeConversation).toHaveBeenCalledWith(session.id, 'main');
    expect(remote.stream.subscribeConversation).toHaveBeenCalledWith(session.id, 'sub-1');
    expect(remote.stream.watchTaskOutput).toHaveBeenCalledWith(session.id, 'main', 'task-1');
  });
});
