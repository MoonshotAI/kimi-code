import { describe, expect, it, vi } from 'vitest';
import type { DaemonKimiWebApi } from '../src/api/daemon/client';
import { HostRouter, type HostRoutingControls } from '../src/api/hostRouting';
import type { AppHost, AppSession, AppWorkspace, KimiWebApi } from '../src/api/types';
import {
  encodePluginItemUrl,
  hasDeclaredPluginUiPermissions,
  isOriginAllowedByPluginNetwork,
  isUrlAllowedByPluginNetwork,
  parsePluginDeepLink,
  parseWebPluginCallbackLocation,
} from '../src/lib/pluginLinks';

function makeWorkspace(id: string, root = `/${id}`): AppWorkspace {
  return {
    id,
    root,
    name: id,
    kind: 'managed',
    additionalDirs: [],
    sessionCount: 1,
  } as AppWorkspace;
}

function makeSession(id: string, workspaceId: string): AppSession {
  return {
    id,
    title: `Session ${id}`,
    cwd: `/${workspaceId}`,
    workspaceId,
    busy: false,
    mainTurnActive: false,
    updatedAt: '2026-12-17T00:00:00.000Z',
    createdAt: '2026-12-17T00:00:00.000Z',
    archived: false,
  } as AppSession;
}

function fakeStream() {
  return {
    subscribeConversation: vi.fn(),
    unsubscribeConversation: vi.fn(),
    setDebugContext: vi.fn(),
    watchTaskOutput: vi.fn(),
    unwatchTaskOutput: vi.fn(),
    stopTask: vi.fn(),
    backgroundTask: vi.fn(),
    setPluginBridgeHandlers: vi.fn(),
    sendPluginToolRegister: vi.fn(),
    sendPluginToolUnregister: vi.fn(),
    sendPluginToolResult: vi.fn(),
    sendPluginHookRegister: vi.fn(),
    sendPluginHookUnregister: vi.fn(),
    sendPluginHookResult: vi.fn(),
    health: vi.fn(() => ({ connected: true, open: true, stale: false })),
    reconnect: vi.fn(),
    close: vi.fn(),
  };
}

function fakeDaemonClient(workspaces: AppWorkspace[], sessions: AppSession[]) {
  const stream = fakeStream();
  return {
    stream,
    api: {
      listHosts: vi.fn(async () => [] as AppHost[]),
      listWorkspaces: vi.fn(async () => workspaces),
      listSessions: vi.fn(async () => ({
        items: sessions,
        hasMore: false,
        nextPageToken: null,
        total: sessions.length,
      })),
      getSession: vi.fn(async (id: string) => sessions.find((s) => s.id === id) ?? { id }),
      submitPrompt: vi.fn(async () => ({ acceptedAs: 'turn', status: 'accepted' })),
      connectEvents: vi.fn(() => stream),
      dispose: vi.fn(),
    },
  };
}

describe('pluginLinks helpers', () => {
  it('encodes and parses kimi-code://plugins/<pluginId>/<itemId> deep links', () => {
    const encoded = encodePluginItemUrl('acme-board', 'sprint-1/task-42');
    expect(encoded).toBe('kimi-code://plugins/acme-board/sprint-1/task-42');

    const parsed = parsePluginDeepLink(`${encoded}?code=abc123&state=xyz`);
    expect(parsed).toEqual({
      pluginId: 'acme-board',
      path: '/sprint-1/task-42',
      itemId: 'sprint-1/task-42',
      query: { code: 'abc123', state: 'xyz' },
      rawUrl: 'kimi-code://plugins/acme-board/sprint-1/task-42?code=abc123&state=xyz',
    });
  });

  it('rejects traversal segments, bad schemes, and null bytes', () => {
    expect(parsePluginDeepLink('kimi-code://plugins/')).toBeNull();
    expect(parsePluginDeepLink('kimi-code://plugins/../secret')).toBeNull();
    expect(parsePluginDeepLink('kimi-code://plugins/acme-board/../secret')).toBeNull();
    expect(parsePluginDeepLink('https://plugins/acme-board/task-1')).toBeNull();
    expect(parsePluginDeepLink('kimi-code://plugins/acme-board/task\0bad')).toBeNull();
  });

  it('parses /plugin-callback/<pluginId> web fallback URLs', () => {
    const parsed = parseWebPluginCallbackLocation({
      pathname: '/plugin-callback/acme-board/oauth/callback',
      search: '?code=auth_code&state=s1',
    });
    expect(parsed).toEqual({
      pluginId: 'acme-board',
      path: '/oauth/callback',
      itemId: 'oauth/callback',
      query: { code: 'auth_code', state: 's1' },
      rawUrl: 'kimi-code://plugins/acme-board/oauth/callback?code=auth_code&state=s1',
    });
  });

  it('validates network origin allowlists including wildcard subdomains and websocket schemes', () => {
    const allowlist = ['https://api.example.com', 'https://*.studio.example.test:8443'];

    expect(isOriginAllowedByPluginNetwork('https://api.example.com', allowlist)).toBe(true);
    expect(isUrlAllowedByPluginNetwork('wss://api.example.com/realtime', allowlist)).toBe(true);
    expect(
      isUrlAllowedByPluginNetwork('https://room-1.studio.example.test:8443/board', allowlist),
    ).toBe(true);
    expect(
      isUrlAllowedByPluginNetwork('https://room-1.studio.example.test/board', allowlist),
    ).toBe(false);
    expect(isUrlAllowedByPluginNetwork('https://evil.example.org', allowlist)).toBe(false);
  });

  it('detects declared UI permissions accurately', () => {
    expect(hasDeclaredPluginUiPermissions(undefined)).toBe(false);
    expect(hasDeclaredPluginUiPermissions({})).toBe(false);
    expect(hasDeclaredPluginUiPermissions({ kimi: ['ui:page'] })).toBe(true);
    expect(hasDeclaredPluginUiPermissions({ openExternal: true })).toBe(true);
  });
});

describe('HostRouter KAP external session source isolation', () => {
  it('merges external KAP workspaces and sessions under ext:<pluginId>:<sourceId> and detaches on dispose', async () => {
    const local = fakeDaemonClient(
      [makeWorkspace('ws-local')],
      [makeSession('sess-local', 'ws-local')],
    );
    const external = fakeDaemonClient(
      [makeWorkspace('ws-cloud')],
      [makeSession('sess-cloud-1', 'ws-cloud')],
    );

    const router = new HostRouter(
      local.api as unknown as DaemonKimiWebApi,
      () => local.api as unknown as DaemonKimiWebApi,
      () => external.api as unknown as DaemonKimiWebApi,
    );
    const api = router.createApi() as KimiWebApi & HostRoutingControls;

    const handle = api.registerKapSource!({
      pluginId: 'acme-board',
      sourceId: 'cloud',
      name: 'Acme Cloud',
      baseUrl: 'https://kap.example.com',
      getToken: () => 'tok-123',
    });

    expect(handle.namespace).toBe('ext:acme-board:cloud');

    const workspaces = await api.listWorkspaces();
    expect(workspaces.map((w) => w.id)).toEqual(['ws-local', 'ext:acme-board:cloud:ws-cloud']);
    expect(workspaces[1]?.hostId).toBe('ext:acme-board:cloud');

    const cloudSessions = await api.listSessions({
      workspaceId: 'ext:acme-board:cloud:ws-cloud',
    });
    expect(cloudSessions.items.map((s) => s.id)).toEqual([
      'ext:acme-board:cloud:sess-cloud-1',
    ]);
    expect(cloudSessions.items[0]?.workspaceId).toBe('ext:acme-board:cloud:ws-cloud');

    await api.submitPrompt('ext:acme-board:cloud:sess-cloud-1', {
      promptId: 'p1',
      delivery: 'queue',
      content: [{ type: 'text', text: 'hello' }],
    });
    expect(external.api.submitPrompt).toHaveBeenCalledWith(
      'sess-cloud-1',
      expect.objectContaining({ promptId: 'p1' }),
    );

    handle.dispose();
    expect(external.api.dispose).toHaveBeenCalledOnce();

    const afterDispose = await api.listWorkspaces();
    expect(afterDispose.map((w) => w.id)).toEqual(['ws-local']);
  });
});
