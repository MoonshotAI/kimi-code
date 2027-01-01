import { shallowReactive } from 'vue';
import { getClientApi } from './api';
import {
  isSessionStaleError,
  isSessionWriteConflictError,
  sessionOccupiedHolder,
  sessionOccupiedHolderClient,
  type AppSession,
  type AppSessionLockHolder,
  type AppTakeoverSessionResponse,
  type ReadRequestOptions,
} from '../../core/api';
import { isDesktop } from '../../core/lib';
import { track } from '../contracts';
import { sessionOccupiedMessage } from '../lib/sessionConflictErrors';
import { sessionAccessStore, type SessionReadOnlyInfo } from '../stores/sessionAccess';
import { sessionsStore } from '../stores/sessions';
import { warningsStore } from '../stores/warnings';
import { t } from './deps';

export interface SessionAccessChangedInput {
  sessionId: string;
  writable: boolean;
  reason?: 'takeover' | 'released' | 'acquired';
  holder?: AppSessionLockHolder;
}

type PendingSessionResume = () => void | Promise<void>;

const pendingResumeBySession = shallowReactive(new Map<string, PendingSessionResume>());
const takeoverInFlightSessions = new Set<string>();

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

async function inspectSessionTakeover(sessionId: string): Promise<AppTakeoverSessionResponse | undefined> {
  try {
    const preview = await getClientApi().takeoverSessionLock(sessionId, { mode: 'inspect' });
    return preview.status === 'inspected' && preview.available === true ? preview : undefined;
  } catch {
    return undefined;
  }
}

function applyReadOnlyState(
  sessionId: string,
  input: { reason: SessionReadOnlyInfo['reason']; holder?: AppSessionLockHolder },
): void {
  const current = sessionAccessStore().readOnlyBySession[sessionId];
  const keepActivity = current?.reason === 'in-use' && input.reason === 'in-use';
  const holder = input.holder ?? current?.holder;
  sessionAccessStore().setReadOnly(sessionId, {
    reason: input.reason,
    ...(holder === undefined ? {} : { holder }),
    ...(keepActivity && current?.activity !== undefined ? { activity: current.activity } : {}),
    ...(keepActivity && current?.backgroundTaskCount !== undefined
      ? { backgroundTaskCount: current.backgroundTaskCount }
      : {}),
  });
}

const enrichingSessions = new Set<string>();

async function enrichReadOnlySession(sessionId: string, opts?: { fetchHolder?: boolean }): Promise<void> {
  const entry = sessionAccessStore().readOnlyBySession[sessionId];
  if (entry?.reason !== 'in-use') return;
  const fetchHolder = opts?.fetchHolder === true && entry.holder === undefined;
  if (!fetchHolder && entry.activity !== undefined) return;
  if (enrichingSessions.has(sessionId)) return;
  enrichingSessions.add(sessionId);
  try {
    if (fetchHolder) {
      try {
        const detail = await getClientApi().getSession(sessionId);
        const current = sessionAccessStore().readOnlyBySession[sessionId];
        if (current === undefined) return;
        if (detail.sessionAccess?.writable === false && detail.sessionAccess.holder !== undefined) {
          sessionAccessStore().setReadOnly(sessionId, { ...current, holder: detail.sessionAccess.holder });
        }
      } catch {}
    }
    if (sessionAccessStore().readOnlyBySession[sessionId]?.reason !== 'in-use') return;
    const preview = await inspectSessionTakeover(sessionId);
    if (preview === undefined) return;
    const current = sessionAccessStore().readOnlyBySession[sessionId];
    if (current?.reason !== 'in-use') return;
    sessionAccessStore().setReadOnly(sessionId, {
      ...current,
      activity: preview.activity,
      backgroundTaskCount: preview.backgroundTasks?.length ?? 0,
    });
  } finally {
    enrichingSessions.delete(sessionId);
  }
}

export function markSessionOccupied(
  sessionId: string,
  err?: unknown,
  opts?: { reason?: SessionReadOnlyInfo['reason']; holder?: AppSessionLockHolder },
): void {
  const previous = sessionAccessStore().readOnlyBySession[sessionId];
  const wasReadOnly = previous !== undefined;
  const holder = opts?.holder ?? sessionOccupiedHolder(err);
  const reason = opts?.reason ?? 'in-use';
  applyReadOnlyState(sessionId, { reason, ...(holder === undefined ? {} : { holder }) });
  if (!wasReadOnly) {
    track('occupied_prompt_shown', {
      holder_client: sessionOccupiedHolderClient(err) ?? (holder?.clientIdentity || undefined),
      opener_client: openerClient(),
    });
  }
  const next = sessionAccessStore().readOnlyBySession[sessionId];
  const fetchHolder = next?.reason === 'in-use' && next.holder === undefined;
  const alreadyInspected = next?.reason === 'in-use' && previous?.reason === 'in-use' && previous.activity !== undefined;
  if (fetchHolder || !alreadyInspected) {
    void enrichReadOnlySession(sessionId, { fetchHolder });
  }
}

export function notifySessionConflict(err: unknown, sessionId?: string): boolean {
  if (!isSessionWriteConflictError(err)) return false;
  if (isSessionStaleError(err)) {
    track('session_stale_shown', { opener_client: openerClient() });
  }
  if (sessionId === undefined) {
    pushSessionOccupiedWarning(err);
    return true;
  }
  markSessionOccupied(sessionId, err);
  return true;
}

export function registerPendingSessionResume(sessionId: string, resume: PendingSessionResume): boolean {
  if (pendingResumeBySession.has(sessionId)) return false;
  pendingResumeBySession.set(sessionId, resume);
  return true;
}

export function hasPendingSessionResume(sessionId: string): boolean {
  return pendingResumeBySession.has(sessionId);
}

export function clearPendingSessionResume(sessionId: string): void {
  pendingResumeBySession.delete(sessionId);
}

function consumePendingSessionResume(sessionId: string): PendingSessionResume | undefined {
  const resume = pendingResumeBySession.get(sessionId);
  if (resume !== undefined) pendingResumeBySession.delete(sessionId);
  return resume;
}

export function resetSessionOccupancyState(): void {
  pendingResumeBySession.clear();
  takeoverInFlightSessions.clear();
  enrichingSessions.clear();
  sessionAccessStore().reset();
}

async function reloadSessionIntoStore(
  sessionId: string,
  opts?: { unlock?: boolean; rethrow?: boolean },
): Promise<boolean> {
  try {
    const reloaded = await getClientApi().reloadSession(sessionId);
    sessionsStore().updateSession(sessionId, (existing) => ({ ...existing, ...reloaded }));
    if (reloaded.sessionAccess?.writable === false) {
      markSessionOccupied(sessionId, undefined, {
        reason: 'in-use',
        ...(reloaded.sessionAccess.holder === undefined ? {} : { holder: reloaded.sessionAccess.holder }),
      });
      return false;
    }
    if (opts?.unlock === true) {
      clearPendingSessionResume(sessionId);
      sessionAccessStore().clearReadOnly(sessionId);
    }
    return true;
  } catch (error) {
    if (isSessionWriteConflictError(error)) {
      markSessionOccupied(sessionId, error);
      return false;
    }
    if (opts?.rethrow === true) throw error;
    return true;
  }
}

export async function refreshSessionAccess(sessionId: string, options?: ReadRequestOptions): Promise<void> {
  try {
    const detail = await getClientApi().getSession(sessionId, options);
    if (options?.signal?.aborted) return;
    syncSessionAccessFromDetail(detail);
  } catch {
    return;
  }
}

export async function reloadSessionAccessForSession(sessionId: string): Promise<boolean> {
  return reloadSessionIntoStore(sessionId, { unlock: true, rethrow: true });
}

export async function takeOverReadOnlySession(sessionId: string): Promise<boolean> {
  if (takeoverInFlightSessions.has(sessionId)) return false;
  takeoverInFlightSessions.add(sessionId);
  try {
    const result = await getClientApi().takeoverSessionLock(sessionId, { mode: 'graceful' });
    if (result.status === 'cancelled') return false;
    if (!isTakeoverSuccess(result)) {
      pushTakeoverDeclinedWarning(result);
      return false;
    }
    track('occupied_choice', { choice: 'takeover' });
    if (!(await reloadSessionIntoStore(sessionId))) return false;
    sessionAccessStore().clearReadOnly(sessionId);
    const resume = consumePendingSessionResume(sessionId);
    if (resume !== undefined) void Promise.resolve().then(resume);
    return true;
  } catch (error) {
    if (isSessionWriteConflictError(error)) {
      markSessionOccupied(sessionId, error);
      return false;
    }
    pushTakeoverDeclinedWarning({ takenOver: false, status: 'timeout' });
    return false;
  } finally {
    takeoverInFlightSessions.delete(sessionId);
  }
}

export function syncSessionAccessFromDetail(session: AppSession): void {
  if (session.sessionAccess?.writable === false) {
    applyReadOnlyState(session.id, {
      reason: 'in-use',
      ...(session.sessionAccess.holder === undefined ? {} : { holder: session.sessionAccess.holder }),
    });
    void enrichReadOnlySession(session.id);
    return;
  }
  if (session.sessionAccess?.writable === true && !takeoverInFlightSessions.has(session.id)) {
    clearPendingSessionResume(session.id);
    sessionAccessStore().clearReadOnly(session.id);
  }
}

export function handleSessionAccessChanged(event: SessionAccessChangedInput): void {
  const { sessionId, writable } = event;
  if (!writable) {
    const wasReadOnly = sessionAccessStore().isReadOnly(sessionId);
    const reason = event.reason === 'takeover' ? 'takeover' : 'in-use';
    markSessionOccupied(sessionId, undefined, {
      reason,
      ...(event.holder === undefined ? {} : { holder: event.holder }),
    });
    if (!wasReadOnly && reason === 'takeover' && sessionsStore().activeSessionId === sessionId) {
      const holder = event.holder;
      warningsStore().pushWarning({
        severity: 'warning',
        title: t('warnings.sessionOccupied.takenOverTitle'),
        message: holder !== undefined && (holder.clientDisplayName || holder.clientIdentity)
          ? t('warnings.sessionOccupied.takenOverMessage', {
              owner: holderOwnerName(holder),
              pid: holder.pid,
            })
          : t('warnings.sessionOccupied.takenOverMessageGeneric'),
      });
    }
    return;
  }
  if (takeoverInFlightSessions.has(sessionId)) return;
  clearPendingSessionResume(sessionId);
  sessionAccessStore().clearReadOnly(sessionId);
  if (event.reason === 'released') {
    void reloadSessionIntoStore(sessionId);
  }
}
