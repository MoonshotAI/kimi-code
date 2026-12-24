import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';

import {
  ErrorCodes,
  IBootstrapService,
  IOAuthService,
  isError2,
  MAIN_AGENT_ID,
  type FeedbackAttachmentUploadEvent,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import { IProviderCatalogService } from '@moonshot-ai/agent-core-v2/features/providerCatalog/catalog/providerCatalogService';
import {
  createProxyDispatcher,
  isProxyConfigured,
  onDispatcherProxyUsed,
  onGlobalProxyUsed,
} from '@moonshot-ai/agent-core-v2/_base/utils/proxy';
import {
  uploadArchive,
  UploadPartHttpError,
  UploadPartMissingEtagError,
  UploadPartTimeoutError,
} from '@moonshot-ai/agent-core-v2/features/feedback/upload';
import {
  KIMI_CODE_PROVIDER_NAME,
  OAuthUnauthorizedError,
  resolveKimiCodeRuntimeAuth,
  type ManagedKimiOAuthRef,
} from '@moonshot-ai/kimi-code-account';
import {
  FEEDBACK_COMPLETE_TIMEOUT_MS,
  fetchCompleteFeedbackUpload,
  fetchCreateFeedbackUploadUrl,
} from '@moonshot-ai/agent-core-v2/features/feedback/feedbackUploadClient';
import {
  FEEDBACK_PRESIGN_TIMEOUT_MS,
  FEEDBACK_REQUEST_TIMEOUT_MS,
  feedbackActionUrl,
  fetchSubmitFeedback,
  fetchUpdateFeedback,
  kimiCodeFeedbackUrl,
  type FetchSubmitFeedbackError,
  type SubmitFeedbackBody,
} from '@moonshot-ai/agent-core-v2/features/feedback/feedbackClient';
import type { z } from 'zod';

import { ErrorCode, type ErrorCode as FeedbackErrorCode } from '../../protocol/error-codes';
import type { createFeedbackSchema, updateFeedbackSchema } from '../../protocol/rest-feedback';
import type { ConversationService } from '../conversation/conversationService';

type CreateFeedback = z.infer<typeof createFeedbackSchema>;
type UpdateFeedback = z.infer<typeof updateFeedbackSchema>;
type FeedbackFile = { filename: string; path: string; size: number; sha256: string };

export class FeedbackError extends Error {
  constructor(readonly code: FeedbackErrorCode, message: string, readonly status?: number, options?: ErrorOptions) {
    super(message, options);
  }
}

export type FeedbackProxyDispatcher = NonNullable<ReturnType<typeof createProxyDispatcher>>;
export type FeedbackProxyResolver = (url: string) => Promise<string | FeedbackProxyDispatcher | undefined>;

export const FEEDBACK_PART_TIMEOUT_MS = 5 * 60_000;
const FEEDBACK_COMPLETE_MAX_RETRIES = 2;
const FEEDBACK_COMPLETE_RETRY_DELAY_MS = 1_000;

export type FeedbackUploadStage = 'presign' | 'upload' | 'complete';

export interface FeedbackUploadFailure {
  readonly error_class: string;
  readonly error_code?: string;
  readonly http_status?: number;
}

const NETWORK_ERROR_CODES = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH',
  'EPROTO', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT',
  'CERT_HAS_EXPIRED', 'UNABLE_TO_GET_CRL', 'UNABLE_TO_DECRYPT_CRL_SIGNATURE', 'UNABLE_TO_DECODE_ISSUER_PUBLIC_KEY',
  'CRL_SIGNATURE_FAILURE', 'CRL_NOT_YET_VALID', 'CRL_HAS_EXPIRED', 'ERROR_IN_CRL_LAST_UPDATE_FIELD',
  'ERROR_IN_CRL_NEXT_UPDATE_FIELD', 'INVALID_CA', 'PATH_LENGTH_EXCEEDED', 'INVALID_PURPOSE',
  'HOSTNAME_MISMATCH', 'IP_ADDRESS_MISMATCH', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET', 'UND_ERR_PROXY', 'ERR_FEEDBACK_PROXY_RESOLUTION',
]);

const feedbackErrorClasses: Readonly<Partial<Record<FeedbackErrorCode, string>>> = {
  [ErrorCode.AUTH_TOKEN_MISSING]: 'auth_required',
  [ErrorCode.AUTH_TOKEN_UNAUTHORIZED]: 'access_denied',
  [ErrorCode.FILE_TOO_LARGE]: 'file_too_large',
  [ErrorCode.SESSION_NOT_FOUND]: 'session_not_found',
  [ErrorCode.FEEDBACK_REJECTED]: 'feedback_rejected',
  [ErrorCode.VALIDATION_FAILED]: 'validation_failed',
};

export function isFeedbackSessionMissingError(error: unknown): boolean {
  return isError2(error) && (
    error.code === ErrorCodes.SESSION_NOT_FOUND ||
    error.code === ErrorCodes.SESSION_EXPORT_NOT_FOUND ||
    error.code === ErrorCodes.AGENT_NOT_FOUND
  );
}

export function classifyFeedbackUploadError(error: unknown): FeedbackUploadFailure {
  if (error instanceof FeedbackError) {
    const mapped = feedbackErrorClasses[error.code] ?? 'internal';
    const base = {
      error_code: String(error.code),
      ...(error.status === undefined ? {} : { http_status: error.status }),
    };
    if (mapped === 'internal' && error.status === undefined && error.cause !== undefined) {
      const nested = classifyFeedbackUploadError(error.cause);
      if (nested.error_class === 'timeout' || nested.error_class === 'network' || nested.error_class === 'aborted') {
        return { ...base, ...nested };
      }
    }
    return { error_class: mapped, ...base };
  }
  if (error instanceof UploadPartHttpError) {
    return { error_class: 'http', http_status: error.status };
  }
  if (error instanceof UploadPartMissingEtagError) {
    return { error_class: 'http', error_code: error.code, http_status: error.status };
  }
  if (error instanceof UploadPartTimeoutError) {
    return { error_class: 'timeout' };
  }
  if (isError2(error)) {
    if (error.code === ErrorCodes.SESSION_EXPORT_TOO_LARGE) {
      return { error_class: 'file_too_large', error_code: error.code };
    }
    if (isFeedbackSessionMissingError(error)) {
      return { error_class: 'session_not_found', error_code: error.code };
    }
    return { error_class: 'fs', error_code: error.code };
  }
  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
    return { error_class: error.name === 'TimeoutError' ? 'timeout' : 'aborted' };
  }
  for (let current: unknown = error; current !== null && current !== undefined;) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(code)) {
      const isNetwork = NETWORK_ERROR_CODES.has(code)
        || code.includes('CERT')
        || code.startsWith('ERR_TLS_')
        || code.startsWith('ERR_SSL_')
        || code.startsWith('UND_ERR_');
      return {
        error_class: isNetwork ? 'network' : 'fs',
        error_code: code,
      };
    }
    if (!(current instanceof Error) || current.cause === current) break;
    current = current.cause;
  }
  return { error_class: 'unknown' };
}

export async function requireFeedbackToken(core: Scope, oauthRef?: ManagedKimiOAuthRef): Promise<string> {
  const oauth = core.accessor.get(IOAuthService);
  const tokenProvider = oauth.resolveTokenProvider(KIMI_CODE_PROVIDER_NAME, oauthRef);
  if (tokenProvider === undefined) {
    throw new FeedbackError(ErrorCode.AUTH_TOKEN_MISSING, 'Sign in to Kimi to send feedback.');
  }
  try {
    return await tokenProvider.getAccessToken();
  } catch (error) {
    if (error instanceof OAuthUnauthorizedError) {
      throw new FeedbackError(ErrorCode.AUTH_TOKEN_MISSING, 'Sign in to Kimi to send feedback.');
    }
    throw error;
  }
}

export async function openFeedbackGateway(core: Scope, resolveProxy?: FeedbackProxyResolver): Promise<FeedbackGateway> {
  const provider = core.accessor.get(IProviderCatalogService).getProviderConfig(KIMI_CODE_PROVIDER_NAME);
  const auth = resolveKimiCodeRuntimeAuth({
    configuredBaseUrl: provider?.baseUrl,
    configuredOAuthRef: provider?.oauth,
  });
  const override = core.accessor.get(IBootstrapService).getEnv('KIMI_CODE_FEEDBACK_BASE_URL');
  const url = feedbackUrl(override ?? auth.baseUrl);
  return new FeedbackGateway(url, await requireFeedbackToken(core, auth.oauthRef), resolveProxy, isProxyConfigured(process.env));
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException('The operation was aborted.', 'AbortError');
}

async function raceProxyResolution<T>(
  resolution: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T> {
  let onAbort: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    if (signal?.aborted) {
      reject(abortReason(signal));
      return;
    }
    if (signal !== undefined) {
      onAbort = () => { reject(abortReason(signal)); };
      signal.addEventListener('abort', onAbort, { once: true });
    }
    timer = setTimeout(() => {
      reject(new DOMException('Proxy resolution timed out.', 'TimeoutError'));
    }, timeoutMs);
  });
  try {
    return await Promise.race([resolution, deadline]);
  } finally {
    clearTimeout(timer);
    if (signal !== undefined && onAbort !== undefined) {
      signal.removeEventListener('abort', onAbort);
    }
  }
}

export class FeedbackGateway {
  private readonly dispatchers = new Map<string, ReturnType<typeof createProxyDispatcher>>();
  private proxyUsedValue = false;
  private partRetriesValue = 0;

  constructor(
    private readonly url: URL,
    private readonly token: string,
    private readonly resolveProxy?: FeedbackProxyResolver,
    private readonly envProxy = false,
  ) {}

  get proxyUsed(): boolean {
    return this.proxyUsedValue;
  }

  get partRetries(): number {
    return this.partRetriesValue;
  }

  private async dispatcherFor(
    target: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<FeedbackProxyDispatcher | undefined> {
    if (this.resolveProxy === undefined) return undefined;
    const proxy = await raceProxyResolution(this.resolveProxy(target), timeoutMs, signal);
    if (proxy === undefined) return undefined;
    if (typeof proxy !== 'string') return proxy;
    if (!this.dispatchers.has(proxy)) {
      this.dispatchers.set(proxy, createProxyDispatcher({ HTTP_PROXY: proxy, HTTPS_PROXY: proxy, ALL_PROXY: proxy }));
    }
    return this.dispatchers.get(proxy);
  }

  private async withProxyTracking<T>(
    run: (track: (dispatcher: FeedbackProxyDispatcher | undefined) => void) => Promise<T>,
  ): Promise<T> {
    this.proxyUsedValue = false;
    const unsubscribers: Array<() => void> = [];
    const resolved = new Set<FeedbackProxyDispatcher>();
    let trackedGlobal = false;
    const markUsed = (): void => { this.proxyUsedValue = true; };
    const track = (dispatcher: FeedbackProxyDispatcher | undefined): void => {
      if (dispatcher !== undefined) {
        if (resolved.has(dispatcher)) return;
        resolved.add(dispatcher);
        unsubscribers.push(onDispatcherProxyUsed(dispatcher, markUsed));
      } else if (this.envProxy && !trackedGlobal) {
        trackedGlobal = true;
        unsubscribers.push(onGlobalProxyUsed(markUsed));
      }
    };
    try {
      return await run(track);
    } finally {
      for (const unsubscribe of unsubscribers) unsubscribe();
    }
  }

  async create(input: CreateFeedback, client: { kind: 'desktop' | 'web'; version: string; os: string }, conversations: ConversationService): Promise<number> {
    const info: Record<string, unknown> = input.kind === 'global'
      ? { kind: input.kind, source: input.source, category: input.category, upload_session: input.upload_session, upload_logs: input.upload_logs }
      : { kind: input.kind, source: 'rating', rating: input.rating, turn_id: input.turn_id, reply_id: input.reply_id };
    info['client'] = client.kind;
    let model: string | null = null;
    if (input.kind === 'turn') {
      const feed = await conversations.feed(input.session_id, MAIN_AGENT_ID);
      const turn = feed.feedbackTurn(input.turn_id, input.reply_id);
      if (turn === undefined) throw new FeedbackError(ErrorCode.TURN_NOT_FOUND, 'Feedback turn not found.');
      if (turn.requestId !== undefined) info['request_id'] = turn.requestId;
      if (turn.replyModel !== undefined) {
        model = turn.replyModel.model;
        info['model_id'] = model;
        info['provider'] = turn.replyModel.provider;
        if (turn.replyModel.isKfc !== undefined) info['is_kfc'] = turn.replyModel.isKfc;
      }
      if (turn.modelSteps !== undefined) {
        info['participating_models'] = turn.modelSteps.map(({ role, step, model, provider, isKfc }) => ({
          role, step, model_id: model, provider, is_kfc: isKfc,
        }));
      }
    }
    const body: SubmitFeedbackBody = {
      session_id: input.session_id ?? 'global',
      content: input.kind === 'global' ? input.content : 'null',
      ...(input.kind === 'global' && input.contact !== undefined ? { contact: input.contact } : {}),
      version: client.version,
      os: client.os,
      model,
      info,
    };
    return this.withProxyTracking(async (track) => {
      const dispatcher = await this.dispatcherFor(this.url.href, FEEDBACK_REQUEST_TIMEOUT_MS);
      track(dispatcher);
      const result = await fetchSubmitFeedback(this.url.href, this.token, body, {
        redirect: 'error',
        ...(dispatcher === undefined ? {} : { dispatcher }),
      });
      if (result.kind === 'error') throw gatewayError(result);
      return result.feedbackId;
    });
  }

  async update(feedbackId: number, input: UpdateFeedback): Promise<void> {
    await this.withProxyTracking(async (track) => {
      const dispatcher = await this.dispatcherFor(feedbackActionUrl(this.url.href, 'update'), FEEDBACK_REQUEST_TIMEOUT_MS);
      track(dispatcher);
      const result = await fetchUpdateFeedback(this.url.href, this.token, {
        feedback_id: feedbackId,
        content: input.kind === 'details' ? input.content : undefined,
        ...(input.kind === 'details' && input.contact !== undefined ? { contact: input.contact } : {}),
        info: input.kind === 'details' ? { reasons: input.reasons, upload_session: input.upload_session } : { cancel: true },
      }, dispatcher === undefined ? {} : { dispatcher });
      if (result.kind === 'error') throw gatewayError(result);
    });
  }

  async upload(
    feedbackId: number,
    file: FeedbackFile,
    signal?: AbortSignal,
    onStage?: (stage: FeedbackUploadStage, partCount?: number) => void,
  ): Promise<number> {
    return this.withProxyTracking(async (track) => {
      onStage?.('presign');
      return uploadArchive({
        createUploadUrl: async (input) => {
          const dispatcher = await this.dispatcherFor(feedbackActionUrl(this.url.href, 'upload_url'), FEEDBACK_PRESIGN_TIMEOUT_MS, signal);
          track(dispatcher);
          const result = await fetchCreateFeedbackUploadUrl(this.token, {
            file_hash: input.sha256,
            file_name: input.filename,
            file_size: input.size,
            feedback_id: input.feedbackId,
          }, {
            feedbackUrl: this.url.href,
            redirect: 'error',
            signal,
            ...(dispatcher === undefined ? {} : { dispatcher }),
          });
          if (result.kind === 'error') throw gatewayError(result);
          const parts = result.parts.map((part) => ({
            partNumber: part.part_number,
            method: part.method,
            url: this.uploadUrl(part.url, part.method),
            size: part.size,
          }));
          onStage?.('upload', parts.length);
          return { uploadId: result.upload_id, parts };
        },
        completeUpload: async (input) => {
          onStage?.('complete');
          const body = {
            upload_id: input.uploadId,
            parts: input.parts.map((part) => ({ part_number: part.partNumber, etag: part.etag })),
          };
          for (let attempt = 0; ; attempt += 1) {
            signal?.throwIfAborted();
            let result: Awaited<ReturnType<typeof fetchCompleteFeedbackUpload>>;
            try {
              const dispatcher = await this.dispatcherFor(feedbackActionUrl(this.url.href, 'upload_complete'), FEEDBACK_COMPLETE_TIMEOUT_MS, signal);
              track(dispatcher);
              result = await fetchCompleteFeedbackUpload(this.token, body, {
                feedbackUrl: this.url.href,
                redirect: 'error',
                signal,
                ...(dispatcher === undefined ? {} : { dispatcher }),
              });
            } catch (error) {
              signal?.throwIfAborted();
              if (attempt >= FEEDBACK_COMPLETE_MAX_RETRIES || (error instanceof Error && error.name === 'AbortError')) {
                throw error;
              }
              await delay(FEEDBACK_COMPLETE_RETRY_DELAY_MS * 2 ** attempt, undefined, { signal });
              continue;
            }
            if (result.kind === 'ok') return;
            const retryable = result.status === undefined || result.status >= 500 || result.status === 408 || result.status === 429;
            if (attempt >= FEEDBACK_COMPLETE_MAX_RETRIES || !retryable) throw gatewayError(result);
            await delay(FEEDBACK_COMPLETE_RETRY_DELAY_MS * 2 ** attempt, undefined, { signal });
          }
        },
      }, file, feedbackId, {
        filename: file.filename,
        signal,
        redirect: 'error',
        timeoutMs: FEEDBACK_PART_TIMEOUT_MS,
        resolveDispatcher: async (partUrl, partSignal) => {
          const partDispatcher = await this.dispatcherFor(partUrl, FEEDBACK_PART_TIMEOUT_MS, partSignal);
          track(partDispatcher);
          return partDispatcher;
        },
        onPartRetry: () => { this.partRetriesValue += 1; },
      });
    });
  }

  private uploadUrl(raw: string, method: string): string {
    const url = new URL(raw);
    const allowed = url.protocol === 'https:' || url.origin === this.url.origin;
    if (!allowed || url.username || url.password || (method !== 'PUT' && method !== 'POST')) {
      throw new FeedbackError(ErrorCode.INTERNAL_ERROR, 'The feedback service returned an invalid upload URL.');
    }
    return url.href;
  }
}

export async function readFeedbackFile(filename: string, path: string, signal?: AbortSignal): Promise<FeedbackFile> {
  const { size } = await stat(path);
  if (size === 0) throw new FeedbackError(ErrorCode.VALIDATION_FAILED, 'The feedback attachment is empty.');
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash, { signal });
  return { filename, path, size, sha256: hash.digest('hex') };
}

function feedbackUrl(base?: string): URL {
  const url = new URL(kimiCodeFeedbackUrl(base));
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
    url.username || url.password || url.search || url.hash
  ) {
    throw new FeedbackError(ErrorCode.INTERNAL_ERROR, 'Invalid feedback service URL.');
  }
  return url;
}

function gatewayError(result: FetchSubmitFeedbackError): FeedbackError {
  const status = result.status;
  const options = result.cause === undefined ? undefined : { cause: result.cause };
  switch (status ?? 0) {
    case 400:
    case 422:
      return new FeedbackError(ErrorCode.VALIDATION_FAILED, 'The feedback service rejected the submitted data.', status, options);
    case 401:
    case 403:
      return new FeedbackError(ErrorCode.AUTH_TOKEN_UNAUTHORIZED, 'The feedback service did not authorize this operation.', status, options);
    case 404:
    case 409:
      return new FeedbackError(ErrorCode.FEEDBACK_REJECTED, 'The feedback is unavailable or can no longer be changed.', status, options);
    case 413:
      return new FeedbackError(ErrorCode.FILE_TOO_LARGE, 'The feedback attachment is too large.', status, options);
    default:
      return new FeedbackError(ErrorCode.INTERNAL_ERROR, 'The feedback service could not complete the request.', status, options);
  }
}

export function feedbackSizeBucket(size: number): NonNullable<FeedbackAttachmentUploadEvent['size_bucket']> {
  const mib = 1024 * 1024;
  if (size < mib) return '<1mb';
  if (size < 10 * mib) return '1-10mb';
  if (size < 50 * mib) return '10-50mb';
  if (size < 100 * mib) return '50-100mb';
  if (size <= 500 * mib) return '100-500mb';
  return '500mb+';
}
