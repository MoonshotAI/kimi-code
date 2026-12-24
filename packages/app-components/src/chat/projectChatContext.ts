import { computed, inject, type ComputedRef, type InjectionKey } from 'vue';
import { OpenThreadLinkKey } from '@moonshot-ai/app-core/contracts';
import { projectsStore, sessionsStore } from '@moonshot-ai/app-client/stores';
import type { AppThreadCompaction } from '@moonshot-ai/app-core/api';
import type { ProjectLineScope } from './projectTools';

export interface ProjectChatContext {
  scope: ComputedRef<ProjectLineScope | undefined>;
  side: ComputedRef<'chat' | 'thread'>;
  highlightId: ComputedRef<string | undefined>;
  titles: ComputedRef<Record<string, string>>;
  titleOf: (threadId: string) => string;
  queuedFor: (messageId: string) => string[];
  compactionOf: (threadId: string, compactionId: string) => AppThreadCompaction | undefined;
  linked: ComputedRef<boolean>;
  openPeer: (threadId: string, messageId?: string) => void;
  sendNow: (messageId: string) => void;
  editRole?: (roleId: string) => void;
}

export const ProjectChatContextKey: InjectionKey<ProjectChatContext> = Symbol('projectChatContext');
export const EditProjectRoleKey: InjectionKey<(roleId: string) => void> = Symbol('editProjectRole');

export function createProjectChatContext(options: {
  sessionId?: () => string | null | undefined;
  threadId?: () => string | undefined;
  highlightId?: () => string | undefined;
} = {}): ProjectChatContext {
  const resolveThreadLink = inject(OpenThreadLinkKey, undefined);
  const editRole = inject(EditProjectRoleKey, undefined);
  const store = projectsStore();
  const sessionId = () => options.sessionId?.() ?? sessionsStore().activeSessionId ?? undefined;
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
  const inProject = computed(() => options.threadId?.() !== undefined || Boolean(projectId.value));
  return {
    scope: computed(() => (inProject.value ? { outputsDir: outputsDir.value } : undefined)),
    side: computed(() => (options.threadId?.() === undefined ? 'chat' : 'thread')),
    highlightId: computed(() => options.highlightId?.()),
    titles,
    titleOf: (threadId) => titles.value[threadId] ?? threadId,
    queuedFor: (messageId) => queued.value.get(messageId) ?? [],
    compactionOf: (threadId, compactionId) =>
      store.threadsFor(sessionId()).find((thread) => thread.id === threadId)?.compactions?.find(({ id }) => id === compactionId),
    linked: computed(() => resolveThreadLink?.() !== undefined),
    openPeer: (threadId, messageId) => resolveThreadLink?.()?.(threadId, messageId),
    sendNow: (messageId) => {
      const sid = sessionId();
      if (sid !== undefined) void store.sendPendingNow(sid, messageId).catch(() => {});
    },
    ...(editRole === undefined ? {} : { editRole }),
  };
}

export function useProjectChatContext(): ProjectChatContext {
  return inject(ProjectChatContextKey, () => createProjectChatContext(), true);
}
