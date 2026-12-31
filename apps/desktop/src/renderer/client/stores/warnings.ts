import { ref } from 'vue';
import { defineStore } from 'pinia';
import type { AppNotice, AppWarning } from '../../core/api';
import type { AppNoticeDetail } from '../../core/contracts';
import type { ConnectionState } from '../../core/client/types';
import { isDaemonApiError, isDaemonNetworkError, isDaemonTimeoutError } from '../../core/api';
import {
  errorInfo,
  errorStack,
  formatDetailValue,
  formatDuration,
  formatTimestamp,
} from '../../core/client';
import { logError } from '../../core/lib';
import { t } from '../client/deps';
import type { OperationFailureOptions } from '../contracts';
import { traceKeyEvent } from '../lib/trace';
import { sessionConflictErrorMessage } from '../lib/sessionConflictErrors';
import { clientPinia } from './pinia';

export type { OperationFailureOptions } from '../contracts';

export interface WarningContext {
  activeSessionId?: string;
  sessionTitle?: string;
  resolveSessionTitle?: (sessionId: string) => string | undefined;
  connection?: ConnectionState;
}

export function warningKey(warning: AppNotice): string {
  return `notice:${warning.severity}:${warning.title}:${warning.message ?? ''}:${JSON.stringify(warning.details ?? [])}:${JSON.stringify(warning.copyLink ?? null)}`;
}

function isErrorWarningText(warning: string): boolean {
  return warning.startsWith(`${t('warnings.errorLabel')}:`) || /\b4\d\d\b|error|失败|failed/i.test(warning);
}

function normalizeWarning(warning: AppWarning): AppNotice {
  if (typeof warning === 'string') {
    return {
      severity: isErrorWarningText(warning) ? 'error' : 'warning',
      title: warning,
      position: 'bottom-right',
    };
  }
  return { ...warning, position: warning.position ?? 'bottom-right' };
}

export function warningDetail(labelKey: string, value: unknown): AppNoticeDetail | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  return { label: t(`warnings.details.${labelKey}`), value: formatDetailValue(value) };
}

function errorDetails(
  operation: string,
  err: unknown,
  opts: OperationFailureOptions,
  context: WarningContext,
): AppNoticeDetail[] {
  const network = isDaemonNetworkError(err);
  const api = isDaemonApiError(err);
  const timestamp = network || api ? err.timestamp : undefined;
  const durationMs = network || api ? err.durationMs : undefined;
  const hasExplicitSessionId = 'sessionId' in opts;
  const resolvedSessionId = hasExplicitSessionId ? opts.sessionId : context.activeSessionId;
  const liveSessionTitle =
    resolvedSessionId !== undefined
      ? (context.resolveSessionTitle?.(resolvedSessionId)?.trim() || undefined)
      : undefined;
  const fallbackSessionTitle =
    opts.sessionTitle?.trim() ||
    (resolvedSessionId !== undefined && resolvedSessionId === context.activeSessionId
      ? context.sessionTitle?.trim()
      : undefined) ||
    undefined;
  const resolvedSessionTitle = liveSessionTitle ?? fallbackSessionTitle;

  const details: Array<AppNoticeDetail | undefined> = [
    warningDetail('operation', operation),
    warningDetail('session', resolvedSessionTitle),
    warningDetail('sessionId', resolvedSessionId),
    warningDetail('connection', context.connection),
    warningDetail('timestamp', formatTimestamp(timestamp ?? Date.now())),
  ];

  if (network) {
    details.push(
      warningDetail('duration', formatDuration(durationMs)),
      warningDetail('request', `${err.method} ${err.path}`),
      warningDetail('endpoint', err.url),
      warningDetail('requestId', err.requestId),
      warningDetail('phase', err.phase),
      warningDetail('timeout', `${err.timeoutMs}ms`),
      warningDetail('status', err.status === undefined ? undefined : `${err.status} ${err.statusText ?? ''}`.trim()),
      warningDetail('contentType', err.contentType),
      warningDetail('responsePreview', err.bodyPreview),
      warningDetail('cause', err.cause),
    );
  } else if (api) {
    details.push(
      warningDetail('duration', formatDuration(durationMs)),
      warningDetail('code', err.code),
      warningDetail('requestId', err.requestId),
      warningDetail('message', err.message),
      warningDetail('details', err.details),
    );
  } else {
    const info = errorInfo(err);
    details.push(
      warningDetail('errorName', info.name),
      warningDetail('message', info.message ?? formatDetailValue(err)),
      warningDetail('stack', errorStack(err)),
    );
  }

  return details.filter((detail): detail is AppNoticeDetail => detail !== undefined);
}

export function operationFailureNotice(
  operation: string,
  err: unknown,
  opts: OperationFailureOptions = {},
  context: WarningContext = {},
): AppNotice {
  const network = isDaemonNetworkError(err);
  const api = isDaemonApiError(err);
  const timeout = isDaemonTimeoutError(err);
  const title =
    opts.title ??
    (network
      ? timeout
        ? t('warnings.daemonTimeoutTitle')
        : t('warnings.daemonNetworkTitle')
      : api
        ? t('warnings.daemonApiTitle')
        : t('warnings.operationFailedTitle'));
  const message =
    opts.message ??
    (network
      ? timeout
        ? t('warnings.daemonTimeoutMessage')
        : t('warnings.daemonNetworkMessage')
      : api
        ? (sessionConflictErrorMessage(t, err) ?? err.message)
        : t('warnings.operationFailedMessage'));
  return {
    severity: 'error',
    title,
    message,
    details: errorDetails(operation, err, opts, context),
  };
}

export const useWarningsStore = defineStore('kimi.warnings', () => {
  const warnings = ref<AppNotice[]>([]);
  const shownSessionWarningKeys = new Map<string, Set<string>>();
  const missingDirsKeys = new Map<string, string>();
  const sessionWarningReads = new Map<string, symbol>();
  let configWarningKeys = new Set<string>();

  function pushConfigWarnings(list: readonly { domain?: string; message: string }[]): void {
    const label = t('warnings.configWarningTitle');
    const notices = list.map((item) =>
      normalizeWarning({
        severity: 'warning',
        title: item.domain ? `${label} (${item.domain})` : label,
        message: item.message,
        persistent: true,
        position: 'top-right',
      }),
    );
    const nextKeys = new Set(notices.map(warningKey));
    const previousKeys = configWarningKeys;
    configWarningKeys = nextKeys;
    const kept = warnings.value.filter((shown) => {
      const key = warningKey(shown);
      return !previousKeys.has(key) || nextKeys.has(key);
    });
    const appeared = notices.filter((notice) => !previousKeys.has(warningKey(notice)));
    warnings.value = [...kept, ...appeared];
  }

  function hasSessionWarningShown(sessionId: string, key: string): boolean {
    return shownSessionWarningKeys.get(sessionId)?.has(key) ?? false;
  }

  function markSessionWarningShown(sessionId: string, key: string): void {
    const shown = shownSessionWarningKeys.get(sessionId) ?? new Set<string>();
    shown.add(key);
    shownSessionWarningKeys.set(sessionId, shown);
  }

  function beginSessionWarningRead(sessionId: string): () => boolean {
    const token = Symbol();
    sessionWarningReads.set(sessionId, token);
    return () => {
      if (sessionWarningReads.get(sessionId) !== token) return false;
      sessionWarningReads.delete(sessionId);
      return true;
    };
  }

  function updateMissingDirsWarning(sessionId: string, current?: { key: string; notice: AppNotice }): void {
    if (!current) {
      missingDirsKeys.delete(sessionId);
      return;
    }
    if (missingDirsKeys.get(sessionId) === current.key) return;
    missingDirsKeys.set(sessionId, current.key);
    pushWarning(current.notice);
  }

  function forgetSessionWarnings(sessionId: string): void {
    shownSessionWarningKeys.delete(sessionId);
    missingDirsKeys.delete(sessionId);
    sessionWarningReads.delete(sessionId);
  }

  function setWarnings(next: AppWarning[]): void {
    warnings.value = next.map(normalizeWarning);
  }

  function pushWarning(warning: AppWarning): void {
    warnings.value = [...warnings.value, normalizeWarning(warning)];
  }

  function dismissWarning(target: AppNotice): void {
    const idx = warnings.value.findIndex((warning) => warning === target);
    if (idx === -1) return;
    const list = [...warnings.value];
    list.splice(idx, 1);
    warnings.value = list;
  }

  function pushWsError(message: string): void {
    const title = t('warnings.wsTitle');
    if (warnings.value.some(warning => warning.severity === 'error' && warning.title === title && warning.message === message)) return;
    const detail = warningDetail('message', message);
    pushWarning({
      severity: 'error',
      title,
      message,
      details: detail ? [detail] : [],
      position: 'top-right',
    });
  }

  function dismissWsError(): void {
    const title = t('warnings.wsTitle');
    const next = warnings.value.filter(
      (w) => !(typeof w === 'object' && w !== null && w.severity === 'error' && w.title === title),
    );
    if (next.length !== warnings.value.length) {
      warnings.value = next;
    }
  }

  function pushOperationFailure(
    operation: string,
    err: unknown,
    opts?: OperationFailureOptions,
    context: WarningContext = {},
  ): void {
    logError(`[kimi-code] operation failed: ${operation}`, err);
    const api = isDaemonApiError(err);
    const network = isDaemonNetworkError(err);
    traceKeyEvent('operation:failed', {
      sessionId: opts?.sessionId,
      status: 'failed',
      operation,
      errorName: err instanceof Error ? err.name : typeof err,
      errorCode: api ? err.code : undefined,
      requestId: api || network ? err.requestId : undefined,
      phase: network ? err.phase : undefined,
      httpStatus: network ? err.status : undefined,
    });
    pushWarning(operationFailureNotice(operation, err, opts, context));
  }

  function forgetConfigWarnings(): void {
    const forgotten = configWarningKeys;
    configWarningKeys = new Set();
    warnings.value = warnings.value.filter((shown) => !forgotten.has(warningKey(shown)));
  }

  function resetWarnings(): void {
    warnings.value = [];
    configWarningKeys = new Set();
    shownSessionWarningKeys.clear();
    missingDirsKeys.clear();
    sessionWarningReads.clear();
  }

  return {
    warnings,
    pushConfigWarnings,
    beginSessionWarningRead,
    updateMissingDirsWarning,
    hasSessionWarningShown,
    markSessionWarningShown,
    forgetSessionWarnings,
    setWarnings,
    pushWarning,
    forgetConfigWarnings,
    dismissWarning,
    pushWsError,
    dismissWsError,
    pushOperationFailure,
    resetWarnings,
  };
});

export function warningsStore() {
  return useWarningsStore(clientPinia);
}
