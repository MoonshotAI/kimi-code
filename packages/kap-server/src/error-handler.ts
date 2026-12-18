import type { IncomingMessage } from 'node:http';
import { ErrorCodes, isError2 } from '@moonshot-ai/agent-core-v2';

import { errEnvelope } from './envelope';
import { ErrorCode } from './protocol/error-codes';
import type { FastifyError } from 'fastify';

const DISCARD_BODY_MAX_BYTES = 64 * 1024 * 1024;

interface ErrorHandlerHost {
  setErrorHandler(
    handler: (
      err: FastifyError,
      req: {
        id: string;
        raw: IncomingMessage;
        routeOptions?: { bodyLimit?: number };
        log: { error: (obj: object | string, msg?: string) => void };
      },
      reply: { status(code: number): { send(payload: unknown): void } },
    ) => void,
  ): unknown;
}

function discardRequestBody(raw: IncomingMessage): Promise<void> {
  if (raw.readableEnded || Number(raw.headers['content-length']) > DISCARD_BODY_MAX_BYTES) return Promise.resolve();
  return new Promise((resolve) => {
    let discarded = 0;
    const finish = (): void => {
      raw.off('data', onData).off('end', finish).off('error', finish).off('close', finish);
      resolve();
    };
    const onData = (chunk: Buffer | string): void => {
      discarded += chunk.length;
      if (discarded > DISCARD_BODY_MAX_BYTES) finish();
    };
    raw.on('data', onData).on('end', finish).on('error', finish).on('close', finish);
    raw.resume();
  });
}

export function installErrorHandler(app: ErrorHandlerHost): void {
  app.setErrorHandler((err, req, reply) => {
    const requestId = req.id;
    if (err.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
      const limit = req.routeOptions?.bodyLimit;
      void discardRequestBody(req.raw).then(() => {
        reply.status(200).send(
          errEnvelope(
            ErrorCode.REQUEST_BODY_TOO_LARGE,
            limit === undefined ? 'Request body is too large' : `Request body exceeds the ${limit} byte limit`,
            requestId,
            limit === undefined ? undefined : { limit_bytes: limit },
          ),
        );
      });
      return;
    }
    if (isError2(err) && err.code === ErrorCodes.CONFIG_INVALID) {
      reply
        .status(200)
        .send(errEnvelope(ErrorCode.VALIDATION_FAILED, err.message, requestId));
      return;
    }
    if (isError2(err) && err.code === ErrorCodes.WIRE_VERSION_TOO_LOW) {
      reply
        .status(200)
        .send(
          errEnvelope(
            ErrorCode.WIRE_VERSION_TOO_LOW,
            err.message,
            requestId,
            err.details,
          ),
        );
      return;
    }
    req.log.error({ err, request_id: requestId }, 'unhandled error');
    reply.status(200).send(
      errEnvelope(
        ErrorCode.INTERNAL_ERROR,
        err.message !== undefined && err.message !== '' ? err.message : 'internal error',
        requestId,
      ),
    );
  });
}
