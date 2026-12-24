import { computed, watch, type Ref } from 'vue';
import type { AppMainFolderUser, AppProjectDetail, AppProjectThread, AppSession } from '@moonshot-ai/app-core/api';
import { getStandaloneMainViewRoute } from '../client/sessionRoute';
import { projectThreadCountsOf } from '../lib/projectThreads';
import { projectsStore } from '../stores/projects';
import { sessionShellStore } from '../stores/sessionShell';

export function useProjectsHubNavigation() {
  const projectsHubOpen = computed(() => sessionShellStore().mainView === 'projects');

  function openProjectsHub(): void {
    getStandaloneMainViewRoute()?.open('projects');
  }

  return { projectsHubOpen, openProjectsHub };
}

export function useProject(activeSession: Ref<AppSession | undefined>) {
  const store = projectsStore();

  const projectId = computed(() => activeSession.value?.projectId);
  const sessionId = computed(() => activeSession.value?.id);
  const isProjectSession = computed(() => Boolean(projectId.value));

  const project = computed<AppProjectDetail | undefined>(() => {
    const id = projectId.value;
    return id ? store.detailById[id] : undefined;
  });

  const projectLoading = computed(() => {
    const id = projectId.value;
    return id ? store.detailLoadingById[id] === true : false;
  });

  const threads = computed<readonly AppProjectThread[]>(() => store.threadsFor(sessionId.value));

  const threadsLoading = computed(() => {
    const sid = sessionId.value;
    return sid ? store.threadsLoadingBySession[sid] === true : false;
  });

  const threadCounts = computed(() => projectThreadCountsOf(threads.value));

  const waitingThreads = computed(() =>
    threads.value.filter((thread) => thread.status === 'waiting_on_you'),
  );

  const mainFolderUsers = computed<readonly AppMainFolderUser[]>(() =>
    sessionId.value === undefined ? [] : (store.mainFolderUsersBySession[sessionId.value] ?? []),
  );

  const loadError = computed(() =>
    projectId.value === undefined ? undefined : store.loadErrorById[projectId.value],
  );

  watch(
    projectId,
    (id) => {
      if (id) void store.loadProject(id);
    },
    { immediate: true },
  );

  watch(
    [sessionId, isProjectSession],
    ([sid, isProject]) => {
      if (sid && isProject) void store.loadSessionThreads(sid);
    },
    { immediate: true },
  );

  return {
    store,
    projectId,
    sessionId,
    isProjectSession,
    project,
    projectLoading,
    threads,
    threadsLoading,
    threadCounts,
    waitingThreads,
    mainFolderUsers,
    loadError,
  };
}
