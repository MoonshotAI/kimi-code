import { isDaemonApiError, type AppWorkspace, type WorktreeLookup } from '../../core/api';
import type { Translator } from '../../core/contracts';
import { logWarn, stripSurroundingQuotes, workspaceRootKey } from '../../core/lib';
import { getClientApi } from '../client/api';
import { t as translate } from '../client/deps';
import { toast } from '../client/toast';
import { track } from '../contracts';
import { workspacesStore } from '../stores/workspaces';
import { useSessionNavigation } from './useSessionSelection';
import { useWarningActions } from './useWarningActions';
import { createWorkspaceNavigation, type WorkspaceNavigation } from './useWorkspaceNavigation';
import { useWorkspaceSkillsRefresh } from './useWorkspaceSkillsRefresh';
import { useWorkspaceViews } from './useWorkspaceViews';
import { WORKTREE_RESULT_TOAST_MS, askExistingWorktreeProject } from './worktreeProjectPrompt';

const WORKSPACE_NOT_FOUND_CODE = 40410;
const WORKSPACE_DUPLICATE_DIR_CODE = 40006;

function workspaceRootsChanged(previous: AppWorkspace | undefined, next: AppWorkspace): boolean {
  if (previous === undefined) return true;
  const previousDirs = previous.additionalDirs ?? [];
  const nextDirs = next.additionalDirs ?? [];
  return (
    previous.root !== next.root ||
    previous.hostId !== next.hostId ||
    previousDirs.length !== nextDirs.length ||
    previousDirs.some((dir, index) => dir !== nextDirs[index])
  );
}

function workspaceErrorMessage(t: Translator, error: unknown): string | undefined {
  if (!isDaemonApiError(error) || error.code !== WORKSPACE_DUPLICATE_DIR_CODE || !Array.isArray(error.details)) {
    return undefined;
  }
  const detail: unknown = error.details[0];
  if (typeof detail !== 'object' || detail === null || !('directory' in detail)) return undefined;
  const directory = detail.directory;
  return typeof directory === 'string' && directory.length > 0
    ? t('workspace.dialog.duplicateDir', { directory })
    : undefined;
}

export interface WorkspaceSaveInput {
  id: string;
  name?: string;
  additionalDirs?: string[];
  primary?: string;
  projectConfigDirs?: string[];
}

export interface WorkspaceCreateInput {
  paths: string[];
  name?: string;
  hostId?: string;
}

export interface WorkspaceActionsOptions {
  t: Translator;
  refreshWorkspaceSkills: (workspace: AppWorkspace, previousWorkspace?: AppWorkspace) => void;
  navigation: WorkspaceNavigation;
}

export function createWorkspaceActions({ t, refreshWorkspaceSkills, navigation }: WorkspaceActionsOptions) {
  const store = workspacesStore();
  const { pushOperationFailure } = useWarningActions();
  const { openWorkspaceDraft } = createWorkspaceNavigation(navigation);
  const { mergedWorkspaces, workspaceById } = useWorkspaceViews();

  async function resolveWorktreeProject(root: string): Promise<AppWorkspace | 'proceed' | 'cancelled'> {
    const rootKey = workspaceRootKey(root);
    if (mergedWorkspaces.value.some((workspace) => workspace.hostId === undefined && workspaceRootKey(workspace.root) === rootKey)) {
      return 'proceed';
    }
    let lookup: WorktreeLookup | null;
    try {
      lookup = await getClientApi().lookupWorktree(root);
    } catch {
      return 'proceed';
    }
    const existing = lookup?.workspace;
    if (lookup === null || existing === undefined || workspaceRootKey(existing.root) === rootKey) return 'proceed';
    const project = workspaceById.value.get(existing.id)?.name ?? existing.name;
    const choice = await askExistingWorktreeProject({
      project,
      sessionCount: lookup.sessionCount,
      ...(lookup.branch === undefined ? {} : { branch: lookup.branch }),
    });
    if (choice === 'create') return 'proceed';
    if (choice === 'dismiss') return 'cancelled';
    store.upsertWorkspacePreserveOrder(existing);
    openWorkspaceDraft(existing.id, { entry: 'workspace' });
    toast({
      layout: 'bar',
      mode: 'replace',
      title: t('worktreeManage.switchedToProject', { project: workspaceById.value.get(existing.id)?.name ?? project }),
      duration: WORKTREE_RESULT_TOAST_MS,
    });
    return existing;
  }

  async function addWorkspaceByPath(root: string): Promise<boolean> {
    const trimmed = stripSurroundingQuotes(root);
    if (!trimmed) return false;
    store.setAddWorkspaceCancelled(false);
    const resolution = await resolveWorktreeProject(trimmed);
    if (resolution === 'cancelled') {
      store.setAddWorkspaceCancelled(true);
      return false;
    }
    if (resolution !== 'proceed') return true;
    const idempotencyKey = store.createAttemptKey(JSON.stringify({ paths: [trimmed], name: null }));
    const api = getClientApi();
    try {
      const ws = await api.addWorkspace({ root: trimmed, idempotencyKey });
      store.upsertWorkspacePreserveOrder(ws);
      openWorkspaceDraft(ws.id, { entry: 'workspace' });
      store.resetCreateWorkspaceAttempt();
      return true;
    } catch (err) {
      logWarn('[kimi-code] addWorkspaceByPath failed for', trimmed, err);
      return false;
    }
  }

  async function createWorkspace(input: WorkspaceCreateInput): Promise<AppWorkspace | undefined> {
    const [root, ...additionalDirs] = input.paths;
    if (root === undefined) return undefined;
    if (input.hostId === undefined) {
      const resolution = await resolveWorktreeProject(root);
      if (resolution === 'cancelled') return undefined;
      if (resolution !== 'proceed') return resolution;
    }
    const idempotencyKey = store.createAttemptKey(
      JSON.stringify({ paths: input.paths, name: input.name ?? null, hostId: input.hostId ?? null }),
    );
    try {
      const ws = await getClientApi().addWorkspace({
        root,
        name: input.name,
        additionalDirs: additionalDirs.length > 0 ? additionalDirs : undefined,
        idempotencyKey,
        hostId: input.hostId,
      });
      store.upsertWorkspacePreserveOrder(ws);
      track('workspace_created', { roots_count: 1 + ws.additionalDirs.length });
      openWorkspaceDraft(ws.id, { entry: 'workspace' });
      store.resetCreateWorkspaceAttempt();
      return ws;
    } catch (err) {
      pushOperationFailure('createWorkspace', err, { message: workspaceErrorMessage(t, err) });
      return undefined;
    }
  }

  async function setWorkspacePrimary(input: { id: string; path: string }): Promise<boolean> {
    const previousWorkspace = store.workspaces.find((w) => w.id === input.id);
    try {
      const ws = await getClientApi().setWorkspacePrimary(input.id, input.path);
      store.upsertWorkspacePreserveOrder(ws);
      if (workspaceRootsChanged(previousWorkspace, ws)) {
        refreshWorkspaceSkills(ws, previousWorkspace);
      }
      return true;
    } catch (err) {
      pushOperationFailure('setWorkspacePrimary', err);
      return false;
    }
  }

  async function saveWorkspace(input: WorkspaceSaveInput): Promise<boolean> {
    const current = store.workspaces.find((w) => w.id === input.id);
    const primary = input.primary;
    const primaryKey = primary === undefined ? undefined : workspaceRootKey(primary);
    if (primary !== undefined && current !== undefined && primaryKey !== workspaceRootKey(current.root)) {
      if (!current.additionalDirs.some((dir) => workspaceRootKey(dir) === primaryKey)) {
        const added = await saveWorkspace({
          id: input.id,
          additionalDirs: [...current.additionalDirs, primary],
          projectConfigDirs: input.projectConfigDirs,
        });
        if (!added) return false;
      }
      const promoted = await setWorkspacePrimary({ id: input.id, path: primary });
      if (!promoted) return false;
    }
    const registered = store.workspaces.some((w) => w.id === input.id);
    const patch: { name?: string; additionalDirs?: string[] } = {};
    if (input.name !== undefined) patch.name = input.name;
    if (input.additionalDirs !== undefined) patch.additionalDirs = input.additionalDirs;
    const previousWorkspace = store.workspaces.find((w) => w.id === input.id);
    const previousDirs = new Set((previousWorkspace?.additionalDirs ?? []).map(workspaceRootKey));
    const projectConfigDirs = new Set((input.projectConfigDirs ?? []).map(workspaceRootKey));
    try {
      const ws = await getClientApi().updateWorkspace(input.id, patch);
      store.forgetWorkspaceNameOverride(input.id);
      store.upsertWorkspacePreserveOrder(ws);
      if (input.additionalDirs !== undefined) {
        const nextDirs = new Set(ws.additionalDirs.map(workspaceRootKey));
        for (const dir of nextDirs) {
          if (!previousDirs.has(dir)) {
            track('workspace_dir_added', {
              source: projectConfigDirs.has(dir) ? 'project-config' : 'registry',
            });
          }
        }
        for (const dir of previousDirs) {
          if (!nextDirs.has(dir)) track('workspace_dir_removed', { source: 'registry' });
        }
      }
      if (input.additionalDirs !== undefined && workspaceRootsChanged(previousWorkspace, ws)) {
        refreshWorkspaceSkills(ws, previousWorkspace);
      }
      return true;
    } catch (err) {
      if (
        input.additionalDirs === undefined &&
        input.name !== undefined &&
        registered &&
        isDaemonApiError(err) &&
        err.code === WORKSPACE_NOT_FOUND_CODE
      ) {
        store.overrideWorkspaceName(input.id, input.name);
        return true;
      }
      pushOperationFailure('saveWorkspace', err, { message: workspaceErrorMessage(t, err) });
      return false;
    }
  }

  async function renameWorkspace(id: string, name: string): Promise<void> {
    await saveWorkspace({ id, name });
  }

  return {
    addWorkspaceByPath,
    createWorkspace,
    saveWorkspace,
    setWorkspacePrimary,
    renameWorkspace,
  };
}

function createSharedWorkspaceActions() {
  const { refreshSkillsForRoots } = useWorkspaceSkillsRefresh();
  return createWorkspaceActions({
    t: translate,
    refreshWorkspaceSkills: refreshSkillsForRoots,
    navigation: useSessionNavigation(),
  });
}

let sharedActions: ReturnType<typeof createSharedWorkspaceActions> | undefined;

export function useWorkspaceActions() {
  sharedActions ??= createSharedWorkspaceActions();
  return sharedActions;
}
