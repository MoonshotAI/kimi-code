
import { buildRestUrl } from '../config';
import { noopTracer } from '../../contracts';
import type { ClientIdentity, CredentialStore, RestResponseInfo, Tracer } from '../../contracts';
import { DaemonApiError, DaemonNetworkError, FileTooLargeError } from '../errors';
import type { WireEnvelope } from './wire';
import type { MediaBlobOptions, ReadRequestOptions } from '../types';
import { BackgroundRequestQueue } from './backgroundRequests';

const REQUEST_TIMEOUT_MS = 30_000;
const EXPORT_TIMEOUT_MS = 5 * 60_000;
const UPLOAD_RESPONSE_TIMEOUT_MAX_MS = 5 * 60_000;
const SLOWEST_UPLOAD_BYTES_PER_MS = 20;
export const FORK_TIMEOUT_MS = 5 * 60_000;
const ULID_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const BODY_PREVIEW_LIMIT = 500;
const ERROR_ENVELOPE_MAX_BYTES = 64 * 1024;

export const SERVER_AUTH_UNAUTHORIZED_CODE = 40101;
export const KIMI_AUTH_REQUIRED_CODE = 40111;
export const KIMI_AUTH_REJECTED_CODE = 40112;

export interface DaemonEnvelope<T> {
  data: T;
  details: unknown;
}

export interface DaemonHttpClientOptions {
  origin: string;
  identity?: ClientIdentity;
  tracer?: Tracer;
  credentialStore?: CredentialStore;
  reachable?: Promise<void>;
}

export type RestQueryValue = string | number | boolean | undefined;
export type RestQuery = Record<string, RestQueryValue | readonly RestQueryValue[]>;

export interface DaemonRequestOptions extends ReadRequestOptions {
  cloud?: boolean;
  allowCodes?: number[];
  timeoutMs?: number;
  sensitive?: boolean;
}

interface FormRequestOptions {
  onUploadProgress?: (loaded: number, total: number) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
  timeoutWhenStalled?: boolean;
  sensitive?: boolean;
}

interface StallTimeout {
  readonly signal: AbortSignal;
  readonly progress: () => void;
  readonly done: () => void;
}

function appendQuery(params: URLSearchParams, query: RestQuery): void {
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item !== undefined) params.append(key, String(item));
      }
    } else {
      params.set(key, String(value));
    }
  }
}

function timeoutSignal(timeoutMs = REQUEST_TIMEOUT_MS): AbortSignal | undefined {
  if (timeoutMs === Infinity) return undefined;
  try {
    return AbortSignal.timeout(timeoutMs);
  } catch {
    return undefined;
  }
}

function stallSignal(caller?: AbortSignal): StallTimeout {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = (): void => {
    clearTimeout(timer);
  };
  const progress = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      controller.abort(new DOMException('No data received in time', 'TimeoutError'));
    }, REQUEST_TIMEOUT_MS);
  };
  progress();
  return {
    signal: caller === undefined ? controller.signal : withCaller(controller.signal, caller),
    progress,
    done,
  };
}

async function readBody(response: Response, transfer: StallTimeout, maxBytes?: number): Promise<Blob> {
  const type = response.headers.get('content-type')?.split(';')[0]?.trim() ?? '';
  if (response.body === null) return new Blob([], { type });
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return new Blob(chunks, { type });
      transfer.progress();
      size += value.byteLength;
      if (maxBytes !== undefined && size > maxBytes) throw new FileTooLargeError({ size, limit: maxBytes });
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'TimeoutError';
}

function uploadResponseTimeout(uploadedBytes: number): number {
  return Math.min(REQUEST_TIMEOUT_MS + uploadedBytes / SLOWEST_UPLOAD_BYTES_PER_MS, UPLOAD_RESPONSE_TIMEOUT_MAX_MS);
}

function combinedSignal(timeoutMs: number, caller: AbortSignal): AbortSignal | undefined {
  const timeout = timeoutSignal(timeoutMs);
  if (timeout === undefined) return caller;
  return withCaller(timeout, caller);
}

function withCaller(own: AbortSignal, caller: AbortSignal): AbortSignal {
  try {
    return AbortSignal.any([own, caller]);
  } catch {
    return caller;
  }
}

function encodeBase32(value: number, length: number): string {
  let out = '';
  let next = value;
  for (let i = 0; i < length; i++) {
    out = ULID_ALPHABET[next % 32] + out;
    next = Math.floor(next / 32);
  }
  return out;
}

function randomBase32(length: number): string {
  const bytes = new Uint8Array(length);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (byte) => ULID_ALPHABET[byte % 32]).join('');
}

function createRequestId(): string {
  return `${encodeBase32(Date.now(), 10)}${randomBase32(16)}`;
}

function describeFormData(formData: FormData): unknown {
  try {
    const fields: Array<Record<string, unknown>> = [];
    formData.forEach((value, field) => {
      if (typeof value === 'string') {
        fields.push({ field, value });
      } else {
        fields.push({ field, file: value.name, size: value.size, type: value.type });
      }
    });
    return { formData: fields };
  } catch {
    return '[FormData]';
  }
}

async function readResponsePreview(response: Response): Promise<string | undefined> {
  try {
    const text = await response.text();
    if (!text) return undefined;
    return text.length > BODY_PREVIEW_LIMIT ? `${text.slice(0, BODY_PREVIEW_LIMIT)}...` : text;
  } catch {
    return undefined;
  }
}

async function readJsonWithLimit(response: Response): Promise<unknown> {
  if (response.body === null) return undefined;
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > ERROR_ENVELOPE_MAX_BYTES) return undefined;
      chunks.push(new Uint8Array(value));
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    return undefined;
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function isErrorEnvelope(value: unknown, requestId: string): value is WireEnvelope<unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const envelope = value as Partial<WireEnvelope<unknown>>;
  return typeof envelope.code === 'number'
    && envelope.code !== 0
    && typeof envelope.msg === 'string'
    && envelope.data === null
    && envelope.request_id === requestId;
}

function traceRequestHeaders(headers: Record<string, string>): Record<string, string> {
  return headers['Authorization'] === undefined ? { ...headers } : { ...headers, Authorization: 'Bearer ***' };
}

function traceResponseHeaders(headers: Headers): Record<string, string> {
  return Object.fromEntries(headers);
}

export class DaemonHttpClient {
  private readonly backgroundRequests = new BackgroundRequestQueue();
  private readonly cloudRequests = new BackgroundRequestQueue();
  private readonly tracer: Tracer;

  private unreachable: Promise<void> | undefined;

  constructor(private readonly opts: DaemonHttpClientOptions) {
    this.tracer = opts.tracer ?? noopTracer;
    this.unreachable = opts.reachable?.then(() => {
      this.unreachable = undefined;
    });
  }

  dispose(): void {
    this.backgroundRequests.dispose();
    this.cloudRequests.dispose();
  }

  async get<T>(path: string, query?: RestQuery, opts?: DaemonRequestOptions): Promise<T> {
    return this.request<T>('GET', path, undefined, query, opts);
  }

  async getBlob(
    path: string,
    query?: RestQuery,
    opts?: MediaBlobOptions & { maxBytes?: number },
  ): Promise<Blob> {
    if (this.unreachable !== undefined) await this.unreachable;
    const transfer = stallSignal(opts?.signal);
    try {
      return await this.fetchBlob(path, transfer, query, opts);
    } finally {
      transfer.done();
    }
  }

  private async fetchBlob(
    path: string,
    transfer: StallTimeout,
    query?: RestQuery,
    opts?: MediaBlobOptions & { maxBytes?: number },
  ): Promise<Blob> {
    let url = buildRestUrl(this.opts.origin, path);
    if (query) {
      const params = new URLSearchParams();
      appendQuery(params, query);
      const qs = params.toString();
      if (qs) url = `${url}?${qs}`;
    }
    const requestId = createRequestId();
    const headers: Record<string, string> = { 'X-Request-Id': requestId };
    this.addClientHeaders(headers);
    if (opts?.prefixBytes !== undefined) {
      if (!Number.isSafeInteger(opts.prefixBytes) || opts.prefixBytes < 1) {
        throw new RangeError('Media prefix size must be a positive integer');
      }
      headers.Range = `bytes=0-${opts.prefixBytes - 1}`;
    }
    const startedAt = Date.now();
    this.tracer.restRequest?.({ method: 'GET', path, url, requestId, headers: traceRequestHeaders(headers) });
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers,
        cache: opts?.cache,
        signal: transfer.signal,
      });
      transfer.progress();
    } catch (err) {
      this.tracer.restFailure?.({
        method: 'GET',
        path,
        requestId,
        phase: 'fetch',
        durationMs: Date.now() - startedAt,
        error: err,
      });
      throw new DaemonNetworkError({
        message: `Network error calling GET ${path}`,
        cause: err,
        method: 'GET',
        path,
        url,
        requestId,
        phase: 'fetch',
        timeoutMs: REQUEST_TIMEOUT_MS,
        timestamp: Date.now(),
        durationMs: Date.now() - startedAt,
      });
    }
    const contentLength = Number(response.headers.get('content-length') ?? 0);
    const limit = opts?.prefixBytes ?? opts?.maxBytes;
    if (response.ok && limit !== undefined && contentLength > limit) {
      this.tracer.restResponse?.({
        method: 'GET',
        path,
        requestId,
        status: response.status,
        statusText: response.statusText,
        headers: traceResponseHeaders(response.headers),
        durationMs: Date.now() - startedAt,
        code: 0,
        msg: '',
      });
      void response.body?.cancel();
      throw new FileTooLargeError({ size: contentLength, limit });
    }
    let envelope: WireEnvelope<unknown> | undefined;
    if (
      response.ok
      && contentLength <= ERROR_ENVELOPE_MAX_BYTES
      && response.headers.get('content-type')?.toLowerCase().includes('application/json')
    ) {
      const candidate = await readJsonWithLimit(response.clone());
      if (isErrorEnvelope(candidate, requestId)) envelope = candidate;
    }
    if (response.ok && envelope === undefined) {
      this.tracer.restResponse?.({
        method: 'GET',
        path,
        requestId,
        status: response.status,
        statusText: response.statusText,
        headers: traceResponseHeaders(response.headers),
        durationMs: Date.now() - startedAt,
        code: 0,
        msg: '',
      });
      try {
        return await readBody(response, transfer, opts?.prefixBytes);
      } catch (error) {
        if (!isTimeoutError(transfer.signal.reason)) throw error;
        const durationMs = Date.now() - startedAt;
        this.tracer.restFailure?.({ method: 'GET', path, requestId, phase: 'fetch', durationMs, error: 'timeout' });
        throw new DaemonNetworkError({
          message: `Timeout calling GET ${path}`,
          cause: transfer.signal.reason,
          method: 'GET',
          path,
          url,
          requestId,
          phase: 'fetch',
          timeoutMs: REQUEST_TIMEOUT_MS,
          timestamp: Date.now(),
          durationMs,
        });
      }
    }
    if (!response.ok) {
      try {
        envelope = (await response.clone().json()) as WireEnvelope<unknown>;
      } catch {}
    }
    this.checkAuthRequired(response, envelope?.code ?? 0);
    this.tracer.restResponse?.({
      method: 'GET',
      path,
      requestId,
      status: response.status,
      statusText: response.statusText,
      headers: traceResponseHeaders(response.headers),
      durationMs: Date.now() - startedAt,
      code: envelope?.code ?? response.status,
      msg: envelope?.msg ?? response.statusText,
      envelopeRequestId: envelope?.request_id,
      details: envelope?.details,
    });
    throw new DaemonApiError({
      code: envelope?.code ?? response.status,
      msg: envelope?.msg ?? response.statusText,
      requestId: envelope?.request_id ?? requestId,
      details: envelope?.details,
      timestamp: Date.now(),
      durationMs: Date.now() - startedAt,
    });
  }

  async post<T>(
    path: string,
    body?: unknown,
    opts?: DaemonRequestOptions,
  ): Promise<T> {
    return this.request<T>('POST', path, body, undefined, opts);
  }

  async postStream(
    path: string,
    body: unknown,
    opts: DaemonRequestOptions & { onEvent: (data: unknown) => void },
  ): Promise<void> {
    if (this.unreachable !== undefined) await this.unreachable;
    const method = 'POST';
    const url = buildRestUrl(this.opts.origin, path);
    const timeoutMs = opts.timeoutMs ?? REQUEST_TIMEOUT_MS;
    const callerSignal = opts.signal;
    this.backgroundRequests.assertOpen();
    const requestId = createRequestId();
    const headers: Record<string, string> = {
      'X-Request-Id': requestId,
      Accept: 'application/x-ndjson, application/json',
      'Content-Type': 'application/json; charset=utf-8',
    };
    this.addClientHeaders(headers);
    const startedAt = Date.now();
    this.tracer.restRequest?.({
      method,
      path,
      url,
      requestId,
      headers: traceRequestHeaders(headers),
      body: opts.sensitive ? undefined : body,
    });

    const response = await this.fetchJsonOrText(
      method,
      path,
      url,
      headers,
      JSON.stringify(body),
      opts,
      requestId,
      startedAt,
    );

    const isNdjson = response.headers.get('content-type')?.toLowerCase().includes('application/x-ndjson') === true;
    if (!response.ok || !isNdjson || response.body === null) {
      let envelope: WireEnvelope<unknown>;
      try {
        envelope = await response.json() as WireEnvelope<unknown>;
      } catch (err) {
        if (callerSignal?.aborted && err instanceof Error && err.name === 'AbortError') {
          this.tracer.restAbort?.({ method, path, requestId, durationMs: Date.now() - startedAt });
          throw err;
        }
        throw await this.responseParseError(response, err, {
          method, path, url, requestId, startedAt, timeoutMs, sensitive: opts.sensitive,
        });
      }
      this.handleResponseEnvelope(
        response,
        envelope,
        { method, path, requestId, durationMs: Date.now() - startedAt },
        opts.sensitive,
      );
      this.throwForErrorEnvelope(response, envelope, requestId, startedAt, opts.allowCodes);
      opts.onEvent(envelope.data);
      return;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let lastCode = 0;
    let lastMsg = '';
    let completed = false;
    const handleLine = (line: string): void => {
      const trimmed = line.trim();
      if (trimmed === '') return;
      const envelope = JSON.parse(trimmed) as WireEnvelope<unknown>;
      lastCode = envelope.code;
      lastMsg = envelope.msg;
      this.checkAuthRequired(response, envelope.code);
      this.throwForErrorEnvelope(response, envelope, requestId, startedAt, opts.allowCodes);
      opts.onEvent(envelope.data);
    };

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          buffer += decoder.decode();
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        let nl = buffer.indexOf('\n');
        while (nl >= 0) {
          const line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          handleLine(line);
          nl = buffer.indexOf('\n');
        }
      }
      if (buffer.length > 0) handleLine(buffer);
      completed = true;
      this.tracer.restResponse?.({
        method,
        path,
        requestId,
        status: response.status,
        statusText: response.statusText,
        headers: traceResponseHeaders(response.headers),
        durationMs: Date.now() - startedAt,
        code: lastCode,
        msg: opts.sensitive ? '' : lastMsg,
      });
    } catch (err) {
      if (callerSignal?.aborted && err instanceof Error && err.name === 'AbortError') {
        this.tracer.restAbort?.({ method, path, requestId, durationMs: Date.now() - startedAt });
        throw err;
      }
      if (err instanceof DaemonApiError) {
        this.tracer.restResponse?.({
          method,
          path,
          requestId,
          status: response.status,
          statusText: response.statusText,
          headers: traceResponseHeaders(response.headers),
          durationMs: Date.now() - startedAt,
          code: err.code ?? 0,
          msg: opts.sensitive ? '' : err.message,
        });
        throw err;
      }
      throw await this.responseParseError(response, err, {
        method, path, url, requestId, startedAt, timeoutMs, sensitive: opts.sensitive,
      });
    } finally {
      if (!completed) await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }

  async postWithDetails<T>(
    path: string,
    body?: unknown,
    opts?: DaemonRequestOptions,
  ): Promise<DaemonEnvelope<T>> {
    return this.requestEnvelope<T>('POST', path, body, undefined, opts);
  }

  async postZip(
    path: string,
    body: unknown,
    traceBody: Record<string, number>,
  ): Promise<{ blob: Blob; contentDisposition?: string }> {
    if (this.unreachable !== undefined) await this.unreachable;
    const method = 'POST';
    const url = buildRestUrl(this.opts.origin, path);
    const requestId = createRequestId();
    const headers: Record<string, string> = {
      'X-Request-Id': requestId,
      'Content-Type': 'application/json; charset=utf-8',
    };
    this.addClientHeaders(headers);
    const startedAt = Date.now();
    this.tracer.restRequest?.({ method, path, url, requestId, headers: traceRequestHeaders(headers), body: traceBody });

    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers,
        body: JSON.stringify(body),
        signal: timeoutSignal(EXPORT_TIMEOUT_MS),
      });
    } catch (error) {
      this.tracer.restFailure?.({
        method,
        path,
        requestId,
        phase: 'fetch',
        durationMs: Date.now() - startedAt,
        error,
      });
      throw new DaemonNetworkError({
        message: `Network error calling ${method} ${path}`,
        cause: error,
        method,
        path,
        url,
        requestId,
        phase: 'fetch',
        timeoutMs: EXPORT_TIMEOUT_MS,
        timestamp: Date.now(),
        durationMs: Date.now() - startedAt,
      });
    }

    const contentType = response.headers.get('content-type') ?? undefined;
    const mediaType = contentType?.split(';', 1)[0]?.trim().toLowerCase();
    if (!response.ok || mediaType !== 'application/zip') {
      let envelope: WireEnvelope<unknown> | undefined;
      try {
        envelope = (await response.clone().json()) as WireEnvelope<unknown>;
      } catch {}
      this.checkAuthRequired(response, envelope?.code ?? 0);
      if (!response.ok || (envelope !== undefined && envelope.code !== 0)) {
        const code = envelope?.code ?? response.status;
        const msg = envelope?.msg ?? response.statusText;
        this.tracer.restResponse?.({
          method,
          path,
          requestId,
          status: response.status,
          statusText: response.statusText,
          headers: traceResponseHeaders(response.headers),
          durationMs: Date.now() - startedAt,
          code,
          msg,
          envelopeRequestId: envelope?.request_id,
          details: envelope?.details,
        });
        throw new DaemonApiError({
          code,
          msg,
          requestId: envelope?.request_id ?? requestId,
          details: envelope?.details,
          timestamp: Date.now(),
          durationMs: Date.now() - startedAt,
        });
      }

      const bodyPreview = await readResponsePreview(response.clone());
      const error = new TypeError(`Expected application/zip, received ${contentType ?? 'no content type'}`);
      this.tracer.restFailure?.({
        method,
        path,
        requestId,
        phase: 'parse',
        durationMs: Date.now() - startedAt,
        status: response.status,
        statusText: response.statusText,
        headers: traceResponseHeaders(response.headers),
        bodyPreview,
        error,
      });
      throw new DaemonNetworkError({
        message: `Invalid ZIP response from ${method} ${path}`,
        cause: error,
        method,
        path,
        url,
        requestId,
        phase: 'parse',
        timeoutMs: EXPORT_TIMEOUT_MS,
        status: response.status,
        statusText: response.statusText,
        contentType,
        bodyPreview,
        timestamp: Date.now(),
        durationMs: Date.now() - startedAt,
      });
    }

    let blob: Blob;
    try {
      blob = await response.blob();
    } catch (error) {
      this.tracer.restFailure?.({
        method,
        path,
        requestId,
        phase: 'parse',
        durationMs: Date.now() - startedAt,
        status: response.status,
        statusText: response.statusText,
        headers: traceResponseHeaders(response.headers),
        error,
      });
      throw new DaemonNetworkError({
        message: `Failed to read ZIP response from ${method} ${path}`,
        cause: error,
        method,
        path,
        url,
        requestId,
        phase: 'parse',
        timeoutMs: EXPORT_TIMEOUT_MS,
        status: response.status,
        statusText: response.statusText,
        contentType,
        timestamp: Date.now(),
        durationMs: Date.now() - startedAt,
      });
    }
    this.tracer.restResponse?.({
      method,
      path,
      requestId,
      status: response.status,
      statusText: response.statusText,
      headers: traceResponseHeaders(response.headers),
      durationMs: Date.now() - startedAt,
      code: 0,
      msg: '',
    });
    return {
      blob,
      contentDisposition: response.headers.get('content-disposition') ?? undefined,
    };
  }

  async postForm<T>(path: string, formData: FormData, opts: FormRequestOptions = {}): Promise<T> {
    if (this.unreachable !== undefined) await this.unreachable;
    if (opts.onUploadProgress !== undefined && !opts.sensitive) return this.postFormXhr<T>(path, formData, opts);
    const url = buildRestUrl(this.opts.origin, path);
    const requestId = createRequestId();
    const headers: Record<string, string> = {
      'X-Request-Id': requestId,
    };
    this.addClientHeaders(headers);
    const startedAt = Date.now();
    this.tracer.restRequest?.({ method: 'POST', path, url, requestId, headers: traceRequestHeaders(headers), body: opts.sensitive ? undefined : describeFormData(formData) });
    const callerSignal = opts.signal;
    const timeoutMs = opts.timeoutMs ?? REQUEST_TIMEOUT_MS;
    const signal = callerSignal === undefined ? timeoutSignal(timeoutMs) : combinedSignal(timeoutMs, callerSignal);
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers,
        body: formData,
        signal,
        redirect: opts.sensitive ? 'error' : undefined,
      });
    } catch (err) {
      this.tracer.restFailure?.({ method: 'POST', path, requestId, phase: 'fetch', durationMs: Date.now() - startedAt, error: err });
      throw new DaemonNetworkError({
        message: `Network error calling POST ${path}`,
        cause: err,
        method: 'POST',
        path,
        url,
        requestId,
        phase: 'fetch',
        timeoutMs,
        timestamp: Date.now(),
        durationMs: Date.now() - startedAt,
      });
    }
    let envelope: WireEnvelope<T>;
    const responseForDiagnostics = response.clone();
    try {
      envelope = (await response.json()) as WireEnvelope<T>;
    } catch (err) {
      throw await this.responseParseError(responseForDiagnostics, err, {
        method: 'POST', path, url, requestId, startedAt, timeoutMs, sensitive: opts.sensitive,
      });
    }
    this.handleResponseEnvelope(response, envelope, { method: 'POST', path, requestId, durationMs: Date.now() - startedAt }, opts.sensitive);
    if (envelope.code !== 0) {
      const fallbackCode = (envelope as { code?: number }).code ?? response.status;
      throw new DaemonApiError({
        code: fallbackCode,
        msg: envelope.msg ?? response.statusText,
        requestId: envelope.request_id ?? requestId,
        details: envelope.details,
        timestamp: Date.now(),
        durationMs: Date.now() - startedAt,
      });
    }
    return envelope.data as T;
  }

  private postFormXhr<T>(path: string, formData: FormData, opts: FormRequestOptions): Promise<T> {
    const url = buildRestUrl(this.opts.origin, path);
    const requestId = createRequestId();
    const headers: Record<string, string> = { 'X-Request-Id': requestId };
    this.addClientHeaders(headers);
    const startedAt = Date.now();
    const { signal, onUploadProgress, timeoutWhenStalled = false, timeoutMs = REQUEST_TIMEOUT_MS } = opts;
    this.tracer.restRequest?.({ method: 'POST', path, url, requestId, headers: traceRequestHeaders(headers), body: opts.sensitive ? undefined : describeFormData(formData) });
    return new Promise<T>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const abort = (): void => xhr.abort();
      let uploadedBytes = 0;
      let stallTimer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = (): void => {
        clearTimeout(stallTimer);
        signal?.removeEventListener('abort', abort);
      };
      const restartStallTimer = (limitMs: number): void => {
        if (!timeoutWhenStalled) return;
        clearTimeout(stallTimer);
        stallTimer = setTimeout(() => {
          xhr.onabort = null;
          xhr.abort();
          rejectTimedOut(limitMs);
        }, limitMs);
      };
      xhr.open('POST', url);
      if (!timeoutWhenStalled) xhr.timeout = timeoutMs;
      for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
      xhr.upload.onload = () => {
        restartStallTimer(uploadResponseTimeout(uploadedBytes));
      };
      xhr.upload.onprogress = (event) => {
        uploadedBytes = event.loaded;
        restartStallTimer(timeoutMs);
        if (event.lengthComputable) onUploadProgress?.(event.loaded, event.total);
      };
      xhr.onerror = () => {
        cleanup();
        this.tracer.restFailure?.({ method: 'POST', path, requestId, phase: 'fetch', durationMs: Date.now() - startedAt, error: xhr.statusText || 'network error' });
        reject(new DaemonNetworkError({
          message: `Network error calling POST ${path}`,
          cause: null,
          method: 'POST',
          path,
          url,
          requestId,
          phase: 'fetch',
          timeoutMs,
          timestamp: Date.now(),
          durationMs: Date.now() - startedAt,
        }));
      };
      const rejectTimedOut = (limitMs: number): void => {
        cleanup();
        this.tracer.restFailure?.({ method: 'POST', path, requestId, phase: 'fetch', durationMs: Date.now() - startedAt, error: 'timeout' });
        reject(new DaemonNetworkError({
          message: `Timeout calling POST ${path}`,
          cause: new DOMException('No response in time', 'TimeoutError'),
          method: 'POST',
          path,
          url,
          requestId,
          phase: 'fetch',
          timeoutMs: limitMs,
          timestamp: Date.now(),
          durationMs: Date.now() - startedAt,
        }));
      };
      xhr.ontimeout = () => { rejectTimedOut(timeoutMs); };
      xhr.onload = () => {
        cleanup();
        let envelope: WireEnvelope<T>;
        try {
          envelope = JSON.parse(xhr.responseText) as WireEnvelope<T>;
        } catch (err) {
          this.tracer.restFailure?.({
            method: 'POST',
            path,
            requestId,
            phase: 'parse',
            durationMs: Date.now() - startedAt,
            status: xhr.status,
            statusText: xhr.statusText,
            bodyPreview: xhr.responseText.slice(0, BODY_PREVIEW_LIMIT),
            error: err,
          });
          reject(new DaemonNetworkError({
            message: `Failed to parse JSON response from POST ${path}`,
            cause: err,
            method: 'POST',
            path,
            url,
            requestId,
            phase: 'parse',
            timeoutMs,
            status: xhr.status,
            statusText: xhr.statusText,
            bodyPreview: xhr.responseText.slice(0, BODY_PREVIEW_LIMIT),
            timestamp: Date.now(),
            durationMs: Date.now() - startedAt,
          }));
          return;
        }
        this.tracer.restResponse?.({
          method: 'POST',
          path,
          requestId,
          status: xhr.status,
          statusText: xhr.statusText,
          durationMs: Date.now() - startedAt,
          code: envelope.code,
          msg: envelope.msg,
          envelopeRequestId: envelope.request_id,
          details: envelope.details,
          data: envelope.data,
        });
        this.checkAuthStatus(xhr.status, envelope.code);
        if (envelope.code !== 0) {
          const fallbackCode = (envelope as { code?: number }).code ?? xhr.status;
          reject(new DaemonApiError({
            code: fallbackCode,
            msg: envelope.msg ?? xhr.statusText,
            requestId: envelope.request_id ?? requestId,
            details: envelope.details,
            timestamp: Date.now(),
            durationMs: Date.now() - startedAt,
          }));
          return;
        }
        resolve(envelope.data as T);
      };
      const rejectAborted = (): void => {
        cleanup();
        this.tracer.restAbort?.({ method: 'POST', path, requestId, durationMs: Date.now() - startedAt });
        reject(new DOMException('Upload aborted', 'AbortError'));
      };
      xhr.onabort = rejectAborted;
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted === true) {
        rejectAborted();
        return;
      }
      restartStallTimer(timeoutMs);
      xhr.send(formData);
    });
  }

  async patch<T>(path: string, body: unknown, opts?: DaemonRequestOptions): Promise<T> {
    return this.request<T>('PATCH', path, body, undefined, opts);
  }

  async put<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>('PUT', path, body);
  }

  async putText<T>(path: string, query: RestQuery, content: string): Promise<T> {
    return this.request<T>('PUT', path, content, query, {}, 'text');
  }

  async delete<T>(path: string): Promise<T> {
    return this.request<T>('DELETE', path);
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    query?: RestQuery,
    opts: DaemonRequestOptions = {},
    format: 'json' | 'text' = 'json',
  ): Promise<T> {
    return (await this.requestEnvelope<T>(method, path, body, query, opts, format)).data;
  }

  private async fetchJsonOrText(
    method: string,
    path: string,
    url: string,
    headers: Record<string, string>,
    body: string | undefined,
    opts: DaemonRequestOptions,
    requestId: string,
    startedAt: number,
    queueMs?: number,
  ): Promise<Response> {
    const timeoutMs = opts.timeoutMs ?? REQUEST_TIMEOUT_MS;
    const callerSignal = opts.signal;
    try {
      return await fetch(url, {
        method,
        headers,
        body,
        redirect: opts.sensitive ? 'error' : undefined,
        signal: callerSignal !== undefined ? combinedSignal(timeoutMs, callerSignal) : timeoutSignal(timeoutMs),
      });
    } catch (err) {
      if (callerSignal?.aborted && err instanceof Error && err.name === 'AbortError') {
        this.tracer.restAbort?.({ method, path, requestId, durationMs: Date.now() - startedAt, queueMs });
        throw err;
      }
      this.tracer.restFailure?.({ method, path, requestId, phase: 'fetch', durationMs: Date.now() - startedAt, queueMs, error: err });
      throw new DaemonNetworkError({
        message: `Network error calling ${method} ${path}`,
        cause: err,
        method,
        path,
        url,
        requestId,
        phase: 'fetch',
        timeoutMs,
        timestamp: Date.now(),
        durationMs: Date.now() - startedAt,
      });
    }
  }

  private throwForErrorEnvelope(
    response: Response,
    envelope: WireEnvelope<unknown>,
    requestId: string,
    startedAt: number,
    allowCodes: readonly number[] = [],
  ): void {
    if (envelope.code === 0 || allowCodes.includes(envelope.code)) return;
    throw new DaemonApiError({
      code: typeof envelope.code === 'number' ? envelope.code : response.status,
      msg: typeof envelope.msg === 'string' && envelope.msg.length > 0
        ? envelope.msg
        : `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`,
      requestId: envelope.request_id ?? requestId,
      details: envelope.details,
      timestamp: Date.now(),
      durationMs: Date.now() - startedAt,
    });
  }

  private async requestEnvelope<T>(
    method: string,
    path: string,
    body?: unknown,
    query?: RestQuery,
    opts: DaemonRequestOptions = {},
    format: 'json' | 'text' = 'json',
  ): Promise<DaemonEnvelope<T>> {
    if (this.unreachable !== undefined) await this.unreachable;
    const allowCodes = opts.allowCodes ?? [];
    const timeoutMs = opts.timeoutMs ?? REQUEST_TIMEOUT_MS;
    const callerSignal = opts.signal;
    let url = buildRestUrl(this.opts.origin, path);
    if (query) {
      const params = new URLSearchParams();
      appendQuery(params, query);
      const qs = params.toString();
      if (qs) url = `${url}?${qs}`;
    }

    this.backgroundRequests.assertOpen();
    const queuedAt = Date.now();
    const queue = opts.cloud === true
      ? this.cloudRequests
      : opts.background === true ? this.backgroundRequests : undefined;
    const release = queue === undefined ? undefined : await queue.acquire(callerSignal);
    try {
      this.backgroundRequests.assertOpen();
      if (queue !== undefined) callerSignal?.throwIfAborted();
      const queueMs = queue !== undefined ? Date.now() - queuedAt : undefined;
      const requestId = createRequestId();
      const headers: Record<string, string> = {
        'X-Request-Id': requestId,
      };
      this.addClientHeaders(headers);
      if (body !== undefined) {
        headers['Content-Type'] = format === 'text' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8';
      }

      const startedAt = Date.now();
      this.tracer.restRequest?.({ method, path, url, requestId, headers: traceRequestHeaders(headers), body: opts.sensitive || format === 'text' ? undefined : body, queueMs });

      const response = await this.fetchJsonOrText(
        method,
        path,
        url,
        headers,
        format === 'text' ? String(body) : body !== undefined ? JSON.stringify(body) : undefined,
        opts,
        requestId,
        startedAt,
        queueMs,
      );

      let envelope: WireEnvelope<T>;
      const responseForDiagnostics = response.clone();
      try {
        const text = await response.text();
        envelope = (
          response.status === 204 && text === ''
            ? { code: 0, msg: '', data: null, request_id: requestId }
            : JSON.parse(text)
        ) as WireEnvelope<T>;
      } catch (err) {
        if (callerSignal?.aborted && err instanceof Error && err.name === 'AbortError') {
          this.tracer.restAbort?.({ method, path, requestId, durationMs: Date.now() - startedAt, queueMs });
          throw err;
        }
        throw await this.responseParseError(responseForDiagnostics, err, {
          method, path, url, requestId, startedAt, timeoutMs, queueMs, sensitive: opts.sensitive,
        });
      }

      this.handleResponseEnvelope(response, envelope, { method, path, requestId, durationMs: Date.now() - startedAt, queueMs }, opts.sensitive);
      this.throwForErrorEnvelope(response, envelope, requestId, startedAt, allowCodes);

      return { data: envelope.data as T, details: envelope.details };
    } finally {
      release?.();
    }
  }

  private async responseParseError(
    response: Response,
    error: unknown,
    request: {
      method: string;
      path: string;
      url: string;
      requestId: string;
      startedAt: number;
      timeoutMs: number;
      queueMs?: number;
      sensitive?: boolean;
    },
  ): Promise<DaemonNetworkError> {
    const { method, path, requestId } = request;
    const bodyPreview = request.sensitive ? undefined : await readResponsePreview(response);
    const cause = request.sensitive ? new SyntaxError('Invalid JSON response') : error;
    const timestamp = Date.now();
    const details = {
      method,
      path,
      requestId,
      phase: 'parse',
      status: response.status,
      statusText: response.statusText,
      bodyPreview,
      durationMs: timestamp - request.startedAt,
    } as const;
    this.tracer.restFailure?.({ ...details, headers: traceResponseHeaders(response.headers), queueMs: request.queueMs, error: cause });
    return new DaemonNetworkError({
      ...details,
      message: `Failed to parse JSON response from ${method} ${path}`,
      cause,
      timestamp,
      url: request.url,
      timeoutMs: request.timeoutMs,
      contentType: response.headers.get('content-type') ?? undefined,
    });
  }

  private handleResponseEnvelope(
    response: Response,
    envelope: WireEnvelope<unknown>,
    request: Pick<RestResponseInfo, 'method' | 'path' | 'requestId' | 'durationMs' | 'queueMs'>,
    sensitive?: boolean,
  ): void {
    this.tracer.restResponse?.({
      ...request,
      status: response.status,
      statusText: response.statusText,
      headers: traceResponseHeaders(response.headers),
      code: envelope.code,
      msg: sensitive ? '' : envelope.msg,
      envelopeRequestId: envelope.request_id,
      details: sensitive ? undefined : envelope.details,
      data: sensitive ? undefined : envelope.data,
    });
    this.checkAuthRequired(response, envelope.code);
  }

  private addClientHeaders(headers: Record<string, string>): void {
    const token = this.opts.credentialStore?.getToken();
    if (token !== undefined) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    const identity = this.opts.identity;
    if (identity !== undefined) {
      headers['X-Kimi-Client-Id'] = identity.clientId;
      headers['X-Kimi-Client-Name'] = identity.clientName;
      headers['X-Kimi-Client-Version'] = identity.clientVersion;
      headers['X-Kimi-Client-Ui-Mode'] = identity.clientUiMode;
    }
  }

  private checkAuthRequired(response: Response, envelopeCode: number): void {
    this.checkAuthStatus(response.status, envelopeCode);
  }

  private checkAuthStatus(status: number, envelopeCode: number): void {
    if (envelopeCode === KIMI_AUTH_REQUIRED_CODE || envelopeCode === KIMI_AUTH_REJECTED_CODE) return;
    if (status === 401 || envelopeCode === SERVER_AUTH_UNAUTHORIZED_CODE) {
      this.opts.credentialStore?.markAuthRequired?.();
    }
  }
}
