import { ref } from 'vue';
import { defineStore } from 'pinia';
import type {
  AddProjectFileInput,
  AppEvent,
  AppProjectChangeArea,
  AppProjectDetail,
  AppProjectFile,
  AppProjectMemoryDetail,
  AppProjectMemoryEntry,
  AppProjectRole,
  AppProjectSummary,
  AppProjectThread,
  AppSession,
  AttachProjectSessionInput,
  CreateProjectInput,
  CreateProjectSessionInput,
  CreateProjectThreadInput,
  ProjectSessionActionResult,
  PromptSubmission,
  PutProjectRoleInput,
  UpdateProjectInput,
  UpdateProjectThreadInput,
} from '@moonshot-ai/app-core/api';
import { getClientApi } from '../client/api';
import { clientPinia } from './pinia';

export const useProjectsStore = defineStore('kimi.projects', () => {
  const projects = ref<AppProjectSummary[]>([]);
  const listLoaded = ref(false);
  const listLoading = ref(false);
  const detailById = ref<Record<string, AppProjectDetail>>({});
  const detailLoadingById = ref<Record<string, boolean>>({});
  const threadsBySession = ref<Record<string, AppProjectThread[]>>({});
  const threadsLoadingBySession = ref<Record<string, boolean>>({});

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
    const saved = await getClientApi().putProjectRole(projectId, role, input);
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
    const result = await getClientApi().createProjectSession(projectId, input);
    upsertSummary(result.project);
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
      .listSessionThreads(sessionId, { background: options?.background })
      .then((threads) => {
        setSessionThreads(sessionId, threads);
        return threads;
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

  async function submitThreadPrompt(
    sessionId: string,
    request: PromptSubmission,
  ): Promise<void> {
    await getClientApi().submitPrompt(sessionId, request);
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
  }

  function resetProjects(): void {
    projects.value = [];
    listLoaded.value = false;
    listLoading.value = false;
    detailById.value = {};
    detailLoadingById.value = {};
    threadsBySession.value = {};
    threadsLoadingBySession.value = {};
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
    uploadFile,
    deleteFile,
    downloadFile,
    fetchProjectSession,
    createProjectSession,
    attachProjectSession,
    threadsFor,
    setSessionThreads,
    loadSessionThreads,
    createThread,
    updateThread,
    deleteThread,
    submitThreadPrompt,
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
