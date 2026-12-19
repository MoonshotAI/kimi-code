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
  const pendingCancellationSessionById = new Map<string, string>();
  const pendingDetachmentSessionById = new Map<string, string>();

  function actionGeneration(sessionId: string): number {
    return actionGenerationBySession.get(sessionId) ?? 0;
  }

  function beginTaskCancellation(sessionId: string, taskId: string): boolean {
    if (pendingTaskCancellations.value[taskId]) return false;
    pendingTaskCancellations.value[taskId] = true;
    pendingCancellationSessionById.set(taskId, sessionId);
    return true;
  }

  function endTaskCancellation(taskId: string): void {
    delete pendingTaskCancellations.value[taskId];
    pendingCancellationSessionById.delete(taskId);
  }

  function beginTaskDetachment(sessionId: string, toolCallId: string): boolean {
    if (pendingTaskDetachments.value[toolCallId]) return false;
    pendingTaskDetachments.value[toolCallId] = true;
    pendingDetachmentSessionById.set(toolCallId, sessionId);
    return true;
  }

  function endTaskDetachment(toolCallId: string): void {
    delete pendingTaskDetachments.value[toolCallId];
    pendingDetachmentSessionById.delete(toolCallId);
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
    for (const [taskId, owner] of pendingCancellationSessionById) {
      if (owner === sessionId) endTaskCancellation(taskId);
    }
    for (const [toolCallId, owner] of pendingDetachmentSessionById) {
      if (owner === sessionId) endTaskDetachment(toolCallId);
    }
    delete tasksBySession.value[sessionId];
  }

  function resetTasks(): void {
    tasksBySession.value = {};
    pendingTaskCancellations.value = {};
    pendingTaskDetachments.value = {};
    pendingCancellationSessionById.clear();
    pendingDetachmentSessionById.clear();
    actionGenerationBySession.clear();
  }

  return {
    tasksBySession,
    pendingTaskCancellations,
    pendingTaskDetachments,
    tasksOf,
    replaceRunningTasks,
    upsertTask,
    actionGeneration,
    beginTaskCancellation,
    endTaskCancellation,
    beginTaskDetachment,
    endTaskDetachment,
    $resetSession,
    resetTasks,
  };
});

export function tasksStore() {
  return useTasksStore(clientPinia);
}
