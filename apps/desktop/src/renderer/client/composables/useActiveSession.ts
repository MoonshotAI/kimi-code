import { computed } from 'vue';
import type { AppSession } from '../../core/api';
import { classifySessionEnvironment, type SessionEnvironmentKind } from '../../core/lib';
import { sessionsStore } from '../stores/sessions';

function createActiveSession() {
  const activeSessionId = computed<string>(() => sessionsStore().activeSessionId ?? '');

  const activeSessionWorktree = computed<AppSession['worktree']>(
    () => sessionsStore().sessions.find((session) => session.id === sessionsStore().activeSessionId)?.worktree,
  );

  const activeSessionEnvironment = computed<SessionEnvironmentKind>(() =>
    classifySessionEnvironment({ worktree: activeSessionWorktree.value }),
  );

  return { activeSessionId, activeSessionWorktree, activeSessionEnvironment };
}

let sharedActiveSession: ReturnType<typeof createActiveSession> | undefined;

export function useActiveSession() {
  sharedActiveSession ??= createActiveSession();
  return sharedActiveSession;
}
