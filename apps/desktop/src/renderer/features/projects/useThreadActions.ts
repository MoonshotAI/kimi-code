import type { AppProjectThread } from '../../core/api';
import { useWarningActions } from '../../client/composables';
import { requestThreadDeletion } from './threadDeletion';
import type { ThreadMenuAction } from './ThreadMenu.vue';
import { projectActions } from '../../client/composables/projectActions';

export function useThreadActions(sessionId: () => string) {
  const { pushOperationFailure } = useWarningActions();

  async function run(operation: string, work: () => Promise<unknown>): Promise<boolean> {
    try {
      await work();
      return true;
    } catch (error) {
      pushOperationFailure(operation, error, { sessionId: sessionId() });
      return false;
    }
  }

  const stop = (threadId: string) => run('stopThread', () => projectActions().stopThread(sessionId(), threadId));
  const retry = (threadId: string) => run('retryThread', () => projectActions().retryThread(sessionId(), threadId));
  const continueAll = (threadIds?: string[]) => run('continueThreads', () => projectActions().continueInterrupted(sessionId(), threadIds));
  const setDone = (threadId: string, done: boolean) =>
    run('updateThread', () => projectActions().updateThread(sessionId(), threadId, { status: done ? 'done' : 'idle' }));
  const rename = (threadId: string, title: string) => run('updateThread', () => projectActions().updateThread(sessionId(), threadId, { title }));

  async function remove(thread: AppProjectThread): Promise<boolean> {
    let deleted = false;
    await run('deleteThread', async () => {
      deleted = await requestThreadDeletion(sessionId(), [thread.id]);
    });
    return deleted;
  }

  async function act(action: ThreadMenuAction, thread: AppProjectThread): Promise<boolean> {
    switch (action) {
      case 'stop':
        return stop(thread.id);
      case 'retry':
        return retry(thread.id);
      case 'continue':
        return thread.status === 'interrupted' ? continueAll([thread.id]) : retry(thread.id);
      case 'markDone':
        return setDone(thread.id, true);
      case 'reopen':
        return setDone(thread.id, false);
      case 'delete':
        return remove(thread);
      default:
        return false;
    }
  }

  return { act, retry, continueAll, rename, run };
}
