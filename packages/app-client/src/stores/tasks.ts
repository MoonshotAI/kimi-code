import { ref } from 'vue';
import { defineStore } from 'pinia';
import type { SessionTask } from '@moonshot-ai/app-core/api';
import { shallowEqualRecord } from '@moonshot-ai/app-core/api';
import { clientPinia } from './pinia';

const NO_TASKS: readonly SessionTask[] = Object.freeze([]);

export const useTasksStore = defineStore('kimi.tasks', () => {
  const tasksBySession = ref<Record<string, Record<string, readonly SessionTask[]>>>({});
  const pendingTaskCancellations = ref<Record<string, true>>({});
  const pendingTaskDetachments = ref<Record<string, true>>({});
  const actionGenerationBySession = new Map<string, number>();

  function actionGeneration(sessionId: string): number {
    return actionGenerationBySession.get(sessionId) ?? 0;
  }

  function tasksOf(sessionId: string, agentId: string): readonly SessionTask[] {
    return tasksBySession.value[sessionId]?.[agentId] ?? NO_TASKS;
  }

  function setTasks(sessionId: string, agentId: string, tasks: readonly SessionTask[]): void {
    const agents = tasksBySession.value[sessionId];
    if (agents === undefined) tasksBySession.value[sessionId] = { [agentId]: tasks };
    else agents[agentId] = tasks;
  }

  function replaceRunningTasks(sessionId: string, agentId: string, running: readonly SessionTask[]): void {
    const listed = new Set(running.map((task) => task.taskId));
    const ended = tasksOf(sessionId, agentId).filter(
      (task) => task.state !== 'running' && !listed.has(task.taskId),
    );
    setTasks(sessionId, agentId, [...ended, ...running]);
  }

  function upsertTask(sessionId: string, agentId: string, task: SessionTask): void {
    const tasks = tasksOf(sessionId, agentId);
    const index = tasks.findIndex((existing) => existing.taskId === task.taskId);
    if (index !== -1 && shallowEqualRecord<unknown>({ ...tasks[index]! }, { ...task })) return;
    setTasks(
      sessionId,
      agentId,
      index === -1 ? [...tasks, task] : tasks.map((existing, i) => (i === index ? task : existing)),
    );
  }

  function $resetSession(sessionId: string): void {
    actionGenerationBySession.set(sessionId, actionGeneration(sessionId) + 1);
    const sessionTasks = Object.values(tasksBySession.value[sessionId] ?? {}).flat();
    const taskIds = new Set(sessionTasks.map((task) => task.taskId));
    const toolCallIds = new Set(
      sessionTasks
        .map((task) => task.parentToolCallId)
        .filter((id): id is string => id !== undefined),
    );
    for (const id of Object.keys(pendingTaskCancellations.value)) {
      if (taskIds.has(id)) delete pendingTaskCancellations.value[id];
    }
    for (const id of Object.keys(pendingTaskDetachments.value)) {
      if (toolCallIds.has(id)) delete pendingTaskDetachments.value[id];
    }
    delete tasksBySession.value[sessionId];
  }

  function resetTasks(): void {
    tasksBySession.value = {};
    pendingTaskCancellations.value = {};
    pendingTaskDetachments.value = {};
  }

  return {
    tasksBySession,
    pendingTaskCancellations,
    pendingTaskDetachments,
    tasksOf,
    replaceRunningTasks,
    upsertTask,
    actionGeneration,
    $resetSession,
    resetTasks,
  };
});

export function tasksStore() {
  return useTasksStore(clientPinia);
}
