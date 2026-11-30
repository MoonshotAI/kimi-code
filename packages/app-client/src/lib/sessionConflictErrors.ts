import {
  isSessionOccupiedError,
  isSessionStaleError,
  sessionOccupiedHolderDisplayName,
} from '@moonshot-ai/app-core/api';
import type { Translator } from '@moonshot-ai/app-core/contracts';

export function sessionOccupiedMessage(t: Translator, err: unknown): string {
  const client = sessionOccupiedHolderDisplayName(err);
  return client === undefined
    ? t('warnings.sessionOccupied.message')
    : t('warnings.sessionOccupied.messageWithClient', { client });
}

export function sessionConflictErrorMessage(t: Translator, err: unknown): string | undefined {
  if (isSessionOccupiedError(err)) return sessionOccupiedMessage(t, err);
  if (isSessionStaleError(err)) return t('warnings.sessionStale.retryMessage');
  return undefined;
}
