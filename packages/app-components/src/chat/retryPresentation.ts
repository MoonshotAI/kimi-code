import { formatDuration } from '@moonshot-ai/app-core/lib';

export interface ChatTurnRetry {
  nextAttempt: number;
  maxAttempts: number;
  delayMs?: number;
  statusCode?: number;
  errorName?: string;
  errorMessage?: string;
}

type Translate = (key: string, params?: Record<string, unknown>) => string;

export function retryDelayLabel(retry: ChatTurnRetry, t: Translate, locale: string = 'en'): string | null {
  if (retry.delayMs === undefined) return null;
  if (retry.delayMs <= 0) return t('conversation.retrySending');
  return t('conversation.retryDelaySeconds', {
    duration: formatDuration(Math.ceil(retry.delayMs / 1000) * 1000, locale, { secondsDisplay: 'always' }),
  });
}

function stripRetryPrefixes(text: string, statusCode?: number): string {
  let out = text;
  const statusPrefix =
    statusCode === undefined ? null : new RegExp(`^(?:HTTP\\s+)?${statusCode}(?:\\s*[:\\-–—]\\s*|\\s+|$)`, 'i');
  for (;;) {
    let next = out.replace(/^\[(?:provider\.[a-z0-9_.-]+|retry)\]\s*/i, '').replace(/^APIStatusError\s*:?\s*/i, '');
    if (statusPrefix !== null) next = next.replace(statusPrefix, '');
    if (next === out) break;
    out = next;
  }
  return out.trim();
}

function extractJsonMessage(text: string): string | undefined {
  try {
    const parsed = JSON.parse(text) as { error?: { message?: unknown } | null; message?: unknown } | null;
    const extracted = parsed?.error?.message ?? parsed?.message;
    return typeof extracted === 'string' ? extracted : undefined;
  } catch {
    return undefined;
  }
}

export function cleanRetryErrorMessage(raw: string | undefined, statusCode?: number): string {
  let text = stripRetryPrefixes(raw?.replace(/\s+/g, ' ').trim() ?? '', statusCode);
  if (text.startsWith('{') && text.endsWith('}')) {
    const extracted = extractJsonMessage(text);
    if (extracted !== undefined) {
      text = stripRetryPrefixes(extracted.replace(/\s+/g, ' ').trim(), statusCode);
    }
  }
  return text;
}

export function retryRawReason(retry: ChatTurnRetry): string {
  const detail = cleanRetryErrorMessage(retry.errorMessage, retry.statusCode);
  if (retry.statusCode !== undefined) {
    return detail ? `${retry.statusCode} · ${detail}` : String(retry.statusCode);
  }
  return detail || retry.errorName?.trim() || 'error';
}

export function retryTooltipText(retry: ChatTurnRetry, t: Translate, locale: string = 'en'): string {
  const name = retry.errorName?.trim() || 'error';
  const header = retry.statusCode ? `${name} · HTTP ${retry.statusCode}` : name;
  const detail = cleanRetryErrorMessage(retry.errorMessage, retry.statusCode);
  const secs = Math.ceil(Math.max(0, retry.delayMs ?? 0) / 1000);
  const attempt =
    secs > 0
      ? t('conversation.retryAttemptDetail', {
          n: retry.nextAttempt,
          max: retry.maxAttempts,
          duration: formatDuration(secs * 1000, locale, { secondsDisplay: 'always' }),
        })
      : t('conversation.retrySending');
  return [header, detail, attempt].filter(Boolean).join('\n');
}
