import { h, type Component } from 'vue';
import { classifySessionEnvironment, isDesktop } from '@moonshot-ai/app-core/lib';
import { useSidebarTabs } from '@moonshot-ai/app-core/composables';
import type { AppSessionWorktree } from '@moonshot-ai/app-core/api';
import type { ToastOptions } from '@moonshot-ai/app-ui';
import { planAdminBatchToast, undoBatchDirectionOf, type AdminBatchToastPlan } from '../client/adminBatchToast';
import { t } from '../client/deps';
import { notifySessionDestroyed } from '../client/sessionLifecycle';
import { dismissToastByKey, nextToastKey, onToast, toast, toastReplaceRevision } from '../client/toast';
import { openArchivedSettings } from '../contracts';
import { sessionListStore } from '../stores/sessionList';
import { sessionsStore } from '../stores/sessions';
import { worktreesStore } from '../stores/worktrees';
import { useConfirmDialog } from './useConfirmDialog';
import { useSessionActions } from './useSessionActions';
import { useSessionAdmin } from './useSessionAdmin';
import { useSessionViews } from './useSessionViews';
import { toastWithManage, useWorktreeManageDialogs } from './useWorktreeManageDialogs';

type AppActionToastInput =
  | { kind: 'archive'; id: string; reopen?: boolean }
  | { kind: 'delete' }
  | { kind: 'export'; state: 'running' | 'done' }
  | { kind: 'adminBatch'; plan: AdminBatchToastPlan }
  | { kind: 'attachmentOpen'; name: string };

function createSessionToasts() {
  const { sessionsForView } = useSessionViews();
  const { confirm } = useConfirmDialog();

  let latestActionToastKey = 0;
  let exportToastInFlight = false;

  function observeActionToastDismiss(): () => void {
    return onToast((event) => {
      if (event.type === 'dismiss' && event.key === latestActionToastKey) {
        latestActionToastKey = 0;
      }
    });
  }

  async function undoArchive(id: string, reopen: boolean, key: number): Promise<void> {
    if (reopen) {
      await sessionListStore().archiveSession(id);
      if (sessionsForView.value.some((s) => s.id === id)) return;
      notifySessionDestroyed(id);
      if (latestActionToastKey !== key) return;
      showActionToast({ kind: 'archive', id });
      return;
    }
    if (await sessionListStore().restoreSession(id)) {
      dismissToastByKey(key);
    }
  }

  async function undoAdminBatch(plan: AdminBatchToastPlan, key: number): Promise<void> {
    const direction = undoBatchDirectionOf(plan.direction);
    const { archiveSessions, restoreSessions } = useSessionAdmin();
    const outcome =
      direction === 'archive'
        ? await archiveSessions(plan.ids)
        : await restoreSessions(plan.ids);
    const nextPlan = planAdminBatchToast(direction, outcome);
    if (nextPlan === null || latestActionToastKey !== key) return;
    showActionToast({ kind: 'adminBatch', plan: nextPlan });
  }

  function archiveToastBody(id: string, reopen: boolean, key: number): Component {
    return () => {
      const undo = h(
        'button',
        { type: 'button', onClick: () => void undoArchive(id, reopen, key) },
        t('sidebar.archiveToastUndo'),
      );
      if (useSidebarTabs().sidebarTabs.value) {
        return [reopen ? t('sidebar.reopenToastLead') : t('sidebar.completeToastLead'), undo];
      }
      if (typeof window !== 'undefined' && window.matchMedia('(max-width: 640px)').matches) return [undo];
      return [
        undo,
        t('sidebar.archiveToastMid'),
        h(
          'button',
          { type: 'button', onClick: () => openArchivedSettings() },
          t('sidebar.archiveToastSettings'),
        ),
        t('sidebar.archiveToastTail'),
      ];
    };
  }

  function actionToastOptions(input: AppActionToastInput, key: number): ToastOptions {
    if (input.kind === 'archive') {
      return { layout: 'bar', mode: 'replace', body: archiveToastBody(input.id, input.reopen === true, key) };
    }
    if (input.kind === 'adminBatch') {
      const { plan } = input;
      return {
        layout: 'bar',
        mode: 'replace',
        title: `${t(plan.direction === 'archive' ? 'admin.batchDoneToast' : 'admin.batchReopenedToast', { n: plan.succeeded })}${plan.failed > 0 ? t('admin.batchFailedSuffix', { n: plan.failed }) : ''}`,
        actions: [{ label: t('admin.undo'), onClick: () => undoAdminBatch(plan, key) }],
      };
    }
    if (input.kind === 'delete') {
      return { layout: 'bar', mode: 'replace', title: t('sidebar.deleteToast') };
    }
    if (input.kind === 'attachmentOpen') {
      return { layout: 'bar', mode: 'replace', title: t('composer.attachmentOpenUnsupported', { name: input.name }), duration: 4000 };
    }
    return {
      layout: 'bar',
      mode: 'replace',
      title: input.state === 'running' ? t('commands.export.started') : t('commands.export.done'),
      running: input.state === 'running',
      variant: input.state === 'done' ? 'success' : 'info',
      duration: input.state === 'running' ? 60000 : 4000,
    };
  }

  function showActionToastWithKey(input: AppActionToastInput, key: number): void {
    latestActionToastKey = key;
    toast(actionToastOptions(input, key), key);
  }

  function showActionToast(input: AppActionToastInput): void {
    showActionToastWithKey(input, nextToastKey());
  }

  async function archiveSessionWithToast(id: string): Promise<void> {
    await sessionListStore().archiveSession(id);
    if (sessionsForView.value.some((s) => s.id === id)) return;
    notifySessionDestroyed(id);
    showActionToast({ kind: 'archive', id });
  }

  async function deleteWorktreeSessionWithToast(
    id: string,
    title: string,
    path: string,
    branch: string | undefined,
  ): Promise<boolean> {
    let branchRequested = false;
    const outcome = await useWorktreeManageDialogs().requestSessionDeletion(
      { sessionId: id, title, path, ...(branch === undefined ? {} : { branch }) },
      ({ deleteBranch }) => {
        branchRequested = deleteBranch;
        return sessionListStore().deleteSessionWithOptions(id, { removeWorktree: true, deleteBranch });
      },
    );
    if (!outcome.confirmed) return outcome.directoryMissing !== true;
    const result = outcome.value;
    if (result === null) return true;
    const worktrees = worktreesStore();
    if (result.worktree?.outcome === 'failed') {
      worktrees.recordSessionRemovalFailure({
        path,
        sessionTitle: title,
        branch,
        deleteBranch: branchRequested,
        reason: result.worktree.reason,
        output: result.worktree.output,
      });
      if (worktrees.loaded) void worktrees.load();
      toastWithManage(t('worktreeManage.toastSessionDirectoryKept'));
      return true;
    }
    if (worktrees.loaded) void worktrees.load();
    showActionToast({ kind: 'delete' });
    return true;
  }

  async function deleteSessionWithToast(
    id: string,
    opts?: { title?: string; worktree?: AppSessionWorktree },
  ): Promise<void> {
    const known =
      sessionsStore().sessions.find((s) => s.id === id) ?? sessionListStore().doneSessions.find((s) => s.id === id);
    const title = opts?.title ?? known?.title ?? id;
    const worktree = opts?.worktree ?? known?.worktree;
    if (worktree?.path !== undefined && classifySessionEnvironment({ worktree }) === 'worktree') {
      if (await deleteWorktreeSessionWithToast(id, title, worktree.path, worktree.branch)) return;
    }
    let deleted = false;
    const confirmed = await confirm({
      title: t('sidebar.deleteConfirmTitle'),
      message: t('sidebar.deleteConfirmMessage', { title }),
      confirmLabel: t('sidebar.deleteConfirmButton'),
      cancelLabel: t('common.cancel'),
      variant: 'danger',
      action: async () => {
        deleted = await sessionListStore().deleteSession(id);
      },
    });
    if (!confirmed || !deleted) return;
    showActionToast({ kind: 'delete' });
  }

  async function restoreSessionWithToast(id: string): Promise<void> {
    if (await sessionListStore().restoreSession(id)) {
      showActionToast({ kind: 'archive', id, reopen: true });
    }
  }

  async function exportSessionWithToast(id?: string): Promise<void> {
    if (exportToastInFlight) return;
    exportToastInFlight = true;
    const key = nextToastKey();
    let runningRevision = toastReplaceRevision();
    let runningShown = false;
    const slowTimer = setTimeout(() => {
      if (toastReplaceRevision() === runningRevision) {
        showActionToastWithKey({ kind: 'export', state: 'running' }, key);
        runningRevision = toastReplaceRevision();
        runningShown = true;
      }
    }, 400);
    try {
      const { exportSession } = useSessionActions();
      const ok = await exportSession(id);
      if (ok && !isDesktop) {
        if (toastReplaceRevision() === runningRevision && (!runningShown || latestActionToastKey === key)) {
          showActionToast({ kind: 'export', state: 'done' });
        }
      } else if (runningShown && latestActionToastKey === key && toastReplaceRevision() === runningRevision) {
        dismissToastByKey(key);
      }
    } finally {
      clearTimeout(slowTimer);
      exportToastInFlight = false;
    }
  }

  return {
    showActionToast,
    archiveSessionWithToast,
    deleteSessionWithToast,
    restoreSessionWithToast,
    exportSessionWithToast,
    observeActionToastDismiss,
  };
}

let sharedToasts: ReturnType<typeof createSessionToasts> | undefined;

export function useSessionToasts() {
  sharedToasts ??= createSessionToasts();
  return sharedToasts;
}
