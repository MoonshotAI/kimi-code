import { isDaemonApiError, type AppWorkspace } from '@moonshot-ai/app-core/api';
import { workspaceRootKey } from '@moonshot-ai/app-core/lib';
import { getClientApi } from '../client/api';
import { track } from '../contracts';
import { workspaceErrorMessage, workspacesStore } from '../stores/workspaces';
import { useWarningActions } from './useWarningActions';

const WORKSPACE_NOT_FOUND_CODE = 40410;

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

export interface WorkspaceSaveInput {
  id: string;
  name?: string;
  additionalDirs?: string[];
  primary?: string;
  projectConfigDirs?: string[];
}

export interface UseWorkspaceActionsOptions {
  refreshWorkspaceSkills: (workspace: AppWorkspace, previousWorkspace?: AppWorkspace) => void;
}

export function useWorkspaceActions({ refreshWorkspaceSkills }: UseWorkspaceActionsOptions) {
  const store = workspacesStore();
  const { pushOperationFailure } = useWarningActions();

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
      pushOperationFailure('saveWorkspace', err, { message: workspaceErrorMessage(err) });
      return false;
    }
  }

  async function renameWorkspace(id: string, name: string): Promise<void> {
    await saveWorkspace({ id, name });
  }

  return {
    saveWorkspace,
    setWorkspacePrimary,
    renameWorkspace,
  };
}
