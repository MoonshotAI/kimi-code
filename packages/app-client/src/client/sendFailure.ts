import { isDaemonApiError } from '@moonshot-ai/app-core/api';
import { AUTH_MODEL_NOT_RESOLVED_CODE, type ChatGateVerdict } from '../lib/chatGate';
import { t } from './deps';
import { notifySessionOccupied, notifySessionStale } from './sessionOccupancy';

export interface SendFailureNotifierDeps {
  pushOperationFailure: (
    operation: string,
    err: unknown,
    opts?: { title?: string; message?: string; sessionId?: string },
  ) => void;
  mapSendAuthFailure?: (err: unknown, sid?: string) => Promise<ChatGateVerdict | null>;
}

export class PromptFailedError extends Error {
  constructor(readonly promptId: string) {
    super(`prompt ${promptId} failed before its turn started`);
    this.name = 'PromptFailedError';
  }
}

function isDefaultModelMissing(err: unknown): boolean {
  if (!isDaemonApiError(err) || err.code !== AUTH_MODEL_NOT_RESOLVED_CODE) return false;
  const details: unknown = err.details;
  if (details === null || typeof details !== 'object') return true;
  return typeof (details as { model_id?: unknown }).model_id !== 'string';
}

export function isPromptOutcomeUnknown(err: unknown): boolean {
  if (!isDaemonApiError(err) || err.code !== 50001) return false;
  return typeof err.details === 'object' && err.details !== null &&
    'reason' in err.details && err.details.reason === 'prompt_outcome_unknown';
}

function failureCopy(err: unknown, unknownOutcome: boolean): { title?: string; message?: string } {
  if (unknownOutcome) {
    return { title: t('warnings.promptOutcomeUnknownTitle'), message: t('warnings.promptOutcomeUnknown') };
  }
  if (isDefaultModelMissing(err)) {
    return { title: t('warnings.sendFailedTitle'), message: t('warnings.sendFailedNoDefaultModelMessage') };
  }
  if (err instanceof PromptFailedError) {
    return { title: t('warnings.sendFailedTitle'), message: t('warnings.promptFailedMessage') };
  }
  return {};
}

export function createSendFailureNotifier(
  deps: SendFailureNotifierDeps,
): (operation: string, err: unknown, sid: string, unknownOutcome?: boolean) => void {
  return (operation, err, sid, unknownOutcome = isPromptOutcomeUnknown(err)) => {
    if (notifySessionOccupied(err)) return;
    if (notifySessionStale(err, 'send')) return;
    deps.pushOperationFailure(operation, err, { sessionId: sid, ...failureCopy(err, unknownOutcome) });
    if (deps.mapSendAuthFailure !== undefined) void deps.mapSendAuthFailure(err, sid);
  };
}
