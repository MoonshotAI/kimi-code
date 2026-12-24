import { EnvironmentError } from '#/environment/environmentRegistry';
import { Error2, ErrorCodes } from '#/errors';
import { HandshakeError } from '#/remote/client/connection';

import { ErrorCode } from '../protocol/error-codes';
import { KapError, isKapError } from './kapError';

const ENGINE_TO_PROTOCOL: Record<string, ErrorCode> = {
  [ErrorCodes.SESSION_NOT_FOUND]: ErrorCode.SESSION_NOT_FOUND,
  [ErrorCodes.AGENT_NOT_FOUND]: ErrorCode.SESSION_NOT_FOUND,
  [ErrorCodes.SESSION_UNDO_UNAVAILABLE]: ErrorCode.SESSION_UNDO_UNAVAILABLE,
  [ErrorCodes.TURN_NOT_FOUND]: ErrorCode.TURN_NOT_FOUND,
  [ErrorCodes.REQUEST_INVALID]: ErrorCode.VALIDATION_FAILED,
  [ErrorCodes.CONFIG_INVALID]: ErrorCode.VALIDATION_FAILED,
  [ErrorCodes.MODEL_CONFIG_INVALID]: ErrorCode.VALIDATION_FAILED,
  [ErrorCodes.PROFILE_UNKNOWN]: ErrorCode.VALIDATION_FAILED,
  [ErrorCodes.PROMPT_NOT_FOUND]: ErrorCode.PROMPT_NOT_FOUND,
  [ErrorCodes.FS_PATH_NOT_FOUND]: ErrorCode.FS_PATH_NOT_FOUND,
  [ErrorCodes.SESSION_BUSY]: ErrorCode.SESSION_BUSY,
  [ErrorCodes.SESSION_FORK_ACTIVE_TURN]: ErrorCode.SESSION_BUSY,
  [ErrorCodes.SESSION_OCCUPIED]: ErrorCode.SESSION_OCCUPIED,
  [ErrorCodes.SESSION_STALE]: ErrorCode.SESSION_STALE,
  [ErrorCodes.COMPACTION_UNABLE]: ErrorCode.COMPACTION_UNABLE,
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
  [ErrorCodes.WIRE_VERSION_TOO_LOW]: ErrorCode.WIRE_VERSION_TOO_LOW,
  [ErrorCodes.SESSION_TOWER_MODE_INVALID]: ErrorCode.TOWER_MODE_INVALID,
  [ErrorCodes.AGENT_NOT_CLOSABLE]: ErrorCode.AGENT_NOT_CLOSABLE,
  [ErrorCodes.TURN_NOT_CONTINUABLE]: ErrorCode.TURN_NOT_CONTINUABLE,
  [ErrorCodes.AUTH_PROVISIONING_REQUIRED]: ErrorCode.AUTH_PROVISIONING_REQUIRED,
  [ErrorCodes.AUTH_TOKEN_MISSING]: ErrorCode.AUTH_TOKEN_MISSING,
  [ErrorCodes.AUTH_MODEL_NOT_RESOLVED]: ErrorCode.AUTH_MODEL_NOT_RESOLVED,
};

const PUBLIC_DETAIL_CODES: ReadonlySet<string> = new Set([
  ErrorCodes.SESSION_OCCUPIED,
  ErrorCodes.SESSION_STALE,
  ErrorCodes.WIRE_VERSION_TOO_LOW,
  ErrorCodes.AUTH_TOKEN_MISSING,
  ErrorCodes.AUTH_MODEL_NOT_RESOLVED,
]);

export function kapErrorFromEngineError(error: Error2): KapError | undefined {
  const code = ENGINE_TO_PROTOCOL[error.code];
  if (code === undefined) return undefined;
  return new KapError(code, error.message, PUBLIC_DETAIL_CODES.has(error.code) ? error.details : undefined);
}

export function kapErrorFromEnvironmentError(error: unknown): KapError | undefined {
  if (error instanceof EnvironmentError) {
    return new KapError(environmentErrorCode(error.code), error.message);
  }
  if (error instanceof HandshakeError) {
    return new KapError(ErrorCode.ENVIRONMENT_UNAVAILABLE, error.message);
  }
  return undefined;
}

export function toKapError(error: unknown): unknown {
  if (isKapError(error)) return error;
  const environment = kapErrorFromEnvironmentError(error);
  if (environment !== undefined) return environment;
  if (error instanceof Error2) return kapErrorFromEngineError(error) ?? error;
  return error;
}

export async function asKapOperation<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw toKapError(error);
  }
}

function environmentErrorCode(code: EnvironmentError['code']): ErrorCode {
  switch (code) {
    case 'environment.not_found':
      return ErrorCode.ENVIRONMENT_NOT_FOUND;
    case 'environment.invalid_cwd':
      return ErrorCode.VALIDATION_FAILED;
    case 'environment.conflict':
      return ErrorCode.SESSION_BUSY;
    case 'environment.unavailable':
    case 'environment.capability_unavailable':
      return ErrorCode.ENVIRONMENT_UNAVAILABLE;
  }
}
