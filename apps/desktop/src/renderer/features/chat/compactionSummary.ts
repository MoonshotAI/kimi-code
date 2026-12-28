import { formatProviderErrorMessage } from '../../core/client';
import type { TurnCompactionError } from '../../core/client/types';

const LEGACY_SUMMARY_PREFIX =
  /^The conversation so far has been compacted to free up context\.[^\n]*\n+/;
const TRAILING_SYSTEM_REMINDER = /\n*<system-reminder>[\s\S]*?<\/system-reminder>\s*$/;

export function cleanCompactionSummary(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .replace(LEGACY_SUMMARY_PREFIX, '')
    .replace(TRAILING_SYSTEM_REMINDER, '')
    .trim();
}

export function compactionFailureDetail(error: TurnCompactionError): string {
  const meta = [error.code];
  if (error.statusCode !== undefined) meta.push(`HTTP ${error.statusCode}`);
  if (error.requestId !== undefined && error.requestId.length > 0) meta.push(error.requestId);
  return `${formatProviderErrorMessage(error.message)}\n${meta.join(' · ')}`;
}
