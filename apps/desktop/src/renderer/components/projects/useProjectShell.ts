import { computed, nextTick, ref, watch, type InjectionKey, type Ref } from 'vue';
import type { Translator } from '../../core/contracts';
import type { AppProjectDetail, AppProjectModelFallback, AppSession } from '../../core/api';
import { openProjectThread as revealThread, projectActions, useProject, useProjectPane, type usePanelTabs } from '../../client/composables';
import { phoneStepBack } from '../../client/composables/phoneSteps';
import { projectsStore, projectWorktreesStore, sessionsStore } from '../../client/stores';

export const PROJECT_PANEL_BESIDE_MIN = 800;

export type ProjectSettingsTab = 'general' | 'notifications' | 'memory' | 'worktrees' | 'usage';

export interface ProjectDetailsHandle {
  editRole: (roleId: string) => void;
}

export interface ProjectChatHandle {
  appendToComposer: (text: string) => void;
  revealMessage: (messageId: string) => void;
  send: (text: string) => void;
  sendBlocked: boolean;
  loading: boolean;
}

export interface ProjectShellOptions {
  activeSession: Ref<AppSession | undefined>;
  panel: Pick<
    ReturnType<typeof usePanelTabs>,
    'activeTab' | 'panelTabs' | 'panelVisible' | 'panelExpanded' | 'openTab' | 'openDiffDetail' | 'hidePanel' | 'showPanel' | 'toggleExpanded'
  >;
  areaWidth: Ref<number>;
  mobile: Ref<boolean>;
  chat: () => ProjectChatHandle;
  details: () => ProjectDetailsHandle | null;
  selectSession: (sessionId: string) => void;
  openOnPhone?: (sessionId: string, keepPanel: boolean) => Promise<void>;
  leaveSession: () => void;
  pickFolder: () => Promise<string | undefined>;
  notifyError: (title: string, error: unknown, retry?: () => void) => void;
  notifyWarning: (title: string) => void;
  modelName: (id: string) => string;
  locale: Ref<string>;
  t: Translator;
}

export function useProjectShell(options: ProjectShellOptions) {
  const { activeSession, panel, areaWidth, mobile, t } = options;
  const store = projectsStore();
  const { projectId, sessionId, project, threads } = useProject(activeSession);
  const pane = useProjectPane(sessionId);

  const name = computed(() => {
    const id = projectId.value;
    if (id === undefined) return '';
    return project.value?.name ?? store.projects.find((item) => item.id === id)?.name ?? activeSession.value?.title ?? '';
  });
  const look = computed(() => {
    const id = projectId.value;
    const known = project.value ?? (id === undefined ? undefined : store.projects.find((item) => item.id === id));
    return { icon: known?.icon, color: known?.color };
  });

  const threadsLoaded = computed(() => {
    const id = sessionId.value;
    return id !== undefined && store.threadsBySession[id] !== undefined;
  });
  const expandedThreadId = computed(() => {
    const id = projectId.value === undefined || mobile.value ? undefined : pane.state.value.expandedThreadId;
    return id !== undefined && threads.value.some((thread) => thread.id === id) ? id : undefined;
  });
  const besideThreadId = computed(() =>
    panel.panelVisible.value && panel.activeTab.value?.type === 'project-threads' ? pane.state.value.threadId : undefined,
  );
  const openThreadId = computed(() => expandedThreadId.value ?? pane.state.value.threadId);

  const covering = computed(
    () => projectId.value !== undefined && !mobile.value && panel.panelVisible.value && areaWidth.value < PROJECT_PANEL_BESIDE_MIN,
  );
  const fixedTabActive = computed(() => {
    const type = panel.activeTab.value?.type;
    return type === 'project-threads' || type === 'project-details';
  });

  watch(
    [sessionId, () => (threadsLoaded.value ? threads.value.length : undefined)] as const,
    ([id, count], [previousId, previousCount]) => {
      if (projectId.value === undefined || id === undefined || id !== previousId) return;
      if (previousCount !== 0 || count === undefined || count === 0) return;
      if (!panel.panelVisible.value && !mobile.value) showThreads();
    },
  );

  watch([mobile, () => pane.state.value.expandedThreadId], ([isMobile, expanded]) => {
    if (isMobile && expanded !== undefined) pane.collapseThread();
  }, { immediate: true });

  function showThreads(): void {
    if (mobile.value) pane.closeThread();
    pane.showThreads();
    panel.openTab('project-threads');
  }

  function showDetails(): void {
    pane.showDetails();
    panel.openTab('project-details');
  }

  async function editRole(roleId: string): Promise<void> {
    showDetails();
    await nextTick();
    options.details()?.editRole(roleId);
  }

  function showChat(messageId?: string): void {
    if (expandedThreadId.value !== undefined) {
      pane.collapseThread();
      if (panel.panelVisible.value && !covering.value) panel.openTab('project-threads');
    }
    if (covering.value) panel.hidePanel();
    if (messageId !== undefined) void nextTick(() => options.chat().revealMessage(messageId));
  }

  function showChanges(threadId: string): void {
    if (threadId !== expandedThreadId.value) pane.openThread(threadId);
    const workspace = threads.value.find((item) => item.id === threadId)?.workspace;
    const root = workspace?.kind === 'worktree' && workspace.link !== 'attached' ? workspace.path : undefined;
    const target = projectWorktreesStore().mergePreviewById[projectId.value ?? '']?.targetBranch;
    void nextTick(() => panel.openDiffDetail(root, { agentId: threadId, scope: 'branch', baseRef: target || undefined }));
  }

  function openThread(threadId: string, messageId?: string, focus?: boolean): void {
    if (threadId === 'main') {
      showChat(messageId);
      return;
    }
    if (threadId === expandedThreadId.value) {
      if (covering.value) panel.hidePanel();
      pane.openThread(threadId, { expand: true, messageId, focus });
      return;
    }
    panel.openTab('project-threads');
    pane.openThread(threadId, { messageId, focus });
  }

  function expandThread(threadId: string): void {
    pane.expandThread(threadId);
    if (covering.value) panel.hidePanel();
  }

  function closePanel(): void {
    pane.closeThread();
    panel.hidePanel();
  }

  function stepBackOnPhone(): void {
    if (phoneStepBack()) return;
    if (panel.activeTab.value?.type === 'project-threads' && pane.state.value.threadId !== undefined) pane.closeThread();
    else panel.hidePanel();
  }

  async function selectChat(chatId: string, keepPanel: boolean): Promise<void> {
    if (mobile.value && options.openOnPhone) await options.openOnPhone(chatId, keepPanel);
    else options.selectSession(chatId);
  }

  function closeActiveView(): boolean {
    if (projectId.value === undefined) return false;
    if (panel.panelVisible.value && fixedTabActive.value) {
      closePanel();
      return true;
    }
    if (!panel.panelVisible.value && expandedThreadId.value !== undefined) {
      showChat();
      return true;
    }
    return false;
  }

  function modelFallbackText(fallback: AppProjectModelFallback): string {
    const requested = options.modelName(fallback.requested);
    if (fallback.used === undefined) return t('sidebar.projectModelMissing', { requested });
    if (fallback.used === fallback.requested) return t('sidebar.projectEffortDropped', { model: requested });
    return t('sidebar.projectModelReplaced', { requested, used: options.modelName(fallback.used) });
  }

  let opening = 0;
  const creating = new Map<string, Promise<AppSession>>();

  function createChat(id: string): Promise<AppSession> {
    const running = creating.get(id);
    if (running !== undefined) return running;
    const task = projectActions().createProjectSession(id, { setAsPrimary: true, locale: options.locale.value })
      .then((result) => {
        sessionsStore().upsertSessionSorted(result.session);
        if (result.modelFallback !== undefined) options.notifyWarning(modelFallbackText(result.modelFallback));
        return result.session;
      })
      .finally(() => creating.delete(id));
    creating.set(id, task);
    return task;
  }

  function chatIdOf(id: string): string | undefined {
    return store.projects.find((item) => item.id === id)?.coordinatorSessionId ?? store.detailById[id]?.coordinatorSessionId;
  }

  async function loadChat(id: string): Promise<string> {
    const chatId = chatIdOf(id);
    if (chatId === undefined && projectId.value === id && sessionId.value !== undefined) return sessionId.value;
    if (chatId === undefined) return (await createChat(id)).id;
    if (sessionsStore().sessions.some((session) => session.id === chatId)) return chatId;
    const fetched = await projectActions().fetchProjectSession(chatId);
    if (fetched === null) return (await createChat(id)).id;
    sessionsStore().upsertSessionSorted(fetched);
    return chatId;
  }

  async function openProject(id: string, keepPanel = false): Promise<void> {
    const turn = ++opening;
    const from = sessionId.value;
    const current = (): boolean => turn === opening && sessionId.value === from;
    try {
      const chatId = await loadChat(id);
      if (current()) await selectChat(chatId, keepPanel);
    } catch (error) {
      if (current()) options.notifyError(t('sidebar.projectOpenFailed'), error, () => void openProject(id, keepPanel));
    }
  }

  async function openProjectThread(id: string, threadId: string): Promise<void> {
    if (projectId.value === id && sessionId.value !== undefined) {
      void selectChat(sessionId.value, true);
      openThread(threadId);
      return;
    }
    const chatId = chatIdOf(id);
    if (chatId !== undefined) revealThread(chatId, threadId);
    await openProject(id, true);
  }

  const askBlocked = computed(() => options.chat().sendBlocked);

  function askAbout(title: string): void {
    if (askBlocked.value) return;
    options.chat().send(t('projectWorktrees.notInMain.question', { title }));
    showChat();
    if (mobile.value) closePanel();
  }

  function chatLoaded(): Promise<boolean> {
    const chatId = sessionId.value;
    return new Promise((resolve) => {
      const stop = watch([sessionId, () => options.chat().loading] as const, ([current, loading]) => {
        if (current === chatId && loading) return;
        resolve(current === chatId);
        void nextTick(() => stop());
      }, { immediate: true });
    });
  }

  async function askInProject(id: string, title: string): Promise<void> {
    if (projectId.value === id && sessionId.value !== undefined) await selectChat(sessionId.value, false);
    else await openProject(id);
    await nextTick();
    if (projectId.value !== id || !(await chatLoaded())) return;
    if (!askBlocked.value) {
      askAbout(title);
      return;
    }
    showChat();
    options.chat().appendToComposer(t('projectWorktrees.notInMain.question', { title }));
  }

  const newProjectOpen = ref(false);
  const settings = ref<{ projectId: string; tab?: ProjectSettingsTab } | null>(null);
  const deletingId = ref<string | null>(null);
  const dialogOpen = computed(() => newProjectOpen.value || settings.value !== null || deletingId.value !== null);

  function openSettings(id: string, tab?: ProjectSettingsTab): void {
    settings.value = tab === undefined ? { projectId: id } : { projectId: id, tab };
  }

  function onCreated(created: Pick<AppProjectDetail, 'id'>): void {
    newProjectOpen.value = false;
    void openProject(created.id);
  }

  async function run(title: string, action: () => Promise<unknown>): Promise<void> {
    try {
      await action();
    } catch (error) {
      options.notifyError(title, error);
    }
  }

  function renameProject(id: string, next: string): Promise<void> {
    return run(t('sidebar.projectRenameFailed'), () => projectActions().renameProject(id, next));
  }

  function archiveProject(id: string): Promise<void> {
    return run(t('sidebar.projectArchiveFailed'), async () => {
      await projectActions().archiveProject(id, true);
      onArchived(id);
    });
  }

  function restoreProject(id: string): Promise<void> {
    return run(t('sidebar.projectRestoreFailed'), () => projectActions().archiveProject(id, false));
  }

  function locateProject(id: string): Promise<void> {
    return run(t('sidebar.projectLocateFailed'), async () => {
      const workspacePath = await options.pickFolder();
      if (workspacePath) await projectActions().updateProject(id, { workspacePath });
    });
  }

  function onArchived(id: string): void {
    settings.value = null;
    if (projectId.value === id) options.leaveSession();
  }

  function onDeleted(id: string): void {
    settings.value = null;
    deletingId.value = null;
    if (projectId.value === id) options.leaveSession();
  }

  function requestRolePrompt(request: { roleId?: string; mode: 'describe' | 'change' }): void {
    const role = project.value?.roles.find((item) => item.id === request.roleId);
    const text =
      request.mode === 'change' && role
        ? t('projectDetails.rolePrompt.change', { name: role.name })
        : t('projectDetails.rolePrompt.describe');
    showChat();
    void nextTick(() => options.chat().appendToComposer(text));
  }

  const changes = computed(() => {
    const id = openThreadId.value;
    const workspace = id === undefined ? undefined : threads.value.find((item) => item.id === id)?.workspace;
    return id !== undefined && workspace?.kind === 'worktree' && workspace.link === 'attached'
      ? { agentId: id, path: workspace.path }
      : undefined;
  });

  return {
    projectId,
    sessionId,
    project,
    name,
    look,
    threads,
    pane,
    panelOpen: panel.panelVisible,
    expandedThreadId,
    besideThreadId,
    changes,
    covering,
    fixedTabActive,
    showThreads,
    showDetails,
    editRole,
    showChat,
    showChanges,
    openThread,
    expandThread,
    closePanel,
    stepBackOnPhone,
    closeActiveView,
    openProject,
    openProjectThread,
    askBlocked,
    askAbout,
    askInProject,
    newProjectOpen,
    settings,
    deletingId,
    dialogOpen,
    openSettings,
    onCreated,
    onArchived,
    onDeleted,
    renameProject,
    archiveProject,
    restoreProject,
    locateProject,
    requestRolePrompt,
  };
}

export type ProjectShell = ReturnType<typeof useProjectShell>;

export const ProjectShellKey: InjectionKey<ProjectShell> = Symbol('project-shell');
