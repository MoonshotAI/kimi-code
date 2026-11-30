import type { KimiEventConnection, TaskCommandResult } from '@moonshot-ai/app-core/api';
import { getEventConn } from '../stores/connection';
import { sessionsStore } from '../stores/sessions';
import { tasksStore } from '../stores/tasks';
import { warningsStore } from '../stores/warnings';

const MAIN_AGENT_ID = 'main';
const TASK_NOT_FOUND_CODE = 40406;

async function runTaskCommand(
  operation: 'cancelTask' | 'detachTask',
  sessionId: string,
  send: (connection: KimiEventConnection) => Promise<TaskCommandResult>,
): Promise<void> {
  try {
    const connection = getEventConn();
    if (connection === null) throw new Error('WebSocket is not connected');
    const result = await send(connection);
    if (result.code === 0 || result.code === TASK_NOT_FOUND_CODE) return;
    warningsStore().pushOperationFailure(operation, new Error(result.msg ?? `code ${result.code}`), {
      sessionId,
    });
  } catch (err) {
    warningsStore().pushOperationFailure(operation, err, { sessionId });
  }
}

export function useTaskActions() {
  const tasks = tasksStore();

  async function cancelTask(taskId: string): Promise<void> {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return;
    if (tasks.pendingTaskCancellations[taskId]) return;
    const generation = tasks.actionGeneration(sid);
    tasks.pendingTaskCancellations[taskId] = true;
    try {
      await runTaskCommand('cancelTask', sid, (connection) =>
        connection.stopTask(sid, MAIN_AGENT_ID, taskId),
      );
    } finally {
      if (tasks.actionGeneration(sid) === generation) {
        delete tasks.pendingTaskCancellations[taskId];
      }
    }
  }

  async function detachTask(toolCallId: string): Promise<void> {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return;
    if (tasks.pendingTaskDetachments[toolCallId]) return;
    const target = tasks.tasksOf(sid, MAIN_AGENT_ID).find(
      (task) => task.parentToolCallId === toolCallId && task.state === 'running' && !task.detached,
    );
    if (target === undefined) return;
    const generation = tasks.actionGeneration(sid);
    tasks.pendingTaskDetachments[toolCallId] = true;
    try {
      await runTaskCommand('detachTask', sid, (connection) =>
        connection.backgroundTask(sid, MAIN_AGENT_ID, target.taskId),
      );
    } finally {
      if (tasks.actionGeneration(sid) === generation) {
        delete tasks.pendingTaskDetachments[toolCallId];
      }
    }
  }

  return {
    cancelTask,
    detachTask,
  };
}
