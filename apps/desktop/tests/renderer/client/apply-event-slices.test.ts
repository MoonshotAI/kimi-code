
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AppSession,
  KimiEventConnection,
  KimiEventHandlers,
  KimiWebApi,
} from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';

function listedOf(s: AppSession): AppSession {
  return { ...s, lastPrompt: s.lastPrompt ?? 'prompt' };
}

const clientApiMock: Record<string, unknown> = {};

beforeEach(() => {
  initClientApi(createFakeKimiWebApi(clientApiMock as never));
  setKimiClientDeps({ t: (key) => key });
});

afterEach(() => {
  resetClientApi();
  resetKimiClientDeps();
});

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

describe('useKimiWebClient (applyEvent slice isolation)', () => {
  it('an event that changes no session leaves sidebar computeds untouched', async () => {
    vi.stubGlobal('WebSocket', class {});

    let handlers: KimiEventHandlers | undefined;
    const connection: KimiEventConnection = {
      subscribeConversation: vi.fn(),
      unsubscribeConversation: vi.fn(),
      health: () => ({ connected: true, open: true, stale: false }),
      reconnect: vi.fn(),
      close: vi.fn(),
    };
    const api: Partial<KimiWebApi> = {
      getAuth: vi.fn(async () => ({ modelsReady: true, providersCount: 1, managedProvider: null })),
      getHealth: vi.fn(async () => ({ status: 'ok', uptimeSec: 1 })),
      getMeta: vi.fn(async () => ({
        serverVersion: '0.0.0',
        serverId: 'server-1',
        startedAt: '2026-01-01T00:00:00.000Z',
        capabilities: {},
        openInApps: [],
        dangerousBypassAuth: false,
        backend: 'v2',
      })),
      getConfig: vi.fn(async () => ({ providers: {}, defaultModel: 'model-1' })),
      listModels: vi.fn(async () => []),
      listProviders: vi.fn(async () => []),
      listWorkspaces: vi.fn(async () => [
        { id: 'workspace-1', root: '/workspace', name: 'Workspace',sessionCount: 1 },
      ]),
      getFsHome: vi.fn(async () => ({ home: '/home/test', recentRoots: [] })),
      listSessions: vi.fn(async () => ({ items: [session], hasMore: false, nextPageToken: null, total: 1 })),
      listSessionGroups: vi.fn(async () => ({
        groups: [
          {
            workspaceId: 'workspace-1',
            sessions: [listedOf(session)],
            total: 1,
          },
        ],
        hasMore: false,
        nextPageToken: null,
        total: 1,
      })),
      getSessionGoal: vi.fn(async () => null),
      getSessionWarnings: vi.fn(async () => []),
      getGitStatus: vi.fn(async () => ({
        branch: '',
        ahead: 0,
        behind: 0,
        entries: {},
        additions: 0,
        deletions: 0,
        pullRequest: null,
      })),
      listSkills: vi.fn(async () => []),
      listSkillsForWorkspace: vi.fn(async () => []),
      startBtw: vi.fn(async () => ({ agentId: 'agent-btw-1' })),
      getFileUrl: (fileId) => `file:${fileId}`,
      connectEvents: vi.fn((nextHandlers) => {
        handlers = nextHandlers;
        return connection;
      }),
    };
    for (const key of Object.keys(clientApiMock)) delete clientApiMock[key];
    Object.assign(clientApiMock, api);

    try {
      const { startKimiClient, useKimiWebClient } = await import('../../../src/renderer/client/client/useKimiWebClient');
      startKimiClient();
      const client = useKimiWebClient();
      const hooks = await import('../../../src/renderer/client/composables');
      const { useSessionViews } = await import('../../../src/renderer/client/composables/useSessionViews');
      const { sessionsForView, workspaceGroups } = useSessionViews();
      await client.load();
      expect(handlers).toBeDefined();
      await new Promise((resolve) => setTimeout(resolve, 120));

      const sessionsBefore = sessionsForView.value;
      const groupsBefore = workspaceGroups.value;
      const turnsBefore = hooks.useMainTranscript().turns.value;

      handlers!.onEvent(
        { type: 'unknown', raw: { _noop: true, _wireType: 'event.capability.changed' } },
        { sessionId },
      );
      await new Promise((resolve) => setTimeout(resolve, 120));

      expect(hooks.useMainTranscript().turns.value).toBe(turnsBefore);
      expect(sessionsForView.value).toBe(sessionsBefore);
      expect(workspaceGroups.value).toBe(groupsBefore);

      handlers!.onEvent(
        { type: 'sessionWorkChanged', sessionId, busy: false, mainTurnActive: false },
        { sessionId },
      );
      expect(sessionsForView.value).not.toBe(sessionsBefore);
      expect(workspaceGroups.value).not.toBe(groupsBefore);

    } finally {
      connection.close();
    }
  });

  it('reads the side chat turn error from its transcript and hides it once a new send runs', async () => {
    vi.stubGlobal('WebSocket', class {});
    vi.resetModules();
    const { initClientApi: initFreshClientApi } = await import('../../../src/renderer/client/client/api');
    initFreshClientApi(createFakeKimiWebApi(clientApiMock as never));

    let handlers: KimiEventHandlers | undefined;
    const connection: KimiEventConnection = {
      subscribeConversation: vi.fn(),
      unsubscribeConversation: vi.fn(),
      health: () => ({ connected: true, open: true, stale: false }),
      reconnect: vi.fn(),
      close: vi.fn(),
    };
    const api: Partial<KimiWebApi> = {
      getAuth: vi.fn(async () => ({ modelsReady: true, providersCount: 1, managedProvider: null })),
      getHealth: vi.fn(async () => ({ status: 'ok', uptimeSec: 1 })),
      getMeta: vi.fn(async () => ({
        serverVersion: '0.0.0',
        serverId: 'server-1',
        startedAt: '2026-01-01T00:00:00.000Z',
        capabilities: {},
        openInApps: [],
        dangerousBypassAuth: false,
        backend: 'v2',
      })),
      getConfig: vi.fn(async () => ({ providers: {}, defaultModel: 'model-1' })),
      listModels: vi.fn(async () => []),
      listProviders: vi.fn(async () => []),
      listWorkspaces: vi.fn(async () => [
        { id: 'workspace-1', root: '/workspace', name: 'Workspace',sessionCount: 1 },
      ]),
      getFsHome: vi.fn(async () => ({ home: '/home/test', recentRoots: [] })),
      listSessions: vi.fn(async () => ({ items: [session], hasMore: false, nextPageToken: null, total: 1 })),
      listSessionGroups: vi.fn(async () => ({
        groups: [
          {
            workspaceId: 'workspace-1',
            sessions: [listedOf(session)],
            total: 1,
          },
        ],
        hasMore: false,
        nextPageToken: null,
        total: 1,
      })),
      getSessionGoal: vi.fn(async () => null),
      getSessionWarnings: vi.fn(async () => []),
      getGitStatus: vi.fn(async () => ({
        branch: '',
        ahead: 0,
        behind: 0,
        entries: {},
        additions: 0,
        deletions: 0,
        pullRequest: null,
      })),
      listSkills: vi.fn(async () => []),
      listSkillsForWorkspace: vi.fn(async () => []),
      startBtw: vi.fn(async () => ({ agentId: 'agent-btw-1' })),
      submitPrompt: vi.fn(async () => ({ promptId: 'prompt-btw-2', userMessageId: 'message-btw-2', status: 'running' as const })),
      getFileUrl: (fileId) => `file:${fileId}`,
      connectEvents: vi.fn((nextHandlers) => {
        handlers = nextHandlers;
        return connection;
      }),
    };
    for (const key of Object.keys(clientApiMock)) delete clientApiMock[key];
    Object.assign(clientApiMock, api);

    try {
      const { startKimiClient, useKimiWebClient } = await import('../../../src/renderer/client/client/useKimiWebClient');
      startKimiClient();
      const client = useKimiWebClient();
      const hooks = await import('../../../src/renderer/client/composables');
      await client.load();
      expect(handlers).toBeDefined();
      await new Promise((resolve) => setTimeout(resolve, 120));

      await hooks.useSideChat().openSideChat();
      handlers!.onConversation?.(sessionId, 'agent-btw-1', {
        type: 'turns',
        turns: [{
          turn_id: 't0',
          ordinal: 0,
          turn_number: 1,
          kind: 'agent',
          status: 'ended',
          outcome: 'failed',
          error: {
            code: 'quota_exhausted',
            message: 'exceeded your current quota',
            retryable: false,
            status_code: 429,
            request_id: 'req-1',
          },
          started_at: '2026-01-01T00:00:01.000Z',
          steps: [],
          items: [{
            type: 'user_message',
            item_id: 'prompt-btw-1',
            status: 'ended',
            placement: 'opener',
            prompt_ids: ['prompt-btw-1'],
            origin: { kind: 'user' },
            content: [{ type: 'text', text: 'side question' }],
          }],
        }],
        has_more: false,
      });

      expect(hooks.useSideChat().sideChatTurnErrorOf('agent-btw-1')).toEqual(
        expect.objectContaining({
          code: 'quota_exhausted',
          message: 'exceeded your current quota',
          statusCode: 429,
          requestId: 'req-1',
        }),
      );
      expect(hooks.useSideChat().sideChatSendingOf('agent-btw-1')).toBe(false);
      expect(hooks.useSideChat().sideChatRunningOf('agent-btw-1')).toBe(false);

      await expect(hooks.useSideChat().sendSideChatPromptOn(sessionId, 'agent-btw-1', 'again')).resolves.toBe(true);
      expect(hooks.useSideChat().sideChatRunningOf('agent-btw-1')).toBe(true);
      expect(hooks.useSideChat().sideChatTurnErrorOf('agent-btw-1')).toBeNull();
    } finally {
      connection.close();
    }
  });

});
