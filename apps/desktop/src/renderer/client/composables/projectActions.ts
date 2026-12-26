import {
  isDaemonApiError,
  SESSION_NOT_FOUND_CODE,
  PROJECT_NOT_FOUND_CODE,
  SESSION_BUSY_CODE,
  type AddProjectFileInput,
  type AppSkillAttachment,
  type AppMessage,
  type AppProjectChangeArea,
  type AppProjectDetail,
  type AppProjectFile,
  type AppProjectFileSearchHit,
  type AppProjectFolderEntry,
  type AppProjectMemoryDetail,
  type AppProjectMemoryEntry,
  type AppProjectSummary,
  type AppProjectThread,
  type AppProjectUsage,
  type AppProjectDailyUsage,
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
} from '../../core/api';
import { pendingPromptTurn } from '../../core/client';
import type { ChatTurn, QueuedPromptView } from '../../core/client/types';
import { queuedContentAttachment } from '../client/attachmentsToContent';
import { getClientApi } from '../client/api';
import { clientLocale } from '../client/deps';
import { createKeyedRefetch } from '../lib/keyedRefetch';
import { movedQueue } from '../lib/queueOrder';
import { agentStatesStore } from '../stores/agentStates';
import { projectNewsStore } from '../stores/projectNews';
import { projectsStore, projectThreadKey, type LoadOptions } from '../stores/projects';
import { armProjectWelcomeReveal } from './useProjectWelcomeReveal';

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

type ProjectsStore = ReturnType<typeof projectsStore>;
export type ProjectActions = ReturnType<typeof createProjectActions>;

const actionsByStore = new WeakMap<ProjectsStore, ProjectActions>();

export function projectActions(): ProjectActions {
  const store = projectsStore();
  let actions = actionsByStore.get(store);
  if (actions === undefined) {
    actions = createProjectActions(store);
    actionsByStore.set(store, actions);
  }
  return actions;
}

function createProjectActions(store: ProjectsStore) {
  let listAsked = false;

  const listRefetch = createKeyedRefetch<AppProjectSummary[], LoadOptions>(
    (_key, options) => getClientApi().listProjects({ archived: 'all', background: options?.background }),
    (_key, list) => store.setProjectList(list),
  );
  const detailRefetch = createKeyedRefetch<AppProjectDetail, LoadOptions>(
    (projectId, options) => getClientApi().getProject(projectId, { background: options?.background }),
    (projectId, detail) => store.storeDetail(projectId, detail),
  );
  const threadsRefetch = createKeyedRefetch<SessionThreadsSnapshot, LoadOptions>(
    (sessionId, options) =>
      getClientApi().listSessionThreadsSnapshot(sessionId, { background: options?.background }),
    (sessionId, snapshot) => {
      projectNewsStore().markDoneSeen(snapshot.threads);
      store.storeThreadsSnapshot(sessionId, snapshot);
    },
  );
  const usageRefetch = createKeyedRefetch<AppProjectUsage, LoadOptions>(
    (projectId, options) =>
      getClientApi().getProjectUsage(projectId, { background: options?.background }),
    (projectId, usage) => store.setUsage(projectId, usage),
  );
  const dailyUsageRefetch = createKeyedRefetch<AppProjectDailyUsage, LoadOptions>(
    (projectId, options) =>
      getClientApi().getProjectDailyUsage(projectId, Intl.DateTimeFormat().resolvedOptions().timeZone, {
        background: options?.background,
      }),
    (projectId, daily) => store.setDailyUsage(projectId, daily),
  );

  function upsertSummary(summary: AppProjectSummary): void {
    listRefetch.outdate(LIST);
    detailRefetch.outdate(summary.id);
    store.upsertSummary(summary);
  }

  function setDetail(detail: AppProjectDetail): void {
    listRefetch.outdate(LIST);
    detailRefetch.outdate(detail.id);
    store.setDetail(detail);
  }

  function removeProjectLocal(projectId: string): void {
    listRefetch.outdate(LIST);
    detailRefetch.forget(projectId);
    usageRefetch.forget(projectId);
    dailyUsageRefetch.forget(projectId);
    store.removeProjectLocal(projectId);
  }

  function patchDetail(
    projectId: string,
    patch: (detail: AppProjectDetail) => Partial<AppProjectDetail>,
  ): void {
    detailRefetch.outdate(projectId);
    store.patchDetail(projectId, patch);
  }

  async function loadProjects(options?: LoadOptions): Promise<AppProjectSummary[]> {
    listAsked = true;
    if (!options?.background) store.setListLoading(true);
    try {
      return await listRefetch.run(LIST, options);
    } finally {
      if (!options?.background) store.setListLoading(false);
    }
  }

  async function loadProject(
    projectId: string,
    options?: LoadOptions,
  ): Promise<AppProjectDetail | null> {
    if (!options?.background) store.setDetailLoading(projectId, true);
    try {
      return await detailRefetch.run(projectId, options);
    } catch (error) {
      if (isDaemonApiError(error) && error.code === PROJECT_NOT_FOUND_CODE) removeProjectLocal(projectId);
      store.setLoadError(projectId, error instanceof Error ? error.message : String(error));
      return null;
    } finally {
      if (!options?.background) store.setDetailLoading(projectId, false);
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
    patchDetail(projectId, ({ files, outcome, outputs }) => ({
      files: files.filter((file) => file.id !== fileId),
      outcome: outcome?.filter((entry) => entry.id !== fileId),
      outputs: outputs.filter((output) => output.id !== fileId),
    }));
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

  function setSessionThreads(sessionId: string, threads: AppProjectThread[]): void {
    threadsRefetch.outdate(sessionId);
    projectNewsStore().markDoneSeen(threads);
    store.setSessionThreads(sessionId, threads);
  }

  async function loadSessionThreads(
    sessionId: string,
    options?: LoadOptions,
  ): Promise<AppProjectThread[]> {
    if (!options?.background) store.setThreadsLoading(sessionId, true);
    try {
      return (await threadsRefetch.run(sessionId, options)).threads;
    } catch {
      return store.threadsBySession[sessionId] ?? [];
    } finally {
      if (!options?.background) store.setThreadsLoading(sessionId, false);
    }
  }

  function upsertThreads(sessionId: string, threads: readonly AppProjectThread[]): void {
    threadsRefetch.outdate(sessionId);
    projectNewsStore().markDoneSeen(threads);
    store.upsertThreads(sessionId, threads);
  }

  async function createThread(
    sessionId: string,
    input: CreateProjectThreadInput,
  ): Promise<CreatedProjectThread> {
    const created = await getClientApi().createSessionThread(sessionId, input);
    const { modelFallback: _once, ...thread } = created;
    upsertThreads(sessionId, [thread]);
    return created;
  }

  async function updateThread(
    sessionId: string,
    threadId: string,
    input: UpdateProjectThreadInput,
  ): Promise<AppProjectThread> {
    const updated = await getClientApi().updateSessionThread(sessionId, threadId, input);
    upsertThreads(sessionId, [updated]);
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
    threadsRefetch.outdate(sessionId);
    store.removeThread(sessionId, threadId);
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
    store.removePendingMessage(sessionId, messageId);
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
      sessionId,
      threadId,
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
      sessionId,
      agentId,
      optimistic,
      async () => (await getClientApi().submitPrompt(sessionId, request)).acceptedAs,
    );
  }

  function threadIsBusy(sessionId: string, threadId: string): boolean {
    const state = agentStatesStore().stateOf(sessionId, threadId);
    return state?.status === 'running'
      || state?.compacting === true
      || state?.pendingCompaction !== undefined
      || (store.threadQueueByKey[projectThreadKey(sessionId, threadId)]?.length ?? 0) > 0;
  }

  async function sendOptimistically(
    sessionId: string,
    threadId: string,
    optimistic: AppMessage,
    deliver: () => Promise<'turn' | 'steer' | 'queue' | undefined>,
  ): Promise<void> {
    const key = projectThreadKey(sessionId, threadId);
    const waits = optimistic.metadata?.['kimiWeb.steered'] !== true && threadIsBusy(sessionId, threadId);
    store.addOptimisticPrompt(key, waits ? { ...optimistic, metadata: { ...optimistic.metadata, 'kimiWeb.queued': true } } : optimistic);
    try {
      const acceptedAs = await deliver();
      if (acceptedAs !== undefined) {
        store.acceptOptimisticPrompt(key, optimistic.id, acceptedAs);
      }
    } catch (error) {
      store.dropOptimisticPrompt(key, optimistic.id);
      throw error;
    }
  }

  function compactThread(sessionId: string, threadId: string, instruction?: string) {
    return getClientApi().compactSession(sessionId, instruction, threadId);
  }

  function mergedThreadTurns(
    sessionId: string,
    threadId: string,
    baseTurns: readonly ChatTurn[],
  ): ChatTurn[] {
    const key = projectThreadKey(sessionId, threadId);
    const optimistic = store.optimisticThreadPromptsByKey[key] ?? [];
    const queued = new Set((store.threadQueueByKey[key] ?? []).map((item) => item.promptId));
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
    const pendingAgentTurns = store.pendingProjectMessageTurnsFor(
      sessionId,
      threadId,
      withOptimistic,
      baseCount + optimisticTurns.length + 1,
    );
    if (pendingAgentTurns.length === 0) return [...withOptimistic];
    return [...withOptimistic, ...pendingAgentTurns];
  }

  function queuedThreadPromptsFor(sessionId: string, threadId: string): QueuedPromptView[] {
    const key = projectThreadKey(sessionId, threadId);
    const entries = store.threadQueueByKey[key] ?? [];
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
    const key = projectThreadKey(sessionId, threadId);
    await getClientApi().abortQueuedPrompt(sessionId, threadId, promptId);
    store.removeQueuedEntry(key, promptId);
  }

  async function reorderQueuedThreadPrompt(
    sessionId: string,
    threadId: string,
    fromIndex: number,
    toIndex: number,
  ): Promise<void> {
    const key = projectThreadKey(sessionId, threadId);
    const entries = store.threadQueueByKey[key] ?? [];
    if (fromIndex === toIndex || fromIndex < 0 || fromIndex >= entries.length || toIndex < 0 || toIndex >= entries.length) {
      return;
    }
    const movedEntry = entries[fromIndex];
    if (movedEntry === undefined) return;
    const rest = entries.filter((_, idx) => idx !== fromIndex);
    const beforePromptId = toIndex >= rest.length ? undefined : rest[toIndex]?.promptId;
    const reordered = movedQueue(entries, movedEntry.promptId, beforePromptId);
    if (reordered !== undefined) store.replaceThreadQueue(key, reordered);
    await getClientApi().moveQueuedPrompt(sessionId, threadId, movedEntry.promptId, beforePromptId);
  }

  function applyProjectUpdated(projectId: string, areas: readonly AppProjectChangeArea[]): void {
    if (areas.includes('deleted')) {
      removeProjectLocal(projectId);
      return;
    }
    if (store.listLoaded && areas.some((area) => LIST_AREAS.includes(area))) refreshProjects();
    if (store.detailById[projectId] !== undefined && areas.some((area) => DETAIL_AREAS.includes(area))) {
      void loadProject(projectId, { background: true });
    }
    if (store.usageById[projectId] !== undefined && areas.includes('usage')) {
      void loadUsage(projectId, { background: true }).catch(() => {});
    }
    if (store.dailyUsageById[projectId] !== undefined && areas.includes('usage')) {
      void loadDailyUsage(projectId, { background: true }).catch(() => {});
    }
  }

  function refreshLoaded(): void {
    if (listAsked) refreshProjects();
    for (const projectId of Object.keys(store.detailById)) {
      void loadProject(projectId, { background: true });
    }
    for (const sessionId of Object.keys(store.threadsBySession)) {
      void loadSessionThreads(sessionId, { background: true });
    }
    for (const projectId of Object.keys(store.usageById)) {
      void loadUsage(projectId, { background: true }).catch(() => {});
    }
    for (const projectId of Object.keys(store.dailyUsageById)) {
      void loadDailyUsage(projectId, { background: true }).catch(() => {});
    }
  }

  function $resetSession(sessionId: string): void {
    threadsRefetch.forget(sessionId);
    store.$resetSession(sessionId);
  }

  function resetProjects(): void {
    store.resetProjects();
    listAsked = false;
    listRefetch.forget();
    detailRefetch.forget();
    threadsRefetch.forget();
    usageRefetch.forget();
    dailyUsageRefetch.forget();
  }

  return {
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
    downloadFile,
    fetchProjectSession,
    createProjectSession,
    attachProjectSession,
    setSessionThreads,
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
    submitThreadPrompt,
    activateThreadSkill,
    compactThread,
    mergedThreadTurns,
    queuedThreadPromptsFor,
    removeQueuedThreadPrompt,
    reorderQueuedThreadPrompt,
    applyProjectUpdated,
    refreshLoaded,
    $resetSession,
    resetProjects,
  };
}
