import { Error2, isKapError, kapErrorFromEngineError } from '@moonshot-ai/agent-core-v2';

import { errEnvelope } from '../protocol/envelope';
import { ErrorCode } from '../protocol/error-codes';

export class TimeoutError extends Error {
  constructor(readonly ms: number) {
    super(`call timed out after ${ms}ms`);
    this.name = 'TimeoutError';
  }
}

export class ProtocolError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ProtocolError';
  }
}

export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  if (ms <= 0) return promise;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(ms)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  }) as Promise<T>;
}

export function mapError(err: unknown, requestId: string): ReturnType<typeof errEnvelope> {
  if (isKapError(err)) {
    return errEnvelope(err.code, err.message, requestId, err.details);
  }
  if (err instanceof Error2) {
    const mapped = kapErrorFromEngineError(err);
    return errEnvelope(mapped?.code ?? ErrorCode.INTERNAL_ERROR, err.message, requestId, mapped?.details);
  }
  if (err instanceof ProtocolError) {
    return errEnvelope(err.code, err.message, requestId, err.details);
  }
  if (err instanceof TimeoutError) {
    return errEnvelope(ErrorCode.INTERNAL_ERROR, err.message, requestId);
  }
  return errEnvelope(
    ErrorCode.INTERNAL_ERROR,
    err instanceof Error ? err.message : String(err),
    requestId,
  );
}
