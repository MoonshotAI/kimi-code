import { isKapError } from '@moonshot-ai/agent-core-v2';

import { errEnvelope, okEnvelope } from '../envelope';

interface OperationRequest {
  readonly id: string;
}

interface OperationReply {
  send(payload: unknown): unknown;
}

export async function replyWithOperation<T>(
  req: OperationRequest,
  reply: OperationReply,
  run: () => T | Promise<T>,
  onUnexpected?: (error: unknown) => void,
): Promise<void> {
  let data: T;
  try {
    data = await run();
  } catch (error) {
    if (replyWithKapError(req, reply, error)) return;
    if (onUnexpected === undefined) throw error;
    onUnexpected(error);
    return;
  }
  if (data !== undefined) reply.send(okEnvelope(data, req.id));
}

export function replyWithKapError(req: OperationRequest, reply: OperationReply, error: unknown): boolean {
  if (!isKapError(error)) return false;
  reply.send(errEnvelope(error.code, error.message, req.id, error.details));
  return true;
}
