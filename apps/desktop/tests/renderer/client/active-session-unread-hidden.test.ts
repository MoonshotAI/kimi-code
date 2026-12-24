// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AppSession,
  KimiEventConnection,
  KimiEventHandlers,
  KimiWebApi,
  PromptSubmission,
} from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { agentState } from './agentFrames';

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

const usage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  totalCostUsd: 0,
  contextTokens: 0,
  contextLimit: 0,
  turnCount: 0,
};

function session(id: string): AppSession {
  return {
    id,
    title: id,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    busy: false,
    mainTurnActive: false,
    pendingInteraction: 'none',
    archived: false,
    cwd: '/workspace',
    model: 'model-1',
    usage: { ...usage },
    messageCount: 0,
    workspaceId: 'workspace-1',
  };
}

function setVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
}

describe('active session unread on turn end', () => {
  it('clears automatic unread on visibility and preserves manual unread until the session is opened', async () => {
    vi.resetModules();
    const { initClientApi: initFreshClientApi } = await import('../../../src/renderer/client/client/api');
    initFreshClientApi(createFakeKimiWebApi(clientApiMock as never));
    setVisibility('visible');
    window.localStorage.clear();

    const target = session('active-unread-target');
    const other = session('active-unread-other');
    let handlers: KimiEventHandlers | undefined;
    const connection: KimiEventConnection = {
      subscribeConversation: vi.fn((sid: string, agentId: string) => {
        queueMicrotask(() => handlers?.onConversation?.(sid, agentId, { type: 'turns', turns: [], has_more: false }));
      }),
      unsubscribeConversation: vi.fn(),
      terminalAttach: vi.fn(),
      terminalInput: vi.fn(),
      terminalResize: vi.fn(),
      terminalDetach: vi.fn(),
      terminalClose: vi.fn(),
      markSideChannelAgent: vi.fn(),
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
        { id: 'workspace-1', root: '/workspace', name: 'Workspace', sessionCount: 2 },
      ]),
      getFsHome: vi.fn(async () => ({ home: '/home/test', recentRoots: [] })),
      listSessions: vi.fn(async () => ({ items: [target, other], hasMore: false, nextPageToken: null, total: 2 })),
      listSessionGroups: vi.fn(async () => ({
        groups: [
          {
            workspaceId: 'workspace-1',
            sessions: [listedOf(target), listedOf(other)],
            total: 2,
          },
        ],
        hasMore: false,
        nextPageToken: null,
        total: 1,
      })),
      getSession: vi.fn(async (id: string) => ({ id, archived: false, workspaceId: 'workspace-1' })),
      updateSession: vi.fn(async (id: string) => ({ session: session(id) })),
      submitPrompt: vi.fn(async (_sid: string, input: PromptSubmission) => ({
        promptId: input.promptId,
        userMessageId: input.promptId,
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
      getFileUrl: (fileId: string) => `file:${fileId}`,
      connectEvents: vi.fn((nextHandlers) => {
        handlers = nextHandlers;
        return connection;
      }),
    };
    for (const key of Object.keys(clientApiMock)) delete clientApiMock[key];
    Object.assign(clientApiMock, api);

    const turn = (turnId: string, ordinal: number, state: 'running' | 'completed') => ({
      turn_id: turnId,
      ordinal,
      turn_number: ordinal + 1,
      kind: 'agent' as const,
      status: state === 'running' ? 'running' as const : 'ended' as const,
      ...(state === 'completed' ? { outcome: 'completed' as const, ended_at: '2026-08-24T10:00:01.000Z' } : {}),
      started_at: '2026-08-24T10:00:00.000Z',
      steps: [],
    });
    const runTurn = async (turnId: string, ordinal: number): Promise<void> => {
      handlers!.onAgentState?.(target.id, 'main', agentState('running'));
      handlers!.onConversation?.(target.id, 'main', { type: 'turn.started', turn: turn(turnId, ordinal, 'running') });
      await new Promise((resolve) => setTimeout(resolve, 0));
      handlers!.onConversation?.(target.id, 'main', { type: 'turn.ended', turn: turn(turnId, ordinal, 'completed') });
      handlers!.onAgentState?.(target.id, 'main', agentState('idle'));
      await new Promise((resolve) => setTimeout(resolve, 50));
    };

    try {
      const { startKimiClient } = await import('../../../src/renderer/client/client/startKimiClient');
      startKimiClient();
      const hooks = await import('../../../src/renderer/client/composables');
      const stores = await import('../../../src/renderer/client/stores');
      await hooks.useWorkspaceBoot().load();
      await hooks.useSessionSelection().selectSession(target.id);
      expect(hooks.useActiveSession().activeSessionId.value).toBe(target.id);

      await runTurn('visible-turn', 1);
      expect(stores.sessionViewsStore().unreadBySession[target.id]).not.toBe(true);

      setVisibility('hidden');
      await runTurn('hidden-turn', 2);
      expect(stores.sessionViewsStore().unreadBySession[target.id]).toBe(true);

      setVisibility('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      expect(stores.sessionViewsStore().unreadBySession[target.id]).not.toBe(true);

      const { sessionViewsStore } = await import('../../../src/renderer/client/stores/sessionViews');
      sessionViewsStore().markManualUnread(target.id);
      setVisibility('hidden');
      setVisibility('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      expect(stores.sessionViewsStore().unreadBySession[target.id]).toBe(true);

      await hooks.useSessionSelection().selectSession(target.id);
      expect(stores.sessionViewsStore().unreadBySession[target.id]).not.toBe(true);

      sessionViewsStore().markManualUnread(target.id);
      expect(stores.sessionViewsStore().unreadBySession[target.id]).toBe(true);

      handlers!.onConversation?.(target.id, 'main', {
        type: 'turn.started',
        turn: turn('background-wakeup-turn', 3, 'running'),
      });
      expect(stores.sessionViewsStore().unreadBySession[target.id]).toBe(true);
      handlers!.onConversation?.(target.id, 'main', {
        type: 'turn.ended',
        turn: {
          ...turn('background-wakeup-turn', 3, 'completed'),
          outcome: 'interrupted',
        },
      });
      handlers!.onAgentState?.(target.id, 'main', agentState('idle'));
      expect(stores.sessionViewsStore().unreadBySession[target.id]).toBe(true);

      const pipeline = hooks.usePromptPipeline();
      const sent = await pipeline.sendPrompt(pipeline.createPromptEnvelope({ text: 'follow up' }));
      expect(sent).toBe('ok');
      expect(stores.sessionViewsStore().unreadBySession[target.id]).not.toBe(true);

      await hooks.useSessionSelection().selectSession(other.id);
      await vi.waitFor(() => {
        expect(connection.subscribeConversation).toHaveBeenCalledWith(other.id, 'main');
      });
      await hooks.useSessionSelection().selectSession(target.id);
      handlers!.onAgentState?.(other.id, 'main', agentState('running'));
      handlers!.onConversation?.(other.id, 'main', {
        type: 'turn.started',
        turn: turn('other-turn-1', 0, 'running'),
      });
      handlers!.onConversation?.(other.id, 'main', {
        type: 'turn.ended',
        turn: turn('other-turn-1', 0, 'completed'),
      });
      handlers!.onAgentState?.(other.id, 'main', agentState('idle'));
      expect(stores.sessionViewsStore().unreadBySession[other.id]).toBe(true);

      handlers!.onConversation?.(other.id, 'main', {
        type: 'turn.started',
        turn: turn('other-cron-turn', 1, 'running'),
      });
      handlers!.onConversation?.(other.id, 'main', {
        type: 'item.ended',
        turn_id: 'other-cron-turn',
        item: {
          item_id: 'cron-item-1',
          type: 'user_message',
          status: 'ended',
          created_at: '2026-08-24T10:01:00.000Z',
          prompt_ids: [],
          placement: 'opener',
          origin: {
            kind: 'cron',
            job_id: 'job-1',
            schedule: '0 * * * *',
            recurring: true,
            coalesced_count: 1,
            stale: false,
          },
          text: 'scheduled check',
          attachments: [],
          skills: [],
        },
      });
      expect(stores.sessionViewsStore().unreadBySession[other.id]).toBe(true);
      handlers!.onConversation?.(other.id, 'main', {
        type: 'turn.ended',
        turn: {
          ...turn('other-cron-turn', 1, 'completed'),
          outcome: 'interrupted',
        },
      });
      handlers!.onAgentState?.(other.id, 'main', agentState('idle'));
      expect(stores.sessionViewsStore().unreadBySession[other.id]).toBe(true);

      handlers!.onConversation?.(other.id, 'main', {
        type: 'turn.started',
        turn: turn('other-user-turn', 2, 'running'),
      });
      handlers!.onConversation?.(other.id, 'main', {
        type: 'item.ended',
        turn_id: 'other-user-turn',
        item: {
          item_id: 'user-item-2',
          type: 'user_message',
          status: 'ended',
          created_at: '2026-08-24T10:02:00.000Z',
          prompt_ids: ['p-2'],
          placement: 'opener',
          origin: { kind: 'user' },
          text: 'continue from another window',
          attachments: [],
          skills: [],
        },
      });
      expect(stores.sessionViewsStore().unreadBySession[other.id]).not.toBe(true);
      handlers!.onConversation?.(other.id, 'main', {
        type: 'turn.ended',
        turn: {
          ...turn('other-user-turn', 2, 'completed'),
          outcome: 'interrupted',
        },
      });
      handlers!.onAgentState?.(other.id, 'main', agentState('idle'));
      expect(stores.sessionViewsStore().unreadBySession[other.id]).not.toBe(true);

      sessionViewsStore().markUnread(other.id);
      expect(stores.sessionViewsStore().unreadBySession[other.id]).toBe(true);
      handlers!.onEvent(
        {
          type: 'sessionMetaUpdated',
          sessionId: other.id,
          lastPrompt: 'new prompt from another client',
        },
        { sessionId: other.id },
      );
      expect(stores.sessionViewsStore().unreadBySession[other.id]).not.toBe(true);
    } finally {
      connection.close();
    }
  });
});
