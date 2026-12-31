// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  toAppEvent,
  type AppSession,
  type KimiEventConnection,
  type KimiEventHandlers,
  type KimiWebApi,
  type PromptSubmission,
} from '../../../src/renderer/core/api';
import type { ConversationOrigin, ConversationTurn } from '../../../src/renderer/core/conversation';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { agentState } from './agentFrames';
import './clientModulesLoaded';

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
  vi.restoreAllMocks();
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

function setFocus(focused: boolean): void {
  Object.defineProperty(document, 'hasFocus', { value: () => focused, configurable: true });
}

function turn(turnId: string, ordinal: number, state: 'running' | 'completed' | 'interrupted') {
  return {
    turn_id: turnId,
    ordinal,
    turn_number: ordinal + 1,
    kind: 'agent' as const,
    status: state === 'running' ? ('running' as const) : ('ended' as const),
    ...(state !== 'running'
      ? { outcome: state, ended_at: '2026-08-24T10:00:01.000Z' }
      : {}),
    started_at: '2026-08-24T10:00:00.000Z',
    steps: [],
    items: [],
  } as ConversationTurn;
}

async function boot() {
  vi.resetModules();
  const { initClientApi: initFreshClientApi } = await import('../../../src/renderer/client/client/api');
  initFreshClientApi(createFakeKimiWebApi(clientApiMock as never));
  setVisibility('visible');
  setFocus(true);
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
    submitPrompt: vi.fn(async (_sid: string, input: PromptSubmission) => ({
      promptId: input.promptId!,
      userMessageId: input.promptId!,
      acceptedAs: 'turn' as const,
    })),
    connectEvents: vi.fn((nextHandlers) => {
      handlers = nextHandlers;
      return connection;
    }),
  };
  for (const key of Object.keys(clientApiMock)) delete clientApiMock[key];
  Object.assign(clientApiMock, api);

  const runTurn = async (
    sid: string,
    turnId: string,
    ordinal: number,
    outcome: 'completed' | 'interrupted' = 'completed',
  ): Promise<void> => {
    handlers!.onAgentState?.(sid, 'main', agentState('running'));
    handlers!.onConversation?.(sid, 'main', { type: 'turn.started', turn: turn(turnId, ordinal, 'running') });
    await new Promise((resolve) => setTimeout(resolve, 0));
    handlers!.onConversation?.(sid, 'main', { type: 'turn.ended', turn: turn(turnId, ordinal, outcome) });
    handlers!.onAgentState?.(sid, 'main', agentState('idle'));
    await new Promise((resolve) => setTimeout(resolve, 50));
  };

  const { startKimiClient } = await import('../../../src/renderer/client/client/startKimiClient');
  startKimiClient();
  const hooks = {
    ...(await import('../../../src/renderer/client/composables/useWorkspaceBoot')),
    ...(await import('../../../src/renderer/client/composables/useSessionSelection')),
    ...(await import('../../../src/renderer/client/composables/useActiveSession')),
    ...(await import('../../../src/renderer/client/composables/usePromptPipeline')),
    ...(await import('../../../src/renderer/client/composables/useMainConversation')),
  };
  const stores = {
    ...(await import('../../../src/renderer/client/stores/sessionViews')),
  };
  await hooks.useWorkspaceBoot().load();

  return { target, other, connection, handlers: () => handlers!, hooks, stores, runTurn };
}

describe('active session unread on turn end', () => {
  it('clears automatic unread only when visible and focused, and marks unfocused visible turns unread', async () => {
    const { target, connection, hooks, stores, runTurn } = await boot();
    try {
      await hooks.useSessionSelection().selectSession(target.id);
      expect(hooks.useActiveSession().activeSessionId.value).toBe(target.id);

      await runTurn(target.id, 'visible-focused-turn', 1);
      expect(stores.sessionViewsStore().unreadBySession[target.id]).not.toBe(true);

      setVisibility('hidden');
      await runTurn(target.id, 'hidden-turn', 2);
      expect(stores.sessionViewsStore().unreadBySession[target.id]).toBe(true);

      setVisibility('visible');
      setFocus(false);
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
      expect(stores.sessionViewsStore().unreadBySession[target.id]).toBe(true);

      setFocus(true);
      window.dispatchEvent(new Event('focus'));
      expect(stores.sessionViewsStore().unreadBySession[target.id]).not.toBe(true);

      setFocus(false);
      await runTurn(target.id, 'visible-unfocused-turn', 3);
      expect(stores.sessionViewsStore().unreadBySession[target.id]).toBe(true);

      setFocus(true);
      window.dispatchEvent(new Event('focus'));
      expect(stores.sessionViewsStore().unreadBySession[target.id]).not.toBe(true);

      const { sessionViewsStore } = await import('../../../src/renderer/client/stores/sessionViews');
      sessionViewsStore().markManualUnread(target.id);
      setVisibility('hidden');
      setVisibility('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
      expect(stores.sessionViewsStore().unreadBySession[target.id]).toBe(true);

      await hooks.useSessionSelection().selectSession(target.id);
      expect(stores.sessionViewsStore().unreadBySession[target.id]).not.toBe(true);
    } finally {
      connection.close();
    }
  });

  it('clears unread on local send and human messages while keeping cron turns and interruptions unread', async () => {
    const { target, other, connection, handlers, hooks, stores, runTurn } = await boot();
    const releaseOther = hooks.useMainConversation().retainSessionExecution(other.id);
    try {
      await releaseOther.ready;
      await hooks.useSessionSelection().selectSession(target.id);
      const views = stores.sessionViewsStore();

      views.markManualUnread(other.id);
      await runTurn(other.id, 'cron-cancelled', 0, 'interrupted');
      expect(views.unreadBySession[other.id]).toBe(true);

      const userItem = (id: string, origin: ConversationOrigin) => ({
        item_id: id,
        type: 'user_message' as const,
        prompt_ids: [id],
        placement: 'opener' as const,
        origin,
        text: 'scheduled',
        attachments: [],
        skills: [],
        status: 'completed' as const,
        created_at: '2026-08-24T10:00:00.000Z',
      });
      handlers().onConversation?.(other.id, 'main', {
        type: 'item.started',
        turn_id: 'cron-turn',
        item: userItem('cron-msg', {
          kind: 'cron',
          job_id: 'job-1',
          schedule: '* * * * *',
          recurring: true,
          coalesced_count: 1,
          stale: false,
        }),
      });
      expect(views.unreadBySession[other.id]).toBe(true);

      handlers().onConversation?.(other.id, 'main', {
        type: 'item.started',
        turn_id: 'user-turn',
        item: userItem('human-msg', { kind: 'user' }),
      });
      expect(views.unreadBySession[other.id]).toBeUndefined();

      views.markManualUnread(other.id);
      handlers().onEvent?.(
        toAppEvent({
          type: 'session',
          change: 'updated',
          event_created_at: '2026-08-24T10:00:02.000Z',
          session: {
            id: other.id,
            workspace_id: 'workspace-1',
            cwd: '/workspace',
            title: other.id,
            created_at: other.createdAt,
            updated_at: '2026-08-24T10:00:02.000Z',
            activity: 'idle',
            archived: false,
            last_prompt: 'typed in another window',
          },
        }),
        { sessionId: other.id },
      );
      expect(views.unreadBySession[other.id]).toBeUndefined();

      views.markUnread(target.id);
      views.markManualUnread(target.id);
      const outcome = await hooks.usePromptPipeline().sendPrompt({
        text: 'reply from this window',
        attachments: [],
        skills: [],
      });
      expect(outcome).toBe('ok');
      expect(views.unreadBySession[target.id]).toBeUndefined();

      setVisibility('hidden');
      await runTurn(target.id, 'cancelled-after-send', 3, 'interrupted');
      expect(views.unreadBySession[target.id]).toBeUndefined();

      const write = vi.spyOn(Storage.prototype, 'setItem');
      views.clearUnread(target.id);
      views.clearUnread(target.id);
      expect(write).not.toHaveBeenCalled();
    } finally {
      releaseOther();
      connection.close();
    }
  });
});
