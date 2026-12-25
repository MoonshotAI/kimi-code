import { computed, ref, toRaw } from 'vue';
import { defineStore } from 'pinia';
import type {
  AppMainFolderUser,
  AppMessage,
  AppPendingProjectMessage,
  AppProjectColor,
  AppProjectDetail,
  AppProjectIconId,
  AppProjectSummary,
  AppProjectThread,
  AppProjectUsage,
  AppProjectDailyUsage,
  AppQueuedInput,
  SessionThreadsSnapshot,
} from '../../core/api';
import type { ChatTurn } from '../../core/client/types';
import { dropRemovedThreads } from '../composables/useProjectPane';
import { clientPinia } from './pinia';
import { projectNewsStore } from './projectNews';

export interface SidebarProject {
  id: string;
  name: string;
  icon?: AppProjectIconId;
  color?: AppProjectColor;
  waiting: number;
  recentFinishes: AppProjectSummary['recentFinishes'];
  createdAt: string;
  lastActivityAt: string;
  archived: boolean;
  coordinatorSessionId?: string;
}

export interface LoadOptions {
  background?: boolean;
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (record[key] === undefined) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

export function projectThreadKey(sessionId: string, agentId: string): string {
  return `${sessionId}:${agentId}`;
}

export const useProjectsStore = defineStore('kimi.projects', () => {
  const projects = ref<AppProjectSummary[]>([]);
  const listLoaded = ref(false);
  const listLoading = ref(false);
  const detailById = ref<Record<string, AppProjectDetail>>({});
  const detailLoadingById = ref<Record<string, boolean>>({});
  const threadsBySession = ref<Record<string, AppProjectThread[]>>({});
  const threadsLoadingBySession = ref<Record<string, boolean>>({});
  const pendingMessagesBySession = ref<Record<string, AppPendingProjectMessage[]>>({});
  const threadQueueByKey = ref<Record<string, readonly AppQueuedInput[]>>({});
  const optimisticThreadPromptsByKey = ref<Record<string, AppMessage[]>>({});

  const usageById = ref<Record<string, AppProjectUsage>>({});
  const dailyUsageById = ref<Record<string, AppProjectDailyUsage>>({});
  const mainFolderUsersBySession = ref<Record<string, AppMainFolderUser[]>>({});
  const loadErrorById = ref<Record<string, string>>({});

  const sidebarProjects = computed<SidebarProject[]>(() =>
    projects.value.map((project) => ({
      id: project.id,
      name: project.name,
      icon: project.icon,
      color: project.color,
      waiting: project.threadCounts?.waitingOnYou ?? 0,
      recentFinishes: project.recentFinishes,
      createdAt: project.createdAt,
      lastActivityAt: project.lastActivityAt,
      archived: project.archivedAt !== undefined,
      coordinatorSessionId: project.coordinatorSessionId,
    })),
  );

  function storeSummary(source: AppProjectSummary | AppProjectDetail): void {
    const { instructions: _i, memory: _m, outputs: _o, roles: _r, paths: _p, ...rest } =
      source as AppProjectDetail;
    const known = projects.value.find((item) => item.id === rest.id);
    const summary = { ...rest, threadCounts: rest.threadCounts ?? known?.threadCounts };
    projects.value = known !== undefined
      ? projects.value.map((item) => (item.id === summary.id ? summary : item))
      : [summary, ...projects.value];
  }

  function setProjectList(list: AppProjectSummary[]): void {
    projects.value = list;
    listLoaded.value = true;
  }

  function setListLoading(loading: boolean): void {
    listLoading.value = loading;
  }

  function setDetailLoading(projectId: string, loading: boolean): void {
    detailLoadingById.value = loading
      ? { ...detailLoadingById.value, [projectId]: true }
      : without(detailLoadingById.value, projectId);
  }

  function storeDetail(projectId: string, detail: AppProjectDetail): void {
    detailById.value = { ...detailById.value, [projectId]: detail };
    loadErrorById.value = without(loadErrorById.value, projectId);
    storeSummary(detail);
  }

  function setLoadError(projectId: string, message: string): void {
    loadErrorById.value = { ...loadErrorById.value, [projectId]: message };
  }

  function setUsage(projectId: string, usage: AppProjectUsage): void {
    usageById.value = { ...usageById.value, [projectId]: usage };
  }

  function setDailyUsage(projectId: string, daily: AppProjectDailyUsage): void {
    dailyUsageById.value = { ...dailyUsageById.value, [projectId]: daily };
  }

  function upsertSummary(summary: AppProjectSummary): void {
    storeSummary(summary);
    const detail = detailById.value[summary.id];
    if (detail === undefined) return;
    const { instructions, memory, outputs, pins, roles, paths } = detail;
    detailById.value = {
      ...detailById.value,
      [summary.id]: { ...summary, instructions, memory, outputs, pins, roles, paths },
    };
  }

  function setDetail(detail: AppProjectDetail): void {
    detailById.value = { ...detailById.value, [detail.id]: detail };
    storeSummary(detail);
  }

  function removeProjectLocal(projectId: string): void {
    projects.value = projects.value.filter((item) => item.id !== projectId);
    detailById.value = without(detailById.value, projectId);
    usageById.value = without(usageById.value, projectId);
    dailyUsageById.value = without(dailyUsageById.value, projectId);
    loadErrorById.value = without(loadErrorById.value, projectId);
  }

  function patchDetail(
    projectId: string,
    patch: (detail: AppProjectDetail) => Partial<AppProjectDetail>,
  ): void {
    const detail = detailById.value[projectId];
    if (detail === undefined) return;
    detailById.value = { ...detailById.value, [projectId]: { ...detail, ...patch(detail) } };
  }

  function threadsFor(sessionId: string | undefined): readonly AppProjectThread[] {
    if (!sessionId) return [];
    return threadsBySession.value[sessionId] ?? [];
  }

  function setSessionThreads(sessionId: string, threads: AppProjectThread[]): void {
    const previous = threadsBySession.value[sessionId];
    const known = previous === undefined ? undefined : new Set(toRaw(previous).map((thread) => thread.id));
    projectNewsStore().markDoneSeen(threads);
    threadsBySession.value = { ...threadsBySession.value, [sessionId]: threads };
    const listed = new Set(threads.map((thread) => thread.id));
    dropRemovedThreads(
      sessionId,
      (threadId) =>
        listed.has(threadId) || (known !== undefined && !known.has(threadId)),
    );
  }

  function pendingMessagesFor(sessionId: string | undefined): readonly AppPendingProjectMessage[] {
    if (!sessionId) return [];
    return pendingMessagesBySession.value[sessionId] ?? [];
  }

  function setSessionPendingMessages(
    sessionId: string,
    pendingMessages: AppPendingProjectMessage[],
  ): void {
    pendingMessagesBySession.value = {
      ...pendingMessagesBySession.value,
      [sessionId]: pendingMessages,
    };
  }

  function storeThreadsSnapshot(sessionId: string, snapshot: SessionThreadsSnapshot): void {
    setSessionThreads(sessionId, snapshot.threads);
    setSessionPendingMessages(sessionId, snapshot.pendingMessages);
    mainFolderUsersBySession.value = {
      ...mainFolderUsersBySession.value,
      [sessionId]: snapshot.mainFolderUsers ?? [],
    };
  }

  function setThreadsLoading(sessionId: string, loading: boolean): void {
    threadsLoadingBySession.value = loading
      ? { ...threadsLoadingBySession.value, [sessionId]: true }
      : without(threadsLoadingBySession.value, sessionId);
  }

  function upsertThreads(sessionId: string, threads: readonly AppProjectThread[]): void {
    const existing = toRaw(threadsBySession.value)[sessionId];
    if (existing === undefined || threads.length === 0) return;
    const incoming = new Map(threads.map((thread) => [thread.id, thread]));
    const next = existing.map((item) => {
      const thread = incoming.get(item.id);
      incoming.delete(item.id);
      return thread === undefined || Date.parse(item.updatedAt) > Date.parse(thread.updatedAt) ? item : thread;
    });
    setSessionThreads(sessionId, [...next, ...incoming.values()]);
  }

  function removeThread(sessionId: string, threadId: string): void {
    setSessionThreads(
      sessionId,
      (threadsBySession.value[sessionId] ?? []).filter((thread) => thread.id !== threadId),
    );
  }

  function removePendingMessage(sessionId: string, messageId: string): void {
    setSessionPendingMessages(
      sessionId,
      (pendingMessagesBySession.value[sessionId] ?? []).filter((message) => message.id !== messageId),
    );
  }

  function setThreadQueue(
    sessionId: string,
    agentId: string,
    inputs: readonly AppQueuedInput[],
    canceledPromptIds: readonly string[] = [],
  ): void {
    const key = projectThreadKey(sessionId, agentId);
    const previous = threadQueueByKey.value[key] ?? [];
    if (inputs.length === 0) {
      if (threadQueueByKey.value[key] !== undefined) {
        const next = { ...threadQueueByKey.value };
        delete next[key];
        threadQueueByKey.value = next;
      }
    } else {
      threadQueueByKey.value = { ...threadQueueByKey.value, [key]: inputs };
    }

    const current = optimisticThreadPromptsByKey.value[key];
    if (current === undefined || current.length === 0) return;
    const listed = new Set(inputs.map((item) => item.promptId));
    const dequeued = new Set(
      previous.flatMap((item) => (listed.has(item.promptId) ? [] : [item.promptId])),
    );
    const canceled = new Set(canceledPromptIds.filter((id) => !listed.has(id)));
    let changed = false;
    const remaining: AppMessage[] = [];
    for (const message of current) {
      const promptId = message.metadata?.['kimiWeb.promptId'] as string | undefined;
      if (promptId !== undefined && !listed.has(promptId) && canceled.has(promptId)) {
        changed = true;
        continue;
      }
      if (
        promptId !== undefined &&
        dequeued.has(promptId) &&
        message.metadata?.['kimiWeb.queued'] === true &&
        message.metadata?.['kimiWeb.dequeued'] !== true
      ) {
        changed = true;
        remaining.push({
          ...message,
          metadata: { ...message.metadata, 'kimiWeb.dequeued': true },
        });
        continue;
      }
      remaining.push(message);
    }
    if (changed) {
      optimisticThreadPromptsByKey.value = {
        ...optimisticThreadPromptsByKey.value,
        [key]: remaining,
      };
    }
  }

  function addOptimisticPrompt(key: string, optimistic: AppMessage): void {
    optimisticThreadPromptsByKey.value = {
      ...optimisticThreadPromptsByKey.value,
      [key]: [...(optimisticThreadPromptsByKey.value[key] ?? []), optimistic],
    };
  }

  function acceptOptimisticPrompt(key: string, id: string, acceptedAs: 'queue' | 'steer'): void {
    const current = optimisticThreadPromptsByKey.value[key] ?? [];
    optimisticThreadPromptsByKey.value = {
      ...optimisticThreadPromptsByKey.value,
      [key]: current.map((item) =>
        item.id === id
          ? {
              ...item,
              metadata: {
                ...item.metadata,
                ...(acceptedAs === 'queue' ? { 'kimiWeb.queued': true } : {}),
                ...(acceptedAs === 'steer' ? { 'kimiWeb.steerPhase': 'accepted' } : {}),
              },
            }
          : item,
      ),
    };
  }

  function dropOptimisticPrompt(key: string, id: string): void {
    const current = optimisticThreadPromptsByKey.value[key] ?? [];
    optimisticThreadPromptsByKey.value = {
      ...optimisticThreadPromptsByKey.value,
      [key]: current.filter((item) => item.id !== id),
    };
  }

  function pendingProjectMessageTurnsFor(
    sessionId: string,
    agentId: string,
    baseTurns: readonly ChatTurn[],
    startNo: number,
  ): ChatTurn[] {
    const pending = (pendingMessagesBySession.value[sessionId] ?? []).filter(
      (msg) => msg.to === agentId,
    );
    if (pending.length === 0) return [];
    const uncovered = pending.filter(
      (msg) =>
        !baseTurns.some(
          (turn) =>
            turn.id === msg.id ||
            (turn.role === 'project_message' && turn.projectMessage?.messageId === msg.id),
        ),
    );
    return uncovered.map((msg, index): ChatTurn => ({
      id: `pending_${msg.id}`,
      sessionId,
      role: 'project_message',
      no: startNo + index,
      text: msg.content,
      createdAt: msg.createdAt,
      projectMessage: {
        messageId: msg.id,
        fromAgentId: msg.from,
        fromLabel: msg.fromLabel,
        summary: msg.summary,
        delivery: msg.delivery,
        ...(msg.forwarded === true ? { forwarded: true } : {}),
        ...(msg.note !== undefined ? { note: msg.note } : {}),
        ...(msg.report !== undefined ? { report: msg.report } : {}),
        ...(msg.recipients !== undefined ? { recipients: msg.recipients } : {}),
        pending: true,
      },
    }));
  }

  function removeQueuedEntry(key: string, promptId: string): void {
    const current = threadQueueByKey.value[key] ?? [];
    threadQueueByKey.value = {
      ...threadQueueByKey.value,
      [key]: current.filter((entry) => entry.promptId !== promptId),
    };
  }

  function replaceThreadQueue(key: string, entries: readonly AppQueuedInput[]): void {
    threadQueueByKey.value = { ...threadQueueByKey.value, [key]: entries };
  }

  function $resetSession(sessionId: string): void {
    threadsBySession.value = without(threadsBySession.value, sessionId);
    pendingMessagesBySession.value = without(pendingMessagesBySession.value, sessionId);
    mainFolderUsersBySession.value = without(mainFolderUsersBySession.value, sessionId);
    const prefix = `${sessionId}:`;
    const nextQueues = Object.fromEntries(
      Object.entries(threadQueueByKey.value).filter(([k]) => !k.startsWith(prefix)),
    );
    if (Object.keys(nextQueues).length !== Object.keys(threadQueueByKey.value).length) {
      threadQueueByKey.value = nextQueues;
    }
    const nextOptimistic = Object.fromEntries(
      Object.entries(optimisticThreadPromptsByKey.value).filter(([k]) => !k.startsWith(prefix)),
    );
    if (Object.keys(nextOptimistic).length !== Object.keys(optimisticThreadPromptsByKey.value).length) {
      optimisticThreadPromptsByKey.value = nextOptimistic;
    }
  }

  function resetProjects(): void {
    projects.value = [];
    listLoaded.value = false;
    listLoading.value = false;
    detailById.value = {};
    detailLoadingById.value = {};
    threadsBySession.value = {};
    threadsLoadingBySession.value = {};
    pendingMessagesBySession.value = {};
    threadQueueByKey.value = {};
    optimisticThreadPromptsByKey.value = {};
    usageById.value = {};
    dailyUsageById.value = {};
    mainFolderUsersBySession.value = {};
    loadErrorById.value = {};
  }

  return {
    projects,
    listLoaded,
    listLoading,
    detailById,
    detailLoadingById,
    threadsBySession,
    threadsLoadingBySession,
    pendingMessagesBySession,
    threadQueueByKey,
    optimisticThreadPromptsByKey,
    usageById,
    dailyUsageById,
    mainFolderUsersBySession,
    loadErrorById,
    sidebarProjects,
    setProjectList,
    setListLoading,
    setDetailLoading,
    storeDetail,
    setLoadError,
    setUsage,
    setDailyUsage,
    upsertSummary,
    setDetail,
    removeProjectLocal,
    patchDetail,
    threadsFor,
    pendingMessagesFor,
    setSessionThreads,
    setSessionPendingMessages,
    storeThreadsSnapshot,
    setThreadsLoading,
    upsertThreads,
    removeThread,
    removePendingMessage,
    setThreadQueue,
    addOptimisticPrompt,
    acceptOptimisticPrompt,
    dropOptimisticPrompt,
    pendingProjectMessageTurnsFor,
    removeQueuedEntry,
    replaceThreadQueue,
    $resetSession,
    resetProjects,
  };
});

export function projectsStore() {
  return useProjectsStore(clientPinia);
}

export function projectThreadTitleOf(sessionId: string, agentId: string): string | undefined {
  return projectsStore().threadsFor(sessionId).find((thread) => thread.id === agentId)?.title;
}