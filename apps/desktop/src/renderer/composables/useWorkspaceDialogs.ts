import { computed, nextTick, ref } from 'vue';
import {
  useAppDialogs,
  useConfirmDialog,
  useDeviceFs,
  useSessionViews,
  useWorkspaceActions,
  useWorkspaceFolderPicker,
  useWorkspaceLifecycle,
  useWorkspaceNavigation,
  useWorkspaceViews,
} from '../client/composables';
import { hostsStore, workspacesStore } from '../client/stores';
import type { Translator } from '../core/contracts';
import { pickWorkspaceDirectoryWithFallback } from '../lib/nativeWorkspacePicker';
import { track } from '../lib/track';
import type { WorkspaceView } from '../types';
import { nativeTerminalDraftKey } from './useNativeTerminal';

type WorkspaceDialogState =
  | { mode: 'create'; dirs: string[]; hostId?: string }
  | { mode: 'edit'; id: string; name: string; dirs: string[]; hostId?: string; primaryImmutable: boolean };

export interface WorkspaceDialogsHost {
  terminal: { destroySession: (key: string) => void };
  focusComposerAfterDraft: () => void;
  t: Translator;
}

export function useWorkspaceDialogs(host: WorkspaceDialogsHost) {
  const { t } = host;
  const workspaces = workspacesStore();
  const {
    showAddWorkspace,
    addWorkspaceError,
    dropPendingWorkspaceSubmit,
    completeWorkspaceCreation,
    addWorkspace,
    handleCloseAddWorkspace,
  } = useAppDialogs();
  const { sessions } = useSessionViews();
  const { activeWorkspaceId, workspacesView, defaultCreateHostId, removeWorkspaceMessage } = useWorkspaceViews();
  const { addWorkspaceByPath, createWorkspace, saveWorkspace } = useWorkspaceActions();
  const { deleteWorkspace } = useWorkspaceLifecycle();
  const { openWorkspaceDraft, openMostRecentWorkspaceByRoot } = useWorkspaceNavigation();
  const { fetchWorkspaceProjectConfigDirs } = useDeviceFs();
  const { confirm } = useConfirmDialog();

  const workspaceDialog = ref<WorkspaceDialogState | null>(null);
  const workspaceDialogBusy = ref(false);
  const remoteHosts = computed(() => hostsStore().hosts);
  const {
    folderPickerRequest,
    pickWorkspaceFolders,
    pickRemoteWorkspaceDirs,
    completeWorkspaceFolderPicker,
    cancelWorkspaceFolderPicker,
  } = useWorkspaceFolderPicker();

  function requestWorkspaceDialog(hostId?: string): void {
    workspaceDialog.value = { mode: 'create', dirs: [], hostId: hostId ?? defaultCreateHostId() };
  }

  function openWorkspaceEditor(ws: WorkspaceView): void {
    const full = workspaces.workspaces.find((w) => w.id === ws.id);
    workspaceDialog.value = {
      mode: 'edit',
      id: ws.id,
      name: full?.name ?? ws.name,
      dirs: [ws.root, ...(full?.additionalDirs ?? [])],
      hostId: ws.hostId,
      primaryImmutable: full?.kind !== 'managed',
    };
  }

  async function importProjectConfigDirs(primary: string, hostId?: string): Promise<string[] | undefined> {
    return fetchWorkspaceProjectConfigDirs(primary, hostId);
  }

  async function pickMoreWorkspaceDirs(pickerTitle?: string): Promise<string[]> {
    return pickWorkspaceDirectoryWithFallback({
      title: t('workspace.dialog.addDirs'),
      fallback: () => pickWorkspaceFolders({ title: pickerTitle }),
    });
  }

  function closeWorkspaceDialog(): void {
    const dialog = workspaceDialog.value;
    workspaceDialog.value = null;
    if (dialog?.mode === 'create') {
      workspaces.resetCreateWorkspaceAttempt();
      dropPendingWorkspaceSubmit();
    }
  }

  async function onWorkspaceDialogSubmit(payload: { name: string; dirs: string[]; hostId?: string; projectConfigDirs: string[] }): Promise<void> {
    const dialog = workspaceDialog.value;
    if (dialog === null) return;
    workspaceDialogBusy.value = true;
    try {
      if (dialog.mode === 'create') {
        const created = await createWorkspace({ paths: payload.dirs, name: payload.name, hostId: payload.hostId });
        if (created === undefined) return;
        await completeWorkspaceCreation();
        track('native_feature_used', { feature: 'workspace_picker' });
      } else {
        const current = workspaces.workspaces.find((w) => w.id === dialog.id);
        const saved = await saveWorkspace({
          id: dialog.id,
          ...(payload.name !== (current?.name ?? dialog.name) ? { name: payload.name } : {}),
          additionalDirs: payload.dirs.slice(1),
          primary: payload.dirs[0],
          projectConfigDirs: payload.projectConfigDirs,
        });
        if (!saved) return;
      }
      workspaceDialog.value = null;
    } finally {
      workspaceDialogBusy.value = false;
    }
  }

  async function handleAddWorkspace(root: string): Promise<void> {
    const added = await addWorkspace(root);
    if (!added) {
      addWorkspaceError.value = t('workspace.addFailed');
      showAddWorkspace.value = true;
    }
  }

  async function handleDropWorkspacePaths(paths: string[]): Promise<void> {
    for (const path of paths) {
      const added = await addWorkspace(path);
      if (!added) {
        addWorkspaceError.value = t('workspace.addFailed');
        showAddWorkspace.value = true;
        break;
      }
      track('native_feature_used', { feature: 'workspace_drop' });
    }
  }

  async function openWorkspaceByRoot(root: string, newChat = false): Promise<void> {
    if (newChat) {
      handleCloseAddWorkspace();
      await nextTick();
    }
    const existing = openMostRecentWorkspaceByRoot(root, newChat);
    if (existing) {
      if (newChat) host.focusComposerAfterDraft();
      return;
    }
    const added = newChat ? await addWorkspaceByPath(root) : await addWorkspace(root);
    if (!added) {
      addWorkspaceError.value = t('workspace.addFailed');
      showAddWorkspace.value = true;
    } else if (newChat && activeWorkspaceId.value) {
      openWorkspaceDraft(activeWorkspaceId.value, { entry: 'newChat' });
      host.focusComposerAfterDraft();
    }
  }

  async function confirmDeleteWorkspace(id: string): Promise<void> {
    const sessionIds = sessions.value
      .filter((s) => workspaces.sessionBelongsToWorkspace(s, id))
      .map((s) => s.id);
    const confirmed = await confirm({
      title: t('sidebar.removeWorkspace'),
      message: removeWorkspaceMessage(id, t),
      confirmLabel: t('workspace.removeAction'),
      variant: 'danger',
      action: async () => {
        await deleteWorkspace(id);
      },
    });
    if (!confirmed) return;
    if (workspacesView.value.some((w) => w.id === id)) return;
    for (const sessionId of sessionIds) {
      host.terminal.destroySession(sessionId);
    }
    host.terminal.destroySession(nativeTerminalDraftKey(id));
  }

  const mobileAddWorkspaceError = ref<string | null>(null);

  async function handleMobileAddWorkspaces(paths: string[]): Promise<boolean> {
    mobileAddWorkspaceError.value = null;
    for (const root of paths) {
      const added = await addWorkspace(root);
      if (!added) {
        mobileAddWorkspaceError.value = t('workspace.addFailed');
        return false;
      }
    }
    return true;
  }

  return {
    workspaceDialog,
    workspaceDialogBusy,
    remoteHosts,
    folderPickerRequest,
    pickRemoteWorkspaceDirs,
    completeWorkspaceFolderPicker,
    cancelWorkspaceFolderPicker,
    requestWorkspaceDialog,
    openWorkspaceEditor,
    importProjectConfigDirs,
    pickMoreWorkspaceDirs,
    closeWorkspaceDialog,
    onWorkspaceDialogSubmit,
    handleAddWorkspace,
    handleDropWorkspacePaths,
    openWorkspaceByRoot,
    confirmDeleteWorkspace,
    mobileAddWorkspaceError,
    handleMobileAddWorkspaces,
  };
}
