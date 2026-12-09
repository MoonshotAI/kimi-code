import { ErrorCodes, Error2 } from '@moonshot-ai/agent-core-v2';

import { errEnvelope } from '../protocol/envelope';
import { ErrorCode } from '../protocol/error-codes';

export class TimeoutError extends Error {
  constructor(readonly ms: number) {
    super(`call timed out after ${ms}ms`);
    this.name = 'TimeoutError';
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

const KIMI_TO_PROTOCOL: Record<string, ErrorCode> = {
  [ErrorCodes.SESSION_NOT_FOUND]: ErrorCode.SESSION_NOT_FOUND,
  [ErrorCodes.AGENT_NOT_FOUND]: ErrorCode.AGENT_NOT_FOUND,
  [ErrorCodes.AGENT_NOT_CLOSABLE]: ErrorCode.AGENT_NOT_CLOSABLE,
  [ErrorCodes.TURN_NOT_CONTINUABLE]: ErrorCode.TURN_NOT_CONTINUABLE,
  [ErrorCodes.SESSION_UNDO_UNAVAILABLE]: ErrorCode.SESSION_UNDO_UNAVAILABLE,
  [ErrorCodes.REQUEST_INVALID]: ErrorCode.VALIDATION_FAILED,
  [ErrorCodes.CONFIG_INVALID]: ErrorCode.VALIDATION_FAILED,
  [ErrorCodes.MODEL_CONFIG_INVALID]: ErrorCode.VALIDATION_FAILED,
  [ErrorCodes.PROFILE_UNKNOWN]: ErrorCode.VALIDATION_FAILED,
  [ErrorCodes.NOT_IMPLEMENTED]: ErrorCode.INTERNAL_ERROR,
  [ErrorCodes.PROMPT_NOT_FOUND]: ErrorCode.PROMPT_NOT_FOUND,
  [ErrorCodes.FS_PATH_NOT_FOUND]: ErrorCode.FS_PATH_NOT_FOUND,
  [ErrorCodes.WIRE_VERSION_TOO_LOW]: ErrorCode.WIRE_VERSION_TOO_LOW,
  [ErrorCodes.SESSION_BUSY]: ErrorCode.SESSION_BUSY,
  [ErrorCodes.SESSION_FORK_ACTIVE_TURN]: ErrorCode.SESSION_BUSY,
  [ErrorCodes.SESSION_OCCUPIED]: ErrorCode.SESSION_OCCUPIED,
  [ErrorCodes.SESSION_STALE]: ErrorCode.SESSION_STALE,
  [ErrorCodes.COMPACTION_UNABLE]: ErrorCode.COMPACTION_UNABLE,
  [ErrorCodes.TURN_NOT_FOUND]: ErrorCode.TURN_NOT_FOUND,
  [ErrorCodes.PROMPT_OPTIMIZER_BUSY]: ErrorCode.PROMPT_OPTIMIZER_BUSY,
  [ErrorCodes.PROMPT_OPTIMIZER_DISABLED]: ErrorCode.PROMPT_OPTIMIZER_DISABLED,
  [ErrorCodes.PROMPT_OPTIMIZER_EMPTY_DRAFT]: ErrorCode.PROMPT_OPTIMIZER_EMPTY_DRAFT,
  [ErrorCodes.PROMPT_OPTIMIZER_INPUT_TOO_LONG]: ErrorCode.PROMPT_OPTIMIZER_INPUT_TOO_LONG,
  [ErrorCodes.PROMPT_OPTIMIZER_NO_OUTPUT]: ErrorCode.PROMPT_OPTIMIZER_NO_OUTPUT,
  [ErrorCodes.PROMPT_OPTIMIZER_OUTPUT_TOO_LONG]: ErrorCode.PROMPT_OPTIMIZER_OUTPUT_TOO_LONG,
  [ErrorCodes.PROMPT_OPTIMIZER_TIMEOUT]: ErrorCode.PROMPT_OPTIMIZER_TIMEOUT,
  [ErrorCodes.FILE_NOT_FOUND]: ErrorCode.FILE_NOT_FOUND,
  [ErrorCodes.SKILL_NOT_FOUND]: ErrorCode.SKILL_NOT_FOUND,
  [ErrorCodes.SKILL_NAME_EMPTY]: ErrorCode.SKILL_NOT_FOUND,
  [ErrorCodes.SKILL_TYPE_UNSUPPORTED]: ErrorCode.SKILL_NOT_ACTIVATABLE,
  [ErrorCodes.VALIDATION_FAILED]: ErrorCode.VALIDATION_FAILED,
  [ErrorCodes.PROMPT_ID_CONFLICT]: ErrorCode.PROMPT_ID_CONFLICT,
  [ErrorCodes.GOAL_ALREADY_EXISTS]: ErrorCode.GOAL_ALREADY_EXISTS,
  [ErrorCodes.GOAL_NOT_FOUND]: ErrorCode.GOAL_NOT_FOUND,
  [ErrorCodes.GOAL_STATUS_INVALID]: ErrorCode.GOAL_STATUS_INVALID,
  [ErrorCodes.GOAL_NOT_RESUMABLE]: ErrorCode.GOAL_NOT_RESUMABLE,
  [ErrorCodes.GOAL_OBJECTIVE_EMPTY]: ErrorCode.GOAL_OBJECTIVE_EMPTY,
  [ErrorCodes.GOAL_OBJECTIVE_TOO_LONG]: ErrorCode.GOAL_OBJECTIVE_TOO_LONG,
  [ErrorCodes.GOAL_UNSUPPORTED_AGENT]: ErrorCode.GOAL_UNSUPPORTED_AGENT,
  [ErrorCodes.OS_FS_NOT_FOUND]: ErrorCode.FS_PATH_NOT_FOUND,
  [ErrorCodes.OS_FS_NOT_DIRECTORY]: ErrorCode.FS_PATH_NOT_FOUND,
  [ErrorCodes.OS_FS_IS_DIRECTORY]: ErrorCode.FS_IS_DIRECTORY,
  [ErrorCodes.OS_FS_ALREADY_EXISTS]: ErrorCode.FS_ALREADY_EXISTS,
  [ErrorCodes.OS_FS_PERMISSION_DENIED]: ErrorCode.FS_PERMISSION_DENIED,
  [ErrorCodes.STORAGE_IO_FAILED]: ErrorCode.PERSISTENCE_FAILURE,
  [ErrorCodes.STORAGE_LOCKED]: ErrorCode.PERSISTENCE_FAILURE,
  [ErrorCodes.CONFIG_PERSIST_BLOCKED]: ErrorCode.PERSISTENCE_FAILURE,
  [ErrorCodes.SESSION_TOWER_MODE_INVALID]: ErrorCode.TOWER_MODE_INVALID,
  [ErrorCodes.AUTH_PROVISIONING_REQUIRED]: ErrorCode.AUTH_PROVISIONING_REQUIRED,
  [ErrorCodes.AUTH_TOKEN_MISSING]: ErrorCode.AUTH_TOKEN_MISSING,
  [ErrorCodes.AUTH_MODEL_NOT_RESOLVED]: ErrorCode.AUTH_MODEL_NOT_RESOLVED,
  [ErrorCodes.SESSION_INIT_FAILED]: ErrorCode.SESSION_INIT_FAILED,
  [ErrorCodes.SPEC_MODE_INVALID]: ErrorCode.VALIDATION_FAILED,
  [ErrorCodes.SPEC_INCOMPLETE]: ErrorCode.VALIDATION_FAILED,
  [ErrorCodes.SPEC_WRITE_DENIED]: ErrorCode.VALIDATION_FAILED,
  [ErrorCodes.TURN_AGENT_BUSY]: ErrorCode.SESSION_BUSY,
  [ErrorCodes.WORKTREE_NOT_GIT_REPO]: ErrorCode.VALIDATION_FAILED,
  [ErrorCodes.WORKTREE_NO_COMMITS]: ErrorCode.VALIDATION_FAILED,
  [ErrorCodes.WORKTREE_BASE_NOT_FOUND]: ErrorCode.VALIDATION_FAILED,
  [ErrorCodes.WORKTREE_INVALID_NAME]: ErrorCode.VALIDATION_FAILED,
  [ErrorCodes.WORKTREE_ALREADY_EXISTS]: ErrorCode.VALIDATION_FAILED,
  [ErrorCodes.WORKTREE_GIT_FAILED]: ErrorCode.VALIDATION_FAILED,
  [ErrorCodes.WORKTREE_INCLUDE_FAILED]: ErrorCode.VALIDATION_FAILED,
  [ErrorCodes.WORKTREE_CANCELLED]: ErrorCode.VALIDATION_FAILED,
  [ErrorCodes.WORKTREE_NOT_FOUND]: ErrorCode.VALIDATION_FAILED,
  [ErrorCodes.WORKTREE_HAS_UNCOMMITTED]: ErrorCode.VALIDATION_FAILED,
  [ErrorCodes.WORKTREE_HAS_UNIQUE_COMMITS]: ErrorCode.VALIDATION_FAILED,
  [ErrorCodes.WORKTREE_IN_USE]: ErrorCode.VALIDATION_FAILED,
};

export interface UnmappedCodeReporter {
  warn(obj: object, msg: string): void;
}

const PUBLIC_DETAIL_CODES: ReadonlySet<string> = new Set([
  ErrorCodes.SESSION_OCCUPIED,
  ErrorCodes.SESSION_STALE,
  ErrorCodes.WIRE_VERSION_TOO_LOW,
  ErrorCodes.AUTH_TOKEN_MISSING,
  ErrorCodes.AUTH_MODEL_NOT_RESOLVED,
]);

export function mapError(
  err: unknown,
  requestId: string,
  reporter?: UnmappedCodeReporter,
): ReturnType<typeof errEnvelope> {
  if (err instanceof Error2) {
    const mapped = KIMI_TO_PROTOCOL[err.code];
    if (mapped === undefined) {
      reporter?.warn(
        { code: err.code, request_id: requestId },
        'engine error code has no wire equivalent; reporting INTERNAL_ERROR',
      );
    }
    const details = PUBLIC_DETAIL_CODES.has(err.code) ? err.details : undefined;
    return errEnvelope(
      mapped ?? ErrorCode.INTERNAL_ERROR,
      err.message,
      requestId,
      details,
    );
  }
  return errEnvelope(ErrorCode.INTERNAL_ERROR, 'internal error', requestId);
}

export function mapDebugError(
  err: unknown,
  requestId: string,
  reporter?: UnmappedCodeReporter,
): ReturnType<typeof errEnvelope> {
  return mapError(err, requestId, reporter);
}

export function validationEnvelope(
  details: { path: string; message: string }[],
  requestId: string,
): {
  code: number;
  msg: string;
  data: null;
  request_id: string;
  details: { path: string; message: string }[];
} {
  const first = details[0];
  const msg =
    first === undefined
      ? 'validation failed'
      : first.path === ''
        ? first.message
        : `${first.path}: ${first.message}`;
  return {
    code: ErrorCode.VALIDATION_FAILED,
    msg,
    data: null,
    request_id: requestId,
    details,
  };
}

export function assertSerializable(value: unknown): unknown {
  if (value === undefined) return null;
  try {
    JSON.stringify(value);
  } catch (error) {
    throw new Error2(
      ErrorCodes.INTERNAL,
      `result not serializable: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return value;
}

