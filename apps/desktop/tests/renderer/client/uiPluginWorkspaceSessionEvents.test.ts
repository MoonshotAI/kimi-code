// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AppPluginPermissionScope,
  AppSession,
  ConversationTurn,
  KimiWebApi,
} from '../../../src/renderer/core/api';
import type { ConversationFrame } from '../../../src/renderer/core/conversation';
import { notifyPluginConversationFrame } from '../../../src/renderer/client/plugins';
import { agentStatesStore } from '../../../src/renderer/client/stores/agentStates';
import { approvalsStore } from '../../../src/renderer/client/stores/approvals';
import { modeStore } from '../../../src/renderer/client/stores/mode';
import { permissionsStore } from '../../../src/renderer/client/stores/permissions';
import { promptStore } from '../../../src/renderer/client/stores/prompt';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import {
  closePluginBench,
  connectPlugin,
  diagnosticsOf,
  eventually,
  resetPluginBench,
  sessionRow,
} from './uiPluginBench';

function bench(scripted: Partial<KimiWebApi> = {}) {
  return resetPluginBench(scripted);
}

async function bootPlugin(id: string, ...scopes: AppPluginPermissionScope[]) {
  return (await connectPlugin({ id, permissions: { scopes: [...scopes] } })).ctx;
}

const worktreeAt = (wtPath: string, branch: string): AppSession['worktree'] => ({
  path: wtPath,
  branch,
  setup: {
    status: 'ready',
    purpose: 'create',
    request: { sourceBranch: 'main' },
    steps: [],
    commandsRan: 0,
    startedAt: '2026-12-20T00:00:00.000Z',
  },
});

beforeEach(() => {
  bench();
});

afterEach(() => {
  closePluginBench();
});

describe('workspace:files and workspace:git sandboxed read-only capabilities', () => {
  it('lists and reads files with workspace:files, queries Git status with workspace:git, and blocks unauthorized, ../outside, symlink, and .env accesses with PERMISSION_DENIED', async () => {
    const pluginWorkspaceListFiles = vi.fn(async () => ({
      files: ['README.md', 'src/app.ts'],
      truncated: false,
    }));
    const pluginWorkspaceReadText = vi.fn(async (_pluginId: string, input: { path: string }) => {
      if (input.path === '.env' || input.path === 'outside-symlink.ts') {
        throw Object.assign(new Error(`Blocked path: ${input.path}`), { code: 40301, status: 403 });
      }
      return {
        path: input.path,
        content: 'export const ready = true;\n',
        sizeBytes: 27,
      };
    });
    const pluginWorkspaceGitStatus = vi.fn(async () => ({
      cwd: '/work/alpha',
      branch: 'feat/readonly-workspace',
      headSha: '0123456789abcdef0123456789abcdef01234567',
      ahead: 1,
      behind: 0,
      detached: false,
      clean: false,
      entries: [
        { path: 'src/app.ts', status: 'modified', staged: true },
        { path: 'README.md', status: 'modified', staged: false },
      ],
    }));

    bench({
      pluginWorkspaceListFiles,
      pluginWorkspaceReadText,
      pluginWorkspaceGitStatus,
    });

    const unauthorized = await bootPlugin('todo-board', 'workspace:read', 'workspace:all');
    await expect(unauthorized.workspace.listFiles()).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });
    await expect(unauthorized.workspace.readText('src/app.ts')).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });
    await expect(unauthorized.workspace.getGitStatus()).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });
    expect(pluginWorkspaceListFiles).not.toHaveBeenCalled();
    expect(pluginWorkspaceReadText).not.toHaveBeenCalled();
    expect(pluginWorkspaceGitStatus).not.toHaveBeenCalled();

    const explorer = await bootPlugin('workspace-explorer', 'workspace:files', 'workspace:git');
    await expect(
      explorer.workspace.listFiles({ subPath: 'src', glob: '**/*.ts', maxEntries: 500 }),
    ).resolves.toEqual(['README.md', 'src/app.ts']);
    expect(pluginWorkspaceListFiles).toHaveBeenCalledWith('workspace-explorer', {
      workspaceId: 'ws-alpha',
      sessionId: 'here',
      subPath: 'src',
      glob: '**/*.ts',
      maxEntries: 500,
    });

    await expect(explorer.workspace.readText('src/app.ts', { maxBytes: 65536 })).resolves.toBe(
      'export const ready = true;\n',
    );
    expect(pluginWorkspaceReadText).toHaveBeenCalledWith('workspace-explorer', {
      workspaceId: 'ws-alpha',
      sessionId: 'here',
      path: 'src/app.ts',
      maxBytes: 65536,
    });

    for (const badPath of ['../outside/secret.txt', '/etc/passwd', '.git/config', '.env', 'outside-symlink.ts']) {
      await expect(explorer.workspace.readText(badPath)).rejects.toMatchObject({
        code: 'PERMISSION_DENIED',
      });
    }
    await expect(explorer.workspace.listFiles({ subPath: '../outside' })).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });
    expect(diagnosticsOf('workspace-explorer').some((d) => d.kind === 'permission-denied')).toBe(true);

    const gitStatus = await explorer.workspace.getGitStatus();
    expect(gitStatus).toMatchObject({
      branch: 'feat/readonly-workspace',
      headSha: '0123456789abcdef0123456789abcdef01234567',
      entries: [
        { path: 'src/app.ts', status: 'modified', staged: true },
        { path: 'README.md', status: 'modified', staged: false },
      ],
    });
  });
});

describe('rich structured session:read state and incremental events', () => {
  it('exposes modes, worktree, todos, and main + subagent pendingInteractions on getCurrent() / get(), and emits todos.updated and modes.updated', async () => {
    sessionsStore().sessions = [
      sessionRow('here', {
        title: 'Implement explorer',
        cwd: '/work/wt/explorer',
        worktree: worktreeAt('/work/wt/explorer', 'feat/explorer'),
        busy: true,
        mainTurnActive: true,
      }),
      sessionRow('custom-cwd', {
        title: 'Subfolder work',
        cwd: '/work/alpha/packages/sdk',
      }),
    ];
    sessionsStore().activeSessionId = 'here';

    modeStore().planModeBySession = { here: true };
    modeStore().swarmModeBySession = { here: true };
    modeStore().towerModeBySession = { here: false };
    modeStore().thinkingBySession = { here: 'high' };
    permissionsStore().foldDaemonMode('here', 'auto');

    agentStatesStore().setTodos('here', 'main', [
      { title: 'Read contract', status: 'done' },
      { title: 'Add unit tests', status: 'in_progress' },
    ]);

    approvalsStore().setSessionApprovals('here', [
      {
        approvalId: 'appr-main-1',
        sessionId: 'here',
        agentId: 'main',
        toolCallId: 'tc-1',
        toolName: 'Bash',
        action: 'Run test suite',
        display: null,
      },
      {
        approvalId: 'appr-sub-2',
        sessionId: 'here',
        agentId: 'subagent-worker-1',
        toolCallId: 'tc-2',
        toolName: 'Edit',
        action: 'Patch schema',
        display: null,
      },
    ]);
    approvalsStore().setSessionQuestions('here', [
      {
        questionId: 'q-sub-3',
        sessionId: 'here',
        agentId: 'subagent-worker-2',
        questions: [
          {
            id: 'target',
            header: 'Target Scope',
            question: 'Which workspace scope should apply?',
            options: [{ id: 'a', label: 'Current' }],
          },
        ],
      },
    ]);

    const ctx = await bootPlugin('todo-board', 'session:read');
    const events: Array<Record<string, unknown>> = [];
    ctx.session.onEvent((ev: Record<string, unknown>) => events.push(ev));
    await ctx.permissions.contains({});

    const current = await ctx.session.getCurrent();
    expect(current).toMatchObject({
      id: 'here',
      pendingInteraction: 'approval',
      modes: {
        planMode: true,
        permissionMode: 'auto',
        thinking: 'high',
        swarmMode: true,
        towerMode: false,
      },
      worktree: {
        cwd: '/work/wt/explorer',
        workspaceRoot: '/work/alpha',
        isWorktree: true,
        branch: 'feat/explorer',
      },
      todos: [
        { title: 'Read contract', status: 'done' },
        { title: 'Add unit tests', status: 'in_progress' },
      ],
      pendingInteractions: [
        {
          interactionId: 'appr-main-1',
          agentId: 'main',
          kind: 'approval',
          toolName: 'Bash',
          title: 'Run test suite',
        },
        {
          interactionId: 'appr-sub-2',
          agentId: 'subagent-worker-1',
          kind: 'approval',
          toolName: 'Edit',
          title: 'Patch schema',
        },
        {
          interactionId: 'q-sub-3',
          agentId: 'subagent-worker-2',
          kind: 'question',
          toolName: 'AskUserQuestion',
          title: 'Target Scope',
        },
      ],
    });

    const customCwdInfo = await ctx.session.get('custom-cwd');
    expect(customCwdInfo).toMatchObject({
      id: 'custom-cwd',
      worktree: {
        cwd: '/work/alpha/packages/sdk',
        workspaceRoot: '/work/alpha',
        isWorktree: false,
      },
    });

    agentStatesStore().setTodos('here', 'main', [
      { title: 'Read contract', status: 'done' },
      { title: 'Add unit tests', status: 'done' },
    ]);
    await eventually(() =>
      expect(events).toContainEqual(
        expect.objectContaining({
          type: 'todos.updated',
          sessionId: 'here',
          todos: [
            { title: 'Read contract', status: 'done' },
            { title: 'Add unit tests', status: 'done' },
          ],
        }),
      ),
    );

    modeStore().towerModeBySession = { here: true };
    modeStore().swarmModeBySession = { here: false };
    await eventually(() =>
      expect(events).toContainEqual(
        expect.objectContaining({
          type: 'modes.updated',
          sessionId: 'here',
          modes: expect.objectContaining({
            towerMode: true,
            swarmMode: false,
          }),
        }),
      ),
    );
  });
});

describe('session.onEvent delta deduplication and turn.start payload & immediate listTurns visibility', () => {
  it('delivers each message.delta and thinking.delta strictly once even when global and per-session listeners or mid-stream turns snapshots overlap', async () => {
    const ctx = await bootPlugin('todo-board', 'session:read');
    const sharedHits: Array<Record<string, unknown>> = [];
    const sharedListener = (ev: Record<string, unknown>) => {
      if (ev['type'] === 'message.delta' || ev['type'] === 'thinking.delta') {
        sharedHits.push(ev);
      }
    };

    const subGlobal = ctx.session.onEvent(sharedListener);
    const subScoped = ctx.session.onEvent('here', sharedListener);
    await ctx.permissions.contains({});

    const startedTurn = {
      turn_id: 'turn-42',
      ordinal: 1,
      kind: 'agent' as const,
      status: 'running' as const,
      started_at: '2026-12-20T01:00:00.000Z',
      steps: [],
    };
    const thinkStarted: ConversationFrame = {
      type: 'item.started',
      turn_id: 'turn-42',
      item: {
        type: 'reasoning',
        item_id: 'r-1',
        text: 'Step 1',
        status: 'running',
        created_at: '',
        started_at: '',
      },
    };
    const msgStarted: ConversationFrame = {
      type: 'item.started',
      turn_id: 'turn-42',
      item: {
        type: 'assistant_message',
        item_id: 'm-1',
        text: 'Hello',
        status: 'running',
        created_at: '',
      },
    };
    const msgDelta: ConversationFrame = {
      type: 'item.delta',
      turn_id: 'turn-42',
      item_id: 'm-1',
      field: 'text',
      delta: ' world',
    };

    notifyPluginConversationFrame('here', 'main', { type: 'turn.started', turn: startedTurn });
    notifyPluginConversationFrame('here', 'main', thinkStarted);
    notifyPluginConversationFrame('here', 'main', thinkStarted);
    notifyPluginConversationFrame('here', 'main', msgStarted);
    notifyPluginConversationFrame('here', 'main', msgDelta);
    notifyPluginConversationFrame('here', 'main', msgDelta);
    notifyPluginConversationFrame('here', 'main', {
      type: 'turns',
      has_more: false,
      turns: [
        {
          ...startedTurn,
          items: [
            {
              type: 'assistant_message',
              item_id: 'm-1',
              text: 'Hello',
              status: 'running',
              created_at: '',
            },
          ],
        },
      ],
    });
    notifyPluginConversationFrame('here', 'main', {
      type: 'item.ended',
      turn_id: 'turn-42',
      item: {
        type: 'assistant_message',
        item_id: 'm-1',
        text: 'Hello world!',
        status: 'ended',
        created_at: '',
      },
    });

    await eventually(() =>
      expect(sharedHits.filter((e) => e['type'] === 'message.delta')).toHaveLength(3),
    );
    expect(sharedHits.map((e) => [e['type'], e['delta'], e['fullText']])).toEqual([
      ['thinking.delta', 'Step 1', 'Step 1'],
      ['message.delta', 'Hello', 'Hello'],
      ['message.delta', ' world', 'Hello world'],
      ['message.delta', '!', 'Hello world!'],
    ]);

    subGlobal.dispose();
    subScoped.dispose();
  });

  it('attaches userText and turnId on turn.start and exposes the newly started turn immediately in listTurns without polling', async () => {
    const serverTurns: ConversationTurn[] = [];
    const getAgentTurns = vi.fn(async () => ({
      turns: [...serverTurns],
      hasMore: false,
    }));
    bench({ getAgentTurns });

    const ctx = await bootPlugin('todo-board', 'session:read');
    let observedTurnStart: Record<string, unknown> | null = null;
    let turnsAtTurnStart: Array<Record<string, unknown>> | null = null;

    ctx.session.onEvent('here', async (ev: Record<string, unknown>) => {
      if (ev['type'] === 'turn.start') {
        observedTurnStart = ev;
        turnsAtTurnStart = await ctx.session.listTurns({ sessionId: 'here' });
      }
    });
    await ctx.permissions.contains({});

    promptStore().addOptimisticMessage('here', {
      id: 'opt-1',
      role: 'user',
      createdAt: '2026-12-20T02:00:00.000Z',
      content: [{ type: 'text', text: 'Inspect workspace diagnostics and summarize' }],
      metadata: { 'kimiWeb.promptId': 'prompt-77' },
    });
    sessionsStore().updateSession('here', (s) => ({ ...s, busy: true, mainTurnActive: true }));

    await eventually(() => expect(turnsAtTurnStart).not.toBeNull());
    expect(observedTurnStart).toMatchObject({
      type: 'turn.start',
      sessionId: 'here',
      userText: 'Inspect workspace diagnostics and summarize',
      turnId: expect.any(String),
      data: {
        userText: 'Inspect workspace diagnostics and summarize',
        turnId: expect.any(String),
      },
    });
    expect(turnsAtTurnStart).toHaveLength(1);
    expect(turnsAtTurnStart![0]).toMatchObject({
      turn_id: observedTurnStart!['turnId'],
      status: 'running',
      kind: 'agent',
      items: [
        expect.objectContaining({
          type: 'user_message',
          text: 'Inspect workspace diagnostics and summarize',
        }),
      ],
    });
  });
});
