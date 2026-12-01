import { llmStatusErrorMessage, type LlmErrorMessage } from '@moonshot-ai/core/llm/response';

export const DEFAULT_MAX_RETRY_ATTEMPTS = 10;

const BASE_DELAY_MS = 500;
const MAX_DELAY_MS = 32_000;
const RETRY_FACTOR = 2;
const JITTER_FACTOR = 0.25;

export const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;

export function clampRetryDelayMs(ms: number): number {
  if (!Number.isFinite(ms)) return 0;
  return Math.min(Math.max(0, ms), MAX_TIMER_DELAY_MS);
}

export interface LlmRetryOptions {
  readonly maxAttemptsPerStep?: number;
  readonly infiniteRetry?: boolean;
  readonly backoffDelayMs?: (attemptIndex: number) => number;
}

export type LlmRetryable = (error: LlmErrorMessage) => boolean;

export function resolveMaxAttempts(options: LlmRetryOptions | undefined): number {
  return Math.max(options?.maxAttemptsPerStep ?? DEFAULT_MAX_RETRY_ATTEMPTS, 1);
}

export function retryBackoffDelay(attemptIndex: number): number {
  const base = Math.min(BASE_DELAY_MS * Math.pow(RETRY_FACTOR, attemptIndex), MAX_DELAY_MS);
  return base + Math.random() * JITTER_FACTOR * base;
}

export function readRetryAfterMs(error: LlmErrorMessage): number | undefined {
  const retryAfterMs = llmStatusErrorMessage(error)?.retryAfterMs;
  return retryAfterMs !== null && retryAfterMs !== undefined && retryAfterMs > 0
    ? clampRetryDelayMs(retryAfterMs)
    : undefined;
}

function isDefaultRetryable(error: LlmErrorMessage): boolean {
  if (error.kind === 'syntax') return false;
  return error.retryable;
}

export function isRetryableError(
  error: LlmErrorMessage,
  extras?: readonly LlmRetryable[],
): boolean {
  if (error.kind === 'syntax' || error.kind === 'abort') return false;
  if (isDefaultRetryable(error)) return true;
  return extras?.some((extra) => extra(error)) ?? false;
}

export function shouldRetry(
  options: LlmRetryOptions | undefined,
  attempt: number,
  error: LlmErrorMessage,
  extras?: readonly LlmRetryable[],
): boolean {
  if (options?.infiniteRetry === true) return !isDeterministicFailure(error);
  return isRetryableError(error, extras) && attempt < resolveMaxAttempts(options);
}

function isDeterministicFailure(error: LlmErrorMessage): boolean {
  return error.kind === 'syntax' || error.kind === 'abort' || error.kind === 'context_overflow';
}
