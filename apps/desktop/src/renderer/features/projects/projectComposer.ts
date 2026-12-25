import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { PermissionMode } from '../../core/client/types';
import { PROJECT_CHAT_SLASH_COMMANDS } from '../../core/lib';
import { threadMentionCandidates, type ThreadMentionCandidate } from '../../client/lib';
import { projectsStore, sessionsStore } from '../../client/stores';
import { threadRoleName } from './threadPresentation';
import { titled } from './titleSpacing';

export const PROJECT_PERMISSION_MODES: readonly PermissionMode[] = ['yolo', 'auto'];

export function projectIdOfSession(sessionId: string | null | undefined): string | undefined {
  if (!sessionId) return undefined;
  return sessionsStore().sessions.find((session) => session.id === sessionId)?.projectId ?? undefined;
}

export function projectThreadMentions(sessionId: string, excludeThreadId?: string): ThreadMentionCandidate[] {
  const store = projectsStore();
  const projectId = projectIdOfSession(sessionId);
  const roles = (projectId === undefined ? undefined : store.detailById[projectId]?.roles) ?? [];
  const threads = store.threadsFor(sessionId);
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  return threadMentionCandidates(threads, { excludeThreadId }).map((candidate) => {
    const thread = byId.get(candidate.id);
    const role = thread === undefined ? '' : threadRoleName(thread, roles);
    return role === '' ? candidate : { ...candidate, role };
  });
}

export function useProjectChatComposer(sessionId: () => string | null | undefined) {
  const { t } = useI18n();
  return computed(() => {
    const sid = sessionId();
    const projectId = projectIdOfSession(sid);
    if (!sid || projectId === undefined) return {};
    const store = projectsStore();
    const name = store.detailById[projectId]?.name ?? store.projects.find((project) => project.id === projectId)?.name;
    return {
      builtinCommands: PROJECT_CHAT_SLASH_COMMANDS,
      permissionModes: PROJECT_PERMISSION_MODES,
      threadMentions: projectThreadMentions(sid),
      ...(name === undefined ? {} : { idlePlaceholder: titled(t, 'composer.messageProject', { name }) }),
    };
  });
}
