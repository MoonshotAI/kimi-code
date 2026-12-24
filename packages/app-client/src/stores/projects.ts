import { ref } from 'vue';
import { defineStore } from 'pinia';
import type {
  AddProjectFileInput,
  AppEvent,
  AppMessage,
  AppPendingProjectMessage,
  AppProjectChangeArea,
  AppProjectDetail,
  AppProjectFile,
  AppProjectMemoryDetail,
  AppProjectMemoryEntry,
  AppProjectRole,
  AppProjectSummary,
  AppProjectThread,
  AppQueuedInput,
  AppSession,
  AttachProjectSessionInput,
  CheckProjectPathAccessResult,
  CreateProjectInput,
  CreateProjectSessionInput,
  CreateProjectThreadInput,
  ProjectSessionActionResult,
  PromptSubmission,
  PutProjectRoleInput,
  UpdateProjectInput,
  UpdateProjectThreadInput,
} from '@moonshot-ai/app-core/api';
import { pendingPromptTurn } from '@moonshot-ai/app-core/client';
import type { ChatTurn, QueuedPromptView } from '@moonshot-ai/app-core/client/types';
import { queuedContentAttachment } from '../client/attachmentsToContent';
import { getClientApi } from '../client/api';
import { clientLocale } from '../client/deps';
import { armProjectWelcomeReveal } from '../composables/useProjectWelcomeReveal';
import { movedQueue } from '../lib/queueOrder';
import { clientPinia } from './pinia';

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

  let listRefreshInFlight: Promise<AppProjectSummary[]> | null = null;
  let listDirty = false;
  const detailInFlight = new Map<string, Promise<AppProjectDetail | null>>();
  const detailDirty = new Set<string>();
  const threadsInFlight = new Map<string, Promise<AppProjectThread[]>>();
  const threadsDirty = new Set<string>();

  function upsertSummary(summary: AppProjectSummary): void {
    const idx = projects.value.findIndex((item) => item.id === summary.id);
    if (idx === -1) {
      projects.value = [summary, ...projects.value];
    } else {
      const next = [...projects.value];
      next[idx] = summary;
      projects.value = next;
    }
    const existingDetail = detailById.value[summary.id];
    if (existingDetail !== undefined) {
      detailById.value = {
        ...detailById.value,
        [summary.id]: { ...existingDetail, ...summary },
      };
    }
  }

  function setDetail(detail: AppProjectDetail): void {
    detailById.value = {
      ...detailById.value,
      [detail.id]: detail,
    };
    const { instructions: _i, memory: _m, outputs: _o, roles: _r, paths: _p, ...summary } = detail;
    upsertSummary(summary);
  }

  async function loadProjects(options?: { background?: boolean }): Promise<AppProjectSummary[]> {
    if (listRefreshInFlight !== null) {
      listDirty = true;
      return listRefreshInFlight;
    }
    if (!options?.background) listLoading.value = true;
    const task = getClientApi()
      .listProjects({ background: options?.background })
      .then((list) => {
        projects.value = list;
        listLoaded.value = true;
        return list;
      })
      .finally(() => {
        listLoading.value = false;
        if (listRefreshInFlight === task) listRefreshInFlight = null;
        if (listDirty) {
          listDirty = false;
          void loadProjects({ background: true });
        }
      });
    listRefreshInFlight = task;
    return task;
  }

  async function loadProject(
    projectId: string,
    options?: { background?: boolean },
  ): Promise<AppProjectDetail | null> {
    const pending = detailInFlight.get(projectId);
    if (pending !== undefined) {
      detailDirty.add(projectId);
      return pending;
    }
    if (!options?.background) {
      detailLoadingById.value = { ...detailLoadingById.value, [projectId]: true };
    }
    const task = getClientApi()
      .getProject(projectId, { background: options?.background })
      .then((detail) => {
        setDetail(detail);
        return detail;
      })
      .catch(() => null)
      .finally(() => {
        const next = { ...detailLoadingById.value };
        delete next[projectId];
        detailLoadingById.value = next;
        if (detailInFlight.get(projectId) === task) detailInFlight.delete(projectId);
        if (detailDirty.delete(projectId)) {
          void loadProject(projectId, { background: true });
        }
      });
    detailInFlight.set(projectId, task);
    return task;
  }

  async function createProject(input: CreateProjectInput): Promise<AppProjectDetail> {
    const created = await getClientApi().createProject(input);
    setDetail(created);
    return created;
  }

  async function updateProject(
    projectId: string,
    input: UpdateProjectInput,
  ): Promise<AppProjectSummary> {
    const updated = await getClientApi().updateProject(projectId, input);
    upsertSummary(updated);
    return updated;
  }

  async function deleteProject(projectId: string): Promise<void> {
    await getClientApi().deleteProject(projectId);
    removeProjectLocal(projectId);
  }

  function removeProjectLocal(projectId: string): void {
    projects.value = projects.value.filter((item) => item.id !== projectId);
    if (detailById.value[projectId] !== undefined) {
      const next = { ...detailById.value };
      delete next[projectId];
      detailById.value = next;
    }
  }

  async function updateInstructions(projectId: string, content: string): Promise<void> {
    await getClientApi().updateProjectInstructions(projectId, content);
    const existing = detailById.value[projectId];
    if (existing !== undefined) {
      detailById.value = {
        ...detailById.value,
        [projectId]: { ...existing, instructions: content },
      };
    }
  }

  async function readMemory(projectId: string, file: string): Promise<AppProjectMemoryDetail> {
    return getClientApi().getProjectMemory(projectId, file);
  }

  async function writeMemory(
    projectId: string,
    file: string,
    content: string,
  ): Promise<AppProjectMemoryEntry> {
    const saved = await getClientApi().putProjectMemory(projectId, file, content);
    void loadProject(projectId, { background: true });
    return saved;
  }

  async function deleteMemory(projectId: string, file: string): Promise<void> {
    await getClientApi().deleteProjectMemory(projectId, file);
    void loadProject(projectId, { background: true });
  }

  async function putRole(
    projectId: string,
    role: string,
    input: PutProjectRoleInput,
  ): Promise<AppProjectRole> {
    const { role: saved } = await getClientApi().putProjectRole(projectId, role, input);
    void loadProject(projectId, { background: true });
    return saved;
  }

  async function deleteRole(projectId: string, role: string): Promise<void> {
    await getClientApi().deleteProjectRole(projectId, role);
    void loadProject(projectId, { background: true });
  }

  async function addFile(projectId: string, input: AddProjectFileInput): Promise<AppProjectFile> {
    const added = await getClientApi().addProjectFile(projectId, input);
    void loadProject(projectId, { background: true });
    return added;
  }

  async function checkFileAccess(
    projectId: string,
    path: string,
  ): Promise<CheckProjectPathAccessResult> {
    return getClientApi().checkProjectFileAccess(projectId, path);
  }

  async function grantFileAccess(projectId: string, path: string): Promise<AppProjectSummary> {
    const updated = await getClientApi().grantProjectFileAccess(projectId, path);
    upsertSummary(updated);
    return updated;
  }

  async function uploadFile(
    projectId: string,
    input: { file: Blob; name?: string; note?: string; signal?: AbortSignal },
  ): Promise<AppProjectFile> {
    const uploaded = await getClientApi().uploadProjectFile(projectId, input);
    void loadProject(projectId, { background: true });
    return uploaded;
  }

  async function deleteFile(projectId: string, fileId: string): Promise<void> {
    await getClientApi().deleteProjectFile(projectId, fileId);
    void loadProject(projectId, { background: true });
  }

  async function downloadFile(projectId: string, fileId: string): Promise<Blob> {
    return getClientApi().downloadProjectFile(projectId, fileId);
  }

  async function fetchProjectSession(sessionId: string): Promise<AppSession | null> {
    try {
      return await getClientApi().getSession(sessionId);
    } catch {
      return null;
    }
  }

  async function createProjectSession(
    projectId: string,
    input?: CreateProjectSessionInput,
  ): Promise<ProjectSessionActionResult> {
    const result = await getClientApi().createProjectSession(projectId, {
      ...input,
      locale: input?.locale ?? clientLocale(),
    });
    upsertSummary(result.project);
    armProjectWelcomeReveal(result.session.id);
    return result;
  }

  async function attachProjectSession(
    projectId: string,
    input: AttachProjectSessionInput,
  ): Promise<ProjectSessionActionResult> {
    const result = await getClientApi().attachProjectSession(projectId, input);
    upsertSummary(result.project);
    return result;
  }

  function threadsFor(sessionId: string | undefined): readonly AppProjectThread[] {
    if (!sessionId) return [];
    return threadsBySession.value[sessionId] ?? [];
  }

  function setSessionThreads(sessionId: string, threads: AppProjectThread[]): void {
    threadsBySession.value = {
      ...threadsBySession.value,
      [sessionId]: threads,
    };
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

  async function loadSessionThreads(
    sessionId: string,
    options?: { background?: boolean },
  ): Promise<AppProjectThread[]> {
    const pending = threadsInFlight.get(sessionId);
    if (pending !== undefined) {
      threadsDirty.add(sessionId);
      return pending;
    }
    if (!options?.background) {
      threadsLoadingBySession.value = { ...threadsLoadingBySession.value, [sessionId]: true };
    }
    const task = getClientApi()
      .listSessionThreadsSnapshot(sessionId, { background: options?.background })
      .then((snapshot) => {
        setSessionThreads(sessionId, snapshot.threads);
        setSessionPendingMessages(sessionId, snapshot.pendingMessages);
        return snapshot.threads;
      })
      .catch(() => threadsBySession.value[sessionId] ?? [])
      .finally(() => {
        const next = { ...threadsLoadingBySession.value };
        delete next[sessionId];
        threadsLoadingBySession.value = next;
        if (threadsInFlight.get(sessionId) === task) threadsInFlight.delete(sessionId);
        if (threadsDirty.delete(sessionId)) {
          void loadSessionThreads(sessionId, { background: true });
        }
      });
    threadsInFlight.set(sessionId, task);
    return task;
  }

  async function createThread(
    sessionId: string,
    input: CreateProjectThreadInput,
  ): Promise<AppProjectThread> {
    const created = await getClientApi().createSessionThread(sessionId, input);
    const existing = threadsBySession.value[sessionId] ?? [];
    if (!existing.some((t) => t.id === created.id)) {
      setSessionThreads(sessionId, [...existing, created]);
    }
    return created;
  }

  async function updateThread(
    sessionId: string,
    threadId: string,
    input: UpdateProjectThreadInput,
  ): Promise<AppProjectThread> {
    const updated = await getClientApi().updateSessionThread(sessionId, threadId, input);
    const existing = threadsBySession.value[sessionId] ?? [];
    const idx = existing.findIndex((t) => t.id === updated.id);
    if (idx === -1) {
      setSessionThreads(sessionId, [...existing, updated]);
    } else {
      const next = [...existing];
      next[idx] = updated;
      setSessionThreads(sessionId, next);
    }
    return updated;
  }

  async function deleteThread(sessionId: string, threadId: string): Promise<void> {
    await getClientApi().deleteSessionThread(sessionId, threadId);
    const existing = threadsBySession.value[sessionId] ?? [];
    setSessionThreads(
      sessionId,
      existing.filter((t) => t.id !== threadId),
    );
  }

  function threadKey(sessionId: string, agentId: string): string {
    return `${sessionId}:${agentId}`;
  }

  function setThreadQueue(
    sessionId: string,
    agentId: string,
    inputs: readonly AppQueuedInput[],
    canceledPromptIds: readonly string[] = [],
  ): void {
    const key = threadKey(sessionId, agentId);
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

  async function submitThreadPrompt(
    sessionId: string,
    request: PromptSubmission,
  ): Promise<void> {
    const agentId = request.agentId ?? 'main';
    const key = threadKey(sessionId, agentId);
    const promptId = request.promptId;
    const steered = request.delivery === 'steer';
    const snapshot = request.metadata?.['kimi_code_composer'];
    const optimistic: AppMessage = {
      id: `opt_${promptId}`,
      promptId,
      sessionId,
      role: 'user',
      content: request.content,
      createdAt: new Date().toISOString(),
      metadata: {
        'kimiWeb.promptId': promptId,
        ...(steered ? { 'kimiWeb.steered': true, 'kimiWeb.steerPhase': 'sending' } : {}),
        ...(snapshot !== undefined ? { 'kimiWeb.composerSnapshot': snapshot } : {}),
      },
    };
    optimisticThreadPromptsByKey.value = {
      ...optimisticThreadPromptsByKey.value,
      [key]: [...(optimisticThreadPromptsByKey.value[key] ?? []), optimistic],
    };

    try {
      const ack = await getClientApi().submitPrompt(sessionId, request);
      const current = optimisticThreadPromptsByKey.value[key] ?? [];
      if (ack.acceptedAs === 'queue' || ack.acceptedAs === 'steer') {
        optimisticThreadPromptsByKey.value = {
          ...optimisticThreadPromptsByKey.value,
          [key]: current.map((item) =>
            item.id === optimistic.id
              ? {
                  ...item,
                  metadata: {
                    ...item.metadata,
                    ...(ack.acceptedAs === 'queue' ? { 'kimiWeb.queued': true } : {}),
                    ...(ack.acceptedAs === 'steer' ? { 'kimiWeb.steerPhase': 'accepted' } : {}),
                  },
                }
              : item,
          ),
        };
      }
    } catch (error) {
      const current = optimisticThreadPromptsByKey.value[key] ?? [];
      optimisticThreadPromptsByKey.value = {
        ...optimisticThreadPromptsByKey.value,
        [key]: current.filter((item) => item.id !== optimistic.id),
      };
      throw error;
    }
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

  function mergedThreadTurns(
    sessionId: string,
    threadId: string,
    baseTurns: readonly ChatTurn[],
  ): ChatTurn[] {
    const key = threadKey(sessionId, threadId);
    const optimistic = optimisticThreadPromptsByKey.value[key] ?? [];
    const queued = new Set((threadQueueByKey.value[key] ?? []).map((item) => item.promptId));
    const echoedIds = new Set(baseTurns.flatMap((turn) => turn.promptIds ?? []));

    const visibleOptimistic = optimistic.filter((message) => {
      const promptId = message.metadata?.['kimiWeb.promptId'] as string | undefined;
      if (promptId === undefined) return true;
      if (echoedIds.has(promptId)) return false;
      const awaitingQueue =
        queued.has(promptId) ||
        (message.metadata?.['kimiWeb.queued'] === true &&
          message.metadata?.['kimiWeb.dequeued'] !== true);
      if (awaitingQueue) return message.metadata?.['kimiWeb.steered'] === true;
      return true;
    });

    const api = getClientApi();
    const projectionOptions = {
      sessionId,
      getFileUrl: (fileId: string) => api.getFileUrl(fileId),
      getSessionMediaUrl: (sid: string, fileId: string) => api.getSessionMediaUrl(sid, fileId),
    };
    const baseCount = baseTurns.filter((turn) => turn.role !== 'compaction').length;
    const optimisticTurns = visibleOptimistic.map((msg, index) =>
      pendingPromptTurn(msg, baseCount + 1 + index, projectionOptions),
    );
    const withOptimistic =
      optimisticTurns.length === 0 ? baseTurns : [...baseTurns, ...optimisticTurns];
    const pendingAgentTurns = pendingProjectMessageTurnsFor(
      sessionId,
      threadId,
      withOptimistic,
      baseCount + optimisticTurns.length + 1,
    );
    if (pendingAgentTurns.length === 0) return [...withOptimistic];
    return [...withOptimistic, ...pendingAgentTurns];
  }

  function queuedThreadPromptsFor(sessionId: string, threadId: string): QueuedPromptView[] {
    const key = threadKey(sessionId, threadId);
    const entries = threadQueueByKey.value[key] ?? [];
    if (entries.length === 0) return [];
    const api = getClientApi();
    return entries.map((input): QueuedPromptView => {
      const attachments = input.content.flatMap((part) =>
        queuedContentAttachment(api, sessionId, part),
      );
      const displayText = input.clientMetadata?.['display_text'];
      const editText = input.clientMetadata?.['edit_text'];
      return {
        id: input.promptId,
        text:
          typeof displayText === 'string'
            ? displayText
            : input.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n'),
        attachmentCount: attachments.length,
        attachments,
        editText: typeof editText === 'string' ? editText : undefined,
        snapshot: input.clientMetadata?.['kimi_code_composer'],
        editable: false,
      };
    });
  }

  async function removeQueuedThreadPrompt(
    sessionId: string,
    threadId: string,
    promptId: string,
  ): Promise<void> {
    const key = threadKey(sessionId, threadId);
    await getClientApi().abortQueuedPrompt(sessionId, threadId, promptId);
    const current = threadQueueByKey.value[key] ?? [];
    threadQueueByKey.value = {
      ...threadQueueByKey.value,
      [key]: current.filter((entry) => entry.promptId !== promptId),
    };
  }

  async function steerQueuedThreadPrompt(
    sessionId: string,
    threadId: string,
    promptId: string,
  ): Promise<void> {
    const key = threadKey(sessionId, threadId);
    const entry = (threadQueueByKey.value[key] ?? []).find((item) => item.promptId === promptId);
    if (entry === undefined) return;
    await removeQueuedThreadPrompt(sessionId, threadId, promptId);
    await submitThreadPrompt(sessionId, {
      promptId: `thread_steer_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      agentId: threadId,
      delivery: 'steer',
      content: entry.content,
      ...(entry.clientMetadata !== undefined ? { metadata: entry.clientMetadata } : {}),
    });
  }

  async function reorderQueuedThreadPrompt(
    sessionId: string,
    threadId: string,
    fromIndex: number,
    toIndex: number,
  ): Promise<void> {
    const key = threadKey(sessionId, threadId);
    const entries = threadQueueByKey.value[key] ?? [];
    if (fromIndex === toIndex || fromIndex < 0 || fromIndex >= entries.length || toIndex < 0 || toIndex >= entries.length) {
      return;
    }
    const movedEntry = entries[fromIndex];
    if (movedEntry === undefined) return;
    const rest = entries.filter((_, idx) => idx !== fromIndex);
    const beforePromptId = toIndex >= rest.length ? undefined : rest[toIndex]?.promptId;
    const reordered = movedQueue(entries, movedEntry.promptId, beforePromptId);
    if (reordered !== undefined) {
      threadQueueByKey.value = { ...threadQueueByKey.value, [key]: reordered };
    }
    await getClientApi().moveQueuedPrompt(sessionId, threadId, movedEntry.promptId, beforePromptId);
  }

  async function cancelThread(sessionId: string, threadId: string): Promise<void> {
    await getClientApi().cancelSession(sessionId, { agentId: threadId });
  }

  function applyProjectUpdated(projectId: string, areas: readonly AppProjectChangeArea[]): void {
    if (areas.includes('deleted')) {
      removeProjectLocal(projectId);
      return;
    }
    if (listLoaded.value) {
      void loadProjects({ background: true });
    }
    if (detailById.value[projectId] !== undefined) {
      void loadProject(projectId, { background: true });
    }
  }

  function $resetSession(sessionId: string): void {
    if (threadsBySession.value[sessionId] !== undefined) {
      const next = { ...threadsBySession.value };
      delete next[sessionId];
      threadsBySession.value = next;
    }
    if (pendingMessagesBySession.value[sessionId] !== undefined) {
      const next = { ...pendingMessagesBySession.value };
      delete next[sessionId];
      pendingMessagesBySession.value = next;
    }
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
    listRefreshInFlight = null;
    listDirty = false;
    detailInFlight.clear();
    detailDirty.clear();
    threadsInFlight.clear();
    threadsDirty.clear();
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
    loadProjects,
    loadProject,
    createProject,
    updateProject,
    deleteProject,
    updateInstructions,
    readMemory,
    writeMemory,
    deleteMemory,
    putRole,
    deleteRole,
    addFile,
    checkFileAccess,
    grantFileAccess,
    uploadFile,
    deleteFile,
    downloadFile,
    fetchProjectSession,
    createProjectSession,
    attachProjectSession,
    threadsFor,
    pendingMessagesFor,
    setSessionThreads,
    setSessionPendingMessages,
    loadSessionThreads,
    createThread,
    updateThread,
    deleteThread,
    setThreadQueue,
    submitThreadPrompt,
    pendingProjectMessageTurnsFor,
    mergedThreadTurns,
    queuedThreadPromptsFor,
    removeQueuedThreadPrompt,
    steerQueuedThreadPrompt,
    reorderQueuedThreadPrompt,
    cancelThread,
    applyProjectUpdated,
    $resetSession,
    resetProjects,
  };
});

export function projectsStore() {
  return useProjectsStore(clientPinia);
}

export function handleProjectPushEvent(event: AppEvent): boolean {
  if (event.type === 'projectUpdated') {
    projectsStore().applyProjectUpdated(event.projectId, event.areas);
    return true;
  }
  if (event.type === 'sessionThreadsUpdated') {
    if (event.threads !== undefined) {
      projectsStore().setSessionThreads(event.sessionId, event.threads);
    } else {
      void projectsStore().loadSessionThreads(event.sessionId, { background: true });
    }
    return true;
  }
  return false;
}

export function projectThreadTitleOf(sessionId: string, agentId: string): string | undefined {
  return projectsStore().threadsFor(sessionId).find((thread) => thread.id === agentId)?.title;
}
