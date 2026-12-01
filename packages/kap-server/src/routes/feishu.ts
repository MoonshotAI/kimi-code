import {
  cursorSeen,
  describeSuperAgentError,
  FeishuSeen,
  feishuChallengeOf,
  feishuDecryptEvent,
  feishuEventOf,
  feishuSignature,
  feishuSignatureMatches,
  feishuSourceConfig,
  feishuTimestampIssue,
  feishuTimestampToleranceMs,
  feishuTokenMatches,
  feishuTokenOf,
  FEISHU_ENCRYPT_FIELD,
  FEISHU_ENCRYPT_KEY_ENV,
  FEISHU_MESSAGE_EVENT,
  FEISHU_NONCE_HEADER,
  FEISHU_SIGNATURE_HEADER,
  FEISHU_TIMESTAMP_HEADER,
  nextSeen,
  resolveFeishuSecret,
  SUPERAGENT_DEFAULT_FEISHU_SOURCE_ID,
  type FeishuSourceConfig,
  type ISuperAgentService,
} from '@moonshot-ai/agent-core-v2';
import type { Logger } from 'pino';

import { errEnvelope, okEnvelope } from '../envelope';
import { requestLog } from '../lib/requestLog';
import { ErrorCode } from '../protocol/error-codes';

type Trigger = Parameters<ISuperAgentService['intake']>[0];

export const FEISHU_EVENTS_PATH = '/superagent/sources/feishu/events';
export const FEISHU_UNPROCESSED_STATUS = 500;
export const FEISHU_UNSIGNED_WARNING =
  'feishu events are accepted without signature verification: anyone who can reach this webhook and replay a captured payload, or who learns the verification token, can replay message events; configure an Encrypt Key with "encryptKeyEnv" (or FEISHU_ENCRYPT_KEY) for the feishu source to require X-Lark-Signature';

export interface FeishuRouteOptions {
  readonly resolveService: () => ISuperAgentService | undefined;
  readonly resolveConfig: () => Promise<unknown>;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly now?: () => number;
  readonly seen?: FeishuSeen;
  readonly timestampToleranceMs?: number;
  readonly logger?: Pick<Logger, 'warn'>;
}

interface FeishuRouteRequest {
  readonly id: string;
  readonly body?: unknown;
  readonly headers?: Record<string, unknown>;
  readonly rawBody?: string;
}

interface FeishuRouteReply {
  send(payload: unknown): unknown;
  code?(statusCode: number): unknown;
}

export interface FeishuRouteHost {
  post(
    path: string,
    options: { preHandler: unknown[]; schema?: Record<string, unknown> },
    handler: (req: FeishuRouteRequest, reply: FeishuRouteReply) => Promise<void> | void,
  ): unknown;
  addContentTypeParser?(
    contentType: string,
    options: { parseAs: string },
    parser: (
      request: unknown,
      body: unknown,
      done: (error: Error | null, value?: unknown) => void,
    ) => void,
  ): unknown;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function installRawBodyParser(app: FeishuRouteHost): void {
  if (app.addContentTypeParser === undefined) return;
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    const text = typeof body === 'string' ? body : String(body);
    (request as { rawBody?: string }).rawBody = text;
    try {
      done(null, text.length === 0 ? undefined : JSON.parse(text));
    } catch {
      done(null);
    }
  });
}

export function registerFeishuRoutes(app: FeishuRouteHost, options: FeishuRouteOptions): void {
  installRawBodyParser(app);
  const seen = options.seen ?? new FeishuSeen();
  const env = options.env ?? process.env;
  const now = options.now ?? ((): number => Date.now());
  let warnedUnsigned = false;

  const warnUnsignedOnce = (req: FeishuRouteRequest): void => {
    if (warnedUnsigned) return;
    warnedUnsigned = true;
    const logger = options.logger ?? requestLog(req);
    logger?.warn({ source: SUPERAGENT_DEFAULT_FEISHU_SOURCE_ID }, FEISHU_UNSIGNED_WARNING);
  };

  const serviceFor = (
    req: FeishuRouteRequest,
    reply: FeishuRouteReply,
  ): ISuperAgentService | undefined => {
    let service: ISuperAgentService | undefined;
    try {
      service = options.resolveService();
    } catch {
      service = undefined;
    }
    if (service === undefined) {
      reply.send(
        errEnvelope(
          ErrorCode.SUPERAGENT_UNAVAILABLE,
          'superagent is not enabled; start the server with the superagent experimental flag',
          req.id,
        ),
      );
    }
    return service;
  };

  const reject = (req: FeishuRouteRequest, reply: FeishuRouteReply, detail: string): void => {
    reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, detail, req.id));
  };

  const unprocessed = (req: FeishuRouteRequest, reply: FeishuRouteReply, detail: string): void => {
    reply.code?.(FEISHU_UNPROCESSED_STATUS);
    reply.send(errEnvelope(ErrorCode.INTERNAL_ERROR, detail, req.id));
  };

  const handleEvent = async (
    req: FeishuRouteRequest,
    reply: FeishuRouteReply,
    service: ISuperAgentService,
  ): Promise<void> => {
    let raw: unknown;
    try {
      raw = await options.resolveConfig();
    } catch (error) {
      reply.send(errEnvelope(ErrorCode.INTERNAL_ERROR, messageOf(error), req.id));
      return;
    }
    if (raw === undefined) {
      reject(req, reply, 'the feishu source is not configured');
      return;
    }
    let config: FeishuSourceConfig;
    try {
      config = feishuSourceConfig(raw);
    } catch (error) {
      reject(req, reply, messageOf(error));
      return;
    }

    const payload = req.body;
    if (!isRecord(payload)) {
      reject(req, reply, 'the Feishu event payload must be a JSON object');
      return;
    }

    const expectedToken = resolveFeishuSecret(
      'verificationToken',
      config,
      (name) => env[name],
    );
    if (expectedToken === undefined) {
      reject(req, reply, 'the feishu verification token is not configured');
      return;
    }

    const encryptKey = resolveFeishuSecret('encryptKey', config, (name) => env[name]);
    if (encryptKey !== undefined) {
      const headers = req.headers ?? {};
      const signature = headers[FEISHU_SIGNATURE_HEADER];
      const timestamp = headers[FEISHU_TIMESTAMP_HEADER];
      const nonce = headers[FEISHU_NONCE_HEADER];
      if (
        typeof signature !== 'string' ||
        typeof timestamp !== 'string' ||
        typeof nonce !== 'string'
      ) {
        reject(req, reply, 'missing Feishu signature headers');
        return;
      }
      const toleranceMs =
        options.timestampToleranceMs ?? feishuTimestampToleranceMs(config, (name) => env[name]);
      const timestampIssue = feishuTimestampIssue(timestamp, now(), toleranceMs);
      if (timestampIssue !== undefined) {
        reject(req, reply, timestampIssue);
        return;
      }
      const body = req.rawBody ?? JSON.stringify(payload);
      if (!feishuSignatureMatches(signature, feishuSignature(timestamp, nonce, encryptKey, body))) {
        reject(req, reply, 'feishu signature mismatch');
        return;
      }
    }

    let event: Readonly<Record<string, unknown>> = payload;
    const encrypted = payload[FEISHU_ENCRYPT_FIELD];
    if (encrypted !== undefined) {
      if (encryptKey === undefined) {
        reject(
          req,
          reply,
          'the Feishu event payload is encrypted but no Encrypt Key is configured; ' +
            `name one with "encryptKeyEnv" for the feishu source, or set ${FEISHU_ENCRYPT_KEY_ENV} in the environment`,
        );
        return;
      }
      if (typeof encrypted !== 'string' || encrypted.trim().length === 0) {
        reject(req, reply, 'the Feishu encrypted payload must be a non-empty base64 string');
        return;
      }
      let decrypted: unknown;
      try {
        decrypted = feishuDecryptEvent(encryptKey, encrypted);
      } catch (error) {
        reject(req, reply, messageOf(error));
        return;
      }
      if (!isRecord(decrypted)) {
        reject(req, reply, 'the Feishu decrypted payload must be a JSON object');
        return;
      }
      event = decrypted;
    }

    const challenge = feishuChallengeOf(event);
    if (challenge !== undefined) {
      if (!feishuTokenMatches(feishuTokenOf(event), expectedToken)) {
        reject(req, reply, 'feishu verification token mismatch');
        return;
      }
      if (encryptKey === undefined) warnUnsignedOnce(req);
      reply.send({ challenge });
      return;
    }

    if (!feishuTokenMatches(feishuTokenOf(event), expectedToken)) {
      reject(req, reply, 'feishu verification token mismatch');
      return;
    }
    if (encryptKey === undefined) warnUnsignedOnce(req);

    const header = event['header'];
    if (isRecord(header) && header['event_type'] === FEISHU_MESSAGE_EVENT) {
      try {
        await service.ensureStarted();
      } catch (error) {
        unprocessed(req, reply, describeSuperAgentError(error));
        return;
      }
      const view = service
        .sources()
        .find((source) => source.id === SUPERAGENT_DEFAULT_FEISHU_SOURCE_ID);
      if (view !== undefined) seen.seed(cursorSeen(view.cursor));
    }

    const mapping = feishuEventOf(event, {
      instanceId: SUPERAGENT_DEFAULT_FEISHU_SOURCE_ID,
      config,
      now: now(),
      seen,
    });
    if (mapping.kind === 'ignored') {
      if (mapping.reason === 'malformed') {
        reject(req, reply, mapping.detail);
        return;
      }
      reply.send(okEnvelope(null, req.id));
      return;
    }
    const trigger: Trigger = mapping.trigger;
    let intake: Awaited<ReturnType<ISuperAgentService['intake']>>;
    try {
      intake = await service.intake(trigger);
    } catch (error) {
      seen.forget(trigger.externalId);
      unprocessed(req, reply, describeSuperAgentError(error));
      return;
    }
    if (intake.outcome === 'paused') {
      seen.forget(trigger.externalId);
      unprocessed(req, reply, 'superagent is paused, so the event was not processed');
      return;
    }
    try {
      const view = service
        .sources()
        .find((source) => source.id === SUPERAGENT_DEFAULT_FEISHU_SOURCE_ID);
      await service.recordSourceCursor(SUPERAGENT_DEFAULT_FEISHU_SOURCE_ID, {
        ...view?.cursor,
        seen: nextSeen(cursorSeen(view?.cursor), [trigger.externalId]),
      });
    } catch (error) {
      reply.send(errEnvelope(ErrorCode.INTERNAL_ERROR, describeSuperAgentError(error), req.id));
      return;
    }
    reply.send(okEnvelope(null, req.id));
  };

  app.post(
    FEISHU_EVENTS_PATH,
    {
      preHandler: [],
      schema: {
        hide: true,
        tags: ['superagent'],
        description: 'Receive a Feishu (Lark) event callback for the feishu source',
        operationId: 'receiveSuperAgentFeishuEvent',
      },
    },
    async (req, reply) => {
      const service = serviceFor(req, reply);
      if (service === undefined) return;
      await handleEvent(req, reply, service);
    },
  );
}
