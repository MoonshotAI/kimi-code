import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KimiEventConnection, TaskCommandResult } from '../../../src/renderer/core/api';
import { useTaskActions } from '../../../src/renderer/client/composables/useTaskActions';
import { setEventConn } from '../../../src/renderer/client/stores/connection';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { tasksStore } from '../../../src/renderer/client/stores/tasks';
import { warningsStore } from '../../../src/renderer/client/stores/warnings';

const connection = {
  stopTask: vi.fn<KimiEventConnection['stopTask']>(),
};

const pushOperationFailure = vi.spyOn(warningsStore(), 'pushOperationFailure');

beforeEach(() => {
  connection.stopTask.mockReset().mockResolvedValue({ code: 0 });
  pushOperationFailure.mockReset();
  sessionsStore().setActiveSessionId('s1');
  tasksStore().resetTasks();
  setEventConn(connection as unknown as KimiEventConnection);
});

afterEach(() => {
  setEventConn(null);
});

describe('cancelTask', () => {
  it('stops the task over the event connection and leaves its state to the task frames', async () => {
    tasksStore().upsertTask('s1', 'main', { taskId: 'bash-1', kind: 'shell', state: 'running', detached: true });

    await useTaskActions().cancelTask('bash-1');

    expect(connection.stopTask).toHaveBeenCalledExactlyOnceWith('s1', 'main', 'bash-1');
    expect(tasksStore().tasksOf('s1', 'main')[0]?.state).toBe('running');
    expect(tasksStore().pendingTaskCancellations['bash-1']).toBeUndefined();
  });

  it('drops a duplicate cancel while the first is still in flight', async () => {
    let resolveStop!: (value: TaskCommandResult) => void;
    connection.stopTask.mockReturnValue(new Promise((resolve) => { resolveStop = resolve; }));

    const { cancelTask } = useTaskActions();
    const first = cancelTask('bash-1');
    await cancelTask('bash-1');
    expect(connection.stopTask).toHaveBeenCalledOnce();

    resolveStop({ code: 0 });
    await first;
  });

  it('stays silent when the task is already gone (40406)', async () => {
    connection.stopTask.mockResolvedValue({ code: 40406, msg: 'task not found' });

    await useTaskActions().cancelTask('bash-1');

    expect(pushOperationFailure).not.toHaveBeenCalled();
  });

  it('reports other replies, transport failures and a missing connection', async () => {
    const { cancelTask } = useTaskActions();
    connection.stopTask.mockResolvedValueOnce({ code: 50001, msg: 'internal error' });
    await cancelTask('bash-1');
    connection.stopTask.mockRejectedValueOnce(new Error('WebSocket closed'));
    await cancelTask('bash-1');
    setEventConn(null);
    await cancelTask('bash-1');

    expect(pushOperationFailure).toHaveBeenCalledTimes(3);
    expect(pushOperationFailure.mock.calls.map(([, err]) => (err as Error).message)).toEqual([
      'internal error',
      'WebSocket closed',
      'WebSocket is not connected',
    ]);
  });

  it('keeps a post-reset cancel pending when the pre-reset cancel settles', async () => {
    tasksStore().upsertTask('s1', 'main', { taskId: 'bash-1', kind: 'shell', state: 'running', detached: true });
    let resolveFirst!: (value: TaskCommandResult) => void;
    let resolveSecond!: (value: TaskCommandResult) => void;
    connection.stopTask
      .mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }))
      .mockReturnValueOnce(new Promise((resolve) => { resolveSecond = resolve; }));
    const { cancelTask } = useTaskActions();

    const first = cancelTask('bash-1');
    tasksStore().$resetSession('s1');
    tasksStore().upsertTask('s1', 'main', { taskId: 'bash-1', kind: 'shell', state: 'running', detached: true });
    const second = cancelTask('bash-1');

    resolveFirst({ code: 0 });
    await first;

    expect(tasksStore().pendingTaskCancellations['bash-1']).toBe(true);
    await cancelTask('bash-1');
    expect(connection.stopTask).toHaveBeenCalledTimes(2);

    resolveSecond({ code: 0 });
    await second;
    expect(tasksStore().pendingTaskCancellations['bash-1']).toBeUndefined();
  });
});
