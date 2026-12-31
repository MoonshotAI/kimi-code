import { ErrorCodes, isError2 } from '#/errors';

import { ErrorCode } from '../protocol/error-codes';
import { kapErrorFromEnvironmentError } from './engineErrors';
import { KapError } from './kapError';

const FS_TO_PROTOCOL: Readonly<Record<string, ErrorCode>> = {
  [ErrorCodes.FS_PATH_ESCAPES]: ErrorCode.FS_PATH_ESCAPES_SESSION,
  [ErrorCodes.FS_PATH_NOT_FOUND]: ErrorCode.FS_PATH_NOT_FOUND,
  [ErrorCodes.FS_IS_DIRECTORY]: ErrorCode.FS_IS_DIRECTORY,
  [ErrorCodes.FS_ALREADY_EXISTS]: ErrorCode.FS_ALREADY_EXISTS,
  [ErrorCodes.FS_IS_BINARY]: ErrorCode.FS_IS_BINARY,
  [ErrorCodes.FS_TOO_LARGE]: ErrorCode.FS_TOO_LARGE,
  [ErrorCodes.FS_TOO_MANY_RESULTS]: ErrorCode.FS_TOO_MANY_RESULTS,
  [ErrorCodes.FS_GREP_TIMEOUT]: ErrorCode.FS_GREP_TIMEOUT,
  [ErrorCodes.FS_GIT_UNAVAILABLE]: ErrorCode.FS_GIT_UNAVAILABLE,
  [ErrorCodes.FS_DIRECTORY_NOT_FOUND]: ErrorCode.FS_DIRECTORY_NOT_FOUND,
  [ErrorCodes.SESSION_NOT_FOUND]: ErrorCode.SESSION_NOT_FOUND,
  [ErrorCodes.CONFIG_INVALID]: ErrorCode.VALIDATION_FAILED,
  [ErrorCodes.WIRE_VERSION_TOO_LOW]: ErrorCode.WIRE_VERSION_TOO_LOW,
  [ErrorCodes.OS_FS_NOT_FOUND]: ErrorCode.FS_PATH_NOT_FOUND,
  [ErrorCodes.OS_FS_NOT_DIRECTORY]: ErrorCode.FS_PATH_NOT_FOUND,
  [ErrorCodes.OS_FS_IS_DIRECTORY]: ErrorCode.FS_IS_DIRECTORY,
  [ErrorCodes.OS_FS_ALREADY_EXISTS]: ErrorCode.FS_ALREADY_EXISTS,
  [ErrorCodes.OS_FS_PERMISSION_DENIED]: ErrorCode.FS_PERMISSION_DENIED,
};

/**
 * How a failure of the file service is reported to a client. Returns
 * `undefined` for failures that have no protocol code of their own.
 */
export function kapErrorFromFsError(error: unknown): KapError | undefined {
  const environment = kapErrorFromEnvironmentError(error);
  if (environment !== undefined) return environment;
  if (!isError2(error)) return undefined;
  const code = FS_TO_PROTOCOL[error.code];
  if (code === undefined) return undefined;
  if (error.code === ErrorCodes.FS_GIT_UNAVAILABLE) {
    const reason = error.details?.['reason'];
    return new KapError(code, error.message, reason === undefined ? undefined : { reason });
  }
  if (error.code === ErrorCodes.CONFIG_INVALID) return new KapError(code, error.message, error.stack);
  if (error.code === ErrorCodes.WIRE_VERSION_TOO_LOW) return new KapError(code, error.message, error.details);
  return new KapError(code, error.message);
}
