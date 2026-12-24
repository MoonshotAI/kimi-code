import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SessionTask } from '../../../src/renderer/core/api';
import type { ConversationTurn } from '../../../src/renderer/core/conversation';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { setConversationHooks, useConversations } from '../../../src/renderer/client/composables/useConversations';
import { useSideChat } from '../../../src/renderer/client/composables/useSideChat';
import { useTaskViews } from '../../../src/renderer/client/composables/useTaskViews';
import { sessionRuntimeStore } from '../../../src/renderer/client/stores/sessionRuntime';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { tasksStore } from '../../../src/renderer/client/stores/tasks';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { createKimiI18n } from '../../../src/renderer/i18n';

const AT = '2026-01-01T00:00:00.000Z';
const SID = 's1';

function turnWithBash(taskId: string, command: string): ConversationTurn {
  return {
    turn_id: 't0',
    ordinal: 0,
    turn_number: 1,
    kind: 'agent',
    status: 'ended',
    outcome: 'completed',
    started_at: AT,
    steps: [],
    items: [
      { type: 'tool_call', item_id: 'call-1', status: 'ended', created_at: AT, name: 'Bash', input: { command }, task_id: taskId, started_at: AT },
    ],
  };
}

function turnWithAgents(calls: Array<{ id: string; name: string; input: Record<string, unknown> }>): ConversationTurn {
  return {
    ...turnWithBash('unused', 'true'),
    items: calls.map(({ id, name, input }) => ({
      type: 'tool_call' as const, item_id: id, status: 'running' as const, created_at: AT, name, input, started_at: AT,
    })),
  };
}

function subagent(taskId: string, extra: Partial<SessionTask> = {}): SessionTask {
  return { taskId, kind: 'subagent', state: 'running', detached: false, description: taskId, agentId: `agent-${taskId}`, startedAt: AT, ...extra };
}

const tasks: SessionTask[] = [
  { taskId: 'build', kind: 'shell', state: 'completed', detached: true, description: 'build', startedAt: AT, endedAt: '2026-01-01T00:00:05.000Z' },
  { taskId: 'btw', kind: 'subagent', state: 'running', detached: true, description: 'side question', agentId: 'agent-btw', startedAt: AT },
];

beforeEach(() => {
  initClientApi(createFakeKimiWebApi({}));
  setKimiClientDeps({ t: (key) => key });
  setConversationHooks({ connection: () => null });
});

afterEach(() => {
  vi.useRealTimers();
  sessionRuntimeStore().$resetSession(SID);
  useSideChat().clearSideChatForSession(SID);
  useConversations().mainConversations.forget(SID);
  tasksStore().resetTasks();
  sessionsStore().setActiveSessionId(undefined);
  setConversationHooks(null);
  resetClientApi();
  resetKimiClientDeps();
});

describe('useTaskViews', () => {
  it('lists the open session tasks with commands from its transcript and hides open side chat rows', () => {
    sessionsStore().setActiveSessionId(SID);
    const { mainConversations } = useConversations();
    mainConversations.activate(SID, 'main');
    mainConversations.handleFrame(SID, 'main', { type: 'turns', turns: [turnWithBash('build', 'pnpm build')], has_more: false });
    for (const task of tasks) tasksStore().upsertTask(SID, 'main', task);
    useSideChat().restoreSideChatTarget(SID, { agentId: 'agent-btw', seq: 1 });
    const { activeAppTasks, tasks: rows, findBashCommandForTask } = useTaskViews();

    expect(activeAppTasks.value.map((task) => task.id)).toEqual(['build']);
    expect(rows.value).toMatchObject([{ id: 'build', kind: 'bash', state: 'done', meta: '$ pnpm build', timing: 'tasks.timingDone' }]);
    expect(findBashCommandForTask(activeAppTasks.value[0]!)).toBe('pnpm build');
    expect(useTaskViews()).toBe(useTaskViews());
  });

  it('tells what each subagent was asked and how long it has been working', () => {
    vi.useFakeTimers({ now: new Date('2026-01-01T00:02:05.000Z') });
    const i18n = createKimiI18n({ locale: 'en' });
    setKimiClientDeps({ t: (key, params) => i18n.global.t(key, params ?? {}) });
    sessionsStore().setActiveSessionId(SID);
    const { mainConversations } = useConversations();
    mainConversations.activate(SID, 'main');
    mainConversations.handleFrame(SID, 'main', {
      type: 'turns',
      turns: [turnWithAgents([
        { id: 'call-one', name: 'Agent', input: { prompt: 'Read the changelog' } },
        { id: 'call-swarm', name: 'AgentSwarm', input: { items: ['Check Windows', 'Check Linux'] } },
        { id: 'call-empty', name: 'AgentSwarm', input: { items: [] } },
      ])],
      has_more: false,
    });
    for (const task of [
      subagent('one', { parentToolCallId: 'call-one' }),
      subagent('linux', { parentToolCallId: 'call-swarm', swarmIndex: 1, state: 'completed', endedAt: '2026-01-01T00:01:10.000Z' }),
      subagent('windows', { parentToolCallId: 'call-swarm', swarmIndex: 0, state: 'failed', startedAt: undefined }),
      subagent('unknown', { parentToolCallId: 'call-empty', state: 'killed', startedAt: undefined }),
      subagent('loose'),
    ]) tasksStore().upsertTask(SID, 'main', task);
    const { tasks: rows, swarmMembersByToolCallId } = useTaskViews();

    expect(rows.value.map(({ id, meta, state, timing }) => ({ id, meta, state, timing }))).toEqual([
      { id: 'one', meta: 'Read the changelog', state: 'run', timing: 'Running · 2:05' },
      { id: 'linux', meta: 'Check Linux', state: 'done', timing: 'Done · 1m 10s' },
      { id: 'windows', meta: 'Check Windows', state: 'fail', timing: 'failed' },
      { id: 'unknown', meta: undefined, state: 'cancelled', timing: 'cancelled' },
      { id: 'loose', meta: undefined, state: 'run', timing: 'Running · 2:05' },
    ]);
    expect([...swarmMembersByToolCallId.value].map(([call, members]) => [call, members.map((member) => member.id)])).toEqual([
      ['call-one', ['one']],
      ['call-swarm', ['windows', 'linux']],
      ['call-empty', ['unknown']],
    ]);
  });

  it('lists running subagents before the conversation that started them has been read', () => {
    sessionsStore().setActiveSessionId(SID);
    tasksStore().upsertTask(SID, 'main', subagent('early', { parentToolCallId: 'call-one' }));
    expect(useTaskViews().tasks.value).toMatchObject([{ id: 'early', name: 'early', state: 'run', meta: undefined }]);
  });

  it('numbers background subagents in the order they started and keeps the number for later ones', () => {
    vi.useFakeTimers({ now: new Date('2026-01-01T00:02:05.000Z') });
    sessionsStore().setActiveSessionId(SID);
    const { tasks: rows } = useTaskViews();
    const numbers = () => Object.fromEntries(rows.value.map((row) => [row.id, row.swarmIndex]));
    tasksStore().upsertTask(SID, 'main', subagent('second', { detached: true, startedAt: '2026-01-01T00:00:30.000Z' }));
    tasksStore().upsertTask(SID, 'main', subagent('first', { detached: true, startedAt: '2026-01-01T00:00:10.000Z' }));
    tasksStore().upsertTask(SID, 'main', subagent('inline'));
    expect(numbers()).toEqual({ first: 0, second: 1, inline: undefined });

    tasksStore().upsertTask(SID, 'main', subagent('earlier-but-late-news', { detached: true, startedAt: '2026-01-01T00:00:05.000Z' }));
    expect(numbers()).toEqual({ first: 0, second: 1, inline: undefined, 'earlier-but-late-news': 2 });
  });
});
