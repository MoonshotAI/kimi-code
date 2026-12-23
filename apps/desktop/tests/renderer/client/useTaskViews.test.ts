import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { SessionTask } from '../../../src/renderer/core/api';
import type { ConversationTurn } from '../../../src/renderer/core/conversation';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { setConversationHooks, useConversations } from '../../../src/renderer/client/composables/useConversations';
import { useSideChat } from '../../../src/renderer/client/composables/useSideChat';
import { useTaskViews } from '../../../src/renderer/client/composables/useTaskViews';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { tasksStore } from '../../../src/renderer/client/stores/tasks';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';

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
