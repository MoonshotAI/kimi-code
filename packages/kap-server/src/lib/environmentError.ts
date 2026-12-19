import { EnvironmentError } from '@moonshot-ai/agent-core-v2';
import { HandshakeError } from '@moonshot-ai/agent-core-v2/remote';

import { errEnvelope } from '../envelope';
import { ErrorCode } from '../protocol/error-codes';

export function sendEnvironmentError(
  reply: { send(payload: unknown): unknown },
  requestId: string,
  error: unknown,
): boolean {
  if (error instanceof EnvironmentError) {
    reply.send(errEnvelope(environmentErrorCode(error.code), error.message, requestId));
    return true;
  }
  if (error instanceof HandshakeError) {
    reply.send(errEnvelope(ErrorCode.ENVIRONMENT_UNAVAILABLE, error.message, requestId));
    return true;
  }
  return false;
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
