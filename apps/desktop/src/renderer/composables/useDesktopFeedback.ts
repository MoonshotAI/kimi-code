import { onScopeDispose, shallowReactive, shallowRef, watch, type InjectionKey } from 'vue';
import { getDeviceApi } from '@moonshot-ai/app-client/client';
import type { ChatTurn } from '@moonshot-ai/app-core/client';
import { isDaemonApiError, KIMI_AUTH_REJECTED_CODE, KIMI_AUTH_REQUIRED_CODE, type AppDeviceConnection, type CreateFeedbackInput } from '@moonshot-ai/app-core/api';
import { isDesktop } from '@moonshot-ai/app-core/lib';
import { FEEDBACK_FORM_CONFIG_NAME, feedbackFormSchema, type FeedbackForm } from '@moonshot-ai/kap-server/protocol/feedback-reasons';
import { getKimiWebApi } from '../api';
import { showFeedbackError, showFeedbackReceipt, type FeedbackAttachment } from '../lib/feedbackReceipt';
import { classifyFeedbackClientError } from '../lib/feedbackTelemetry';
import { track } from '../lib/track';

export type { FeedbackAttachment } from '../lib/feedbackReceipt';
export type { FeedbackForm };

export interface GlobalFeedbackTarget {
  source: 'user_menu' | 'sidebar' | 'command' | 'menu';
  sessionId?: string;
}

export interface TurnFeedbackTarget {
  sessionId: string;
  turnId: string;
  replyId: string;
}

export type ReplyFeedbackCloseReason =
  | 'submitted'
  | 'cancelled_rating'
  | 'switched_session'
  | 'left_chat'
  | 'opened_dialog'
  | 'dismissed'
  | 'error'
  | 'account_switched'
  | 'unmounted';

export type FeedbackRating = 'up' | 'down';

interface RecordedRating {
  rating: FeedbackRating;
  feedbackId: number;
  status?: 'thanks';
  sessionUpload?: AbortController;
}

type TurnFeedback =
  | { kind: 'saving'; rating: FeedbackRating }
  | { kind: 'recorded'; record: RecordedRating }
  | { kind: 'updating'; record: RecordedRating };

interface FeedbackAccount {
  controller: AbortController;
  turnStates: Map<string, TurnFeedback>;
  thanksTimers: Map<string, ReturnType<typeof setTimeout>>;
  identity?: Promise<string | undefined>;
}

export const FEEDBACK_DESCRIPTION_LIMIT = 2000;
export const FEEDBACK_FORM_STALE_MS = 6 * 60 * 60 * 1000;

interface FeedbackFormCacheEntry {
  value?: FeedbackForm;
  fetchedAt?: number;
  inflight?: Promise<FeedbackForm | null>;
}

export function feedbackAccessFailureKey(error: unknown): 'feedback.accessDenied' | undefined {
  if (isDaemonApiError(error) && error.code === KIMI_AUTH_REJECTED_CODE) return 'feedback.accessDenied';
}

export function feedbackTurnTarget(sessionId: string | undefined, turn: ChatTurn | undefined): TurnFeedbackTarget | undefined {
  if (sessionId === undefined || turn?.sourceTurnId === undefined || turn.sourceReplyId === undefined) return;
  return { sessionId, turnId: turn.sourceTurnId, replyId: turn.sourceReplyId };
}

function turnFeedbackKey(target: TurnFeedbackTarget): string {
  return JSON.stringify([target.sessionId, target.turnId, target.replyId]);
}

export type FeedbackDeviceKind = 'local' | AppDeviceConnection | 'none';

export function useDesktopFeedback(deps: {
  signedIn: () => boolean;
  accountId: () => string | undefined;
  openLogin: () => void;
  sessionDevice: (sessionId: string) => string | undefined;
  deviceAccounts: () => Readonly<Record<string, { status: 'signedIn' | 'signedOut' } | undefined>>;
  deviceUserId: (deviceId: string) => Promise<string | undefined>;
  openDeviceLogin: (deviceId: string) => void;
  deviceConnection: (deviceId: string) => AppDeviceConnection;
}) {
  const activePopover = shallowRef<{ key: string; target: TurnFeedbackTarget }>();
  let popoverCloseMeta: { key: string; reason: ReplyFeedbackCloseReason; feedbackId?: number } | undefined;
  const accounts = shallowReactive(new Map<string | undefined, FeedbackAccount>());
  const formCache = new Map<string | undefined, FeedbackFormCacheEntry>();
  const accountEpoch = shallowRef(0);
  let activeAccountId = deps.accountId();

  function accountFor(deviceId?: string): FeedbackAccount {
    let account = accounts.get(deviceId);
    if (account === undefined) {
      account = {
        controller: new AbortController(), turnStates: shallowReactive(new Map()), thanksTimers: new Map(),
      };
      accounts.set(deviceId, account);
    }
    return account;
  }

  function clearAccountState(deviceId?: string): void {
    formCache.delete(deviceId);
    const account = accounts.get(deviceId);
    if (deviceId === undefined) accountEpoch.value += 1;
    if (account === undefined) return;
    account.controller.abort();
    if (activePopover.value !== undefined && account.turnStates.has(activePopover.value.key)) closePopover(undefined, 'account_switched');
    for (const timer of account.thanksTimers.values()) clearTimeout(timer);
    accounts.delete(deviceId);
  }

  async function ownsExistingRating(account: FeedbackAccount, deviceId: string): Promise<boolean> {
    const current = deps.deviceUserId(deviceId).catch(() => undefined);
    const [initialId, currentId] = await Promise.all([account.identity, current]);
    if (account.controller.signal.aborted) return false;
    if (initialId !== undefined && currentId !== undefined && initialId !== currentId) {
      clearAccountState(deviceId);
      return false;
    }
    if (currentId !== undefined) account.identity = current;
    return true;
  }

  watch([deps.signedIn, deps.accountId], ([signedIn, accountId], [wasSignedIn]) => {
    if (!signedIn) {
      activeAccountId = undefined;
      clearAccountState();
    } else {
      if (!wasSignedIn) formCache.delete(undefined);
      if (accountId !== undefined) {
        if (activeAccountId !== undefined && activeAccountId !== accountId) clearAccountState();
        activeAccountId = accountId;
      }
    }
  }, { flush: 'sync' });
  watch(deps.deviceAccounts, devices => {
    for (const deviceId of new Set([...accounts.keys(), ...formCache.keys()])) {
      if (deviceId !== undefined && devices[deviceId]?.status === 'signedOut') clearAccountState(deviceId);
    }
  }, { flush: 'sync' });
  onScopeDispose(() => {
    for (const deviceId of accounts.keys()) clearAccountState(deviceId);
    formCache.clear();
  });

  function state(target: TurnFeedbackTarget | undefined): TurnFeedback | undefined {
    return target === undefined ? undefined : accounts.get(deps.sessionDevice(target.sessionId))?.turnStates.get(turnFeedbackKey(target));
  }

  function isPopoverOpen(target: TurnFeedbackTarget | undefined): boolean {
    return target !== undefined && activePopover.value?.key === turnFeedbackKey(target);
  }

  function formDevice(sessionId?: string): string | undefined {
    return sessionId === undefined ? undefined : deps.sessionDevice(sessionId);
  }

  function deviceKindOf(deviceId: string | undefined): 'local' | AppDeviceConnection {
    return deviceId === undefined ? 'local' : deps.deviceConnection(deviceId);
  }

  function deviceRef(deviceId: string | undefined): { id: string; connection: AppDeviceConnection } | undefined {
    return deviceId === undefined ? undefined : { id: deviceId, connection: deps.deviceConnection(deviceId) };
  }

  function deviceKind(sessionId?: string): FeedbackDeviceKind {
    return sessionId === undefined ? 'none' : deviceKindOf(deps.sessionDevice(sessionId));
  }

  function peekForm(sessionId?: string): FeedbackForm | undefined {
    return formCache.get(formDevice(sessionId))?.value;
  }

  function revalidateForm(device: string | undefined, existing?: FeedbackFormCacheEntry): Promise<FeedbackForm | null> {
    if (existing?.inflight !== undefined) return existing.inflight;
    let rawConfig: Promise<unknown>;
    try {
      rawConfig = getDeviceApi(device).getClientConfig(FEEDBACK_FORM_CONFIG_NAME);
    } catch {
      return Promise.resolve(null);
    }
    const entry: FeedbackFormCacheEntry = existing ?? {};
    formCache.set(device, entry);
    const request = rawConfig
      .then(config => feedbackFormSchema.safeParse(config).data ?? null, () => null)
      .then(parsed => {
        if (formCache.get(device) === entry && entry.inflight === request) {
          entry.inflight = undefined;
          if (parsed !== null) {
            entry.value = parsed;
            entry.fetchedAt = Date.now();
          } else if (entry.value === undefined) {
            formCache.delete(device);
          }
        }
        return parsed;
      });
    entry.inflight = request;
    return request;
  }

  function loadForm(sessionId?: string): Promise<FeedbackForm | null> {
    const device = formDevice(sessionId);
    const existing = formCache.get(device);
    if (existing?.value !== undefined) {
      if (existing.fetchedAt === undefined || Date.now() - existing.fetchedAt >= FEEDBACK_FORM_STALE_MS) {
        void revalidateForm(device, existing);
      }
      return Promise.resolve(existing.value);
    }
    return revalidateForm(device, existing);
  }

  function prefetchForm(sessionId?: string): void {
    const device = formDevice(sessionId);
    if (device === undefined ? !deps.signedIn() : deps.deviceAccounts()[device]?.status === 'signedOut') return;
    void loadForm(sessionId);
  }

  function recordedFeedbackId(target: TurnFeedbackTarget, key: string): number | undefined {
    const saved = accounts.get(deps.sessionDevice(target.sessionId))?.turnStates.get(key);
    return saved !== undefined && saved.kind !== 'saving' ? saved.record.feedbackId : undefined;
  }

  function closePopover(target?: TurnFeedbackTarget, reason: ReplyFeedbackCloseReason = 'dismissed'): void {
    const active = activePopover.value;
    if (active === undefined || (target !== undefined && active.key !== turnFeedbackKey(target))) return;
    const feedbackId = recordedFeedbackId(active.target, active.key);
    popoverCloseMeta = { key: active.key, reason, ...(feedbackId === undefined ? {} : { feedbackId }) };
    activePopover.value = undefined;
  }

  function consumePopoverClose(target: TurnFeedbackTarget): { reason: ReplyFeedbackCloseReason; feedbackId?: number } {
    const key = turnFeedbackKey(target);
    if (popoverCloseMeta?.key === key) {
      const { reason, feedbackId } = popoverCloseMeta;
      popoverCloseMeta = undefined;
      return { reason, ...(feedbackId === undefined ? {} : { feedbackId }) };
    }
    const feedbackId = recordedFeedbackId(target, key);
    return { reason: 'unmounted', ...(feedbackId === undefined ? {} : { feedbackId }) };
  }

  function requireLogin(sessionId?: string): boolean {
    const device = sessionId === undefined ? undefined : deps.sessionDevice(sessionId);
    if (device === undefined ? deps.signedIn() : deps.deviceAccounts()[device]?.status !== 'signedOut') return true;
    closePopover(undefined, 'account_switched');
    if (device === undefined) deps.openLogin();
    else deps.openDeviceLogin(device);
    return false;
  }

  function handleLoginError(error: unknown, sessionId?: string): boolean {
    if (!isDaemonApiError(error) || error.code !== KIMI_AUTH_REQUIRED_CODE) return false;
    const device = sessionId === undefined ? undefined : deps.sessionDevice(sessionId);
    closePopover(undefined, 'error');
    if (device === undefined) deps.openLogin();
    else deps.openDeviceLogin(device);
    return true;
  }

  async function submitGlobal(input: Extract<CreateFeedbackInput, { kind: 'global' }>, attachments: FeedbackAttachment[]): Promise<number | undefined> {
    const startedAt = Date.now();
    const { signal } = accountFor().controller;
    const session = attachments.find(item => item.kind === 'session');
    const device = session === undefined ? undefined : deps.sessionDevice(session.sessionId);
    const submitter = deps.accountId();
    const uploadSession = session !== undefined;
    const uploadLogs = attachments.some((item) => item.kind === 'diagnostics');
    const mediaCount = attachments.filter((item) => item.kind === 'media').length;
    const sessionId = session?.sessionId ?? input.session_id;
    const base = () => ({
      kind: 'global' as const,
      duration_ms: Date.now() - startedAt,
      upload_session: uploadSession,
      upload_logs: uploadLogs,
      media_count: mediaCount,
      ...(sessionId === undefined ? {} : { session_id: sessionId }),
      host_kind: session === undefined ? ('none' as const) : deviceKindOf(device),
    });
    try {
      const { feedback_id: id } = await getKimiWebApi().createFeedback({
        ...input,
        client: isDesktop ? 'desktop' : 'web',
        upload_session: uploadSession,
        upload_logs: uploadLogs,
      });
      if (signal.aborted) {
        track('feedback_submit_result', { ...base(), outcome: 'aborted', feedback_id: id, error_class: 'aborted' });
        return;
      }
      const authorizeSession = session === undefined || device === undefined ? undefined : async () => {
        if (!requireLogin(session.sessionId)) return;
        const deviceSignal = accountFor(device).controller.signal;
        const userId = submitter ?? deps.accountId() ?? await getKimiWebApi().getUserInfo().then(info =>
          info.kind === 'ok' ? info.userInfo.userId : undefined);
        if (userId !== undefined && userId === await deps.deviceUserId(device)) return deviceSignal;
      };
      showFeedbackReceipt(id, attachments, signal, handleLoginError, { device: deviceRef(device), authorizeSession, globalFeedback: true });
      track('feedback_submit_result', { ...base(), outcome: 'succeeded', feedback_id: id });
      return id;
    } catch (error) {
      const classified = classifyFeedbackClientError(error, signal);
      track('feedback_submit_result', { ...base(), outcome: classified.error_class === 'aborted' ? 'aborted' : 'failed', ...classified });
      if (signal.aborted) return;
      handleLoginError(error);
      throw error;
    }
  }

  async function chooseRating(target: TurnFeedbackTarget, rating: FeedbackRating): Promise<void> {
    const startedAt = Date.now();
    const device = deps.sessionDevice(target.sessionId);
    const kind = deviceKindOf(device);
    const initial = state(target);
    const initialRecord = initial !== undefined && initial.kind !== 'saving' ? initial.record : undefined;
    const action = initialRecord?.rating === rating ? ('cancel' as const) : rating;
    const base = (feedbackId?: number) => ({
      action,
      duration_ms: Date.now() - startedAt,
      session_id: target.sessionId,
      turn_id: target.turnId,
      reply_id: target.replyId,
      host_kind: kind,
      ...(feedbackId === undefined ? {} : { feedback_id: feedbackId }),
    });
    if (!requireLogin(target.sessionId)) {
      track('reply_feedback_action', { ...base(initialRecord?.feedbackId), outcome: 'blocked' });
      return;
    }
    const key = turnFeedbackKey(target);
    const account = accountFor(device);
    if (device !== undefined) account.identity ??= deps.deviceUserId(device).catch(() => undefined);
    const { signal } = account.controller;
    const { turnStates, thanksTimers } = account;
    const current = turnStates.get(key);
    if (current !== undefined && current.kind !== 'recorded') return;
    let previous = current?.record;
    const togglingOff = previous?.rating === rating;
    const timer = thanksTimers.get(key);
    if (timer !== undefined) {
      clearTimeout(timer);
      thanksTimers.delete(key);
      if (previous?.status !== undefined) previous = { ...previous, status: undefined };
    }
    if (rating === 'down' && !togglingOff) {
      if (activePopover.value !== undefined && activePopover.value.key !== key) closePopover(undefined, 'dismissed');
      activePopover.value = { key, target };
    } else {
      closePopover(undefined, togglingOff && rating === 'down' ? 'cancelled_rating' : 'dismissed');
    }
    turnStates.set(key, { kind: 'saving', rating: previous?.rating ?? rating });
    try {
      const api = getKimiWebApi();
      if (previous !== undefined) {
        const cancellingId = previous.feedbackId;
        if (device !== undefined && !await ownsExistingRating(account, device)) {
          track('reply_feedback_action', { ...base(cancellingId), outcome: 'aborted', error_class: 'aborted' });
          return;
        }
        await api.updateFeedback(cancellingId, { kind: 'cancel' }, target.sessionId);
        previous.sessionUpload?.abort();
        previous = undefined;
        if (signal.aborted) {
          track('reply_feedback_action', { ...base(cancellingId), outcome: 'aborted', error_class: 'aborted' });
          return;
        }
        if (togglingOff) {
          turnStates.delete(key);
          track('reply_feedback_action', { ...base(cancellingId), outcome: 'succeeded' });
          return;
        }
      }
      turnStates.set(key, { kind: 'saving', rating });
      const { feedback_id: feedbackId } = await api.createFeedback({
        kind: 'turn', session_id: target.sessionId, turn_id: target.turnId, reply_id: target.replyId, rating,
        client: isDesktop ? 'desktop' : 'web',
      });
      if (signal.aborted) {
        track('reply_feedback_action', { ...base(feedbackId), outcome: 'aborted', error_class: 'aborted' });
        return;
      }
      turnStates.set(key, {
        kind: 'recorded',
        record: { rating, feedbackId, status: rating === 'up' ? 'thanks' : undefined },
      });
      track('reply_feedback_action', { ...base(feedbackId), outcome: 'succeeded' });
      if (rating === 'up') expireStatus(account, key, feedbackId);
    } catch (error) {
      const classified = classifyFeedbackClientError(error, signal);
      track('reply_feedback_action', {
        ...base(previous?.feedbackId),
        outcome: classified.error_class === 'aborted' ? 'aborted' : 'failed',
        ...classified,
      });
      if (signal.aborted) return;
      if (previous === undefined) turnStates.delete(key);
      else turnStates.set(key, { kind: 'recorded', record: previous });
      closePopover(target, 'error');
      if (!handleLoginError(error, target.sessionId)) {
        showFeedbackError(feedbackAccessFailureKey(error) ?? (previous === undefined ? 'feedback.rateFailed' : 'feedback.undoFailed'), signal);
      }
    }
  }

  async function submitDetails(
    target: TurnFeedbackTarget,
    details: { reasons: string[]; content: string; includeSession: boolean },
  ): Promise<string | undefined> {
    if (!requireLogin(target.sessionId)) return;
    const key = turnFeedbackKey(target);
    const device = deps.sessionDevice(target.sessionId);
    const account = accountFor(device);
    const { signal } = account.controller;
    const { turnStates } = account;
    const current = turnStates.get(key);
    if (current?.kind !== 'recorded' || current.record.rating !== 'down') return;
    const { record } = current;
    const startedAt = Date.now();
    const base = () => ({
      kind: 'turn_details' as const,
      duration_ms: Date.now() - startedAt,
      upload_session: details.includeSession,
      session_id: target.sessionId,
      host_kind: deviceKindOf(device),
      feedback_id: record.feedbackId,
    });
    turnStates.set(key, { kind: 'updating', record });
    try {
      if (device !== undefined && !await ownsExistingRating(account, device)) {
        track('feedback_submit_result', { ...base(), outcome: 'aborted', error_class: 'aborted' });
        return;
      }
      await getKimiWebApi().updateFeedback(record.feedbackId, {
        kind: 'details',
        reasons: details.reasons,
        content: details.content.trim() || undefined,
        upload_session: details.includeSession,
      }, target.sessionId);
    } catch (error) {
      const classified = classifyFeedbackClientError(error, signal);
      track('feedback_submit_result', { ...base(), outcome: classified.error_class === 'aborted' ? 'aborted' : 'failed', ...classified });
      if (signal.aborted) return;
      turnStates.set(key, current);
      if (handleLoginError(error, target.sessionId)) return;
      const failure = feedbackAccessFailureKey(error) ?? 'feedback.submitFailed';
      showFeedbackError(failure, signal);
      return failure;
    }
    if (signal.aborted) {
      track('feedback_submit_result', { ...base(), outcome: 'aborted', error_class: 'aborted' });
      return;
    }
    track('feedback_submit_result', { ...base(), outcome: 'succeeded' });
    const sessionUpload = details.includeSession ? new AbortController() : undefined;
    turnStates.set(key, { kind: 'recorded', record: { ...record, status: 'thanks', sessionUpload } });
    closePopover(target, 'submitted');
    expireStatus(account, key, record.feedbackId);
    const attachments: FeedbackAttachment[] = sessionUpload ? [{ kind: 'session', sessionId: target.sessionId }] : [];
    const uploadSignal = sessionUpload ? AbortSignal.any([signal, sessionUpload.signal]) : signal;
    const authorizeSession = device === undefined ? undefined : async () => {
      if (!requireLogin(target.sessionId) || !await ownsExistingRating(account, device)) return;
      return account.controller.signal;
    };
    showFeedbackReceipt(record.feedbackId, attachments, uploadSignal, handleLoginError, { device: deviceRef(device), authorizeSession });
  }

  function expireStatus({ turnStates, thanksTimers }: FeedbackAccount, key: string, feedbackId: number): void {
    clearTimeout(thanksTimers.get(key));
    thanksTimers.set(key, setTimeout(() => {
      const saved = turnStates.get(key);
      if (saved?.kind === 'recorded' && saved.record.feedbackId === feedbackId) {
        turnStates.set(key, { kind: 'recorded', record: { ...saved.record, status: undefined } });
      }
      thanksTimers.delete(key);
    }, 2000));
  }

  return { accountEpoch, clearDeviceAccount: (deviceId: string) => clearAccountState(deviceId), state, isPopoverOpen, closePopover, consumePopoverClose, deviceKind, peekForm, prefetchForm, loadForm, requireLogin, submitGlobal, chooseRating, submitDetails };
}

export const DesktopFeedbackKey: InjectionKey<ReturnType<typeof useDesktopFeedback>> = Symbol('desktop-feedback');
