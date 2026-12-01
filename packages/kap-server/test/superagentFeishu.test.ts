import { afterEach, describe, expect, it } from 'bun:test';
import { createCipheriv, createHash } from 'node:crypto';

import {
  FEISHU_APP_SECRET_ENV,
  FEISHU_ENCRYPT_KEY_ENV,
  FEISHU_NONCE_HEADER,
  FEISHU_SIGNATURE_HEADER,
  FEISHU_TIMESTAMP_HEADER,
  FEISHU_TIMESTAMP_TOLERANCE_ENV,
  FEISHU_VERIFICATION_TOKEN_ENV,
  feishuSignature,
  type FeishuSeen,
  type ISuperAgentService,
} from '@moonshot-ai/agent-core-v2';
import Fastify, { type FastifyInstance } from 'fastify';

import {
  FEISHU_UNPROCESSED_STATUS,
  FEISHU_UNSIGNED_WARNING,
  registerFeishuRoutes,
  type FeishuRouteOptions,
} from '../src/routes/feishu';

const PATH = '/api/v1/superagent/sources/feishu/events';
const TOKEN = 'vt';
const APP_ID = 'cli_1';
const APP_SECRET = 'secret-1';
const ENCRYPT_KEY = 'encrypt-key';
const FIXED_NOW = 1_700_000_000_000;
const FIXED_TIMESTAMP = '1700000000';
const NONCE = 'nonce';
const FIXTURE_IV = Buffer.from('00112233445566778899aabbccddeeff', 'hex');

const BASE_ENV: Record<string, string> = {
  [FEISHU_APP_SECRET_ENV]: APP_SECRET,
  [FEISHU_VERIFICATION_TOKEN_ENV]: TOKEN,
};
const SIGNED_ENV: Record<string, string> = {
  ...BASE_ENV,
  [FEISHU_ENCRYPT_KEY_ENV]: ENCRYPT_KEY,
};

function encrypt(
  encryptKey: string,
  plaintext: string,
  options: { readonly pad?: boolean } = {},
): string {
  const key = createHash('sha256').update(encryptKey, 'utf8').digest();
  const cipher = createCipheriv('aes-256-cbc', key, FIXTURE_IV);
  if (options.pad === false) cipher.setAutoPadding(false);
  return Buffer.concat([FIXTURE_IV, cipher.update(plaintext, 'utf8'), cipher.final()]).toString(
    'base64',
  );
}

function signedHeaders(
  body: string,
  options: {
    readonly timestamp?: string;
    readonly nonce?: string;
    readonly encryptKey?: string;
  } = {},
): Record<string, string> {
  const timestamp = options.timestamp ?? FIXED_TIMESTAMP;
  const nonce = options.nonce ?? NONCE;
  const encryptKey = options.encryptKey ?? ENCRYPT_KEY;
  return {
    'content-type': 'application/json',
    [FEISHU_SIGNATURE_HEADER]: feishuSignature(timestamp, nonce, encryptKey, body),
    [FEISHU_TIMESTAMP_HEADER]: timestamp,
    [FEISHU_NONCE_HEADER]: nonce,
  };
}

interface Envelope<T> {
  code: number;
  msg: string;
  data: T;
  request_id: string;
}

interface ServiceCalls {
  readonly intake: unknown[];
  readonly cursors: { readonly sourceId: string; readonly cursor: unknown }[];
  starts: number;
  failIntake: boolean;
}

interface PersistedCursor {
  cursor?: Readonly<Record<string, unknown>>;
}

function makeService(persisted: PersistedCursor = {}): {
  service: ISuperAgentService;
  calls: ServiceCalls;
} {
  const calls: ServiceCalls = { intake: [], cursors: [], starts: 0, failIntake: false };
  const service = {
    ensureStarted: () => {
      calls.starts += 1;
      return Promise.resolve();
    },
    intake: (trigger: unknown) => {
      calls.intake.push(trigger);
      return calls.failIntake
        ? Promise.reject(new Error('store unavailable'))
        : Promise.resolve({ outcome: 'accepted' as const });
    },
    sources: () => [
      {
        id: 'feishu',
        kind: 'feishu',
        enabled: true,
        failures: 0,
        ...(persisted.cursor === undefined ? {} : { cursor: persisted.cursor }),
      },
    ],
    recordSourceCursor: (sourceId: string, cursor: unknown) => {
      calls.cursors.push({ sourceId, cursor });
      persisted.cursor = cursor as Readonly<Record<string, unknown>>;
      return Promise.resolve(true);
    },
  };
  return { service: service as unknown as ISuperAgentService, calls };
}

const apps: FastifyInstance[] = [];

interface Warning {
  readonly bindings: unknown;
  readonly message: string;
}

function makeLogger(): {
  readonly logger: NonNullable<FeishuRouteOptions['logger']>;
  readonly warnings: Warning[];
} {
  const warnings: Warning[] = [];
  const logger: NonNullable<FeishuRouteOptions['logger']> = {
    warn: (...args: unknown[]) => {
      const [bindings, message] = args;
      warnings.push({ bindings, message: typeof message === 'string' ? message : '' });
    },
  };
  return { logger, warnings };
}

interface AppOptions {
  readonly service?: ISuperAgentService;
  readonly config?: unknown;
  readonly seen?: FeishuSeen;
  readonly now?: () => number;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly timestampToleranceMs?: number;
  readonly logger?: FeishuRouteOptions['logger'];
}

async function makeApp(options: AppOptions): Promise<FastifyInstance> {
  const app = Fastify();
  app.setValidatorCompiler(() => () => true);
  app.setSerializerCompiler(() => (data) => JSON.stringify(data));
  const routeOptions: FeishuRouteOptions = {
    resolveService: () => options.service,
    resolveConfig: () => Promise.resolve(options.config),
    env: options.env ?? BASE_ENV,
    ...(options.seen === undefined ? {} : { seen: options.seen }),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.timestampToleranceMs === undefined
      ? {}
      : { timestampToleranceMs: options.timestampToleranceMs }),
    ...(options.logger === undefined ? {} : { logger: options.logger }),
  };
  await app.register(
    (apiV1) => {
      registerFeishuRoutes(apiV1 as never, routeOptions);
    },
    { prefix: '/api/v1' },
  );
  await app.ready();
  apps.push(app);
  return app;
}

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

function envelope<T>(response: { json(): unknown }): Envelope<T> {
  return response.json() as Envelope<T>;
}

function config(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    appId: APP_ID,
    ...overrides,
  };
}

function messageEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: '2.0',
    header: {
      event_id: 'evt-1',
      event_type: 'im.message.receive_v1',
      token: TOKEN,
      app_id: APP_ID,
      tenant_key: 'tk',
    },
    event: {
      sender: {
        sender_id: { open_id: 'ou_alice', union_id: 'on_alice', user_id: 'u_alice' },
        sender_type: 'user',
        tenant_key: 'tk',
      },
      message: {
        message_id: 'om_1',
        chat_id: 'oc_1',
        chat_type: 'group',
        message_type: 'text',
        content: JSON.stringify({ text: '@_user_1 fix the build' }),
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot' }, name: 'kimi' }],
        create_time: '1700000000500',
        ...overrides,
      },
    },
  };
}

describe('POST /api/v1/superagent/sources/feishu/events', () => {
  it('answers a URL verification challenge with the raw challenge body', async () => {
    const { service } = makeService();
    const app = await makeApp({ service, config: config() });

    const res = await app.inject({
      method: 'POST',
      url: PATH,
      payload: { type: 'url_verification', challenge: 'c-1', token: TOKEN },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ challenge: 'c-1' });
  });

  it('rejects a challenge whose token does not match', async () => {
    const { service } = makeService();
    const app = await makeApp({ service, config: config() });

    const res = await app.inject({
      method: 'POST',
      url: PATH,
      payload: { type: 'url_verification', challenge: 'c-1', token: 'wrong' },
    });

    expect(res.statusCode).toBe(200);
    expect(envelope<null>(res).code).toBe(40001);
    expect(res.json()).not.toHaveProperty('challenge');
  });

  it('accepts a message event and intakes the mapped trigger', async () => {
    const { service, calls } = makeService();
    const app = await makeApp({ service, config: config() });

    const res = await app.inject({ method: 'POST', url: PATH, payload: messageEvent() });

    expect(res.statusCode).toBe(200);
    expect(envelope<null>(res).code).toBe(0);
    expect(calls.starts).toBe(1);
    expect(calls.intake).toHaveLength(1);
    expect(calls.intake[0]).toMatchObject({
      source: 'feishu',
      externalId: 'om_1',
      threadKey: 'oc_1',
      actor: { source: 'feishu', id: 'ou_alice' },
      addressed: 'mention',
      body: 'fix the build',
      receivedAt: 1_700_000_000_500,
    });
  });

  it('resolves the secrets from the environment variables named in the source config', async () => {
    const { service, calls } = makeService();
    const app = await makeApp({
      service,
      config: config({ verificationTokenEnv: 'MY_FEISHU_TOKEN' }),
      env: { MY_FEISHU_TOKEN: TOKEN, FEISHU_VERIFICATION_TOKEN: 'wrong' },
    });

    const res = await app.inject({ method: 'POST', url: PATH, payload: messageEvent() });

    expect(envelope<null>(res).code).toBe(0);
    expect(calls.intake).toHaveLength(1);
  });

  it('rejects an event whose verification token does not match', async () => {
    const { service, calls } = makeService();
    const app = await makeApp({ service, config: config() });
    const payload = messageEvent();
    (payload['header'] as Record<string, unknown>)['token'] = 'wrong';

    const res = await app.inject({ method: 'POST', url: PATH, payload });

    expect(envelope<null>(res).code).toBe(40001);
    expect(calls.intake).toEqual([]);
  });

  it('verifies the Lark signature when an encrypt key is configured', async () => {
    const { service, calls } = makeService();
    const app = await makeApp({
      service,
      now: () => FIXED_NOW,
      config: config(),
      env: SIGNED_ENV,
    });
    const body = JSON.stringify(messageEvent());

    const accepted = await app.inject({
      method: 'POST',
      url: PATH,
      headers: signedHeaders(body),
      payload: body,
    });
    expect(envelope<null>(accepted).code).toBe(0);
    expect(calls.intake).toHaveLength(1);

    const mismatch = await app.inject({
      method: 'POST',
      url: PATH,
      headers: { ...signedHeaders(body), [FEISHU_SIGNATURE_HEADER]: 'deadbeef' },
      payload: body,
    });
    expect(envelope<null>(mismatch).code).toBe(40001);

    const missing = await app.inject({
      method: 'POST',
      url: PATH,
      headers: { 'content-type': 'application/json' },
      payload: body,
    });
    expect(envelope<null>(missing).code).toBe(40001);
    expect(calls.intake).toHaveLength(1);
  });

  it('decrypts an encrypted message event and intakes it', async () => {
    const { service, calls } = makeService();
    const app = await makeApp({
      service,
      now: () => FIXED_NOW,
      config: config(),
      env: SIGNED_ENV,
    });
    const body = JSON.stringify({
      encrypt: encrypt(ENCRYPT_KEY, JSON.stringify(messageEvent())),
    });

    const res = await app.inject({
      method: 'POST',
      url: PATH,
      headers: signedHeaders(body),
      payload: body,
    });

    expect(res.statusCode).toBe(200);
    expect(envelope<null>(res).code).toBe(0);
    expect(calls.intake).toHaveLength(1);
    expect(calls.intake[0]).toMatchObject({
      source: 'feishu',
      externalId: 'om_1',
      threadKey: 'oc_1',
      body: 'fix the build',
    });
  });

  it('answers an encrypted url_verification challenge', async () => {
    const { service, calls } = makeService();
    const app = await makeApp({
      service,
      now: () => FIXED_NOW,
      config: config(),
      env: SIGNED_ENV,
    });
    const body = JSON.stringify({
      encrypt: encrypt(
        ENCRYPT_KEY,
        JSON.stringify({ type: 'url_verification', challenge: 'c-1', token: TOKEN }),
      ),
    });

    const res = await app.inject({
      method: 'POST',
      url: PATH,
      headers: signedHeaders(body),
      payload: body,
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ challenge: 'c-1' });
    expect(calls.intake).toEqual([]);
  });

  it('rejects an encrypted payload when no Encrypt Key is configured', async () => {
    const { service, calls } = makeService();
    const app = await makeApp({ service, config: config() });
    const body = JSON.stringify({
      encrypt: encrypt(ENCRYPT_KEY, JSON.stringify(messageEvent())),
    });

    const res = await app.inject({
      method: 'POST',
      url: PATH,
      headers: { 'content-type': 'application/json' },
      payload: body,
    });

    expect(envelope<null>(res).code).toBe(40001);
    expect(envelope<null>(res).msg).toContain('no Encrypt Key is configured');
    expect(envelope<null>(res).msg).toContain('encryptKeyEnv');
    expect(calls.intake).toEqual([]);
  });

  it('rejects encrypted payloads it cannot decrypt with 40001', async () => {
    const { service, calls } = makeService();
    const app = await makeApp({
      service,
      now: () => FIXED_NOW,
      config: config(),
      env: SIGNED_ENV,
    });

    const wrongKeyBody = JSON.stringify({
      encrypt: encrypt('other-key', JSON.stringify(messageEvent())),
    });
    const wrongKey = await app.inject({
      method: 'POST',
      url: PATH,
      headers: signedHeaders(wrongKeyBody),
      payload: wrongKeyBody,
    });
    expect(envelope<null>(wrongKey).code).toBe(40001);
    expect(envelope<null>(wrongKey).msg).toContain('could not be decrypted');

    const badPaddingBody = JSON.stringify({
      encrypt: encrypt(ENCRYPT_KEY, 'x'.repeat(16), { pad: false }),
    });
    const badPadding = await app.inject({
      method: 'POST',
      url: PATH,
      headers: signedHeaders(badPaddingBody),
      payload: badPaddingBody,
    });
    expect(envelope<null>(badPadding).code).toBe(40001);

    const notJsonBody = JSON.stringify({ encrypt: encrypt(ENCRYPT_KEY, 'not-json') });
    const notJson = await app.inject({
      method: 'POST',
      url: PATH,
      headers: signedHeaders(notJsonBody),
      payload: notJsonBody,
    });
    expect(envelope<null>(notJson).code).toBe(40001);
    expect(envelope<null>(notJson).msg).toContain('not valid JSON');

    const notBase64Body = JSON.stringify({ encrypt: 'not base64 !!' });
    const notBase64 = await app.inject({
      method: 'POST',
      url: PATH,
      headers: signedHeaders(notBase64Body),
      payload: notBase64Body,
    });
    expect(envelope<null>(notBase64).code).toBe(40001);
    expect(envelope<null>(notBase64).msg).toContain('not valid base64');

    const notStringBody = JSON.stringify({ encrypt: 42 });
    const notString = await app.inject({
      method: 'POST',
      url: PATH,
      headers: signedHeaders(notStringBody),
      payload: notStringBody,
    });
    expect(envelope<null>(notString).code).toBe(40001);
    expect(envelope<null>(notString).msg).toContain('non-empty base64 string');

    expect(calls.intake).toEqual([]);
    for (const res of [wrongKey, badPadding, notJson, notBase64, notString]) {
      expect(envelope<null>(res).msg).not.toContain(ENCRYPT_KEY);
    }
  });

  it('enforces the signature timestamp window', async () => {
    const { service, calls } = makeService();
    const app = await makeApp({
      service,
      now: () => FIXED_NOW,
      config: config(),
      env: SIGNED_ENV,
    });
    const body = JSON.stringify(messageEvent());

    const inside = await app.inject({
      method: 'POST',
      url: PATH,
      headers: signedHeaders(body, { timestamp: '1699999880' }),
      payload: body,
    });
    expect(envelope<null>(inside).code).toBe(0);
    expect(calls.intake).toHaveLength(1);

    const stale = await app.inject({
      method: 'POST',
      url: PATH,
      headers: signedHeaders(body, { timestamp: '1699999400' }),
      payload: body,
    });
    expect(envelope<null>(stale).code).toBe(40001);
    expect(envelope<null>(stale).msg).toContain('old');

    const future = await app.inject({
      method: 'POST',
      url: PATH,
      headers: signedHeaders(body, { timestamp: '1700000600' }),
      payload: body,
    });
    expect(envelope<null>(future).code).toBe(40001);
    expect(envelope<null>(future).msg).toContain('in the future');

    const invalid = await app.inject({
      method: 'POST',
      url: PATH,
      headers: { ...signedHeaders(body), [FEISHU_TIMESTAMP_HEADER]: 'later' },
      payload: body,
    });
    expect(envelope<null>(invalid).code).toBe(40001);
    expect(envelope<null>(invalid).msg).toContain('not a number');

    expect(calls.intake).toHaveLength(1);
  });

  it('accepts a custom timestamp window from the route and the environment', async () => {
    const { service, calls } = makeService();
    const body = JSON.stringify(messageEvent());
    const routeWindow = await makeApp({
      service,
      now: () => FIXED_NOW,
      config: config(),
      env: SIGNED_ENV,
      timestampToleranceMs: 30_000,
    });

    const routeStale = await routeWindow.inject({
      method: 'POST',
      url: PATH,
      headers: signedHeaders(body, { timestamp: '1699999880' }),
      payload: body,
    });
    expect(envelope<null>(routeStale).code).toBe(40001);

    const routeInside = await routeWindow.inject({
      method: 'POST',
      url: PATH,
      headers: signedHeaders(body, { timestamp: '1699999990' }),
      payload: body,
    });
    expect(envelope<null>(routeInside).code).toBe(0);
    expect(calls.intake).toHaveLength(1);

    const envWindow = await makeApp({
      service,
      now: () => FIXED_NOW,
      config: config(),
      env: { ...SIGNED_ENV, [FEISHU_TIMESTAMP_TOLERANCE_ENV]: '30000' },
    });
    const envStale = await envWindow.inject({
      method: 'POST',
      url: PATH,
      headers: signedHeaders(body, { timestamp: '1699999880' }),
      payload: body,
    });
    expect(envelope<null>(envStale).code).toBe(40001);
    expect(envelope<null>(envStale).msg).toContain('30000 ms window');
  });

  it('answers a stable validation code for malformed JSON instead of crashing', async () => {
    const { service, calls } = makeService();
    const app = await makeApp({ service, config: config() });

    const res = await app.inject({
      method: 'POST',
      url: PATH,
      headers: { 'content-type': 'application/json' },
      payload: '{"header": ',
    });

    expect(res.statusCode).toBe(200);
    expect(envelope<null>(res).code).toBe(40001);
    expect(calls.intake).toEqual([]);
  });

  it('rejects a structured payload that is not a message event', async () => {
    const { service, calls } = makeService();
    const app = await makeApp({ service, config: config() });

    const res = await app.inject({
      method: 'POST',
      url: PATH,
      payload: { header: { event_type: 'im.message.receive_v1', token: TOKEN }, event: {} },
    });

    expect(envelope<null>(res).code).toBe(40001);
    expect(calls.intake).toEqual([]);
  });

  it('acknowledges bot, unsupported and duplicate events without intaking them', async () => {
    const { service, calls } = makeService();
    const app = await makeApp({ service, config: config() });

    const bot = messageEvent();
    ((bot['event'] as Record<string, unknown>)['sender'] as Record<string, unknown>)['sender_type'] =
      'bot';
    const botRes = await app.inject({ method: 'POST', url: PATH, payload: bot });
    expect(envelope<null>(botRes).code).toBe(0);

    const unsupported = {
      header: { event_type: 'im.chat.updated_v1', token: TOKEN },
      event: {},
    };
    const unsupportedRes = await app.inject({ method: 'POST', url: PATH, payload: unsupported });
    expect(envelope<null>(unsupportedRes).code).toBe(0);

    const first = await app.inject({ method: 'POST', url: PATH, payload: messageEvent() });
    const second = await app.inject({ method: 'POST', url: PATH, payload: messageEvent() });
    expect(envelope<null>(first).code).toBe(0);
    expect(envelope<null>(second).code).toBe(0);
    expect(calls.intake).toHaveLength(1);
  });

  it('still ignores a duplicate delivery of a message it already accepted', async () => {
    const { service, calls } = makeService();
    const app = await makeApp({ service, config: config() });

    const first = await app.inject({ method: 'POST', url: PATH, payload: messageEvent() });
    const duplicate = await app.inject({ method: 'POST', url: PATH, payload: messageEvent() });

    expect(envelope<null>(first).code).toBe(0);
    expect(duplicate.statusCode).toBe(200);
    expect(envelope<null>(duplicate).code).toBe(0);
    expect(calls.intake).toHaveLength(1);
    expect(calls.cursors).toHaveLength(1);
  });

  it('processes the same message id again when the first intake failed', async () => {
    const persisted: PersistedCursor = {};
    const { service, calls } = makeService(persisted);
    calls.failIntake = true;
    const app = await makeApp({ service, config: config() });

    const failed = await app.inject({ method: 'POST', url: PATH, payload: messageEvent() });

    expect(failed.statusCode).toBe(FEISHU_UNPROCESSED_STATUS);
    expect(envelope<null>(failed).code).toBe(50001);
    expect(calls.intake).toHaveLength(1);
    expect(calls.cursors).toEqual([]);

    calls.failIntake = false;
    const retried = await app.inject({ method: 'POST', url: PATH, payload: messageEvent() });

    expect(retried.statusCode).toBe(200);
    expect(envelope<null>(retried).code).toBe(0);
    expect(calls.intake).toHaveLength(2);
    expect(calls.cursors).toEqual([{ sourceId: 'feishu', cursor: { seen: ['om_1'] } }]);

    const duplicate = await app.inject({ method: 'POST', url: PATH, payload: messageEvent() });
    expect(envelope<null>(duplicate).code).toBe(0);
    expect(calls.intake).toHaveLength(2);
  });

  it('does not intake the same message twice across route instances sharing a cursor', async () => {
    const persisted: PersistedCursor = {};
    const first = makeService(persisted);
    const firstApp = await makeApp({ service: first.service, config: config() });

    const accepted = await firstApp.inject({ method: 'POST', url: PATH, payload: messageEvent() });

    expect(envelope<null>(accepted).code).toBe(0);
    expect(first.calls.intake).toHaveLength(1);
    expect(first.calls.cursors).toEqual([{ sourceId: 'feishu', cursor: { seen: ['om_1'] } }]);
    expect(persisted.cursor).toEqual({ seen: ['om_1'] });

    const second = makeService(persisted);
    const secondApp = await makeApp({ service: second.service, config: config() });
    const duplicate = await secondApp.inject({
      method: 'POST',
      url: PATH,
      payload: messageEvent(),
    });

    expect(envelope<null>(duplicate).code).toBe(0);
    expect(second.calls.intake).toEqual([]);
    expect(second.calls.cursors).toEqual([]);
  });

  it('reads the signature timestamp window from the feishu source config', async () => {
    const { service, calls } = makeService();
    const app = await makeApp({
      service,
      now: () => FIXED_NOW,
      config: config({ timestampToleranceMs: 30_000 }),
      env: SIGNED_ENV,
    });
    const body = JSON.stringify(messageEvent());

    const stale = await app.inject({
      method: 'POST',
      url: PATH,
      headers: signedHeaders(body, { timestamp: '1699999880' }),
      payload: body,
    });
    expect(envelope<null>(stale).code).toBe(40001);
    expect(envelope<null>(stale).msg).toContain('30000 ms window');

    const inside = await app.inject({
      method: 'POST',
      url: PATH,
      headers: signedHeaders(body, { timestamp: '1699999990' }),
      payload: body,
    });
    expect(envelope<null>(inside).code).toBe(0);
    expect(calls.intake).toHaveLength(1);
  });

  it('warns once when an event is accepted without signature verification', async () => {
    const { logger, warnings } = makeLogger();
    const { service } = makeService();
    const app = await makeApp({
      service,
      config: config(),
      logger,
    });

    await app.inject({
      method: 'POST',
      url: PATH,
      payload: { type: 'url_verification', challenge: 'c-1', token: TOKEN },
    });
    await app.inject({ method: 'POST', url: PATH, payload: messageEvent() });
    await app.inject({
      method: 'POST',
      url: PATH,
      payload: messageEvent({ message_id: 'om_2' }),
    });

    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.message).toBe(FEISHU_UNSIGNED_WARNING);
    expect(warnings[0]?.message).toContain('encryptKeyEnv');
  });

  it('does not warn when a rejected event never reached the acceptance check', async () => {
    const { logger, warnings } = makeLogger();
    const { service } = makeService();
    const app = await makeApp({
      service,
      config: config(),
      logger,
    });

    const res = await app.inject({
      method: 'POST',
      url: PATH,
      payload: { type: 'url_verification', challenge: 'c-1', token: 'wrong' },
    });

    expect(envelope<null>(res).code).toBe(40001);
    expect(warnings).toEqual([]);
  });

  it('does not warn when an encrypt key is configured', async () => {
    const { logger, warnings } = makeLogger();
    const { service } = makeService();
    const app = await makeApp({
      service,
      now: () => FIXED_NOW,
      config: config(),
      env: SIGNED_ENV,
      logger,
    });
    const body = JSON.stringify(messageEvent());

    const res = await app.inject({
      method: 'POST',
      url: PATH,
      headers: signedHeaders(body),
      payload: body,
    });

    expect(envelope<null>(res).code).toBe(0);
    expect(warnings).toEqual([]);
  });

  it('answers 40423 when superagent is not enabled', async () => {
    const app = await makeApp({ config: config() });

    const res = await app.inject({ method: 'POST', url: PATH, payload: messageEvent() });

    expect(envelope<null>(res).code).toBe(40423);
  });

  it('answers a stable code when the feishu source is not configured', async () => {
    const { service } = makeService();
    const app = await makeApp({ service, config: undefined });

    const res = await app.inject({ method: 'POST', url: PATH, payload: messageEvent() });

    expect(envelope<null>(res).code).toBe(40001);
  });

  it('answers a stable code when the verification token is not configured', async () => {
    const { service, calls } = makeService();
    const app = await makeApp({ service, config: config(), env: {} });

    const res = await app.inject({ method: 'POST', url: PATH, payload: messageEvent() });

    expect(envelope<null>(res).code).toBe(40001);
    expect(envelope<null>(res).msg).toContain('verification token is not configured');
    expect(calls.intake).toEqual([]);
  });

  it('answers 50001 when the runtime cannot start', async () => {
    const { service } = makeService();
    service.ensureStarted = () => Promise.reject(new Error('superagent.no_workspace: none'));
    const unavailable = await makeApp({ service, config: config() });
    const res = await unavailable.inject({ method: 'POST', url: PATH, payload: messageEvent() });
    expect(res.statusCode).toBe(FEISHU_UNPROCESSED_STATUS);
    expect(envelope<null>(res).code).toBe(50001);
    expect(envelope<null>(res).msg).toContain('superagent.no_workspace');
  });

  it('answers 50001 when intake rejects the trigger', async () => {
    const { service, calls } = makeService();
    calls.failIntake = true;
    const app = await makeApp({ service, config: config() });
    const res = await app.inject({ method: 'POST', url: PATH, payload: messageEvent() });
    expect(res.statusCode).toBe(FEISHU_UNPROCESSED_STATUS);
    expect(envelope<null>(res).code).toBe(50001);
    expect(envelope<null>(res).msg).toContain('store unavailable');
  });
});
