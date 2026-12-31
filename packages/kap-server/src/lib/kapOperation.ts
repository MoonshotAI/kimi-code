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
): Promise<void> {
  let data: T;
  try {
    data = await run();
  } catch (error) {
    if (!isKapError(error)) throw error;
    reply.send(errEnvelope(error.code, error.message, req.id, error.details));
    return;
  }
  reply.send(okEnvelope(data, req.id));
}
