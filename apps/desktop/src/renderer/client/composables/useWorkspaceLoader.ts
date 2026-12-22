import { watch } from 'vue';
import type { AppSession, AppWorkspace } from '@moonshot-ai/app-core/api';
import { basename, logWarn } from '@moonshot-ai/app-core/lib';
import { getClientApi } from '../client/api';
import { sessionsStore } from '../stores/sessions';
import { workspacesStore } from '../stores/workspaces';

export type WorkspaceLoadTrace = <T>(step: 'list' | 'home', request: () => Promise<T>) => Promise<T>;

export function useWorkspaceLoader() {
  const store = workspacesStore();
  const sessions = sessionsStore();

  async function listUnseenWorkspaces(candidates: readonly Pick<AppSession, 'workspaceId'>[]): Promise<void> {
    const unseen = store.claimUnseenWorkspaceIds(candidates);
    if (unseen.length === 0) return;
    const requestedAt = store.removalCheckpoint();
    try {
      store.mergeListedWorkspaces(await getClientApi().listWorkspaces(), requestedAt);
    } catch (err) {
      store.releaseUnseenWorkspaceIds(unseen);
      logWarn('[kimi-code] listing the projects of unseen sessions failed', err);
    }
  }

  async function moveWorkspaceNameOverridesToServer(list: readonly AppWorkspace[]): Promise<void> {
    const overrides = store.nameOverridesById();
    for (const workspace of list) {
      const name = overrides[workspace.id];
      if (name === undefined) continue;
      const namedOnServer = workspace.name !== basename(workspace.root);
      try {
        if (!namedOnServer && workspace.name !== name) await getClientApi().updateWorkspace(workspace.id, { name });
      } catch {
        continue;
      }
      store.forgetWorkspaceNameOverride(workspace.id);
      store.applyWorkspaceRename(workspace.id, namedOnServer ? workspace.name : name);
    }
  }

  async function loadWorkspaces(trace?: WorkspaceLoadTrace): Promise<void> {
    const requestedAt = store.removalCheckpoint();
    try {
      const api = getClientApi();
      const [list, home] = await Promise.all([
        (trace?.('list', () => api.listWorkspaces()) ?? api.listWorkspaces()).catch(() => undefined),
        (trace?.('home', () => api.getFsHome()) ?? api.getFsHome()).catch(() => ({ home: '', recentRoots: [] })),
      ]);
      if (list === undefined) {
        store.clearWorkspaces();
      } else {
        store.applyWorkspaceList(list, requestedAt);
        void moveWorkspaceNameOverridesToServer(list);
        void listUnseenWorkspaces(sessions.sessions);
      }
      store.setFsHome(home.home || null, home.recentRoots);
    } catch {}
  }

  function observeUnseenWorkspaces(): () => void {
    return watch(
      () => sessions.sessions,
      (next, previous) => {
        const known = new Set(previous.map((s) => s.id));
        void listUnseenWorkspaces(next.filter((s) => !known.has(s.id)));
      },
    );
  }

  return {
    loadWorkspaces,
    listUnseenWorkspaces,
    observeUnseenWorkspaces,
  };
}
