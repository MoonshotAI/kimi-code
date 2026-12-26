import { computed, inject, reactive, type ComputedRef, type InjectionKey } from 'vue';
import { OpenThreadLinkKey, ResolveImageKey } from '../../core/contracts';
import { panelApiKey } from '../../client/panel';
import { projectsStore, sessionsStore } from '../../client/stores';
import type { AppProjectRole, AppProjectThread, AppThreadCompaction } from '../../core/api';
import { threadRole, threadRoleName } from '../projects/threadPresentation';
import type { ProjectLineScope } from './projectTools';
import { projectFolders, type PathFolder } from '../lib/displayPath';
import { createCwdAssumedResolver, imageSourceIn } from './turnFilePathIndex';
import { isCoordinatorAgent } from './projectMessageView';
import { projectActions } from '../../client/composables/projectActions';

export interface ProjectChatContext {
  scope: ComputedRef<ProjectLineScope | undefined>;
  side: ComputedRef<'chat' | 'thread'>;
  selfId: ComputedRef<string>;
  highlightId: ComputedRef<string | undefined>;
  searching: ComputedRef<boolean>;
  unfolded: (id: string) => boolean | undefined;
  setUnfolded: (id: string, open: boolean) => void;
  titles: ComputedRef<Record<string, string>>;
  titleOf: (threadId: string) => string;
  roleOf: (threadId: string) => { name: string; role?: AppProjectRole } | undefined;
  threadOf: (threadId: string) => AppProjectThread | undefined;
  threadGone: (threadId: string) => boolean;
  queuedFor: (messageId: string) => string[];
  compactionOf: (threadId: string, compactionId: string) => AppThreadCompaction | undefined;
  folderOf: (agentId: string | undefined) => string | undefined;
  folders: ComputedRef<readonly PathFolder[]>;
  linked: ComputedRef<boolean>;
  openPeer: (threadId: string, messageId?: string) => void;
  sendNow: (messageId: string) => void;
  editRole?: (roleId: string) => void;
}

export const ProjectChatContextKey: InjectionKey<ProjectChatContext> = Symbol('projectChatContext');
export const EditProjectRoleKey: InjectionKey<(roleId: string) => void> = Symbol('editProjectRole');

const foldsByHistory = new WeakMap<Map<string, unknown>, Map<string, boolean>>();
function foldsOf(history: Map<string, unknown>): Map<string, boolean> {
  let folds = foldsByHistory.get(history);
  if (folds === undefined) foldsByHistory.set(history, (folds = reactive(new Map<string, boolean>())));
  return folds;
}

export function createProjectChatContext(options: {
  sessionId?: () => string | null | undefined;
  threadId?: () => string | undefined;
  highlightId?: () => string | undefined;
  searching?: () => boolean | undefined;
  history?: Map<string, unknown>;
} = {}): ProjectChatContext {
  const resolveThreadLink = inject(OpenThreadLinkKey, undefined);
  const editRole = inject(EditProjectRoleKey, undefined);
  const store = projectsStore();
  const sessionId = () => options.sessionId?.() ?? sessionsStore().activeSessionId ?? undefined;
  const folds = foldsOf(options.history ?? new Map<string, unknown>());
  const titles = computed(() => Object.fromEntries(store.threadsFor(sessionId()).map((thread) => [thread.id, thread.title])));
  const queued = computed(() => {
    const byId = new Map<string, string[]>();
    for (const message of store.pendingMessagesFor(sessionId())) {
      byId.set(message.id, [...(byId.get(message.id) ?? []), message.to]);
    }
    return byId;
  });
  const projectId = computed(() => sessionsStore().sessions.find((session) => session.id === sessionId())?.projectId);
  const outputsDir = computed(() => (projectId.value === undefined ? undefined : store.detailById[projectId.value]?.paths.outputsDir));
  const threadRoles = computed(() => {
    const roles = (projectId.value === undefined ? undefined : store.detailById[projectId.value]?.roles) ?? [];
    return new Map(store.threadsFor(sessionId()).map((thread) =>
      [thread.id, { name: threadRoleName(thread, roles), role: threadRole(thread, roles) }]));
  });
  const threadById = computed(() => new Map(store.threadsFor(sessionId()).map((thread) => [thread.id, thread])));
  const threadsLoaded = computed(() => {
    const sid = sessionId();
    return sid !== undefined && Object.hasOwn(store.threadsBySession, sid);
  });
  const inProject = computed(() => options.threadId?.() !== undefined || Boolean(projectId.value));
  const detail = computed(() => (projectId.value === undefined ? undefined : store.detailById[projectId.value]));
  const folders = computed(() =>
    detail.value === undefined ? [] : projectFolders(detail.value.workspacePath, detail.value.paths, store.threadsFor(sessionId())));
  return {
    scope: computed(() => (inProject.value ? { outputsDir: outputsDir.value } : undefined)),
    side: computed(() => (options.threadId?.() === undefined ? 'chat' : 'thread')),
    selfId: computed(() => options.threadId?.() ?? 'main'),
    highlightId: computed(() => options.highlightId?.()),
    searching: computed(() => options.searching?.() === true),
    unfolded: (id) => folds.get(`${sessionId()}:${id}`),
    setUnfolded: (id, open) => void folds.set(`${sessionId()}:${id}`, open),
    titles,
    titleOf: (threadId) => titles.value[threadId] ?? threadId,
    roleOf: (threadId) => threadRoles.value.get(threadId),
    threadOf: (threadId) => threadById.value.get(threadId),
    threadGone: (threadId) => threadsLoaded.value && !threadById.value.has(threadId),
    queuedFor: (messageId) => queued.value.get(messageId) ?? [],
    folderOf: (agentId) => (isCoordinatorAgent(agentId) ? detail.value?.workspacePath : threadById.value.get(agentId!)?.workspace?.path),
    folders,
    compactionOf: (threadId, compactionId) =>
      store.threadsFor(sessionId()).find((thread) => thread.id === threadId)?.compactions?.find(({ id }) => id === compactionId),
    linked: computed(() => resolveThreadLink?.() !== undefined),
    openPeer: (threadId, messageId) => resolveThreadLink?.()?.(threadId, messageId),
    sendNow: (messageId) => {
      const sid = sessionId();
      if (sid !== undefined) void projectActions().sendPendingNow(sid, messageId).catch(() => {});
    },
    ...(editRole === undefined ? {} : { editRole }),
  };
}

export function useProjectChatContext(): ProjectChatContext {
  return inject(ProjectChatContextKey, () => createProjectChatContext(), true);
}

export function useWriterFileLinks(writer: () => string | undefined) {
  const context = useProjectChatContext();
  const panelApi = inject(panelApiKey, undefined);
  const folder = computed(() => context.folderOf(writer()));
  const resolveImage = inject(ResolveImageKey, undefined);
  const resolveFilePath = computed(() => (folder.value === undefined ? undefined : createCwdAssumedResolver(folder.value)));
  return {
    resolveImage: computed(() => {
      const resolve = resolveFilePath.value;
      return resolve === undefined || resolveImage === undefined ? undefined : (src: string) => resolveImage(imageSourceIn(src, resolve));
    }),
    panelOpenFile: panelApi?.openFile,
    openFile: computed(() => (folder.value === undefined ? undefined : panelApi?.openFile)),
    resolveFilePath,
  };
}
