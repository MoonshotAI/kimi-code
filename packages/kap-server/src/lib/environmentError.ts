import { kapErrorFromEnvironmentError } from '@moonshot-ai/agent-core-v2';

import { errEnvelope } from '../envelope';

export function sendEnvironmentError(
  reply: { send(payload: unknown): unknown },
  requestId: string,
  error: unknown,
): boolean {
  const mapped = kapErrorFromEnvironmentError(error);
  if (mapped === undefined) return false;
  reply.send(errEnvelope(mapped.code, mapped.message, requestId));
  return true;
}
