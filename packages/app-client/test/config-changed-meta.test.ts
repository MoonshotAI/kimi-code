import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AppSession,
  KimiEventConnection,
  KimiEventHandlers,
  KimiWebApi,
} from '@moonshot-ai/app-core/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../src/client/deps';

const clientApiMock: Record<string, unknown> = {};
const sessionId = 'session-1';

const session: AppSession = {
  id: sessionId,
  title: 'Session',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  status: 'running',
  archived: false,
  cwd: '/workspace',
  model: 'model-1',
  usage: {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    totalCostUsd: 0,
    contextTokens: 0,
    contextLimit: 0,
    turnCount: 1,
  },
  messageCount: 1,
  workspaceId: 'workspace-1',
};

beforeEach(() => {
  setKimiClientDeps({ api: () => clientApiMock as unknown as KimiWebApi, t: (key) => key });
});

afterEach(() => {
  resetKimiClientDeps();
  vi.unstubAllGlobals();
});

describe('useKimiWebClient config changes', () => {
  it('refreshes server meta so experimental flags stay current', async () => {
    vi.stubGlobal('WebSocket', class {});

    let handlers: KimiEventHandlers | undefined;
    const connection: KimiEventConnection = {
      subscribeConversation: vi.fn<KimiEventConnection['subscribeConversation']>(),
      unsubscribeConversation: vi.fn<KimiEventConnection['unsubscribeConversation']>(),
      health: () => ({ connected: true, open: true, stale: false }),
      reconnect: vi.fn<KimiEventConnection['reconnect']>(),
      close: vi.fn<KimiEventConnection['close']>(),
    };
    let metaCalls = 0;
    const api: Partial<KimiWebApi> = {
      getAuth: vi.fn<KimiWebApi['getAuth']>(() => Promise.resolve({ modelsReady: true, providersCount: 1, managedProvider: null })),
      getHealth: vi.fn<KimiWebApi['getHealth']>(() => Promise.resolve({ status: 'ok', uptimeSec: 1 })),
      getMeta: vi.fn<KimiWebApi['getMeta']>(() => {
        metaCalls += 1;
        return Promise.resolve({
          serverVersion: '0.0.0',
          serverId: 'server-1',
          startedAt: '2026-01-01T00:00:00.000Z',
          capabilities: {},
          openInApps: [],
          dangerousBypassAuth: false,
          backend: 'v2',
          experimentalFlags: { stale_flag: metaCalls > 1 },
        });
      }),
      getConfig: vi.fn<KimiWebApi['getConfig']>(() => Promise.resolve({ providers: {}, defaultModel: 'model-1' })),
      listModels: vi.fn<KimiWebApi['listModels']>(() => Promise.resolve([])),
      listProviders: vi.fn<KimiWebApi['listProviders']>(() => Promise.resolve([])),
      listWorkspaces: vi.fn<KimiWebApi['listWorkspaces']>(() => Promise.resolve([
        { id: 'workspace-1', root: '/workspace', name: 'Workspace', sessionCount: 1 },
      ])),
      getFsHome: vi.fn<KimiWebApi['getFsHome']>(() => Promise.resolve({ home: '/home/test', recentRoots: [] })),
      listSessions: vi.fn<KimiWebApi['listSessions']>(() => Promise.resolve({ items: [session], hasMore: false, nextPageToken: null, total: 1 })),
      listSessionGroups: vi.fn<KimiWebApi['listSessionGroups']>(() => Promise.resolve({
        groups: [{ workspaceId: 'workspace-1', sessions: [session], total: 1 }],
        hasMore: false,
        nextPageToken: null,
        total: 1,
      })),
      getSessionGoal: vi.fn<KimiWebApi['getSessionGoal']>(() => Promise.resolve(null)),
      getSessionWarnings: vi.fn<KimiWebApi['getSessionWarnings']>(() => Promise.resolve([])),
      getGitStatus: vi.fn<KimiWebApi['getGitStatus']>(() => Promise.resolve({
        branch: '',
        ahead: 0,
        behind: 0,
        entries: {},
        additions: 0,
        deletions: 0,
        pullRequest: null,
      })),
      listSkills: vi.fn<KimiWebApi['listSkills']>(() => Promise.resolve([])),
      listSkillsForWorkspace: vi.fn<KimiWebApi['listSkillsForWorkspace']>(() => Promise.resolve([])),
      getFileUrl: (fileId) => `file:${fileId}`,
      connectEvents: vi.fn<KimiWebApi['connectEvents']>((nextHandlers) => {
        handlers = nextHandlers;
        return connection;
      }),
    };
    for (const key of Object.keys(clientApiMock)) delete clientApiMock[key];
    Object.assign(clientApiMock, api);

    try {
      const { useKimiWebClient } = await import('../src/client/useKimiWebClient');
      const client = useKimiWebClient();
      await client.load();
      expect(handlers).toBeDefined();
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(client.experimentalFlags.value['stale_flag']).toBe(false);
      const callsBefore = metaCalls;

      handlers!.onEvent(
        {
          type: 'configChanged',
          changedFields: ['experimental'],
          config: { providers: {}, defaultModel: 'model-1' },
        },
        { sessionId },
      );
      await new Promise((resolve) => setTimeout(resolve, 120));

      expect(metaCalls).toBeGreaterThan(callsBefore);
      expect(client.experimentalFlags.value['stale_flag']).toBe(true);
    } finally {
      connection.close();
    }
  });
});
