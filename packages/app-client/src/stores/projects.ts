import { computed, ref, toRaw } from 'vue';
import { defineStore } from 'pinia';
import {
  isDaemonApiError,
  SESSION_NOT_FOUND_CODE,
  PROJECT_NOT_FOUND_CODE,
  SESSION_BUSY_CODE,
  type AddProjectFileInput,
  type AppMainFolderUser,
  type AppSkillAttachment,
  type AppMessage,
  type AppPendingProjectMessage,
  type AppProjectChangeArea,
  type AppProjectColor,
  type AppProjectDetail,
  type AppProjectFile,
  type AppProjectFileSearchHit,
  type AppProjectFolderEntry,
  type AppProjectIconId,
  type AppProjectMemoryDetail,
  type AppProjectMemoryEntry,
  type AppProjectSummary,
  type AppProjectThread,
  type AppProjectUsage,
  type AppProjectDailyUsage,
  type AppQueuedInput,
  type AppSession,
  type AppThreadBrowserState,
  type AttachProjectSessionInput,
  type CheckProjectPathAccessResult,
  type CreateProjectInput,
  type CreateProjectSessionInput,
  type CreateProjectThreadInput,
  type CreatedProjectThread,
  type DeleteSessionThreadResult,
  type ProjectSessionActionResult,
  type PromptSubmission,
  type AppProjectToolServer,
  type PutProjectRoleInput,
  type PutProjectRoleResult,
  type SessionThreadsSnapshot,
  type UpdateProjectInput,
  type UpdateProjectThreadInput,
} from '@moonshot-ai/app-core/api';
import { pendingPromptTurn } from '@moonshot-ai/app-core/client';
import type { ChatTurn, QueuedPromptView } from '@moonshot-ai/app-core/client/types';
import { queuedContentAttachment } from '../client/attachmentsToContent';
import { getClientApi } from '../client/api';
import { clientLocale } from '../client/deps';
import { dropRemovedThreads } from '../composables/useProjectPane';
import { armProjectWelcomeReveal } from '../composables/useProjectWelcomeReveal';
import { createKeyedRefetch } from '../lib/keyedRefetch';
import { movedQueue } from '../lib/queueOrder';
import { clientPinia } from './pinia';

const LIST = 'list';
const LIST_AREAS: readonly AppProjectChangeArea[] = ['created', 'meta', 'files', 'threads'];
const DETAIL_AREAS: readonly AppProjectChangeArea[] = [
  'created',
  'meta',
  'instructions',
  'memory',
  'files',
  'outputs',
  'roles',
];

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

interface LoadOptions {
  background?: boolean;
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (record[key] === undefined) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

export const useProjectsStore = defineStore('kimi.projects', () => {
  const projects = ref<AppProjectSummary[]>([]);
  const listLoaded = ref(false);
  let listAsked = false;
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

  const listRefetch = createKeyedRefetch<AppProjectSummary[], LoadOptions>(
    (_key, options) => getClientApi().listProjects({ archived: 'all', background: options?.background }),
    (_key, list) => {
      projects.value = list;
      listLoaded.value = true;
    },
  );
  const detailRefetch = createKeyedRefetch<AppProjectDetail, LoadOptions>(
    (projectId, options) => getClientApi().getProject(projectId, { background: options?.background }),
    (projectId, detail) => {
      detailById.value = { ...detailById.value, [projectId]: detail };
      loadErrorById.value = without(loadErrorById.value, projectId);
      storeSummary(detail);
    },
  );
  const threadsRefetch = createKeyedRefetch<SessionThreadsSnapshot, LoadOptions>(
    (sessionId, options) =>
      getClientApi().listSessionThreadsSnapshot(sessionId, { background: options?.background }),
    (sessionId, snapshot) => {
      storeThreads(sessionId, snapshot.threads);
      setSessionPendingMessages(sessionId, snapshot.pendingMessages);
      mainFolderUsersBySession.value = {
        ...mainFolderUsersBySession.value,
        [sessionId]: snapshot.mainFolderUsers ?? [],
      };
    },
  );
  const usageRefetch = createKeyedRefetch<AppProjectUsage, LoadOptions>(
    (projectId, options) =>
      getClientApi().getProjectUsage(projectId, { background: options?.background }),
    (projectId, usage) => {
      usageById.value = { ...usageById.value, [projectId]: usage };
    },
  );
  const dailyUsageRefetch = createKeyedRefetch<AppProjectDailyUsage, LoadOptions>(
    (projectId, options) =>
      getClientApi().getProjectDailyUsage(projectId, Intl.DateTimeFormat().resolvedOptions().timeZone, {
        background: options?.background,
      }),
    (projectId, daily) => {
      dailyUsageById.value = { ...dailyUsageById.value, [projectId]: daily };
    },
  );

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

  function upsertSummary(summary: AppProjectSummary): void {
    listRefetch.outdate(LIST);
    detailRefetch.outdate(summary.id);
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
    listRefetch.outdate(LIST);
    detailRefetch.outdate(detail.id);
    detailById.value = { ...detailById.value, [detail.id]: detail };
    storeSummary(detail);
  }

  async function loadProjects(options?: LoadOptions): Promise<AppProjectSummary[]> {
    listAsked = true;
    if (!options?.background) listLoading.value = true;
    try {
      return await listRefetch.run(LIST, options);
    } finally {
      if (!options?.background) listLoading.value = false;
    }
  }

  async function loadProject(
    projectId: string,
    options?: LoadOptions,
  ): Promise<AppProjectDetail | null> {
    if (!options?.background) {
      detailLoadingById.value = { ...detailLoadingById.value, [projectId]: true };
    }
    try {
      return await detailRefetch.run(projectId, options);
    } catch (error) {
      if (isDaemonApiError(error) && error.code === PROJECT_NOT_FOUND_CODE) removeProjectLocal(projectId);
      loadErrorById.value = {
        ...loadErrorById.value,
        [projectId]: error instanceof Error ? error.message : String(error),
      };
      return null;
    } finally {
      if (!options?.background) detailLoadingById.value = without(detailLoadingById.value, projectId);
    }
  }

  function refreshProjects(): void {
    void loadProjects({ background: true }).catch(() => {});
  }

  async function createProject(input: CreateProjectInput): Promise<AppProjectDetail> {
    const created = await getClientApi().createProject({
      ...input,
      locale: input.locale ?? clientLocale(),
    });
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

  function renameProject(projectId: string, name: string): Promise<AppProjectSummary> {
    return updateProject(projectId, { name });
  }

  function archiveProject(projectId: string, archived: boolean): Promise<AppProjectSummary> {
    return updateProject(projectId, { archived });
  }

  async function deleteProject(projectId: string): Promise<void> {
    await getClientApi().deleteProject(projectId);
    removeProjectLocal(projectId);
  }

  function removeProjectLocal(projectId: string): void {
    listRefetch.outdate(LIST);
    detailRefetch.forget(projectId);
    usageRefetch.forget(projectId);
    dailyUsageRefetch.forget(projectId);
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
    detailRefetch.outdate(projectId);
    const detail = detailById.value[projectId];
    if (detail === undefined) return;
    detailById.value = { ...detailById.value, [projectId]: { ...detail, ...patch(detail) } };
  }

  async function updateInstructions(projectId: string, content: string): Promise<void> {
    await getClientApi().updateProjectInstructions(projectId, content);
    patchDetail(projectId, () => ({ instructions: content }));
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
    roleId: string,
    input: PutProjectRoleInput,
  ): Promise<PutProjectRoleResult> {
    const result = await getClientApi().putProjectRole(projectId, roleId, input);
    patchDetail(projectId, ({ roles }) => ({
      roles: roles.some((role) => role.id === result.role.id)
        ? roles.map((role) => (role.id === result.role.id ? result.role : role))
        : [...roles, result.role],
    }));
    return result;
  }

  async function deleteRole(projectId: string, role: string): Promise<void> {
    await getClientApi().deleteProjectRole(projectId, role);
    patchDetail(projectId, ({ roles }) => ({ roles: roles.filter((item) => item.id !== role) }));
  }

  function retryCoordinator(projectId: string): Promise<void> {
    return getClientApi().retryCoordinator(projectId);
  }

  async function projectTools(projectId: string): Promise<AppProjectToolServer[]> {
    return getClientApi().projectTools(projectId);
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

  async function revokeFileAccess(projectId: string, path: string): Promise<AppProjectSummary> {
    const updated = await getClientApi().revokeProjectFileAccess(projectId, path);
    upsertSummary(updated);
    return updated;
  }

  async function relocateFile(
    projectId: string,
    fileId: string,
    path: string,
  ): Promise<AppProjectFile> {
    const located = await getClientApi().updateProjectFile(projectId, fileId, { path });
    patchDetail(projectId, ({ files }) => ({
      files: files.map((file) => (file.id === fileId ? located : file)),
    }));
    return located;
  }

  async function loadFolder(
    projectId: string,
    fileId: string,
    path?: string,
  ): Promise<AppProjectFolderEntry[]> {
    return getClientApi().listProjectFileEntries(projectId, fileId, path);
  }

  async function searchFiles(projectId: string, q: string): Promise<AppProjectFileSearchHit[]> {
    return getClientApi().searchProjectFiles(projectId, q);
  }

  function loadUsage(projectId: string, options?: LoadOptions): Promise<AppProjectUsage> {
    return usageRefetch.run(projectId, options);
  }

  function loadDailyUsage(projectId: string, options?: LoadOptions): Promise<AppProjectDailyUsage> {
    return dailyUsageRefetch.run(projectId, options);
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
    patchDetail(projectId, ({ files, outputs }) => ({
      files: files.filter((file) => file.id !== fileId),
      outputs: outputs.filter((output) => output.id !== fileId),
    }));
  }

  async function unpinFile(projectId: string, pinId: string): Promise<void> {
    await getClientApi().unpinProjectFile(projectId, pinId);
    patchDetail(projectId, ({ pins }) => ({ pins: pins.filter((pin) => pin.id !== pinId) }));
  }

  async function downloadFile(
    projectId: string,
    fileId: string,
    options?: { path?: string; head?: number; signal?: AbortSignal },
  ): Promise<Blob> {
    return getClientApi().downloadProjectFile(projectId, fileId, options);
  }

  async function fetchProjectSession(sessionId: string): Promise<AppSession | null> {
    try {
      return await getClientApi().getSession(sessionId);
    } catch (error) {
      if (isDaemonApiError(error) && error.code === SESSION_NOT_FOUND_CODE) return null;
      throw error;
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
    threadsRefetch.outdate(sessionId);
    storeThreads(sessionId, threads);
  }

  function storeThreads(sessionId: string, threads: AppProjectThread[]): void {
    const previous = threadsBySession.value[sessionId];
    const known = previous === undefined ? undefined : new Set(toRaw(previous).map((thread) => thread.id));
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

  async function loadSessionThreads(
    sessionId: string,
    options?: LoadOptions,
  ): Promise<AppProjectThread[]> {
    if (!options?.background) {
      threadsLoadingBySession.value = { ...threadsLoadingBySession.value, [sessionId]: true };
    }
    try {
      return (await threadsRefetch.run(sessionId, options)).threads;
    } catch {
      return threadsBySession.value[sessionId] ?? [];
    } finally {
      if (!options?.background) {
        threadsLoadingBySession.value = without(threadsLoadingBySession.value, sessionId);
      }
    }
  }

  function upsertThread(sessionId: string, thread: AppProjectThread): void {
    upsertThreads(sessionId, [thread]);
  }

  function upsertThreads(sessionId: string, threads: readonly AppProjectThread[]): void {
    threadsRefetch.outdate(sessionId);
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

  async function createThread(
    sessionId: string,
    input: CreateProjectThreadInput,
  ): Promise<CreatedProjectThread> {
    const created = await getClientApi().createSessionThread(sessionId, input);
    const { modelFallback: _once, ...thread } = created;
    upsertThread(sessionId, thread);
    return created;
  }

  async function updateThread(
    sessionId: string,
    threadId: string,
    input: UpdateProjectThreadInput,
  ): Promise<AppProjectThread> {
    const updated = await getClientApi().updateSessionThread(sessionId, threadId, input);
    upsertThread(sessionId, updated);
    return updated;
  }

  function stopThread(
    sessionId: string,
    threadId: string,
    options?: { markDone?: boolean; reason?: string },
  ): Promise<AppProjectThread> {
    return updateThread(sessionId, threadId, { action: 'stop', ...options });
  }

  function retryThread(sessionId: string, threadId: string): Promise<AppProjectThread> {
    return updateThread(sessionId, threadId, { action: 'retry' });
  }

  function setThreadBrowser(
    sessionId: string,
    threadId: string,
    browser: AppThreadBrowserState | null,
  ): Promise<AppProjectThread> {
    return updateThread(sessionId, threadId, { browser });
  }

  async function continueInterrupted(
    sessionId: string,
    threadIds?: string[],
  ): Promise<AppProjectThread[]> {
    const threads = await getClientApi().continueSessionThreads(sessionId, threadIds);
    upsertThreads(sessionId, threads);
    return threads;
  }

  async function deleteThread(
    sessionId: string,
    threadId: string,
  ): Promise<DeleteSessionThreadResult> {
    const result = await getClientApi().deleteSessionThread(sessionId, threadId);
    setSessionThreads(
      sessionId,
      (threadsBySession.value[sessionId] ?? []).filter((thread) => thread.id !== threadId),
    );
    return result;
  }

  async function sendQueuedNow(sessionId: string, agentId: string, promptId: string): Promise<void> {
    try {
      await getClientApi().sendQueuedPromptNow(sessionId, agentId, promptId);
    } catch (error) {
      if (!isDaemonApiError(error) || error.code !== SESSION_BUSY_CODE) throw error;
    }
  }

  async function sendPendingNow(sessionId: string, messageId: string): Promise<void> {
    await getClientApi().sendPendingProjectMessageNow(sessionId, messageId);
    threadsRefetch.outdate(sessionId);
    setSessionPendingMessages(
      sessionId,
      (pendingMessagesBySession.value[sessionId] ?? []).filter((message) => message.id !== messageId),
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

  async function activateThreadSkill(
    sessionId: string,
    threadId: string,
    skill: { name: string; path?: string; args?: string },
    request: { promptId: string; content: AppSkillAttachment[]; metadata?: Record<string, unknown> },
  ): Promise<void> {
    const { promptId, content, metadata } = request;
    const snapshot = metadata?.['kimi_code_composer'];
    await sendOptimistically(
      threadKey(sessionId, threadId),
      {
        id: `opt_${promptId}`,
        promptId,
        sessionId,
        role: 'user',
        content,
        createdAt: new Date().toISOString(),
        metadata: {
          'kimiWeb.promptId': promptId,
          ...(snapshot !== undefined ? { 'kimiWeb.composerSnapshot': snapshot } : {}),
          origin: {
            kind: 'skill_activation',
            trigger: 'user-slash',
            skillName: skill.name,
            skillPath: skill.path,
            skillArgs: skill.args,
          },
        },
      },
      async () => {
        await getClientApi().activateSkill(sessionId, skill.name, skill.args, content, {
          agentId: threadId,
          promptId,
          skillPath: skill.path,
          metadata,
        });
        return undefined;
      },
    );
  }

  async function submitThreadPrompt(
    sessionId: string,
    request: PromptSubmission,
  ): Promise<void> {
    const agentId = request.agentId ?? 'main';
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
        ...(request.skills === undefined || request.skills.length === 0
          ? {}
          : {
              origin: {
                kind: 'user',
                skillActivations: request.skills.map(({ name, path, args }) => ({ skillName: name, skillPath: path, skillArgs: args })),
              },
            }),
      },
    };
    await sendOptimistically(
      threadKey(sessionId, agentId),
      optimistic,
      async () => (await getClientApi().submitPrompt(sessionId, request)).acceptedAs,
    );
  }

  async function sendOptimistically(
    key: string,
    optimistic: AppMessage,
    deliver: () => Promise<'turn' | 'steer' | 'queue' | undefined>,
  ): Promise<void> {
    optimisticThreadPromptsByKey.value = {
      ...optimisticThreadPromptsByKey.value,
      [key]: [...(optimisticThreadPromptsByKey.value[key] ?? []), optimistic],
    };

    try {
      const acceptedAs = await deliver();
      const current = optimisticThreadPromptsByKey.value[key] ?? [];
      if (acceptedAs === 'queue' || acceptedAs === 'steer') {
        optimisticThreadPromptsByKey.value = {
          ...optimisticThreadPromptsByKey.value,
          [key]: current.map((item) =>
            item.id === optimistic.id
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

  function applyProjectUpdated(projectId: string, areas: readonly AppProjectChangeArea[]): void {
    if (areas.includes('deleted')) {
      removeProjectLocal(projectId);
      return;
    }
    if (listLoaded.value && areas.some((area) => LIST_AREAS.includes(area))) refreshProjects();
    if (detailById.value[projectId] !== undefined && areas.some((area) => DETAIL_AREAS.includes(area))) {
      void loadProject(projectId, { background: true });
    }
    if (usageById.value[projectId] !== undefined && areas.includes('usage')) {
      void loadUsage(projectId, { background: true }).catch(() => {});
    }
    if (dailyUsageById.value[projectId] !== undefined && areas.includes('usage')) {
      void loadDailyUsage(projectId, { background: true }).catch(() => {});
    }
  }

  function refreshLoaded(): void {
    if (listAsked) refreshProjects();
    for (const projectId of Object.keys(detailById.value)) {
      void loadProject(projectId, { background: true });
    }
    for (const sessionId of Object.keys(threadsBySession.value)) {
      void loadSessionThreads(sessionId, { background: true });
    }
    for (const projectId of Object.keys(usageById.value)) {
      void loadUsage(projectId, { background: true }).catch(() => {});
    }
    for (const projectId of Object.keys(dailyUsageById.value)) {
      void loadDailyUsage(projectId, { background: true }).catch(() => {});
    }
  }

  function $resetSession(sessionId: string): void {
    threadsRefetch.forget(sessionId);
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
    listAsked = false;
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
    listRefetch.forget();
    detailRefetch.forget();
    threadsRefetch.forget();
    usageRefetch.forget();
    dailyUsageRefetch.forget();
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
    loadProjects,
    loadProject,
    createProject,
    updateProject,
    renameProject,
    archiveProject,
    deleteProject,
    updateInstructions,
    readMemory,
    writeMemory,
    deleteMemory,
    putRole,
    deleteRole,
    projectTools,
    retryCoordinator,
    addFile,
    checkFileAccess,
    grantFileAccess,
    revokeFileAccess,
    relocateFile,
    loadFolder,
    searchFiles,
    loadUsage,
    loadDailyUsage,
    uploadFile,
    deleteFile,
    unpinFile,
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
    stopThread,
    retryThread,
    continueInterrupted,
    setThreadBrowser,
    sendQueuedNow,
    sendPendingNow,
    setThreadQueue,
    submitThreadPrompt,
    activateThreadSkill,
    compactThread: (sessionId: string, threadId: string, instruction?: string) =>
      getClientApi().compactSession(sessionId, instruction, threadId),
    pendingProjectMessageTurnsFor,
    mergedThreadTurns,
    queuedThreadPromptsFor,
    removeQueuedThreadPrompt,
    reorderQueuedThreadPrompt,
    applyProjectUpdated,
    refreshLoaded,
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
