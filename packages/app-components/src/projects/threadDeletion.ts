import { shallowRef } from 'vue';
import { projectsStore, sessionsStore } from '@moonshot-ai/app-client/stores';

export interface ThreadDeletionRequest {
  readonly projectId: string;
  readonly sessionId: string;
  readonly threadIds: string[];
  readonly finish: (deletedIds: readonly string[]) => void;
}

export const threadDeletionRequest = shallowRef<ThreadDeletionRequest | null>(null);

function projectOfSession(sessionId: string): string | undefined {
  return (
    sessionsStore().sessions.find((session) => session.id === sessionId)?.projectId ??
    projectsStore().projects.find((project) => project.coordinatorSessionId === sessionId)?.id
  );
}

export function requestThreadDeletion(sessionId: string, threadIds: readonly string[]): Promise<boolean> {
  if (threadDeletionRequest.value !== null || threadIds.length === 0) return Promise.resolve(false);
  const projectId = projectOfSession(sessionId);
  if (projectId === undefined) return Promise.reject(new Error(`session ${sessionId} has no project`));
  return new Promise((resolve) => {
    threadDeletionRequest.value = {
      projectId,
      sessionId,
      threadIds: [...threadIds],
      finish: (deletedIds) => {
        threadDeletionRequest.value = null;
        resolve(threadIds.every((id) => deletedIds.includes(id)));
      },
    };
  });
}
