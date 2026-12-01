import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { readdir, readFile, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';

import type { EnrichedTelemetryEvent, TelemetryPrimitive } from './types';
import { isTelemetryPrimitive } from './types';

/**
 * The part of `fetch` this package calls. Narrower than `typeof fetch` on
 * purpose: under Bun that type also carries `preconnect`, so a test double or
 * a caller's own transport would have to fake a method nothing here uses.
 */
export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export const SERVER_EVENT_PREFIX = 'kfc_';
export const USER_ID_PREFIX = 'kfc_device_id_';
export const DISK_EVENT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const RETRY_BACKOFFS_MS = [1_000, 4_000, 16_000] as const;
export const DISK_MAX_FILES = 64;
export const DISK_MAX_TOTAL_BYTES = 8 * 1024 * 1024;

export interface AsyncTransportOptions {
  readonly homeDir: string;
  readonly deviceId: string;
  /** Static endpoint, or a resolver invoked per flush so an in-process region
      switch (login/logout) takes effect without rebuilding the transport. */
  readonly endpoint?: string | (() => string | undefined);
  readonly getAccessToken?: () => string | null | Promise<string | null>;
  readonly fetchImpl?: FetchLike;
  readonly retryBackoffsMs?: readonly number[];
  readonly requestTimeoutMs?: number;
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  readonly now?: () => number;
}

export interface TelemetryPayload {
  readonly user_id: string;
  readonly events: readonly Record<string, TelemetryPrimitive>[];
}

const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;

export class AsyncTransport {
  private readonly homeDir: string;
  private readonly deviceId: string;
  private readonly endpoint: string | (() => string | undefined) | undefined;
  private readonly getAccessToken: (() => string | null | Promise<string | null>) | null;
  private readonly fetchImpl: FetchLike;
  private readonly retryBackoffsMs: readonly number[];
  private readonly requestTimeoutMs: number;
  private readonly sleepImpl: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly now: () => number;

  constructor(options: AsyncTransportOptions) {
    this.homeDir = options.homeDir;
    this.deviceId = options.deviceId;
    this.endpoint = options.endpoint;
    this.getAccessToken = options.getAccessToken ?? null;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.retryBackoffsMs = options.retryBackoffsMs ?? RETRY_BACKOFFS_MS;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.sleepImpl = options.sleep ?? abortableSleep;
    this.now = options.now ?? Date.now;
  }

  private resolvedEndpoint(): string | undefined {
    const value = typeof this.endpoint === 'function' ? this.endpoint() : this.endpoint;
    const trimmed = value?.trim();
    return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed;
  }

  async send(events: readonly EnrichedTelemetryEvent[], signal?: AbortSignal): Promise<void> {
    if (events.length === 0) return;
    const endpoint = this.resolvedEndpoint();
    if (endpoint === undefined) return;
    let savedToDisk = false;
    const saveEventsToDisk = (): void => {
      if (savedToDisk) return;
      this.saveToDisk(events);
      savedToDisk = true;
    };
    if (signal?.aborted === true) {
      saveEventsToDisk();
      throw new TelemetryPersistedError('telemetry batch persisted before an aborted send');
    }

    let payload: TelemetryPayload;
    try {
      payload = buildPayload(events, this.deviceId);
    } catch {
      return;
    }

    try {
      for (let attempt = 0; attempt <= this.retryBackoffsMs.length; attempt++) {
        try {
          await this.sendHttp(payload, signal, endpoint);
          return;
        } catch (error) {
          if (isSignalAborted(signal) || isAbortError(error)) {
            saveEventsToDisk();
            throw new TelemetryPersistedError('telemetry batch persisted after an aborted send');
          }
          if (!(error instanceof TransientTelemetryError)) {
            break;
          }
          const backoff = this.retryBackoffsMs[attempt];
          if (backoff === undefined) break;
          await this.sleepImpl(backoff, signal);
        }
      }
    } catch (error) {
      if (error instanceof TelemetryPersistedError) throw error;
      if (isSignalAborted(signal) || isAbortError(error)) {
        saveEventsToDisk();
        throw new TelemetryPersistedError('telemetry batch persisted after an aborted backoff');
      }
    }

    saveEventsToDisk();
  }

  saveToDisk(events: readonly EnrichedTelemetryEvent[]): void {
    if (events.length === 0) return;
    const dir = this.telemetryDir();
    const text = events.map((event) => JSON.stringify(event)).join('\n') + '\n';
    const bytes = Buffer.byteLength(text, 'utf-8');
    if (bytes > DISK_MAX_TOTAL_BYTES) return;
    this.pruneDiskFiles(dir, bytes);
    const path = join(dir, `failed_${randomBytes(6).toString('hex')}.jsonl`);
    writeFileSync(path, text, { encoding: 'utf-8', mode: 0o600, flag: 'wx' });
    try {
      chmodSync(path, 0o600);
    } catch {
      // best effort on platforms that do not support chmod.
    }
  }

  private pruneDiskFiles(dir: string, incomingBytes: number): void {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    const files: Array<{ path: string; name: string; size: number; mtimeMs: number }> = [];
    let totalBytes = 0;
    for (const name of entries) {
      if (!name.startsWith('failed_') || !name.endsWith('.jsonl')) continue;
      const path = join(dir, name);
      try {
        const stats = statSync(path);
        files.push({ path, name, size: stats.size, mtimeMs: stats.mtimeMs });
        totalBytes += stats.size;
      } catch {
        continue;
      }
    }
    files.sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name));
    let remaining = files.length;
    for (const file of files) {
      if (remaining + 1 <= DISK_MAX_FILES && totalBytes + incomingBytes <= DISK_MAX_TOTAL_BYTES) {
        return;
      }
      try {
        unlinkSync(file.path);
      } catch {
        continue;
      }
      totalBytes -= file.size;
      remaining -= 1;
    }
  }

  async retryDiskEvents(): Promise<void> {
    const endpoint = this.resolvedEndpoint();
    let entries: string[];
    try {
      entries = await readdir(this.telemetryDir());
    } catch {
      return;
    }

    const now = this.now();
    for (const entry of entries) {
      if (!entry.startsWith('failed_') || !entry.endsWith('.jsonl')) continue;
      const path = join(this.telemetryDir(), entry);
      try {
        const stats = await stat(path);
        if (now - stats.mtimeMs > DISK_EVENT_MAX_AGE_MS) {
          await unlink(path);
          continue;
        }
      } catch {
        continue;
      }

      let events: EnrichedTelemetryEvent[];
      try {
        events = await readJsonl(path);
      } catch (error) {
        if (error instanceof SyntaxError || error instanceof TypeError) {
          try {
            await unlink(path);
          } catch {
            // best effort cleanup.
          }
        }
        continue;
      }

      if (endpoint === undefined) continue;

      let payload: TelemetryPayload;
      try {
        payload = buildPayload(events, this.deviceId);
      } catch (error) {
        if (error instanceof SyntaxError || error instanceof TypeError) {
          try {
            await unlink(path);
          } catch {
            // best effort cleanup.
          }
        }
        continue;
      }

      try {
        await this.sendHttp(payload, undefined, endpoint);
        await unlink(path);
      } catch (error) {
        if (error instanceof TransientTelemetryError) continue;
      }
    }
  }

  private async sendHttp(
    payload: TelemetryPayload,
    signal: AbortSignal | undefined,
    endpoint: string,
  ): Promise<void> {
    const token = this.getAccessToken === null ? null : await this.getAccessToken();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (token !== null && token.length > 0) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const response = await this.post(payload, headers, signal, endpoint);
    if (response.status === 401 && headers['Authorization'] !== undefined) {
      delete headers['Authorization'];
      const retry = await this.post(payload, headers, signal, endpoint);
      handleStatus(retry.status);
      return;
    }
    handleStatus(response.status);
  }

  private async post(
    payload: TelemetryPayload,
    headers: Record<string, string>,
    signal: AbortSignal | undefined,
    endpoint: string,
  ): Promise<Response> {
    try {
      const response = await fetchWithTimeout(
        this.fetchImpl,
        endpoint,
        {
          method: 'POST',
          headers: { ...headers },
          body: JSON.stringify(payload),
        },
        this.requestTimeoutMs,
        signal,
      );
      // Nothing here reads the body; an unconsumed one keeps the socket (and its
      // buffers) alive until GC, so release it explicitly.
      await response.body?.cancel().catch(() => {});
      return response;
    } catch (error) {
      if (signal?.aborted === true || isAbortError(error)) throw error;
      throw new TransientTelemetryError(String(error));
    }
  }

  private telemetryDir(): string {
    const path = join(this.homeDir, 'telemetry');
    mkdirSync(path, { recursive: true, mode: 0o700 });
    try {
      chmodSync(path, 0o700);
    } catch {
      // best effort on platforms that do not support chmod.
    }
    return path;
  }
}

export class TransientTelemetryError extends Error {
  override readonly name = 'TransientTelemetryError';
}

export class TelemetryPersistedError extends Error {}

export function buildUserId(deviceId: string): string {
  return USER_ID_PREFIX + deviceId;
}

export function buildPayload(
  events: readonly EnrichedTelemetryEvent[],
  deviceId: string,
): TelemetryPayload {
  return {
    user_id: buildUserId(deviceId),
    events: events.map((event) => flattenEvent(applyServerPrefix(event))),
  };
}

export function applyServerPrefix(event: EnrichedTelemetryEvent): EnrichedTelemetryEvent {
  const name: unknown = event.event;
  if (typeof name !== 'string' || name.length === 0 || name.startsWith(SERVER_EVENT_PREFIX)) {
    return event;
  }
  return { ...event, event: SERVER_EVENT_PREFIX + name };
}

export function flattenEvent(event: EnrichedTelemetryEvent): Record<string, TelemetryPrimitive> {
  const out: Record<string, TelemetryPrimitive> = {};
  for (const [key, value] of Object.entries(event)) {
    if (key === 'properties') {
      flattenNested(out, 'property', value);
    } else if (key === 'context') {
      flattenNested(out, 'context', value);
    } else {
      assertPrimitive(key, value);
      if (value !== null) {
        out[key] = value;
      }
    }
  }
  return out;
}

function flattenNested(target: Record<string, TelemetryPrimitive>, prefix: string, value: unknown) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return;
  for (const [key, nestedValue] of Object.entries(value)) {
    assertPrimitive(`${prefix}.${key}`, nestedValue);
    if (nestedValue !== null) {
      target[`${prefix}_${key}`] = nestedValue;
    }
  }
}

function assertPrimitive(key: string, value: unknown): asserts value is TelemetryPrimitive {
  if (isTelemetryPrimitive(value)) return;
  throw new TypeError(`telemetry ${key} must be primitive`);
}

function handleStatus(status: number): void {
  if (status >= 500 || status === 429) {
    throw new TransientTelemetryError(`HTTP ${String(status)}`);
  }
  if (status >= 400) {
    return;
  }
}

async function readJsonl(path: string): Promise<EnrichedTelemetryEvent[]> {
  const text = await readFile(path, 'utf-8');
  const events: EnrichedTelemetryEvent[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    events.push(JSON.parse(trimmed) as EnrichedTelemetryEvent);
  }
  return events;
}

async function fetchWithTimeout(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  const abortFromExternal = (): void => {
    controller.abort(externalSignal?.reason);
  };
  const timeout = setTimeout(() => {
    controller.abort(new Error('telemetry request timed out'));
  }, timeoutMs);
  timeout.unref?.();
  if (externalSignal?.aborted === true) abortFromExternal();
  externalSignal?.addEventListener('abort', abortFromExternal, { once: true });
  try {
    return await fetchImpl(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
    externalSignal?.removeEventListener('abort', abortFromExternal);
  }
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted === true) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    let settled = false;
    // Settle once and always drop the abort listener so a long-lived / reused
    // signal doesn't accumulate a stale listener on every sleep.
    const settle = (settleWith: () => void): void => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      settleWith();
    };
    const timer = setTimeout(() => settle(resolve), ms);
    timer.unref?.();
    const onAbort = (): void => {
      clearTimeout(timer);
      settle(() => reject(abortError()));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function isSignalAborted(signal?: AbortSignal): boolean {
  return signal?.aborted === true;
}

function abortError(): DOMException {
  return new DOMException('The operation was aborted.', 'AbortError');
}
