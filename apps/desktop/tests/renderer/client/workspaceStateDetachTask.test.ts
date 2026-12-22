import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KimiEventConnection, SessionTask, TaskCommandResult } from '../../../src/renderer/core/api';
import { useTaskActions } from '../../../src/renderer/client/composables/useTaskActions';
import { setEventConn } from '../../../src/renderer/client/stores/connection';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { tasksStore } from '../../../src/renderer/client/stores/tasks';
import { warningsStore } from '../../../src/renderer/client/stores/warnings';

const connection = {
  backgroundTask: vi.fn<KimiEventConnection['backgroundTask']>(),
};

const pushOperationFailure = vi.spyOn(warningsStore(), 'pushOperationFailure');

beforeEach(() => {
  connection.backgroundTask.mockReset().mockResolvedValue({ code: 0 });
  pushOperationFailure.mockReset();
  sessionsStore().setActiveSessionId('s1');
  tasksStore().resetTasks();
  setEventConn(connection as unknown as KimiEventConnection);
});

afterEach(() => {
  setEventConn(null);
});

function shell(taskId: string, overrides: Partial<SessionTask>): SessionTask {
  return { taskId, kind: 'shell', state: 'running', detached: false, ...overrides };
}

describe('detachTask', () => {
  it('moves the running foreground task of the tool call to the background', async () => {
    tasksStore().replaceRunningTasks('s1', 'main', [
      shell('other-task', { parentToolCallId: 'other-call' }),
      shell('bash-1', { parentToolCallId: 'call-1' }),
    ]);

    await useTaskActions().detachTask('call-1');

    expect(connection.backgroundTask).toHaveBeenCalledExactlyOnceWith('s1', 'main', 'bash-1');
    expect(tasksStore().pendingTaskDetachments['call-1']).toBeUndefined();
  });

  it('does nothing when no running foreground task matches the tool call', async () => {
    tasksStore().upsertTask('s1', 'main', shell('bash-1', { parentToolCallId: 'call-1', state: 'completed' }));
    tasksStore().upsertTask('s1', 'main', shell('bash-3', { parentToolCallId: 'call-3', detached: true }));

    const { detachTask } = useTaskActions();
    await detachTask('call-1');
    await detachTask('call-3');
    await detachTask('call-unknown');

    expect(connection.backgroundTask).not.toHaveBeenCalled();
    expect(pushOperationFailure).not.toHaveBeenCalled();
  });

  it('drops a duplicate detach while the first is still in flight', async () => {
    tasksStore().upsertTask('s1', 'main', shell('bash-1', { parentToolCallId: 'call-1' }));
    let resolveDetach!: (value: TaskCommandResult) => void;
    connection.backgroundTask.mockReturnValue(new Promise((resolve) => { resolveDetach = resolve; }));

    const { detachTask } = useTaskActions();
    const first = detachTask('call-1');
    await detachTask('call-1');
    expect(connection.backgroundTask).toHaveBeenCalledOnce();

    resolveDetach({ code: 0 });
    await first;
  });

  it('stays silent when the task is already gone (40406) and reports other failures', async () => {
    tasksStore().upsertTask('s1', 'main', shell('bash-1', { parentToolCallId: 'call-1' }));
    const { detachTask } = useTaskActions();
    connection.backgroundTask.mockResolvedValueOnce({ code: 40406, msg: 'task not found' });
    await detachTask('call-1');
    expect(pushOperationFailure).not.toHaveBeenCalled();

    connection.backgroundTask.mockRejectedValueOnce(new Error('WebSocket closed'));
    await detachTask('call-1');
    expect(pushOperationFailure).toHaveBeenCalledOnce();
  });

  it('keeps a post-reset detach pending when the pre-reset detach settles', async () => {
    tasksStore().upsertTask('s1', 'main', shell('bash-1', { parentToolCallId: 'call-1' }));
    let resolveFirst!: (value: TaskCommandResult) => void;
    let resolveSecond!: (value: TaskCommandResult) => void;
    connection.backgroundTask
      .mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }))
      .mockReturnValueOnce(new Promise((resolve) => { resolveSecond = resolve; }));
    const { detachTask } = useTaskActions();

    const first = detachTask('call-1');
    tasksStore().$resetSession('s1');
    tasksStore().upsertTask('s1', 'main', shell('bash-1', { parentToolCallId: 'call-1' }));
    const second = detachTask('call-1');

    resolveFirst({ code: 0 });
    await first;

    expect(tasksStore().pendingTaskDetachments['call-1']).toBe(true);
    await detachTask('call-1');
    expect(connection.backgroundTask).toHaveBeenCalledTimes(2);

    resolveSecond({ code: 0 });
    await second;
    expect(tasksStore().pendingTaskDetachments['call-1']).toBeUndefined();
  });
});

describe('task list replacement', () => {
  it('keeps ended tasks it knows, drops running ones the list no longer has, and adds the rest', () => {
    tasksStore().upsertTask('s1', 'main', shell('done', { state: 'completed', detached: true }));
    tasksStore().upsertTask('s1', 'main', shell('vanished', { detached: true }));
    tasksStore().upsertTask('s1', 'main', shell('kept', { detached: true }));

    tasksStore().replaceRunningTasks('s1', 'main', [
      shell('kept', { detached: true, command: 'sleep 60' }),
      shell('new', {}),
    ]);

    expect(tasksStore().tasksOf('s1', 'main').map((task) => [task.taskId, task.state, task.command])).toEqual([
      ['done', 'completed', undefined],
      ['kept', 'running', 'sleep 60'],
      ['new', 'running', undefined],
    ]);
    expect(tasksStore().tasksOf('s1', 'agent-1')).toEqual([]);
  });
});
