import { getClientApi } from './api';
import {
  isSessionOccupiedError,
  isSessionStaleError,
  sessionOccupiedHolderClient,
  type AppSession,
  type AppSessionLockHolder,
  type AppTakeoverSessionResponse,
  type ReadRequestOptions,
} from '../../core/api';
import { isDesktop } from '../../core/lib';
import { track } from '../contracts';
import { useConfirmDialog, type ConfirmMessageBlock } from '../composables/useConfirmDialog';
import { sessionOccupiedMessage } from '../lib/sessionConflictErrors';
import { sessionAccessStore } from '../stores/sessionAccess';
import { sessionsStore } from '../stores/sessions';
import { warningsStore } from '../stores/warnings';
import { t } from './deps';

function openerClient(): 'web' | 'desktop' {
  return isDesktop ? 'desktop' : 'web';
}

function holderOwnerName(holder?: AppSessionLockHolder): string {
  return holder?.clientDisplayName || holder?.clientIdentity || t('warnings.sessionOccupied.fallbackOwner');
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
): Promise<boolean> {
  if (result === undefined || result.status === 'cancelled') return false;

  if (isTakeoverSuccess(result)) {
    sessionAccessStore().clearReadOnly(sessionId);
    await reloadSessionAfterTakeover(sessionId);
    return sessionsStore().activeSessionId === sessionId;
  }

  pushTakeoverDeclinedWarning(result);
  return false;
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

const MAX_BG_TASKS_LISTED = 5;

function formatTaskDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total < 60) return `${total}s`;
  return `${Math.floor(total / 60)}m ${total % 60}s`;
}

async function inspectSessionTakeover(sessionId: string): Promise<AppTakeoverSessionResponse | undefined> {
  try {
    const preview = await getClientApi().takeoverSessionLock(sessionId, { mode: 'inspect' });
    return preview.status === 'inspected' && preview.available === true ? preview : undefined;
  } catch {
    return undefined;
  }
}

function takeoverPreviewBlocks(preview: AppTakeoverSessionResponse | undefined): ConfirmMessageBlock[] {
  const blocks: ConfirmMessageBlock[] = [];
  if (preview?.activity === 'busy') {
    blocks.push({ type: 'text', text: t('warnings.sessionOccupied.activityBusy') });
  } else if (preview?.activity === 'awaiting_interaction') {
    blocks.push({ type: 'text', text: t('warnings.sessionOccupied.activityAwaitingInteraction') });
  } else if (preview?.activity === 'compacting') {
    blocks.push({ type: 'text', text: t('warnings.sessionOccupied.activityCompacting') });
  }
  const tasks = preview?.backgroundTasks ?? [];
  if (tasks.length > 0) {
    const now = Date.now();
    blocks.push({
      type: 'text',
      text: t('warnings.sessionOccupied.bgListTitle', { count: tasks.length }),
    });
    blocks.push({
      type: 'list',
      items: tasks.slice(0, MAX_BG_TASKS_LISTED).map((task) =>
        t('warnings.sessionOccupied.bgTaskLine', {
          tool: task.toolName ?? 'Task',
          label: task.description ?? task.taskId,
          duration: formatTaskDuration(task.startedAt === undefined ? 0 : now - task.startedAt),
        }),
      ),
      ...(tasks.length > MAX_BG_TASKS_LISTED
        ? { more: t('warnings.sessionOccupied.bgMore', { count: tasks.length - MAX_BG_TASKS_LISTED }) }
        : {}),
    });
  }
  blocks.push({ type: 'text', text: t('warnings.sessionOccupied.takingOverHint') });
  return blocks;
}

async function confirmSessionTakeover(
  err: unknown,
  sessionId: string,
  previewPromise?: Promise<AppTakeoverSessionResponse | undefined>,
): Promise<boolean> {
  const dialog = useConfirmDialog();
  if (dialog.isConfirmOpen.value) {
    pushSessionOccupiedWarning(err);
    return false;
  }
  const preview = await (previewPromise ?? inspectSessionTakeover(sessionId));
  if (dialog.isConfirmOpen.value) {
    pushSessionOccupiedWarning(err);
    return false;
  }
  let result: AppTakeoverSessionResponse | undefined;
  const confirmed = await dialog.confirm({
    title: t('warnings.sessionOccupied.stillTitle'),
    message: t('warnings.sessionOccupied.takeoverMessage'),
    blocks: takeoverPreviewBlocks(preview),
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
  return handleTakeoverOutcome(sessionId, result);
}

export async function refreshSessionAccess(sessionId: string, options?: ReadRequestOptions): Promise<void> {
  try {
    const detail = await getClientApi().getSession(sessionId, options);
    if (options?.signal?.aborted) return;
    syncSessionAccessFromDetail(detail);
    if (detail.sessionAccess?.writable !== false || options?.signal?.aborted) return;
    const preview = await inspectSessionTakeover(sessionId);
    if (preview === undefined || options?.signal?.aborted) return;
    const current = sessionAccessStore().readOnlyBySession[sessionId];
    if (current?.reason !== 'in-use') return;
    sessionAccessStore().setReadOnly(sessionId, {
      ...current,
      activity: preview.activity,
      backgroundTaskCount: preview.backgroundTasks?.length ?? 0,
    });
  } catch {
    return;
  }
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
    return await handleTakeoverOutcome(sessionId, result);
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
  let previewPromise: Promise<AppTakeoverSessionResponse | undefined> | undefined;
  for (;;) {
    try {
      return await run();
    } catch (err) {
      if (!isSessionOccupiedError(err)) throw err;
      previewPromise ??= inspectSessionTakeover(sessionId);
      const confirmed = retried
        ? await confirmSessionTakeover(err, sessionId, previewPromise)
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
