import { useI18n } from 'vue-i18n';
import type { AppProjectThread } from '@moonshot-ai/app-core/api';
import { useConfirmDialog, useWarningActions } from '@moonshot-ai/app-client/composables';
import { projectsStore } from '@moonshot-ai/app-client/stores';
import type { ThreadMenuAction } from './ThreadMenu.vue';

export function useThreadActions(sessionId: () => string) {
  const { t } = useI18n();
  const { confirm } = useConfirmDialog();
  const { pushOperationFailure } = useWarningActions();
  const store = projectsStore();

  async function run(operation: string, work: () => Promise<unknown>): Promise<boolean> {
    try {
      await work();
      return true;
    } catch (error) {
      pushOperationFailure(operation, error, { sessionId: sessionId() });
      return false;
    }
  }

  const stop = (threadId: string) => run('stopThread', () => store.stopThread(sessionId(), threadId));
  const retry = (threadId: string) => run('retryThread', () => store.retryThread(sessionId(), threadId));
  const continueAll = (threadIds?: string[]) => run('continueThreads', () => store.continueInterrupted(sessionId(), threadIds));
  const setDone = (threadId: string, done: boolean) =>
    run('updateThread', () => store.updateThread(sessionId(), threadId, { status: done ? 'done' : 'idle' }));
  const rename = (threadId: string, title: string) => run('updateThread', () => store.updateThread(sessionId(), threadId, { title }));

  async function remove(thread: AppProjectThread): Promise<boolean> {
    const working = thread.status === 'working' || thread.status === 'queued';
    const confirmed = await confirm({
      title: t('projects.thread.deleteTitle', { title: thread.title }),
      message: `${t('projects.thread.deleteBody')}${working ? ` ${t('projects.thread.deleteWorking')}` : ''}`,
      confirmLabel: t('projects.thread.delete'),
      cancelLabel: t('projects.thread.cancel'),
      variant: 'danger',
    });
    return confirmed && run('deleteThread', () => store.deleteThread(sessionId(), thread.id));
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
