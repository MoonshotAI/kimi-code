import { log, type LogImpl } from '#/utils/log';

import {
  isStorageError,
  StorageError,
  StorageErrors,
  type Storage,
  type StorageErrorFactory,
} from './storage';

export class AppendLogCorruptedError extends StorageError {
  constructor(scope: string, key: string, lineNumber: number, cause: unknown) {
    super(
      StorageErrors.codes.STORAGE_CORRUPTED,
      `append-log ${scope}/${key}: corrupted line ${lineNumber}`,
      {
        details: { scope, key, lineNumber },
        cause,
      },
    );
    this.name = 'AppendLogCorruptedError';
  }
}

export interface AppendLogOptions {
  readonly onError?: (error: unknown) => void;
}

export interface AppendLogTruncation {
  readonly lineNumber: number;
  readonly reason: 'corrupted' | 'truncated';
  readonly cause?: unknown;
}

export interface AppendLogReadOptions {
  readonly onTruncate?: (truncation: AppendLogTruncation) => void;
}

export interface AppendLogWrite {
  readonly scope: string;
  readonly key: string;
}

export interface AppendLogRewriteOptions {
  readonly onError?: (error: unknown) => void;
}

export interface AppendLogDisposable {
  dispose(): void;
}

export interface AppendLogDisposableStore {
  add<T extends AppendLogDisposable>(disposable: T): T;
}

export type AppendLogEvent = (
  listener: (event: AppendLogWrite) => unknown,
  thisArg?: unknown,
  disposables?: AppendLogDisposable[] | AppendLogDisposableStore,
) => AppendLogDisposable;

export interface AppendLogStoreOptions {
  readonly logger?: Pick<LogImpl, 'warn'>;
  readonly createStorageError?: StorageErrorFactory;
  readonly createCorruptedError?: (scope: string, key: string, lineNumber: number, cause: unknown) => StorageError;
  readonly onUnexpectedError?: (error: unknown) => void;
  readonly storageFailureRetryMs?: number;
}

interface ListenerEntry {
  readonly listener: (event: AppendLogWrite) => unknown;
  readonly thisArg: unknown;
}

function disposable(fn: () => void): AppendLogDisposable {
  let disposed = false;
  return {
    dispose: () => {
      if (disposed) return;
      disposed = true;
      fn();
    },
  };
}

const textEncoder = new TextEncoder();

const pendingRetirements = new Set<Promise<void>>();

export async function drainAppendLogRetirements(): Promise<void> {
  while (pendingRetirements.size > 0) {
    await Promise.all(pendingRetirements);
  }
}

interface AppendRecovery {
  readonly batch: unknown[];
  readonly encoded: Uint8Array;
  readonly baseLength: number;
  readonly externallyModifiedAtStart: boolean;
}

interface LogState {
  pending: unknown[];
  flushPromise: Promise<void> | undefined;
  flushScheduled: boolean;
  storageFailure: { readonly error: unknown } | undefined;
  recovery: AppendRecovery | undefined;
  failureWarnedAt: number;
  stuckWatch: NodeJS.Timeout | undefined;
  retryTimer: NodeJS.Timeout | undefined;
  cutoverEpoch: number;
  readEpoch: number;
  appendedBytes: number;
  refCount: number;
  retired: boolean;
  ready: Promise<void>;
  retirement: Promise<void> | undefined;
  knownLength: number | undefined;
  inFlightBytes: number;
  rewriteInFlight: number | undefined;
  guardWarned: boolean;
  onError?: (error: unknown) => void;
}

const STUCK_FLUSH_CHECK_MS = 5_000;
const STUCK_FLUSH_WARN_MS = 30_000;
const STUCK_FLUSH_REPEAT_MS = 10 * 60_000;
const MAX_PENDING_RECORDS = 10_000;
const STORAGE_FAILURE_RETRY_MS = 5_000;
const FAILURE_WARN_INTERVAL_MS = 30_000;

export class AppendLogStore {
  private readonly logs = new Map<string, LogState>();
  private readonly writeGuards = new Map<string, () => boolean>();
  private readonly listeners = new Set<ListenerEntry>();
  private readonly logger: Pick<LogImpl, 'warn'>;
  private readonly createStorageError: StorageErrorFactory;
  private readonly createCorruptedError: (scope: string, key: string, lineNumber: number, cause: unknown) => StorageError;
  private readonly unexpectedError: (error: unknown) => void;
  private readonly storageFailureRetryMs: number;
  private disposed = false;

  readonly onDidWrite: AppendLogEvent = (listener, thisArg, disposables) => {
    if (this.disposed) return disposable(() => {});
    const entry: ListenerEntry = { listener, thisArg };
    this.listeners.add(entry);
    const subscription = disposable(() => this.listeners.delete(entry));
    if (disposables !== undefined) {
      if (Array.isArray(disposables)) disposables.push(subscription);
      else disposables.add(subscription);
    }
    return subscription;
  };

  constructor(
    private readonly storage: Storage,
    options: AppendLogStoreOptions = {},
  ) {
    this.logger = options.logger ?? log;
    this.createStorageError = options.createStorageError ?? ((code, message, errorOptions) => new StorageError(code, message, errorOptions));
    this.createCorruptedError = options.createCorruptedError ?? ((scope, key, lineNumber, cause) => new AppendLogCorruptedError(scope, key, lineNumber, cause));
    this.unexpectedError = options.onUnexpectedError ?? ((error) => log.error({ err: error }, 'append log listener failed'));
    this.storageFailureRetryMs = options.storageFailureRetryMs ?? STORAGE_FAILURE_RETRY_MS;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.listeners.clear();
  }

  private publish(write: AppendLogWrite): void {
    for (const entry of Array.from(this.listeners)) {
      try {
        entry.listener.call(entry.thisArg, write);
      } catch (error) {
        try {
          this.unexpectedError(error);
        } catch (handlerError) {
          log.error({ err: error, handlerError }, 'append log error handler failed');
        }
      }
    }
  }

  append<R>(scope: string, key: string, record: R, options?: AppendLogOptions): void {
    const state = this.state(scope, key);
    if (state.pending.length >= MAX_PENDING_RECORDS) {
      const error = this.createStorageError(
        StorageErrors.codes.STORAGE_IO_FAILED,
        `append-log ${scope}/${key}: refusing to buffer more than ${MAX_PENDING_RECORDS} records while storage is failing`,
        { details: { scope, key, pending: state.pending.length } },
      );
      this.logger.warn({
        scope,
        key,
        pending: state.pending.length,
      }, 'append rejected: the pending buffer is full');
      throw error;
    }
    state.pending.push(record);
    if (state.storageFailure !== undefined) {
      const now = Date.now();
      if (now - state.failureWarnedAt >= FAILURE_WARN_INTERVAL_MS) {
        state.failureWarnedAt = now;
        this.logger.warn({
          scope,
          key,
          pending: state.pending.length,
        }, 'append accepted while a storage failure is latched; the record may never reach disk');
      }
      this.scheduleFailureRetry(scope, key, state);
    }
    if (options?.onError !== undefined && state.onError === undefined) {
      state.onError = options.onError;
    }
    this.scheduleFlush(scope, key, state);
  }

  private latchStorageFailure(scope: string, key: string, state: LogState, error: unknown): void {
    if (state.storageFailure !== undefined) return;
    state.storageFailure = { error };
    state.failureWarnedAt = Date.now();
    this.logger.warn({
      scope,
      key,
      pending: state.pending.length,
    }, 'append log storage failure latched; retrying periodically');
    this.scheduleFailureRetry(scope, key, state);
  }

  private scheduleFailureRetry(scope: string, key: string, state: LogState): void {
    if (state.retryTimer !== undefined) return;
    state.retryTimer = setTimeout(() => {
      state.retryTimer = undefined;
      if (state.storageFailure === undefined) return;
      state.storageFailure = undefined;
      void this.flushState(scope, key, state).then(
        () => {
          state.failureWarnedAt = 0;
        },
        (error: unknown) => {
          state.onError?.(error);
          this.scheduleFailureRetry(scope, key, state);
        },
      );
    }, this.storageFailureRetryMs);
    state.retryTimer.unref();
  }

  async *read<R>(scope: string, key: string, options?: AppendLogReadOptions): AsyncIterable<R> {
    await this.flushLog(scope, key);
    const state = this.state(scope, key);
    const lengthAtStart = this.diskLength(scope, key);
    const appendedAtStart = state.appendedBytes;
    const cutoverEpochAtStart = state.cutoverEpoch;
    const readEpoch = ++state.readEpoch;
    try {
      const onTruncate = options?.onTruncate;
      const textDecoder = new TextDecoder();
      let pending = '';
      let lineNumber = 0;
      for await (const chunk of this.storage.readStream(scope, key)) {
        pending += textDecoder.decode(chunk, { stream: true });
        let newlineIndex = pending.indexOf('\n');
        while (newlineIndex !== -1) {
          const raw = pending.slice(0, newlineIndex);
          pending = pending.slice(newlineIndex + 1);
          lineNumber++;
          let record: R | undefined;
          try {
            record = this.parseLine<R>(raw, scope, key, lineNumber, false);
          } catch (error) {
            if (onTruncate === undefined) throw error;
            onTruncate({ lineNumber, reason: 'corrupted', cause: error });
            return;
          }
          if (record !== undefined) yield record;
          newlineIndex = pending.indexOf('\n');
        }
      }
      pending += textDecoder.decode();
      if (pending.length > 0) {
        lineNumber++;
        const record = this.parseLine<R>(pending, scope, key, lineNumber, true);
        if (record !== undefined) {
          yield record;
        } else if (onTruncate !== undefined) {
          const line = pending.endsWith('\r') ? pending.slice(0, -1) : pending;
          if (line.length > 0) onTruncate({ lineNumber, reason: 'truncated' });
        }
      }
    } finally {
      const disk = this.diskLength(scope, key);
      if (
        disk !== undefined &&
        state.cutoverEpoch === cutoverEpochAtStart &&
        readEpoch === state.readEpoch
      ) {
        state.knownLength = (lengthAtStart ?? 0) + (state.appendedBytes - appendedAtStart);
      }
    }
  }

  private parseLine<R>(
    raw: string,
    scope: string,
    key: string,
    lineNumber: number,
    allowTruncated: boolean,
  ): R | undefined {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.length === 0) return undefined;
    try {
      return JSON.parse(line) as R;
    } catch (error) {
      if (allowTruncated) return undefined;
      throw this.createCorruptedError(scope, key, lineNumber, error);
    }
  }

  async rewrite<R>(
    scope: string,
    key: string,
    records: readonly R[],
    options?: AppendLogRewriteOptions,
  ): Promise<void> {
    const encoded = encodeBatch(records);
    const state = this.state(scope, key);
    state.cutoverEpoch++;
    const prior = state.flushPromise ?? state.ready;
    const priorSettled = prior.then(
      () => undefined,
      () => undefined,
    );
    const rewrite = priorSettled.then(async () => {
      try {
        state.rewriteInFlight = encoded.length;
        await this.storage.write(scope, key, encoded, { atomic: true });
        state.rewriteInFlight = undefined;
        state.storageFailure = undefined;
        state.recovery = undefined;
        state.knownLength = encoded.length;
        return true;
      } catch (error) {
        state.rewriteInFlight = undefined;
        if (options?.onError !== undefined) {
          options.onError(error);
          return false;
        }
        state.storageFailure = { error };
        throw error;
      }
    });
    await this.ownFlush(scope, key, state, rewrite, { value: false });
  }

  async flush(): Promise<void> {
    const inFlight = [...this.logs.entries()].map(([id, state]) => {
      const { scope, key } = fromLogId(id);
      return this.flushState(scope, key, state);
    });
    const settled = await Promise.allSettled(inFlight);
    for (const result of settled) {
      if (result.status === 'rejected') throw result.reason;
    }
  }

  async close(): Promise<void> {
    await this.flush();
  }

  drainRetirements(): Promise<void> {
    return drainAppendLogRetirements();
  }

  acquire(scope: string, key: string): AppendLogDisposable {
    const state = this.state(scope, key);
    state.refCount++;
    return disposable(() => {
      this.release(scope, key, state);
    });
  }

  externallyModified(scope: string, key: string): boolean {
    const state = this.logs.get(logId(scope, key));
    if (state?.recovery?.externallyModifiedAtStart === true) return true;
    const known = state?.knownLength;
    if (known === undefined) return false;
    const disk = this.diskLength(scope, key);
    if (disk === undefined) return false;
    if (state?.rewriteInFlight !== undefined && disk === state.rewriteInFlight) return false;
    const inFlight = state?.recovery?.encoded.length ?? state?.inFlightBytes ?? 0;
    return disk < known || disk > known + inFlight;
  }

  bindWriteGuard(scope: string, key: string, guard: () => boolean): AppendLogDisposable {
    const id = logId(scope, key);
    this.writeGuards.set(id, guard);
    return disposable(() => {
      if (this.writeGuards.get(id) === guard) this.writeGuards.delete(id);
    });
  }

  private writeAllowed(scope: string, key: string, state: LogState): boolean {
    const guard = this.writeGuards.get(logId(scope, key));
    if (guard === undefined || guard()) {
      state.guardWarned = false;
      return true;
    }
    if (!state.guardWarned) {
      state.guardWarned = true;
      console.warn(`[append-log] ${scope}/${key}: write guard declined; keeping writes in memory`);
    }
    return false;
  }

  private diskLength(scope: string, key: string): number | undefined {
    try {
      return this.storage.sizeSync(scope, key) ?? 0;
    } catch {
      return undefined;
    }
  }

  private state(scope: string, key: string): LogState {
    const id = logId(scope, key);
    let state = this.logs.get(id);
    if (state === undefined || state.retired) {
      const ready = state?.retirement ?? Promise.resolve();
      state = {
        pending: [],
        flushPromise: undefined,
        flushScheduled: false,
        storageFailure: undefined,
        recovery: undefined,
        failureWarnedAt: 0,
        stuckWatch: undefined,
        retryTimer: undefined,
        cutoverEpoch: 0,
        readEpoch: 0,
        appendedBytes: 0,
        refCount: 0,
        retired: false,
        ready,
        retirement: undefined,
        knownLength: undefined,
        inFlightBytes: 0,
        rewriteInFlight: undefined,
        guardWarned: false,
      };
      this.logs.set(id, state);
    }
    return state;
  }

  private scheduleFlush(scope: string, key: string, state: LogState): void {
    if (state.flushScheduled || state.flushPromise !== undefined) return;
    state.flushScheduled = true;
    queueMicrotask(() => {
      state.flushScheduled = false;
      void this.flushState(scope, key, state).catch((error) => state.onError?.(error));
    });
  }

  flushLog(scope: string, key: string): Promise<void> {
    const state = this.state(scope, key);
    return this.flushState(scope, key, state);
  }

  private flushState(scope: string, key: string, state: LogState): Promise<void> {
    if (state.flushPromise !== undefined) return state.flushPromise;
    if (state.storageFailure !== undefined) return Promise.reject(state.storageFailure.error);
    const wroteBox = { value: false };
    return this.ownFlush(scope, key, state, this.drain(scope, key, state, wroteBox), wroteBox);
  }

  private release(scope: string, key: string, state: LogState): void {
    state.refCount--;
    if (state.refCount > 0) return;
    state.retired = true;
    const retirement = this.settleRetiredState(scope, key, state).catch(() => undefined);
    state.retirement = retirement;
    pendingRetirements.add(retirement);
    void retirement.finally(() => pendingRetirements.delete(retirement));
  }

  private async settleRetiredState(scope: string, key: string, state: LogState): Promise<void> {
    try {
      await this.flushState(scope, key, state);
      if (state.pending.length > 0) {
        console.warn(
          `[append-log] ${scope}/${key}: dropping ${state.pending.length} unflushed record(s) on close; write guard declined`,
        );
      }
    } finally {
      if (state.retryTimer !== undefined) {
        clearTimeout(state.retryTimer);
        state.retryTimer = undefined;
      }
      const id = logId(scope, key);
      if (this.logs.get(id) === state) this.logs.delete(id);
    }
  }

  private ownFlush(
    scope: string,
    key: string,
    state: LogState,
    operation: Promise<boolean>,
    wroteBox: { value: boolean },
  ): Promise<void> {
    let owned!: Promise<void>;
    owned = this.finishOwnedFlush(scope, key, state, operation, wroteBox, () => owned);
    state.flushPromise = owned;
    this.watchStuckFlush(scope, key, state, owned);
    return owned;
  }

  private watchStuckFlush(scope: string, key: string, state: LogState, owned: Promise<void>): void {
    if (state.stuckWatch !== undefined) clearInterval(state.stuckWatch);
    const startedAt = Date.now();
    let lastWarnAt = 0;
    state.stuckWatch = setInterval(() => {
      if (state.flushPromise !== owned) {
        if (state.stuckWatch !== undefined) {
          clearInterval(state.stuckWatch);
          state.stuckWatch = undefined;
        }
        return;
      }
      const stuckMs = Date.now() - startedAt;
      if (stuckMs < STUCK_FLUSH_WARN_MS) return;
      if (Date.now() - lastWarnAt < STUCK_FLUSH_REPEAT_MS) return;
      lastWarnAt = Date.now();
      this.logger.warn({
        scope,
        key,
        pending: state.pending.length,
        stuckMs,
      }, 'append log flush is stuck; records are accumulating in memory');
    }, STUCK_FLUSH_CHECK_MS);
    state.stuckWatch.unref();
  }

  private async finishOwnedFlush(
    scope: string,
    key: string,
    state: LogState,
    operation: Promise<boolean>,
    wroteBox: { value: boolean },
    owner: () => Promise<void>,
  ): Promise<void> {
    let failure: { readonly error: unknown } | undefined;
    try {
      if (await operation) wroteBox.value = true;
      const owned = owner();
      if (state.flushPromise === owned) {
        while (state.flushPromise === owned && state.pending.length > 0) {
          if (!this.writeAllowed(scope, key, state)) break;
          await this.drain(scope, key, state, wroteBox);
        }
      }
    } catch (error) {
      failure ??= { error };
    } finally {
      const owned = owner();
      if (state.flushPromise === owned) {
        state.flushPromise = undefined;
        if (state.stuckWatch !== undefined) {
          clearInterval(state.stuckWatch);
          state.stuckWatch = undefined;
        }
      }
    }
    if (wroteBox.value) this.publish({ scope, key });
    if (failure !== undefined) throw failure.error;
  }

  private async drain(
    scope: string,
    key: string,
    state: LogState,
    wroteBox?: { value: boolean },
  ): Promise<boolean> {
    const cutoverEpoch = state.cutoverEpoch;
    await state.ready;
    if (state.cutoverEpoch !== cutoverEpoch) return false;
    if (state.pending.length > 0 && !this.writeAllowed(scope, key, state)) return false;
    let wrote = false;
    while (state.pending.length > 0) {
      const recovery = state.recovery;
      const batch = recovery?.batch ?? state.pending.slice();
      const encoded = recovery?.encoded ?? encodeBatch(batch);
      const baseLength = recovery?.baseLength ?? this.diskLength(scope, key);
      let offset = 0;
      if (recovery !== undefined) {
        try {
          offset = await this.recoveryOffset(scope, key, recovery);
        } catch (error) {
          if (isStorageError(error, StorageErrors.codes.STORAGE_CORRUPTED)) {
            this.latchStorageFailure(scope, key, state, error);
            throw state.storageFailure?.error ?? error;
          }
          throw error;
        }
        if (state.cutoverEpoch !== cutoverEpoch) return wrote;
      }
      const externallyModifiedAtStart =
        recovery?.externallyModifiedAtStart ?? this.externallyModified(scope, key);
      try {
        state.inFlightBytes = encoded.length - offset;
        await this.storage.append(scope, key, encoded.subarray(offset), { durable: true });
        state.inFlightBytes = 0;
        state.recovery = undefined;
        wrote = true;
        if (state.knownLength !== undefined) state.knownLength += encoded.length;
        state.appendedBytes += encoded.length;
        if (wroteBox !== undefined) wroteBox.value = true;
      } catch (error) {
        state.inFlightBytes = 0;
        if (baseLength === undefined) {
          this.latchStorageFailure(scope, key, state, error);
          throw state.storageFailure?.error ?? error;
        }
        state.recovery = { batch, encoded, baseLength, externallyModifiedAtStart };
        throw error;
      }
      if (state.cutoverEpoch !== cutoverEpoch) return wrote;
      state.pending.splice(0, batch.length);
    }
    return wrote;
  }

  private async recoveryOffset(scope: string, key: string, recovery: AppendRecovery): Promise<number> {
    const diskLength = (await this.storage.size(scope, key)) ?? 0;
    const suffixLength = diskLength - recovery.baseLength;
    if (suffixLength < 0 || suffixLength > recovery.encoded.length) {
      throw this.recoveryConflict(scope, key, recovery);
    }
    if (suffixLength === 0) return 0;
    let offset = 0;
    for await (const chunk of this.storage.readStream(scope, key, {
      start: recovery.baseLength,
      end: diskLength - 1,
    })) {
      for (const byte of chunk) {
        if (offset >= suffixLength || byte !== recovery.encoded[offset]) {
          throw this.recoveryConflict(scope, key, recovery);
        }
        offset++;
      }
    }
    if (offset !== suffixLength) throw this.recoveryConflict(scope, key, recovery);
    return suffixLength;
  }

  private recoveryConflict(scope: string, key: string, recovery: AppendRecovery): StorageError {
    return this.createStorageError(
      StorageErrors.codes.STORAGE_CORRUPTED,
      `append-log ${scope}/${key}: unexpected content during append recovery`,
      { details: { scope, key, baseLength: recovery.baseLength } },
    );
  }
}

function logId(scope: string, key: string): string {
  return `${scope}\n${key}`;
}

function fromLogId(id: string): { scope: string; key: string } {
  const index = id.indexOf('\n');
  return { scope: id.slice(0, index), key: id.slice(index + 1) };
}

function encodeBatch(records: readonly unknown[]): Uint8Array {
  if (records.length === 0) return new Uint8Array(0);
  const content = records.map((record) => JSON.stringify(record) + '\n').join('');
  return textEncoder.encode(content);
}

