import type { ErrorCode } from '../protocol/error-codes';

export class KapError extends Error {
  readonly code: ErrorCode;
  readonly details?: unknown;

  constructor(code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'KapError';
    this.code = code;
    this.details = details;
  }
}

export function isKapError(value: unknown): value is KapError {
  return value instanceof KapError;
}
