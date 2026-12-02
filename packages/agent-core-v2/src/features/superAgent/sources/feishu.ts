import { createDecipheriv, createHash, timingSafeEqual } from 'node:crypto';

import type { Addressed, Trigger } from '../core/model';
import {
  configStringArray,
  optionalConfigString,
  parseIsoTime,
  sourceConfigRecord,
  triggerId,
  SourceConfigError,
  SourceSendError,
  type SourceContext,
  type SourceCursor,
  type SourceIssue,
  type SourceKind,
  type SourceMessage,
  type SourcePollResult,
  type SourceSendResult,
} from './kind';

export const FEISHU_SOURCE_TYPE = 'feishu';
export const FEISHU_SOURCE_TITLE = 'Feishu';
export const FEISHU_DEFAULT_BASE_URL = 'https://open.feishu.cn';
export const FEISHU_TENANT_TOKEN_PATH = '/open-apis/auth/v3/tenant_access_token/internal';
export const FEISHU_SEND_MESSAGE_PATH = '/open-apis/im/v1/messages';
export const FEISHU_MESSAGE_EVENT = 'im.message.receive_v1';
export const FEISHU_URL_VERIFICATION = 'url_verification';
export const FEISHU_SIGNATURE_HEADER = 'x-lark-signature';
export const FEISHU_TIMESTAMP_HEADER = 'x-lark-request-timestamp';
export const FEISHU_NONCE_HEADER = 'x-lark-request-nonce';
export const FEISHU_DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const FEISHU_DEFAULT_BACKOFF_MS = 30_000;
export const FEISHU_TOKEN_SKEW_MS = 60_000;
export const FEISHU_MIN_TOKEN_TTL_MS = 60_000;
export const FEISHU_DEDUPE_LIMIT = 500;
export const FEISHU_ENCRYPT_FIELD = 'encrypt';
export const FEISHU_AES_ALGORITHM = 'aes-256-cbc';
export const FEISHU_AES_IV_BYTES = 16;
export const FEISHU_AES_BLOCK_BYTES = 16;
export const FEISHU_DEFAULT_TIMESTAMP_TOLERANCE_MS = 300_000;
export const FEISHU_TIMESTAMP_TOLERANCE_ENV = 'FEISHU_TIMESTAMP_TOLERANCE_MS';
export const FEISHU_APP_SECRET_ENV = 'FEISHU_APP_SECRET';
export const FEISHU_VERIFICATION_TOKEN_ENV = 'FEISHU_VERIFICATION_TOKEN';
export const FEISHU_ENCRYPT_KEY_ENV = 'FEISHU_ENCRYPT_KEY';
export const FEISHU_NO_APP_SECRET_DETAIL =
  'No Feishu app secret: name one with "appSecretEnv" in the feishu source config, or set FEISHU_APP_SECRET in the environment';

export type FeishuSecretField = 'appSecret' | 'verificationToken' | 'encryptKey';

export type FeishuSourceConfig = {
  readonly appId: string;
  readonly appSecret?: string;
  readonly appSecretEnv?: string;
  readonly verificationToken?: string;
  readonly verificationTokenEnv?: string;
  readonly encryptKey?: string;
  readonly encryptKeyEnv?: string;
  readonly timestampToleranceMs?: number;
  readonly mention?: string;
  readonly allowedChats: readonly string[];
  readonly allowedUsers: readonly string[];
  readonly baseUrl: string;
  readonly timeoutMs: number;
};

export class FeishuDecryptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FeishuDecryptError';
  }
}

export type FeishuIgnoreReason =
  | 'malformed'
  | 'unsupported'
  | 'empty'
  | 'bot'
  | 'duplicate'
  | 'chat_not_allowed'
  | 'user_not_allowed';

export type FeishuEventMapping =
  | { readonly kind: 'trigger'; readonly trigger: Trigger }
  | { readonly kind: 'ignored'; readonly reason: FeishuIgnoreReason; readonly detail: string };

export interface FeishuMappingOptions {
  readonly instanceId: string;
  readonly config: FeishuSourceConfig;
  readonly now: number;
  readonly seen?: FeishuSeen;
}

interface FeishuResponse {
  readonly status: number;
  readonly ok: boolean;
  readonly json: unknown;
  readonly headers: Headers;
}

const FEISHU_RETRYABLE_CODES = new Set([99991400, 99991401, 99991661, 99991663, 99991668]);

const FEISHU_SECRET_ENV_FIELD: Readonly<
  Record<FeishuSecretField, 'appSecretEnv' | 'verificationTokenEnv' | 'encryptKeyEnv'>
> = {
  appSecret: 'appSecretEnv',
  verificationToken: 'verificationTokenEnv',
  encryptKey: 'encryptKeyEnv',
};

const FEISHU_SECRET_ENV_NAME: Readonly<Record<FeishuSecretField, string>> = {
  appSecret: FEISHU_APP_SECRET_ENV,
  verificationToken: FEISHU_VERIFICATION_TOKEN_ENV,
  encryptKey: FEISHU_ENCRYPT_KEY_ENV,
};

const FEISHU_TOKEN_CACHE_LIMIT = 64;

const tenantTokens = new Map<string, { readonly token: string; readonly expiresAt: number }>();

function storeTenantToken(key: string, token: string, expiresAt: number, now: number): void {
  for (const [entryKey, entry] of tenantTokens) {
    if (entry.expiresAt <= now) tenantTokens.delete(entryKey);
  }
  tenantTokens.delete(key);
  while (tenantTokens.size >= FEISHU_TOKEN_CACHE_LIMIT) {
    const oldest = tenantTokens.keys().next().value;
    if (oldest === undefined) break;
    tenantTokens.delete(oldest);
  }
  tenantTokens.set(key, { token, expiresAt });
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function textOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function digestOf(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

export class FeishuSeen {
  private readonly ids = new Set<string>();
  private readonly limit: number;

  constructor(limit: number = FEISHU_DEDUPE_LIMIT) {
    this.limit = limit;
  }

  seed(messageIds: readonly string[]): void {
    for (const messageId of messageIds) this.remember(messageId);
  }

  remember(messageId: string): boolean {
    if (this.ids.has(messageId)) return false;
    this.ids.add(messageId);
    while (this.ids.size > this.limit) {
      const oldest = this.ids.values().next().value;
      if (oldest === undefined) break;
      this.ids.delete(oldest);
    }
    return true;
  }

  forget(messageId: string): void {
    this.ids.delete(messageId);
  }
}

export function feishuSourceConfig(raw: unknown): FeishuSourceConfig {
  const config = sourceConfigRecord(raw, FEISHU_SOURCE_TYPE);
  const appId = optionalConfigString(config, 'appId', FEISHU_SOURCE_TYPE);
  if (appId === undefined) {
    throw new SourceConfigError('feishu source config requires a non-empty "appId"');
  }
  const baseUrl = optionalConfigString(config, 'baseUrl', FEISHU_SOURCE_TYPE);
  const appSecret = optionalConfigString(config, 'appSecret', FEISHU_SOURCE_TYPE);
  const appSecretEnv = optionalConfigString(config, 'appSecretEnv', FEISHU_SOURCE_TYPE);
  const verificationToken = optionalConfigString(config, 'verificationToken', FEISHU_SOURCE_TYPE);
  const verificationTokenEnv = optionalConfigString(
    config,
    'verificationTokenEnv',
    FEISHU_SOURCE_TYPE,
  );
  const encryptKey = optionalConfigString(config, 'encryptKey', FEISHU_SOURCE_TYPE);
  const encryptKeyEnv = optionalConfigString(config, 'encryptKeyEnv', FEISHU_SOURCE_TYPE);
  const mention = optionalConfigString(config, 'mention', FEISHU_SOURCE_TYPE);
  const timeoutMs = config['timeoutMs'];
  if (
    timeoutMs !== undefined &&
    (typeof timeoutMs !== 'number' || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0)
  ) {
    throw new SourceConfigError('feishu config "timeoutMs" must be a positive integer');
  }
  const timestampToleranceMs = config['timestampToleranceMs'];
  if (
    timestampToleranceMs !== undefined &&
    (typeof timestampToleranceMs !== 'number' ||
      !Number.isSafeInteger(timestampToleranceMs) ||
      timestampToleranceMs <= 0)
  ) {
    throw new SourceConfigError('feishu config "timestampToleranceMs" must be a positive integer');
  }
  return {
    appId,
    ...(appSecret === undefined ? {} : { appSecret }),
    ...(appSecretEnv === undefined ? {} : { appSecretEnv }),
    ...(verificationToken === undefined ? {} : { verificationToken }),
    ...(verificationTokenEnv === undefined ? {} : { verificationTokenEnv }),
    ...(encryptKey === undefined ? {} : { encryptKey }),
    ...(encryptKeyEnv === undefined ? {} : { encryptKeyEnv }),
    ...(timestampToleranceMs === undefined ? {} : { timestampToleranceMs }),
    ...(mention === undefined ? {} : { mention }),
    allowedChats: configStringArray(config, 'allowedChats', FEISHU_SOURCE_TYPE),
    allowedUsers: configStringArray(config, 'allowedUsers', FEISHU_SOURCE_TYPE),
    baseUrl: (baseUrl ?? FEISHU_DEFAULT_BASE_URL).replace(/\/+$/, ''),
    timeoutMs: typeof timeoutMs === 'number' ? timeoutMs : FEISHU_DEFAULT_REQUEST_TIMEOUT_MS,
  };
}

export function resolveFeishuSecret(
  field: FeishuSecretField,
  config: FeishuSourceConfig,
  env: (name: string) => string | undefined = (name) => process.env[name],
): string | undefined {
  const direct = config[field];
  if (direct !== undefined) return direct;
  const named = config[FEISHU_SECRET_ENV_FIELD[field]];
  if (named !== undefined) {
    const value = textOf(env(named));
    if (value !== undefined) return value;
  }
  return textOf(env(FEISHU_SECRET_ENV_NAME[field]));
}

export function feishuSignature(
  timestamp: string,
  nonce: string,
  encryptKey: string,
  body: string,
): string {
  return createHash('sha256')
    .update(`${timestamp}${nonce}${encryptKey}${body}`, 'utf8')
    .digest('hex');
}

export function feishuSignatureMatches(provided: unknown, expected: string): boolean {
  if (typeof provided !== 'string' || provided.length === 0) return false;
  return timingSafeEqual(digestOf(provided), digestOf(expected));
}

export function feishuTokenMatches(provided: unknown, expected: string | undefined): boolean {
  if (expected === undefined || typeof provided !== 'string' || provided.length === 0) return false;
  return timingSafeEqual(digestOf(provided), digestOf(expected));
}

const FEISHU_BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

function feishuBlobOf(encrypted: string): Buffer {
  const payload = encrypted.trim();
  if (payload.length === 0 || payload.length % 4 !== 0 || !FEISHU_BASE64.test(payload)) {
    throw new FeishuDecryptError('the Feishu encrypted payload is not valid base64');
  }
  const blob = Buffer.from(payload, 'base64');
  if (blob.length <= FEISHU_AES_IV_BYTES) {
    throw new FeishuDecryptError(
      'the Feishu encrypted payload is too short to carry an AES IV and one block',
    );
  }
  if ((blob.length - FEISHU_AES_IV_BYTES) % FEISHU_AES_BLOCK_BYTES !== 0) {
    throw new FeishuDecryptError(
      'the Feishu encrypted payload is not a whole number of AES blocks',
    );
  }
  return blob;
}

export function feishuDecryptPayload(encryptKey: string, encrypted: string): string {
  const blob = feishuBlobOf(encrypted);
  const iv = blob.subarray(0, FEISHU_AES_IV_BYTES);
  const body = blob.subarray(FEISHU_AES_IV_BYTES);
  try {
    const decipher = createDecipheriv(FEISHU_AES_ALGORITHM, digestOf(encryptKey), iv);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
  } catch {
    throw new FeishuDecryptError(
      'the Feishu encrypted payload could not be decrypted; check that the Encrypt Key matches the Feishu app',
    );
  }
}

export function feishuDecryptEvent(encryptKey: string, encrypted: string): unknown {
  const plaintext = feishuDecryptPayload(encryptKey, encrypted);
  try {
    return JSON.parse(plaintext) as unknown;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new FeishuDecryptError('the Feishu decrypted payload is not valid JSON');
  }
}

export function feishuTimestampToleranceMs(
  config: FeishuSourceConfig,
  env: (name: string) => string | undefined = (name) => process.env[name],
): number {
  if (config.timestampToleranceMs !== undefined) return config.timestampToleranceMs;
  const raw = textOf(env(FEISHU_TIMESTAMP_TOLERANCE_ENV));
  if (raw === undefined) return FEISHU_DEFAULT_TIMESTAMP_TOLERANCE_MS;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0
    ? parsed
    : FEISHU_DEFAULT_TIMESTAMP_TOLERANCE_MS;
}

function feishuTimestampDetail(direction: string, skewMs: number, toleranceMs: number): string {
  const seconds = String(Math.floor(skewMs / 1000));
  const window = `${String(toleranceMs)} ms window`;
  return `the Feishu signature timestamp is ${seconds} s ${direction}, beyond the ${window}`;
}

export function feishuTimestampIssue(
  timestamp: string,
  now: number,
  toleranceMs: number,
): string | undefined {
  const trimmed = timestamp.trim();
  const seconds = Number(trimmed);
  if (trimmed.length === 0 || !Number.isFinite(seconds)) {
    return 'the Feishu signature timestamp is not a number of seconds';
  }
  const skew = now - Math.trunc(seconds) * 1000;
  if (skew > toleranceMs) return feishuTimestampDetail('old', skew, toleranceMs);
  if (skew < -toleranceMs) return feishuTimestampDetail('in the future', -skew, toleranceMs);
  return undefined;
}

export function feishuChallengeOf(payload: unknown): string | undefined {
  if (!isRecord(payload) || payload['type'] !== FEISHU_URL_VERIFICATION) return undefined;
  return textOf(payload['challenge']);
}

export function feishuTokenOf(payload: unknown): string | undefined {
  if (!isRecord(payload)) return undefined;
  const direct = payload['token'];
  if (typeof direct === 'string' && direct.length > 0) return direct;
  const header = payload['header'];
  if (!isRecord(header)) return undefined;
  const token = header['token'];
  return typeof token === 'string' && token.length > 0 ? token : undefined;
}

export function feishuReplyUuid(idempotencyKey: string): string {
  const hex = createHash('sha256').update(idempotencyKey, 'utf8').digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function mentionOf(mentions: readonly unknown[], target: string | undefined): boolean {
  if (mentions.length === 0) return false;
  if (target === undefined) return true;
  const name = target.replace(/^@/, '').trim().toLowerCase();
  if (name.length === 0) return true;
  return mentions.some((entry) => {
    if (!isRecord(entry)) return false;
    if (typeof entry['name'] === 'string' && entry['name'].trim().toLowerCase() === name) {
      return true;
    }
    const id = entry['id'];
    if (!isRecord(id)) return false;
    return ['open_id', 'user_id', 'union_id'].some((key) => {
      const value = id[key];
      return typeof value === 'string' && value.toLowerCase() === name;
    });
  });
}

function textOfMessage(message: Readonly<Record<string, unknown>>): string | undefined {
  const type = message['message_type'] ?? message['msg_type'];
  if (type !== undefined && type !== 'text') return undefined;
  const content = message['content'];
  if (typeof content !== 'string') return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  const body = parsed['text'];
  if (typeof body !== 'string') return undefined;
  return body
    .replaceAll(/@_user_\d+/g, ' ')
    .replaceAll('@_all', ' ')
    .replaceAll(/[ \t]{2,}/g, ' ')
    .trim();
}

function epochMsOf(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.trunc(value);
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  const parsed = Number(value);
  if (Number.isFinite(parsed) && parsed > 0) return Math.trunc(parsed);
  return parseIsoTime(value);
}

function ignored(reason: FeishuIgnoreReason, detail: string): FeishuEventMapping {
  return { kind: 'ignored', reason, detail };
}

export function feishuEventOf(payload: unknown, options: FeishuMappingOptions): FeishuEventMapping {
  if (!isRecord(payload)) return ignored('malformed', 'the Feishu payload is not a JSON object');
  const header = payload['header'];
  if (!isRecord(header)) return ignored('malformed', 'the Feishu payload has no header');
  const eventType = header['event_type'];
  if (typeof eventType !== 'string' || eventType.length === 0) {
    return ignored('malformed', 'the Feishu payload has no event_type');
  }
  if (eventType !== FEISHU_MESSAGE_EVENT) {
    return ignored('unsupported', `the Feishu event type ${eventType} is not handled`);
  }
  const event = payload['event'];
  if (!isRecord(event)) return ignored('malformed', 'the Feishu payload has no event');
  const message = event['message'];
  if (!isRecord(message)) return ignored('malformed', 'the Feishu event has no message');
  const sender = event['sender'];
  if (!isRecord(sender)) return ignored('malformed', 'the Feishu event has no sender');
  const senderType = sender['sender_type'];
  if (senderType === 'bot' || senderType === 'app') {
    return ignored('bot', 'bot and app messages are ignored');
  }
  const messageId = textOf(message['message_id']);
  if (messageId === undefined) {
    return ignored('malformed', 'the Feishu message has no message_id');
  }
  if (options.seen !== undefined && !options.seen.remember(messageId)) {
    return ignored('duplicate', `the Feishu message ${messageId} was already delivered`);
  }
  const chatId = textOf(message['chat_id']);
  if (chatId === undefined) return ignored('malformed', 'the Feishu message has no chat_id');
  const senderId = sender['sender_id'];
  if (!isRecord(senderId)) return ignored('malformed', 'the Feishu sender has no sender_id');
  const openId = textOf(senderId['open_id']);
  if (openId === undefined) return ignored('malformed', 'the Feishu sender has no open_id');
  if (options.config.allowedChats.length > 0 && !options.config.allowedChats.includes(chatId)) {
    return ignored('chat_not_allowed', `the Feishu chat ${chatId} is not in allowedChats`);
  }
  if (options.config.allowedUsers.length > 0 && !options.config.allowedUsers.includes(openId)) {
    return ignored('user_not_allowed', `the Feishu sender ${openId} is not in allowedUsers`);
  }
  const mentions = Array.isArray(message['mentions']) ? message['mentions'] : [];
  const mentioned = mentionOf(mentions, options.config.mention);
  const chatType = textOf(message['chat_type']) ?? 'group';
  const addressed: Addressed | false =
    chatType === 'p2p' ? 'direct' : mentioned ? 'mention' : false;
  const body = textOfMessage(message);
  if (body === undefined) {
    return ignored('unsupported', 'the Feishu message is not a JSON text message');
  }
  if (body.length === 0) return ignored('empty', 'the Feishu message text is empty');
  const name = textOf(sender['name']);
  return {
    kind: 'trigger',
    trigger: {
      id: triggerId(options.instanceId, messageId),
      source: options.instanceId,
      externalId: messageId,
      threadKey: chatId,
      actor: {
        source: options.instanceId,
        id: openId,
        ...(name === undefined ? {} : { name }),
      },
      human: true,
      addressed,
      body,
      receivedAt: epochMsOf(message['create_time']) ?? options.now,
      meta: {
        kind: 'message',
        chatType,
        chatId,
        messageId,
        mentioned,
      },
    },
  };
}

function tokenCacheKey(config: FeishuSourceConfig, appSecret: string): string {
  const secretDigest = createHash('sha256').update(appSecret, 'utf8').digest('hex').slice(0, 16);
  return `${config.baseUrl}|${config.appId}|${secretDigest}`;
}

function retryAfterOf(headers: Headers): number | undefined {
  const raw = headers.get('retry-after');
  if (raw === null) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const at = Date.parse(raw);
  return Number.isNaN(at) ? undefined : Math.max(1, at - Date.now());
}

function httpSendError(response: FeishuResponse, action: string): SourceSendError {
  const retryable =
    response.status === 408 || response.status === 429 || response.status >= 500;
  const retryAfterMs = retryAfterOf(response.headers);
  return new SourceSendError(`${action} failed with HTTP ${String(response.status)}`, {
    retryable,
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
  });
}

function feishuCodeError(code: number, msg: unknown, action: string): SourceSendError {
  const detail = typeof msg === 'string' && msg.trim().length > 0 ? `: ${msg.trim()}` : '';
  const retryable = FEISHU_RETRYABLE_CODES.has(code);
  return new SourceSendError(`Feishu rejected ${action} with code ${String(code)}${detail}`, {
    retryable,
    ...(retryable ? { retryAfterMs: FEISHU_DEFAULT_BACKOFF_MS } : {}),
  });
}

async function feishuRequest(
  context: SourceContext,
  config: FeishuSourceConfig,
  path: string,
  body: unknown,
  token?: string,
): Promise<FeishuResponse> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json; charset=utf-8' };
  if (token !== undefined) headers['Authorization'] = `Bearer ${token}`;
  const url = `${config.baseUrl}${path}`;
  const detail = `the Feishu request ${path} timed out after ${String(config.timeoutMs)} ms`;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(detail));
    }, config.timeoutMs);
    timer.unref?.();
  });
  try {
    const response = await Promise.race([
      context.fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      }),
      timeout,
    ]);
    const text = await Promise.race([response.text(), timeout]);
    let json: unknown;
    try {
      json = text.length === 0 ? undefined : JSON.parse(text);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      json = undefined;
    }
    return { status: response.status, ok: response.ok, json, headers: response.headers };
  } catch (error) {
    if (controller.signal.aborted) throw new Error(detail, { cause: error });
    throw error;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function tenantAccessToken(
  context: SourceContext,
  config: FeishuSourceConfig,
  appSecret: string,
): Promise<string> {
  const key = tokenCacheKey(config, appSecret);
  const cached = tenantTokens.get(key);
  if (cached !== undefined && cached.expiresAt > context.now) return cached.token;
  let response: FeishuResponse;
  try {
    response = await feishuRequest(context, config, FEISHU_TENANT_TOKEN_PATH, {
      app_id: config.appId,
      app_secret: appSecret,
    });
  } catch (error) {
    throw new SourceSendError(
      `requesting a Feishu tenant access token failed: ${messageOf(error)}`,
      { retryable: true },
    );
  }
  if (!response.ok) {
    throw httpSendError(response, 'the Feishu tenant access token request');
  }
  if (!isRecord(response.json)) {
    throw new SourceSendError('Feishu returned a non-object tenant access token response', {
      retryable: true,
    });
  }
  const code = response.json['code'];
  if (typeof code === 'number' && code !== 0) {
    throw feishuCodeError(code, response.json['msg'], 'the Feishu tenant access token request');
  }
  const token = textOf(response.json['tenant_access_token']);
  if (token === undefined) {
    throw new SourceSendError('Feishu returned no tenant_access_token', { retryable: true });
  }
  const expire = response.json['expire'];
  const ttlSeconds =
    typeof expire === 'number' && Number.isFinite(expire) && expire > 0 ? expire : 7200;
  storeTenantToken(
    key,
    token,
    context.now + Math.max(FEISHU_MIN_TOKEN_TTL_MS, ttlSeconds * 1000 - FEISHU_TOKEN_SKEW_MS),
    context.now,
  );
  return token;
}

async function sendFeishuMessage(
  context: SourceContext,
  message: SourceMessage,
): Promise<SourceSendResult> {
  const config = feishuSourceConfig(context.config);
  const threadKey = message.threadKey.trim();
  if (threadKey.length === 0) {
    throw new SourceSendError('cannot reply to Feishu without a chat id', { retryable: false });
  }
  const body = message.body.trim();
  if (body.length === 0) {
    throw new SourceSendError('the Feishu reply body is empty', { retryable: false });
  }
  const appSecret = resolveFeishuSecret('appSecret', config);
  if (appSecret === undefined) {
    throw new SourceSendError(FEISHU_NO_APP_SECRET_DETAIL, { retryable: false });
  }
  const token = await tenantAccessToken(context, config, appSecret);
  const uuid = feishuReplyUuid(message.idempotencyKey);
  let response: FeishuResponse;
  try {
    response = await feishuRequest(
      context,
      config,
      `${FEISHU_SEND_MESSAGE_PATH}?receive_id_type=chat_id`,
      {
        receive_id: threadKey,
        msg_type: 'text',
        content: JSON.stringify({ text: body }),
        uuid,
      },
      token,
    );
  } catch (error) {
    throw new SourceSendError(`sending the Feishu reply failed: ${messageOf(error)}`, {
      retryable: true,
    });
  }
  if (!response.ok) throw httpSendError(response, 'the Feishu reply');
  if (!isRecord(response.json)) {
    throw new SourceSendError('Feishu returned a non-object reply response', { retryable: true });
  }
  const code = response.json['code'];
  if (typeof code === 'number' && code !== 0) {
    throw feishuCodeError(code, response.json['msg'], 'the Feishu reply');
  }
  const data = response.json['data'];
  const messageId = isRecord(data) ? textOf(data['message_id']) : undefined;
  return {
    externalId: messageId ?? `feishu:reply:${uuid}`,
    duplicate: false,
    at: context.now,
  };
}

function pollFeishu(context: SourceContext): Promise<SourcePollResult> {
  feishuSourceConfig(context.config);
  const cursor: SourceCursor = context.cursor ?? {};
  const issues: SourceIssue[] = [];
  return Promise.resolve({ triggers: [], cursor, issues, polledAt: context.now });
}

export const feishuSource: SourceKind = {
  type: FEISHU_SOURCE_TYPE,
  title: FEISHU_SOURCE_TITLE,
  parseConfig: (raw: unknown) => ({ ...feishuSourceConfig(raw) }),
  poll: pollFeishu,
  send: sendFeishuMessage,
};

export { cursorSeen, nextSeen, SOURCE_SEEN_LIMIT } from './kind';
