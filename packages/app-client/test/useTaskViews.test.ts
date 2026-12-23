import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { SessionTask } from '@moonshot-ai/app-core/api';
import type { ConversationTurn } from '@moonshot-ai/app-core/conversation';
import { initClientApi, resetClientApi } from '../src/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../src/client/deps';
import { setConversationHooks, useConversations } from '../src/composables/useConversations';
import { useSideChat } from '../src/composables/useSideChat';
import { useTaskViews } from '../src/composables/useTaskViews';
import { sessionsStore } from '../src/stores/sessions';
import { tasksStore } from '../src/stores/tasks';
import { createFakeKimiWebApi } from '../src/testing/fakeKimiWebApi';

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
});

describe('dock task rows for background swarms', () => {
  it('keeps batch pseudo-tasks and member rows out of dock while exposing swarm members with restored states', () => {
    sessionsStore().setActiveSessionId(SID);
    useConversations().mainConversations.activate(SID, 'main');
    const swarmTasks: SessionTask[] = [
      { taskId: 'agentswarm-batch', kind: 'subagent', state: 'running', detached: true, description: 'Ship batch', startedAt: AT },
      { taskId: 'agent-member-1', agentId: 'agent-member-1', kind: 'subagent', state: 'completed', detached: true, description: 'Member one', parentToolCallId: 'call-swarm-ui', swarmIndex: 1, resultSummary: 'Restored summary', startedAt: AT, endedAt: AT },
    ];
    for (const task of swarmTasks) tasksStore().upsertTask(SID, 'main', task);
    const { tasks: rows, swarmMembersByToolCallId } = useTaskViews();

    expect(rows.value.map((row) => row.id)).toEqual([]);
    const members = swarmMembersByToolCallId.value.get('call-swarm-ui') ?? [];
    expect(members.map((m) => [m.agentId, m.phase, m.text])).toEqual([
      ['agent-member-1', 'completed', 'Restored summary'],
    ]);
  });
});
