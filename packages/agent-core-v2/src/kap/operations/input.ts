import { KapError } from '../errors/kapError';
import { ErrorCode } from '../protocol/error-codes';

interface InputIssue {
  readonly path: readonly PropertyKey[];
  readonly message: string;
}

/** The part of a protocol schema that checking an operation's input needs. */
export interface InputSchema<T> {
  safeParse(
    input: unknown,
  ): { readonly success: true; readonly data: T } | { readonly success: false; readonly error: { readonly issues: readonly InputIssue[] } };
}

/**
 * Checks an operation's input against its protocol schema, so a caller that
 * does not come through a transport gets the same defaults and the same
 * refusal: a validation failure that names the first field at fault and lists
 * every one in its details.
 */
export function parseOperationInput<T>(schema: InputSchema<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  const details = parsed.error.issues.map((issue) => ({
    path: issue.path.map((part) => String(part)).join('.'),
    message: issue.message,
  }));
  const first = details[0];
  const message =
    first === undefined
      ? 'validation failed'
      : first.path === ''
        ? first.message
        : `${first.path}: ${first.message}`;
  throw new KapError(ErrorCode.VALIDATION_FAILED, message, details);
}
