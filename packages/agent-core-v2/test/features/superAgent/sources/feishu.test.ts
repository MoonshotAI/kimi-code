import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { createCipheriv, createHash } from 'node:crypto';

import type { FetchLike } from '#/_base/utils/fetchLike';
import {
  FEISHU_APP_SECRET_ENV,
  FEISHU_DEFAULT_BASE_URL,
  FEISHU_DEFAULT_REQUEST_TIMEOUT_MS,
  FEISHU_DEFAULT_TIMESTAMP_TOLERANCE_MS,
  FEISHU_ENCRYPT_KEY_ENV,
  FEISHU_NO_APP_SECRET_DETAIL,
  FEISHU_SOURCE_TYPE,
  FEISHU_TENANT_TOKEN_PATH,
  FEISHU_TIMESTAMP_TOLERANCE_ENV,
  FEISHU_VERIFICATION_TOKEN_ENV,
  FeishuDecryptError,
  FeishuSeen,
  feishuChallengeOf,
  feishuDecryptEvent,
  feishuDecryptPayload,
  feishuEventOf,
  feishuReplyUuid,
  feishuSignature,
  feishuSignatureMatches,
  feishuSource,
  feishuSourceConfig,
  feishuTimestampIssue,
  feishuTimestampToleranceMs,
  feishuTokenMatches,
  feishuTokenOf,
  resolveFeishuSecret,
  type FeishuSourceConfig,
} from '#/features/superAgent/sources/feishu';
import {
  SourceConfigError,
  SourceSendError,
  type SourceContext,
} from '#/features/superAgent/sources/kind';

const NOW = 1_700_000_000_000;
const INSTANCE = 'feishu';
const FIXTURE_KEY = 'encrypt-key';
const FIXTURE_IV = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
const FIXTURE_ENVELOPE =
  'ABEiM0RVZneImaq7zN3u/ymnbJy35odv9cZI10zJG9s0GmM/MvEGJNXOkwecOibUExnTf7GU0RPGcKYPX+iQ98eQm+yTEuxOM301keGKht0=';
const FIXTURE_PLAINTEXT = '{"type":"url_verification","challenge":"c-1","token":"vt"}';

function feishuCipher(
  encryptKey: string,
  plaintext: string,
  options: { readonly iv?: Buffer; readonly pad?: boolean } = {},
): string {
  const key = createHash('sha256').update(encryptKey, 'utf8').digest();
  const iv = options.iv ?? FIXTURE_IV;
  const cipher = createCipheriv('aes-256-cbc', key, iv);
  if (options.pad === false) cipher.setAutoPadding(false);
  return Buffer.concat([iv, cipher.update(plaintext, 'utf8'), cipher.final()]).toString('base64');
}

interface FetchCall {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | undefined;
}

interface FakeFeishu {
  readonly fetch: FetchLike;
  readonly calls: FetchCall[];
}

function fakeFeishu(handler: (call: FetchCall) => Response | Promise<Response>): FakeFeishu {
  const calls: FetchCall[] = [];
  const fetch: FetchLike = (input, init = {}) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers = (init.headers ?? {}) as Readonly<Record<string, string>>;
    const call: FetchCall = {
      url,
      method: init.method ?? 'GET',
      headers,
      body: typeof init.body === 'string' ? init.body : undefined,
    };
    calls.push(call);
    return Promise.resolve(handler(call));
  };
  return { fetch, calls };
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function hangingFetch(): { readonly fetch: FetchLike; readonly aborted: () => boolean } {
  let aborted = false;
  const fetch: FetchLike = (_input, init = {}) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init.signal;
      const fail = (): void => {
        aborted = true;
        reject(new Error('the request was aborted'));
      };
      if (signal?.aborted === true) {
        fail();
        return;
      }
      signal?.addEventListener('abort', fail, { once: true });
    });
  return { fetch, aborted: () => aborted };
}

interface MessageOverrides {
  readonly chatType?: string;
  readonly chatId?: string;
  readonly messageId?: string;
  readonly openId?: string;
  readonly senderType?: string;
  readonly senderName?: string;
  readonly messageType?: string;
  readonly content?: string;
  readonly mentions?: readonly unknown[];
  readonly createTime?: string;
}

function messageEvent(overrides: MessageOverrides = {}): Record<string, unknown> {
  return {
    schema: '2.0',
    header: {
      event_id: 'evt-1',
      event_type: 'im.message.receive_v1',
      create_time: '1700000000000',
      token: 'vt',
      app_id: 'cli_1',
      tenant_key: 'tk',
    },
    event: {
      sender: {
        sender_id: {
          open_id: overrides.openId ?? 'ou_alice',
          union_id: 'on_alice',
          user_id: 'u_alice',
        },
        sender_type: overrides.senderType ?? 'user',
        ...(overrides.senderName === undefined ? {} : { name: overrides.senderName }),
        tenant_key: 'tk',
      },
      message: {
        message_id: overrides.messageId ?? 'om_1',
        chat_id: overrides.chatId ?? 'oc_1',
        chat_type: overrides.chatType ?? 'group',
        message_type: overrides.messageType ?? 'text',
        content: overrides.content ?? JSON.stringify({ text: '@_user_1 fix the build' }),
        mentions: overrides.mentions ?? [
          { key: '@_user_1', id: { open_id: 'ou_bot' }, name: 'kimi' },
        ],
        create_time: overrides.createTime ?? '1700000000500',
      },
    },
  };
}

function mapped(payload: unknown, config: FeishuSourceConfig, seen?: FeishuSeen) {
  return feishuEventOf(payload, {
    instanceId: INSTANCE,
    config,
    now: NOW,
    ...(seen === undefined ? {} : { seen }),
  });
}

function baseConfig(overrides: Record<string, unknown> = {}): FeishuSourceConfig {
  return feishuSourceConfig({
    appId: 'cli_1',
    appSecret: 'secret-1',
    verificationToken: 'vt',
    ...overrides,
  });
}

function context(options: {
  readonly config?: Readonly<Record<string, unknown>>;
  readonly now?: number;
  readonly fetch: FetchLike;
}): SourceContext {
  return {
    instanceId: INSTANCE,
    config: options.config ?? { appId: 'cli_1', appSecret: 'secret-1' },
    now: options.now ?? NOW,
    fetch: options.fetch,
  };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the operation to reject, but it resolved');
}

const savedEnv = new Map<string, string | undefined>();

beforeEach(() => {
  for (const name of [
    FEISHU_APP_SECRET_ENV,
    FEISHU_VERIFICATION_TOKEN_ENV,
    FEISHU_ENCRYPT_KEY_ENV,
    FEISHU_TIMESTAMP_TOLERANCE_ENV,
  ]) {
    savedEnv.set(name, process.env[name]);
    delete process.env[name];
  }
});

afterEach(() => {
  for (const [name, value] of savedEnv) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  savedEnv.clear();
});

describe('feishu event mapping', () => {
  it('maps a mentioned group text message to a trigger', () => {
    const result = mapped(messageEvent(), baseConfig());

    expect(result.kind).toBe('trigger');
    if (result.kind !== 'trigger') throw new Error('expected a trigger');
    expect(result.trigger).toMatchObject({
      id: `${INSTANCE}:om_1`,
      source: INSTANCE,
      externalId: 'om_1',
      threadKey: 'oc_1',
      actor: { source: INSTANCE, id: 'ou_alice' },
      human: true,
      addressed: 'mention',
      body: 'fix the build',
      receivedAt: 1_700_000_000_500,
      meta: { kind: 'message', chatType: 'group', chatId: 'oc_1', messageId: 'om_1', mentioned: true },
    });
    expect(result.trigger.actor.name).toBeUndefined();
  });

  it('carries the sender name when the payload supplies one', () => {
    const result = mapped(messageEvent({ senderName: 'Alice' }), baseConfig());
    if (result.kind !== 'trigger') throw new Error('expected a trigger');
    expect(result.trigger.actor.name).toBe('Alice');
  });

  it('treats a direct message as addressed and ignores the mention requirement', () => {
    const result = mapped(
      messageEvent({ chatType: 'p2p', content: JSON.stringify({ text: 'hello there' }), mentions: [] }),
      baseConfig(),
    );
    if (result.kind !== 'trigger') throw new Error('expected a trigger');
    expect(result.trigger.addressed).toBe('direct');
    expect(result.trigger.body).toBe('hello there');
    expect(result.trigger.meta?.['mentioned']).toBe(false);
  });

  it('keeps a group message without a mention unaddressed', () => {
    const result = mapped(
      messageEvent({ content: JSON.stringify({ text: 'unrelated chatter' }), mentions: [] }),
      baseConfig(),
    );
    if (result.kind !== 'trigger') throw new Error('expected a trigger');
    expect(result.trigger.addressed).toBe(false);
  });

  it('matches the configured mention by name, open id or any mention when unset', () => {
    const byName = mapped(messageEvent(), baseConfig({ mention: '@kimi' }));
    if (byName.kind !== 'trigger') throw new Error('expected a trigger');
    expect(byName.trigger.addressed).toBe('mention');

    const byOpenId = mapped(messageEvent(), baseConfig({ mention: 'ou_bot' }));
    if (byOpenId.kind !== 'trigger') throw new Error('expected a trigger');
    expect(byOpenId.trigger.addressed).toBe('mention');

    const otherName = mapped(messageEvent(), baseConfig({ mention: 'someone-else' }));
    if (otherName.kind !== 'trigger') throw new Error('expected a trigger');
    expect(otherName.trigger.addressed).toBe(false);

    const unset = mapped(messageEvent(), baseConfig());
    if (unset.kind !== 'trigger') throw new Error('expected a trigger');
    expect(unset.trigger.addressed).toBe('mention');
  });

  it('ignores bot and app senders', () => {
    expect(mapped(messageEvent({ senderType: 'bot' }), baseConfig())).toMatchObject({
      kind: 'ignored',
      reason: 'bot',
    });
    expect(mapped(messageEvent({ senderType: 'app' }), baseConfig())).toMatchObject({
      kind: 'ignored',
      reason: 'bot',
    });
  });

  it('ignores chats and users outside the configured allowlists', () => {
    expect(mapped(messageEvent(), baseConfig({ allowedChats: ['oc_other'] }))).toMatchObject({
      kind: 'ignored',
      reason: 'chat_not_allowed',
    });
    expect(mapped(messageEvent(), baseConfig({ allowedUsers: ['ou_bob'] }))).toMatchObject({
      kind: 'ignored',
      reason: 'user_not_allowed',
    });
    expect(
      mapped(
        messageEvent(),
        baseConfig({ allowedChats: ['oc_1'], allowedUsers: ['ou_alice'] }),
      ).kind,
    ).toBe('trigger');
  });

  it('drops a duplicate message id after the first delivery', () => {
    const seen = new FeishuSeen();
    expect(mapped(messageEvent(), baseConfig(), seen).kind).toBe('trigger');
    expect(mapped(messageEvent(), baseConfig(), seen)).toMatchObject({
      kind: 'ignored',
      reason: 'duplicate',
    });
    expect(mapped(messageEvent({ messageId: 'om_2' }), baseConfig(), seen).kind).toBe('trigger');
  });

  it('drops a message id seeded from a persisted cursor', () => {
    const seen = new FeishuSeen();
    seen.seed(['om_1']);

    expect(mapped(messageEvent(), baseConfig(), seen)).toMatchObject({
      kind: 'ignored',
      reason: 'duplicate',
    });
    expect(mapped(messageEvent({ messageId: 'om_2' }), baseConfig(), seen).kind).toBe('trigger');
  });

  it('maps a message id again after the delivery is forgotten', () => {
    const seen = new FeishuSeen();
    expect(mapped(messageEvent(), baseConfig(), seen).kind).toBe('trigger');
    expect(mapped(messageEvent(), baseConfig(), seen)).toMatchObject({
      kind: 'ignored',
      reason: 'duplicate',
    });

    seen.forget('om_1');

    expect(mapped(messageEvent(), baseConfig(), seen).kind).toBe('trigger');
    expect(mapped(messageEvent(), baseConfig(), seen)).toMatchObject({
      kind: 'ignored',
      reason: 'duplicate',
    });
  });

  it('ignores malformed content and non-text message types', () => {
    expect(
      mapped(messageEvent({ content: 'not-json' }), baseConfig()),
    ).toMatchObject({ kind: 'ignored', reason: 'unsupported' });
    expect(
      mapped(messageEvent({ content: JSON.stringify({ file: 'x' }) }), baseConfig()),
    ).toMatchObject({ kind: 'ignored', reason: 'unsupported' });
    expect(mapped(messageEvent({ messageType: 'image' }), baseConfig())).toMatchObject({
      kind: 'ignored',
      reason: 'unsupported',
    });
    expect(
      mapped(
        messageEvent({ content: JSON.stringify({ text: '@_user_1 @_user_1' }) }),
        baseConfig(),
      ),
    ).toMatchObject({ kind: 'ignored', reason: 'empty' });
  });

  it('rejects malformed payloads and unsupported event types', () => {
    expect(mapped(null, baseConfig())).toMatchObject({ kind: 'ignored', reason: 'malformed' });
    expect(mapped({ event: {} }, baseConfig())).toMatchObject({
      kind: 'ignored',
      reason: 'malformed',
    });
    expect(
      mapped(
        {
          header: { event_type: 'im.chat.updated_v1' },
          event: {},
        },
        baseConfig(),
      ),
    ).toMatchObject({ kind: 'ignored', reason: 'unsupported' });
    expect(
      mapped(
        {
          header: { event_type: 'im.message.receive_v1' },
          event: { sender: { sender_id: { open_id: 'ou_alice' } }, message: {} },
        },
        baseConfig(),
      ),
    ).toMatchObject({ kind: 'ignored', reason: 'malformed' });
  });
});

describe('feishu signatures and tokens', () => {
  it('computes the documented sha256 signature', () => {
    expect(feishuSignature('1700000000', 'nonce', 'encrypt-key', '{"a":1}')).toBe(
      '74d7c40c4691c91e463b12bda558eaefc7779e52e439be61e14a58d34dd99eb6',
    );
    const expected = feishuSignature('1700000000', 'nonce', 'encrypt-key', '{"a":1}');
    expect(feishuSignatureMatches(expected, expected)).toBe(true);
    expect(feishuSignatureMatches('deadbeef', expected)).toBe(false);
    expect(feishuSignatureMatches(undefined, expected)).toBe(false);
  });

  it('compares verification tokens in constant time', () => {
    expect(feishuTokenMatches('vt', 'vt')).toBe(true);
    expect(feishuTokenMatches('vt', 'other')).toBe(false);
    expect(feishuTokenMatches('vt', undefined)).toBe(false);
    expect(feishuTokenMatches(undefined, 'vt')).toBe(false);
  });

  it('reads the challenge and the token from both payload shapes', () => {
    expect(
      feishuChallengeOf({ type: 'url_verification', challenge: 'c-1', token: 'vt' }),
    ).toBe('c-1');
    expect(feishuChallengeOf({ type: 'event_callback', challenge: 'c-1' })).toBeUndefined();
    expect(feishuChallengeOf({ type: 'url_verification' })).toBeUndefined();

    expect(feishuTokenOf({ token: 'top' })).toBe('top');
    expect(feishuTokenOf({ header: { token: 'header' } })).toBe('header');
    expect(feishuTokenOf({})).toBeUndefined();
  });

  it('resolves secrets from config, a named environment variable and the default variable', () => {
    const direct = baseConfig({ appSecret: 'from-config' });
    expect(resolveFeishuSecret('appSecret', direct, () => 'from-env')).toBe('from-config');

    const named = feishuSourceConfig({ appId: 'cli_1', appSecretEnv: 'MY_FEISHU_SECRET' });
    expect(
      resolveFeishuSecret('appSecret', named, (name) =>
        name === 'MY_FEISHU_SECRET' ? 'named-env' : undefined,
      ),
    ).toBe('named-env');

    const fallback = feishuSourceConfig({ appId: 'cli_1' });
    expect(
      resolveFeishuSecret('appSecret', fallback, (name) =>
        name === FEISHU_APP_SECRET_ENV ? 'default-env' : undefined,
      ),
    ).toBe('default-env');
    expect(resolveFeishuSecret('appSecret', fallback, () => undefined)).toBeUndefined();
  });
});

describe('feishu encrypted payloads', () => {
  it('decrypts the documented AES-256-CBC envelope', () => {
    expect(feishuDecryptPayload(FIXTURE_KEY, FIXTURE_ENVELOPE)).toBe(FIXTURE_PLAINTEXT);
    expect(feishuDecryptEvent(FIXTURE_KEY, FIXTURE_ENVELOPE)).toEqual({
      type: 'url_verification',
      challenge: 'c-1',
      token: 'vt',
    });
  });

  it('decrypts and maps an encrypted message event', () => {
    const envelope = feishuCipher(FIXTURE_KEY, JSON.stringify(messageEvent()));
    const result = mapped(feishuDecryptEvent(FIXTURE_KEY, envelope), baseConfig());

    expect(result.kind).toBe('trigger');
    if (result.kind !== 'trigger') throw new Error('expected a trigger');
    expect(result.trigger).toMatchObject({
      externalId: 'om_1',
      threadKey: 'oc_1',
      body: 'fix the build',
      actor: { id: 'ou_alice' },
    });
  });

  it('decrypts an encrypted url_verification challenge', () => {
    const envelope = feishuCipher(FIXTURE_KEY, FIXTURE_PLAINTEXT);

    expect(feishuChallengeOf(feishuDecryptEvent(FIXTURE_KEY, envelope))).toBe('c-1');
  });

  it('rejects a wrong key, broken padding, non-JSON text and malformed base64', () => {
    const envelope = feishuCipher(FIXTURE_KEY, JSON.stringify(messageEvent()));

    expect(() => feishuDecryptEvent('other-key', envelope)).toThrow(FeishuDecryptError);
    expect(() => feishuDecryptEvent('other-key', envelope)).toThrow(/could not be decrypted/);

    const unpadded = feishuCipher(FIXTURE_KEY, 'x'.repeat(16), { pad: false });
    expect(() => feishuDecryptPayload(FIXTURE_KEY, unpadded)).toThrow(/could not be decrypted/);

    const notJson = feishuCipher(FIXTURE_KEY, 'not-json');
    expect(() => feishuDecryptEvent(FIXTURE_KEY, notJson)).toThrow(/not valid JSON/);

    expect(() => feishuDecryptEvent(FIXTURE_KEY, 'not base64 !!')).toThrow(/not valid base64/);
    expect(() => feishuDecryptEvent(FIXTURE_KEY, '')).toThrow(/not valid base64/);
    expect(() => feishuDecryptEvent(FIXTURE_KEY, Buffer.alloc(16).toString('base64'))).toThrow(
      /too short/,
    );
    expect(() => feishuDecryptEvent(FIXTURE_KEY, Buffer.alloc(23).toString('base64'))).toThrow(
      /whole number of AES blocks/,
    );
  });

  it('does not echo the encrypt key in a decryption failure', () => {
    const envelope = feishuCipher(FIXTURE_KEY, JSON.stringify(messageEvent()));
    try {
      feishuDecryptEvent('leak-check-key', envelope);
      throw new Error('expected the decryption to fail');
    } catch (error) {
      expect(error).toBeInstanceOf(FeishuDecryptError);
      expect((error as Error).message).not.toContain('leak-check-key');
    }
  });
});

describe('feishu signature timestamp window', () => {
  const at = Math.floor(NOW / 1000);

  it('accepts timestamps inside the window and rejects stale or future ones', () => {
    expect(
      feishuTimestampIssue(String(at), NOW, FEISHU_DEFAULT_TIMESTAMP_TOLERANCE_MS),
    ).toBeUndefined();
    expect(feishuTimestampIssue(String(at - 299), NOW, 300_000)).toBeUndefined();
    expect(feishuTimestampIssue(String(at - 300), NOW, 300_000)).toBeUndefined();
    expect(feishuTimestampIssue(String(at + 300), NOW, 300_000)).toBeUndefined();
    expect(feishuTimestampIssue(String(at - 301), NOW, 300_000)).toContain('old');
    expect(feishuTimestampIssue(String(at + 301), NOW, 300_000)).toContain('in the future');
    expect(feishuTimestampIssue('later', NOW, 300_000)).toContain('not a number');
    expect(feishuTimestampIssue('', NOW, 300_000)).toContain('not a number');
  });

  it('reads the window from the config, the environment and the default', () => {
    expect(feishuTimestampToleranceMs(baseConfig(), () => undefined)).toBe(
      FEISHU_DEFAULT_TIMESTAMP_TOLERANCE_MS,
    );
    expect(
      feishuTimestampToleranceMs(baseConfig(), (name) =>
        name === FEISHU_TIMESTAMP_TOLERANCE_ENV ? '120000' : undefined,
      ),
    ).toBe(120_000);
    expect(
      feishuTimestampToleranceMs(baseConfig({ timestampToleranceMs: 1000 }), () => '120000'),
    ).toBe(1000);
    expect(
      feishuTimestampToleranceMs(baseConfig(), (name) =>
        name === FEISHU_TIMESTAMP_TOLERANCE_ENV ? 'not-a-number' : undefined,
      ),
    ).toBe(FEISHU_DEFAULT_TIMESTAMP_TOLERANCE_MS);
  });

  it('parses and validates the config field', () => {
    expect(
      feishuSourceConfig({ appId: 'cli_1', timestampToleranceMs: 1000 }).timestampToleranceMs,
    ).toBe(1000);
    expect(() => feishuSourceConfig({ appId: 'cli_1', timestampToleranceMs: '1000' })).toThrow(
      SourceConfigError,
    );
    expect(() => feishuSourceConfig({ appId: 'cli_1', timestampToleranceMs: 0 })).toThrow(
      SourceConfigError,
    );
  });
});

describe('feishu config', () => {
  it('normalises defaults and keeps the allowlists', () => {
    const parsed = feishuSourceConfig({
      appId: ' cli_1 ',
      allowedChats: ['oc_1'],
      allowedUsers: ['ou_alice'],
    });
    expect(parsed).toMatchObject({
      appId: 'cli_1',
      allowedChats: ['oc_1'],
      allowedUsers: ['ou_alice'],
      baseUrl: FEISHU_DEFAULT_BASE_URL,
      timeoutMs: FEISHU_DEFAULT_REQUEST_TIMEOUT_MS,
    });
    expect(feishuSource.parseConfig({ appId: 'cli_1' })).toMatchObject({
      appId: 'cli_1',
      baseUrl: FEISHU_DEFAULT_BASE_URL,
    });
    expect(FEISHU_SOURCE_TYPE).toBe('feishu');
  });

  it('rejects a missing app id, a bad timeout and non-string allowlists', () => {
    expect(() => feishuSourceConfig({})).toThrow(SourceConfigError);
    expect(() => feishuSourceConfig({ appId: 'cli_1', timeoutMs: 0 })).toThrow(SourceConfigError);
    expect(() => feishuSourceConfig({ appId: 'cli_1', allowedChats: [1] })).toThrow(
      SourceConfigError,
    );
  });
});

function createTokenResponder() {
  let tokenCounter = 0;
  return fakeFeishu((call) => {
    if (call.url.includes(FEISHU_TENANT_TOKEN_PATH)) {
      tokenCounter += 1;
      return jsonResponse({ code: 0, tenant_access_token: `t-${tokenCounter}`, expire: 7200 });
    }
    return jsonResponse({ code: 0, data: { message_id: 'om_bound' } });
  });
}

describe('feishu replies', () => {
  it('exchanges the app secret for a tenant token and sends a text reply', async () => {
    const { fetch, calls } = fakeFeishu((call) =>
      call.url.includes(FEISHU_TENANT_TOKEN_PATH)
        ? jsonResponse({ code: 0, tenant_access_token: 't-1', expire: 7200 })
        : jsonResponse({ code: 0, data: { message_id: 'om_reply_1' } }),
    );
    const send = feishuSource.send;
    if (send === undefined) throw new Error('feishu source must support replies');

    const result = await send(context({ fetch, config: { appId: 'cli_reply', appSecret: 'secret-1' } }), {
      threadKey: 'oc_1',
      body: 'Fixed it',
      idempotencyKey: 'ticket-1:reply:1',
    });

    expect(result).toEqual({ externalId: 'om_reply_1', duplicate: false, at: NOW });
    expect(calls).toHaveLength(2);
    const tokenCall = calls[0];
    expect(tokenCall?.url).toBe(`${FEISHU_DEFAULT_BASE_URL}${FEISHU_TENANT_TOKEN_PATH}`);
    expect(tokenCall?.headers['Authorization']).toBeUndefined();
    expect(JSON.parse(tokenCall?.body ?? '{}')).toEqual({
      app_id: 'cli_reply',
      app_secret: 'secret-1',
    });
    const sendCall = calls[1];
    expect(sendCall?.url).toBe(
      `${FEISHU_DEFAULT_BASE_URL}/open-apis/im/v1/messages?receive_id_type=chat_id`,
    );
    expect(sendCall?.headers['Authorization']).toBe('Bearer t-1');
    expect(JSON.parse(sendCall?.body ?? '{}')).toEqual({
      receive_id: 'oc_1',
      msg_type: 'text',
      content: JSON.stringify({ text: 'Fixed it' }),
      uuid: feishuReplyUuid('ticket-1:reply:1'),
    });
  });

  it('reuses the tenant token across replies for the same app', async () => {
    const { fetch, calls } = fakeFeishu((call) =>
      call.url.includes(FEISHU_TENANT_TOKEN_PATH)
        ? jsonResponse({ code: 0, tenant_access_token: 't-cache', expire: 7200 })
        : jsonResponse({ code: 0, data: { message_id: 'om_reply_2' } }),
    );
    const send = feishuSource.send;
    if (send === undefined) throw new Error('feishu source must support replies');
    const ctx = context({ fetch, config: { appId: 'cli_cache', appSecret: 'secret-cache' } });

    await send(ctx, { threadKey: 'oc_1', body: 'first', idempotencyKey: 'a' });
    await send(ctx, { threadKey: 'oc_1', body: 'second', idempotencyKey: 'b' });

    expect(calls.filter((call) => call.url.includes(FEISHU_TENANT_TOKEN_PATH))).toHaveLength(1);
    expect(calls.filter((call) => call.url.includes('/open-apis/im/v1/messages'))).toHaveLength(2);
  });

  it('bounds the tenant token cache across distinct apps and evicts oldest entries', async () => {
    const { fetch, calls } = createTokenResponder();
    const send = feishuSource.send;
    expect(send).toBeDefined();

    for (let i = 0; i < 65; i += 1) {
      await send!(
        context({ fetch, config: { appId: `cli_bound_${i}`, appSecret: `sec_${i}` } }),
        { threadKey: 'oc_1', body: 'hi', idempotencyKey: `k-${i}` },
      );
    }
    const fetchesBeforeRepeat = calls.filter((c) => c.url.includes(FEISHU_TENANT_TOKEN_PATH)).length;
    expect(fetchesBeforeRepeat).toBe(65);

    await send!(
      context({ fetch, config: { appId: 'cli_bound_0', appSecret: 'sec_0' } }),
      { threadKey: 'oc_1', body: 'again', idempotencyKey: 'k-repeat' },
    );
    const fetchesAfterRepeat = calls.filter((c) => c.url.includes(FEISHU_TENANT_TOKEN_PATH)).length;
    expect(fetchesAfterRepeat).toBe(66);
  });

  it('reports a rejected app secret without leaking it', async () => {
    const { fetch } = fakeFeishu((call) =>
      call.url.includes(FEISHU_TENANT_TOKEN_PATH)
        ? jsonResponse({ code: 10003, msg: 'invalid param' })
        : jsonResponse({ code: 0, data: { message_id: 'never' } }),
    );
    const send = feishuSource.send;
    if (send === undefined) throw new Error('feishu source must support replies');

    const error = await rejection(
      send(context({ fetch, config: { appId: 'cli_bad', appSecret: 'secret-leak-check' } }), {
        threadKey: 'oc_1',
        body: 'hello',
        idempotencyKey: 'k',
      }),
    );

    expect(error).toBeInstanceOf(SourceSendError);
    const sendError = error as SourceSendError;
    expect(sendError.retryable).toBe(false);
    expect(sendError.message).toContain('10003');
    expect(sendError.message).not.toContain('secret-leak-check');
  });

  it('maps rate limits, server errors and Feishu retryable codes', async () => {
    const rateLimited = fakeFeishu((call) =>
      call.url.includes(FEISHU_TENANT_TOKEN_PATH)
        ? jsonResponse({ code: 0, tenant_access_token: 't-rate', expire: 7200 })
        : jsonResponse({ code: 99991400, msg: 'rate limited' }),
    );
    const send = feishuSource.send;
    if (send === undefined) throw new Error('feishu source must support replies');

    const throttled = await rejection(
      send(context({ fetch: rateLimited.fetch, config: { appId: 'cli_rate', appSecret: 's-rate' } }), {
        threadKey: 'oc_1',
        body: 'x',
        idempotencyKey: 'k',
      }),
    );
    expect(throttled).toBeInstanceOf(SourceSendError);
    expect((throttled as SourceSendError).retryable).toBe(true);
    expect((throttled as SourceSendError).retryAfterMs).toBe(30_000);

    const serverError = fakeFeishu((call) =>
      call.url.includes(FEISHU_TENANT_TOKEN_PATH)
        ? jsonResponse({ code: 0, tenant_access_token: 't-500', expire: 7200 })
        : jsonResponse({ msg: 'boom' }, 500),
    );
    const failed = await rejection(
      send(context({ fetch: serverError.fetch, config: { appId: 'cli_500', appSecret: 's-500' } }), {
        threadKey: 'oc_1',
        body: 'x',
        idempotencyKey: 'k',
      }),
    );
    expect((failed as SourceSendError).retryable).toBe(true);

    const clientError = fakeFeishu((call) =>
      call.url.includes(FEISHU_TENANT_TOKEN_PATH)
        ? jsonResponse({ code: 0, tenant_access_token: 't-400', expire: 7200 })
        : jsonResponse({ msg: 'bad request' }, 400),
    );
    const rejected = await rejection(
      send(context({ fetch: clientError.fetch, config: { appId: 'cli_400', appSecret: 's-400' } }), {
        threadKey: 'oc_1',
        body: 'x',
        idempotencyKey: 'k',
      }),
    );
    expect((rejected as SourceSendError).retryable).toBe(false);
  });

  it('honours a retry-after header and rejects a non-object reply', async () => {
    const retryAfter = fakeFeishu((call) =>
      call.url.includes(FEISHU_TENANT_TOKEN_PATH)
        ? jsonResponse({ code: 0, tenant_access_token: 't-retry', expire: 7200 })
        : jsonResponse({ msg: 'slow down' }, 429, { 'retry-after': '30' }),
    );
    const send = feishuSource.send;
    if (send === undefined) throw new Error('feishu source must support replies');
    const throttled = await rejection(
      send(context({ fetch: retryAfter.fetch, config: { appId: 'cli_429', appSecret: 's-429' } }), {
        threadKey: 'oc_1',
        body: 'x',
        idempotencyKey: 'k',
      }),
    );
    expect((throttled as SourceSendError).retryable).toBe(true);
    expect((throttled as SourceSendError).retryAfterMs).toBe(30_000);

    const nonObject = fakeFeishu((call) =>
      call.url.includes(FEISHU_TENANT_TOKEN_PATH)
        ? jsonResponse({ code: 0, tenant_access_token: 't-null', expire: 7200 })
        : new Response('null', { status: 200 }),
    );
    const failed = await rejection(
      send(context({ fetch: nonObject.fetch, config: { appId: 'cli_null', appSecret: 's-null' } }), {
        threadKey: 'oc_1',
        body: 'x',
        idempotencyKey: 'k',
      }),
    );
    expect((failed as SourceSendError).retryable).toBe(true);
  });

  it('refuses to send without a secret, a chat id or a body', async () => {
    const { fetch, calls } = fakeFeishu(() => jsonResponse({ code: 0 }));
    const send = feishuSource.send;
    if (send === undefined) throw new Error('feishu source must support replies');

    const missingSecret = await rejection(
      send(context({ fetch, config: { appId: 'cli_nosecret' } }), {
        threadKey: 'oc_1',
        body: 'x',
        idempotencyKey: 'k',
      }),
    );
    expect(missingSecret).toBeInstanceOf(SourceSendError);
    expect((missingSecret as SourceSendError).retryable).toBe(false);
    expect((missingSecret as SourceSendError).message).toBe(FEISHU_NO_APP_SECRET_DETAIL);

    const missingChat = await rejection(
      send(context({ fetch, config: { appId: 'cli_1', appSecret: 'secret-1' } }), {
        threadKey: ' ',
        body: 'x',
        idempotencyKey: 'k',
      }),
    );
    expect((missingChat as SourceSendError).retryable).toBe(false);

    const emptyBody = await rejection(
      send(context({ fetch, config: { appId: 'cli_1', appSecret: 'secret-1' } }), {
        threadKey: 'oc_1',
        body: '  ',
        idempotencyKey: 'k',
      }),
    );
    expect((emptyBody as SourceSendError).retryable).toBe(false);
    expect(calls).toEqual([]);
  });

  it('reports a hung Feishu request as a retryable timeout', async () => {
    const hung = hangingFetch();
    const send = feishuSource.send;
    if (send === undefined) throw new Error('feishu source must support replies');

    const error = await rejection(
      send(
        context({
          fetch: hung.fetch,
          config: { appId: 'cli_hung', appSecret: 'secret-hung', timeoutMs: 25 },
        }),
        { threadKey: 'oc_1', body: 'x', idempotencyKey: 'k' },
      ),
    );

    expect(error).toBeInstanceOf(SourceSendError);
    expect((error as SourceSendError).retryable).toBe(true);
    expect((error as SourceSendError).message).toContain('timed out after 25 ms');
    expect(hung.aborted()).toBe(true);
  });

  it('derives a stable uuid for the idempotency key', () => {
    const uuid = feishuReplyUuid('ticket-1:reply:1');
    expect(uuid).toBe('8bdfbbac-a3ed-3f1d-82a8-821c6d5fd472');
    expect(feishuReplyUuid('ticket-1:reply:1')).toBe(uuid);
    expect(feishuReplyUuid('ticket-1:reply:2')).not.toBe(uuid);
  });
});

describe('feishu polling', () => {
  it('returns no triggers because the source is webhook driven', async () => {
    const { fetch, calls } = fakeFeishu(() => jsonResponse({ code: 0 }));
    const result = await feishuSource.poll(context({ fetch }));
    expect(result.triggers).toEqual([]);
    expect(result.cursor).toEqual({});
    expect(result.issues).toEqual([]);
    expect(result.polledAt).toBe(NOW);
    expect(calls).toEqual([]);
  });

  it('keeps the stored cursor because polling discovers nothing', async () => {
    const { fetch } = fakeFeishu(() => jsonResponse({ code: 0 }));
    const result = await feishuSource.poll({
      ...context({ fetch }),
      cursor: { seen: ['om_1'] },
    });
    expect(result.cursor).toEqual({ seen: ['om_1'] });
    expect(result.triggers).toEqual([]);
  });
});
