import { getClientApi } from './api';
import {
  isSessionOccupiedError,
  isSessionStaleError,
  sessionOccupiedHolderClient,
  type AppSession,
  type AppSessionLockHolder,
  type AppTakeoverSessionResponse,
} from '../../core/api';
import { isDesktop } from '../../core/lib';
import { track } from '../contracts';
import { useConfirmDialog } from '../composables/useConfirmDialog';
import { sessionOccupiedMessage } from '../lib/sessionConflictErrors';
import { sessionAccessStore } from '../stores/sessionAccess';
import { sessionsStore } from '../stores/sessions';
import { warningsStore } from '../stores/warnings';
import { t } from './deps';

const MAX_BG_TASKS_LISTED = 5;

function openerClient(): 'web' | 'desktop' {
  return isDesktop ? 'desktop' : 'web';
}

function holderOwnerName(holder?: AppSessionLockHolder): string {
  return holder?.clientDisplayName || holder?.clientIdentity || t('warnings.sessionOccupied.fallbackOwner');
}

function formatTaskDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${seconds}s`;
}

function pushSessionOccupiedWarning(err: unknown): void {
  warningsStore().pushWarning({
    severity: 'warning',
    title: t('warnings.sessionOccupied.title'),
    message: sessionOccupiedMessage(t, err),
  });
}

function pushTakeoverDeclinedWarning(result: AppTakeoverSessionResponse): void {
  if (result.status === 'cancelled') return;
  const owner = holderOwnerName(result.holder);
  const params: Record<string, unknown> = { owner, count: result.backgroundTasks?.length ?? 0 };
  if (result.status === 'timeout') {
    warningsStore().pushWarning({
      severity: 'warning',
      title: t('warnings.sessionOccupied.reasons.timeoutTitle'),
      message: t('warnings.sessionOccupied.reasons.timeout', params),
    });
    return;
  }
  if (result.status !== 'declined') return;
  const reason = result.reason;
  if (reason === undefined) {
    warningsStore().pushWarning({
      severity: 'warning',
      title: t('warnings.sessionOccupied.reasons.title'),
      message: t('warnings.sessionOccupied.reasons.timeout', params),
    });
    return;
  }

  const titles = {
    busy: 'warnings.sessionOccupied.reasons.title',
    background_tasks: 'warnings.sessionOccupied.reasons.title',
    compacting: 'warnings.sessionOccupied.reasons.title',
    awaiting_interaction: 'warnings.sessionOccupied.reasons.title',
    flush_failed: 'warnings.sessionOccupied.reasons.flushFailedTitle',
    quiescence_timeout: 'warnings.sessionOccupied.reasons.title',
  } as const;
  const messages = {
    busy: 'warnings.sessionOccupied.reasons.busy',
    background_tasks: 'warnings.sessionOccupied.reasons.background_tasks',
    compacting: 'warnings.sessionOccupied.reasons.compacting',
    awaiting_interaction: 'warnings.sessionOccupied.reasons.awaiting_interaction',
    flush_failed: 'warnings.sessionOccupied.reasons.flush_failed',
    quiescence_timeout: 'warnings.sessionOccupied.reasons.quiescence_timeout',
  } as const;
  warningsStore().pushWarning({
    severity: 'warning',
    title: t(titles[reason]),
    message: t(messages[reason], params),
  });
}

function isTakeoverSuccess(result?: AppTakeoverSessionResponse): boolean {
  return result?.status === 'accepted' || result?.status === 'already_writable';
}

async function reloadSessionAfterTakeover(sessionId: string): Promise<void> {
  try {
    await getClientApi().reloadSession(sessionId);
  } catch {
    return;
  }
}

async function handleTakeoverOutcome(
  sessionId: string,
  result: AppTakeoverSessionResponse | undefined,
  allowBackgroundTasksConfirm: boolean,
): Promise<boolean> {
  if (result === undefined || result.status === 'cancelled') return false;

  if (isTakeoverSuccess(result)) {
    sessionAccessStore().clearReadOnly(sessionId);
    await reloadSessionAfterTakeover(sessionId);
    return sessionsStore().activeSessionId === sessionId;
  }

  if (result.status === 'declined' && result.reason === 'background_tasks' && allowBackgroundTasksConfirm) {
    return confirmKillBackgroundAndTakeover(sessionId, result);
  }

  pushTakeoverDeclinedWarning(result);
  return false;
}

async function confirmKillBackgroundAndTakeover(
  sessionId: string,
  firstResult: AppTakeoverSessionResponse,
): Promise<boolean> {
  const dialog = useConfirmDialog();
  const tasks = firstResult.backgroundTasks ?? [];
  const holder = firstResult.holder;
  const now = Date.now();
  const items = tasks.slice(0, MAX_BG_TASKS_LISTED).map((task) =>
    t('warnings.sessionOccupied.bgTaskLine', {
      tool: task.toolName || task.taskId,
      label: task.description || task.taskId,
      duration: formatTaskDuration(now - (task.startedAt ?? now)),
    }),
  );
  let bgResult: AppTakeoverSessionResponse | undefined;

  const ok = await dialog.confirm({
    title: t('warnings.sessionOccupied.bgTitle'),
    blocks: [
      {
        type: 'text',
        text: t('warnings.sessionOccupied.bgMessage', {
          owner: holderOwnerName(holder),
          pid: holder?.pid ?? 0,
          count: tasks.length,
        }),
      },
      {
        type: 'list',
        items,
        ...(tasks.length > MAX_BG_TASKS_LISTED
          ? { more: t('warnings.sessionOccupied.bgMore', { count: tasks.length - MAX_BG_TASKS_LISTED }) }
          : {}),
      },
      { type: 'text', text: t('warnings.sessionOccupied.bgMessageAfter') },
    ],
    confirmLabel: t('warnings.sessionOccupied.bgConfirm'),
    variant: 'danger',
    initialFocus: 'cancel',
    action: async () => {
      bgResult = await getClientApi().takeoverSessionLock(sessionId, { mode: 'kill_background' });
    },
  });

  if (!ok || bgResult === undefined) return false;
  return handleTakeoverOutcome(sessionId, bgResult, false);
}

export async function confirmSessionOccupied(err: unknown, sessionId: string): Promise<boolean> {
  const dialog = useConfirmDialog();
  if (dialog.isConfirmOpen.value) {
    pushSessionOccupiedWarning(err);
    return false;
  }
  track('occupied_prompt_shown', {
    holder_client: sessionOccupiedHolderClient(err),
    opener_client: openerClient(),
  });
  const ok = await dialog.confirm({
    title: t('warnings.sessionOccupied.title'),
    message: sessionOccupiedMessage(t, err),
    confirmLabel: t('warnings.sessionOccupied.retry'),
    variant: 'primary',
  });
  track('occupied_choice', { choice: ok ? 'retry' : 'cancel' });
  return ok && sessionsStore().activeSessionId === sessionId;
}

async function confirmSessionTakeover(err: unknown, sessionId: string): Promise<boolean> {
  const dialog = useConfirmDialog();
  if (dialog.isConfirmOpen.value) {
    pushSessionOccupiedWarning(err);
    return false;
  }
  let result: AppTakeoverSessionResponse | undefined;
  const confirmed = await dialog.confirm({
    title: t('warnings.sessionOccupied.stillTitle'),
    message: t('warnings.sessionOccupied.takeoverMessage'),
    blocks: [{ type: 'text', text: t('warnings.sessionOccupied.takingOverHint') }],
    confirmLabel: t('warnings.sessionOccupied.takeover'),
    variant: 'danger',
    initialFocus: 'cancel',
    action: async () => {
      result = await getClientApi().takeoverSessionLock(sessionId, { mode: 'graceful' });
    },
  });
  track('occupied_choice', {
    choice: confirmed && isTakeoverSuccess(result) ? 'takeover' : 'cancel',
  });
  if (!confirmed) return false;
  return handleTakeoverOutcome(sessionId, result, true);
}

export async function reloadSessionAccessForSession(sessionId: string): Promise<boolean> {
  try {
    const reloaded = await getClientApi().reloadSession(sessionId);
    if (reloaded.sessionAccess?.writable === false) {
      sessionAccessStore().setReadOnly(sessionId, {
        ...(reloaded.sessionAccess.holder === undefined ? {} : { holder: reloaded.sessionAccess.holder }),
        reason: 'in-use',
      });
      return false;
    }
    sessionAccessStore().clearReadOnly(sessionId);
    return true;
  } catch (error) {
    if (isSessionOccupiedError(error) || isSessionStaleError(error)) {
      pushSessionOccupiedWarning(error);
      return false;
    }
    throw error;
  }
}

export async function takeOverReadOnlySession(sessionId: string): Promise<boolean> {
  try {
    const result = await getClientApi().takeoverSessionLock(sessionId, { mode: 'graceful' });
    return await handleTakeoverOutcome(sessionId, result, true);
  } catch (error) {
    if (isSessionOccupiedError(error) || isSessionStaleError(error)) {
      pushSessionOccupiedWarning(error);
      return false;
    }
    pushTakeoverDeclinedWarning({ takenOver: false, status: 'timeout' });
    return false;
  }
}

export function syncSessionAccessFromDetail(session: AppSession): void {
  if (session.sessionAccess?.writable === false) {
    sessionAccessStore().setReadOnly(session.id, {
      ...(session.sessionAccess.holder === undefined ? {} : { holder: session.sessionAccess.holder }),
      reason: 'in-use',
    });
    return;
  }
  if (session.sessionAccess?.writable === true) {
    sessionAccessStore().clearReadOnly(session.id);
  }
}

export async function retryWhileOccupied<T>(
  sessionId: string,
  run: () => Promise<T>,
  onRetry?: () => void,
): Promise<T> {
  let retried = false;
  for (;;) {
    try {
      return await run();
    } catch (err) {
      if (!isSessionOccupiedError(err)) throw err;
      const confirmed = retried
        ? await confirmSessionTakeover(err, sessionId)
        : await confirmSessionOccupied(err, sessionId);
      if (!confirmed) throw err;
      retried = true;
      onRetry?.();
    }
  }
}

export function notifySessionOccupied(err: unknown): boolean {
  if (!isSessionOccupiedError(err)) return false;
  pushSessionOccupiedWarning(err);
  return true;
}

export function notifySessionStale(err: unknown, origin: 'send' | 'operation'): boolean {
  if (!isSessionStaleError(err)) return false;
  track('session_stale_shown', { opener_client: openerClient() });
  warningsStore().pushWarning({
    severity: 'warning',
    title: t('warnings.sessionStale.title'),
    message: t(
      origin === 'operation'
        ? 'warnings.sessionStale.retryMessage'
        : 'warnings.sessionStale.message',
    ),
  });
  return true;
}
