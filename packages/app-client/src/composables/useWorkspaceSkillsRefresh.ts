import type { AppSession, AppWorkspace } from '@moonshot-ai/app-core/api';
import { workspaceRootKey } from '@moonshot-ai/app-core/lib';
import { sessionReadScope, workspaceReadScope } from '../client/observationScope';
import { sessionsStore } from '../stores/sessions';
import { workspacesStore } from '../stores/workspaces';
import { useModelProvider } from './useModelProvider';
import { useWorkspaceTrustState } from './useWorkspaceTrustState';
import { useWorkspaceViews } from './useWorkspaceViews';

interface SkillRootsRefreshState {
  readonly rootsKey: string;
  readonly failed: boolean;
}

const refreshedSkillRootsByWorkspace = new Map<string, SkillRootsRefreshState>();

function skillRootsKey(workspace: AppWorkspace): string {
  return JSON.stringify([workspace.hostId ?? null, workspace.root, ...(workspace.additionalDirs ?? [])]);
}

function hasFailedSkillsRefresh(workspace: AppWorkspace): boolean {
  const state = refreshedSkillRootsByWorkspace.get(workspace.id);
  return state?.failed === true && state.rootsKey === skillRootsKey(workspace);
}

function forgetWorkspaceSkillRoots(workspaceId: string): void {
  refreshedSkillRootsByWorkspace.delete(workspaceId);
}

function sessionBelongsToRoots(session: AppSession, workspace: AppWorkspace): boolean {
  if (session.workspaceId !== undefined) return session.workspaceId === workspace.id;
  const sessionRoot = workspaceRootKey(session.cwd);
  return [workspace.root, ...(workspace.additionalDirs ?? [])].some(
    (dir) => workspaceRootKey(dir) === sessionRoot,
  );
}

export function useWorkspaceSkillsRefresh() {
  const { activeWorkspaceId } = useWorkspaceViews();
  const { activeWorkspaceTrust } = useWorkspaceTrustState();

  function refreshSkillsForRoots(workspace: AppWorkspace, previousWorkspace?: AppWorkspace): void {
    const rootsKey = skillRootsKey(workspace);
    const previousState = refreshedSkillRootsByWorkspace.get(workspace.id);
    if (previousState?.rootsKey === rootsKey && !previousState.failed) return;
    const sessionIds = new Set<string>();
    for (const roots of [previousWorkspace, workspace]) {
      if (roots === undefined) continue;
      for (const session of sessionsStore().sessions) {
        if (sessionBelongsToRoots(session, roots)) sessionIds.add(session.id);
      }
    }
    const {
      invalidateSkillsForWorkspace,
      invalidateSkillsForSession,
      loadSkillsForWorkspace,
      loadSkillsForSession,
    } = useModelProvider();
    invalidateSkillsForWorkspace(workspace.id);
    for (const sessionId of sessionIds) invalidateSkillsForSession(sessionId);
    const state: SkillRootsRefreshState = { rootsKey, failed: false };
    refreshedSkillRootsByWorkspace.set(workspace.id, state);
    if (activeWorkspaceId.value !== workspace.id || activeWorkspaceTrust.value !== true) return;
    const requests: Promise<boolean>[] = [
      loadSkillsForWorkspace(
        workspace.id,
        workspaceReadScope.options(workspace.id),
      ),
    ];
    const sid = sessionsStore().activeSessionId;
    const session = sessionsStore().sessions.find((candidate) => candidate.id === sid);
    if (
      sid !== undefined &&
      session !== undefined &&
      workspacesStore().sessionBelongsToWorkspace(session, workspace.id)
    ) {
      requests.push(loadSkillsForSession(sid, sessionReadScope.options(sid)));
    }
    void Promise.all(requests).then((results) => {
      if (results.every(Boolean)) return;
      if (refreshedSkillRootsByWorkspace.get(workspace.id) === state) {
        refreshedSkillRootsByWorkspace.set(workspace.id, { ...state, failed: true });
      }
    });
  }

  return { refreshSkillsForRoots, hasFailedSkillsRefresh, forgetWorkspaceSkillRoots };
}
