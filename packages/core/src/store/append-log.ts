import { log, type LogImpl } from '#/utils/log';

import { sameRevision, TrackedAppend, TrackedRewrite } from './write-receipt';
import {
  isStorageError,
  StorageError,
  StorageErrors,
  type Storage,
  type StorageErrorFactory,
  type StorageRevision,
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
  readonly onCommit?: (commit: AppendLogCommit) => void;
  readonly onError?: (error: unknown) => void;
}

export interface AppendLogSpan {
  readonly rawLine: number;
  readonly start: number;
  readonly end: number;
}

export interface AppendLogCommit {
  readonly start: number;
  readonly end: number;
  readonly disk: StorageRevision;
  readonly base: StorageRevision | undefined;
}

export interface AppendLogTruncation {
  readonly lineNumber: number;
  readonly reason: 'corrupted' | 'truncated';
  readonly cause?: unknown;
}

export interface AppendLogReadOptions {
  readonly onSpan?: (span: AppendLogSpan) => void;
  readonly onScanned?: (disk: StorageRevision, lines: number, terminated: boolean) => void;
  readonly onTruncate?: (truncation: AppendLogTruncation) => void;
  readonly adoptRevision?: boolean;
}

export interface AppendLogWrite {
  readonly scope: string;
  readonly key: string;
}

export type AppendLogRewriteOptions = AppendLogOptions;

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
const LF = 0x0a;

const pendingRetirements = new Set<Promise<void>>();

export async function drainAppendLogRetirements(): Promise<void> {
  while (pendingRetirements.size > 0) {
    await Promise.all(pendingRetirements);
  }
}

interface AppendRecovery {
  readonly batch: unknown[];
  readonly base: StorageRevision;
  readonly encoded: Uint8Array;
  readonly externallyModifiedAtStart: boolean;
  readonly checkpoint: StorageRevision | undefined;
}

interface LogState {
  pending: unknown[];
  flushPromise: Promise<void> | undefined;
  flushScheduled: boolean;
  storageFailure: { readonly error: unknown } | undefined;
  recovery: AppendRecovery | undefined;
  failureWarned: boolean;
  stuckWatch: NodeJS.Timeout | undefined;
  cutoverEpoch: number;
  committedBeforeRewrite: number;
  readEpoch: number;
  appendedBytes: number;
  refCount: number;
  retired: boolean;
  ready: Promise<void>;
  retirement: Promise<void> | undefined;
  knownLength: number | undefined;
  knownRevision?: StorageRevision['revision'];
  writeGuard?: () => boolean;
  inFlightBytes: number;
  rewriteInFlight: number | undefined;
  guardWarned: boolean;
  confirmations?: AppendLogOptions['onCommit'][];
  onError?: (error: unknown) => void;
}

const STUCK_FLUSH_CHECK_MS = 5_000;
const STUCK_FLUSH_WARN_MS = 30_000;
const STUCK_FLUSH_REPEAT_MS = 10 * 60_000;

export class AppendLogStore {
  private readonly logs = new Map<string, LogState>();
  private readonly listeners = new Set<ListenerEntry>();
  private readonly logger: Pick<LogImpl, 'warn'>;
  private readonly createStorageError: StorageErrorFactory;
  private readonly createCorruptedError: (scope: string, key: string, lineNumber: number, cause: unknown) => StorageError;
  private readonly unexpectedError: (error: unknown) => void;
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
        this.reportListenerError(error);
      }
    }
  }

  append<R>(scope: string, key: string, record: R, options?: AppendLogOptions): void {
    const state = this.state(scope, key);
    if (options?.onCommit !== undefined) {
      state.confirmations ??= [];
      state.confirmations[state.pending.length] = options.onCommit;
    }
    state.pending.push(record);
    if (state.storageFailure !== undefined && !state.failureWarned) {
      state.failureWarned = true;
      this.logger.warn({
        scope,
        key,
        pending: state.pending.length,
      }, 'append accepted while a storage failure is latched; the record may never reach disk');
    }
    if (options?.onError !== undefined && state.onError === undefined) {
      state.onError = options.onError;
    }
    this.scheduleFlush(scope, key, state);
  }

  async *read<R>(scope: string, key: string, options?: AppendLogReadOptions): AsyncIterable<R> {
    await this.flushLog(scope, key);
    const state = this.state(scope, key);
    const adopt = state.writeGuard === undefined || options?.adoptRevision === true || state.knownLength === undefined;
    const atStart = adopt ? this.diskState(scope, key) : undefined;
    const appendedAtStart = state.appendedBytes;
    const cutoverEpochAtStart = state.cutoverEpoch;
    const readEpoch = adopt ? ++state.readEpoch : undefined;
    try {
      const onTruncate = options?.onTruncate;
      const textDecoder = new TextDecoder();
      let carry: Uint8Array[] = [];
      let lineNumber = 0;
      let position = 0;
      for await (const chunk of this.storage.readStream(scope, key)) {
        let start = 0;
        for (
          let newlineIndex = chunk.indexOf(LF, start);
          newlineIndex !== -1;
          newlineIndex = chunk.indexOf(LF, start)
        ) {
          const tail = chunk.subarray(start, newlineIndex + 1);
          let bytes = tail;
          if (carry.length > 0) {
            carry.push(tail);
            bytes = concatBytes(carry);
            carry = [];
          }
          const raw = textDecoder.decode(bytes, { stream: true }).slice(0, -1);
          start = newlineIndex + 1;
          lineNumber++;
          let record: R | undefined;
          try {
            record = this.parseLine<R>(raw, scope, key, lineNumber, false);
          } catch (error) {
            if (onTruncate === undefined) throw error;
            onTruncate({ lineNumber, reason: 'corrupted', cause: error });
            return;
          }
          const end = position + bytes.byteLength;
          if (record !== undefined) {
            options?.onSpan?.({ rawLine: lineNumber, start: position, end });
            yield record;
          }
          position = end;
        }
        if (start < chunk.byteLength) carry.push(chunk.subarray(start));
      }
      if (carry.length > 0) {
        const bytes = concatBytes(carry);
        const pending = textDecoder.decode(bytes);
        if (pending.length > 0) {
          lineNumber++;
          const record = this.parseLine<R>(pending, scope, key, lineNumber, true);
          if (record !== undefined) {
            options?.onSpan?.({ rawLine: lineNumber, start: position, end: position + bytes.byteLength });
            yield record;
          } else if (onTruncate !== undefined) {
            const line = pending.endsWith('\r') ? pending.slice(0, -1) : pending;
            if (line.length > 0) onTruncate({ lineNumber, reason: 'truncated' });
          }
        }
        position += bytes.byteLength;
      }
      if (atStart?.size === position && state.cutoverEpoch === cutoverEpochAtStart && readEpoch === state.readEpoch) {
        options?.onScanned?.(atStart, lineNumber, carry.length === 0);
      }
    } finally {
      if (
        atStart !== undefined &&
        !(state.guardWarned && state.pending.length > 0) &&
        state.cutoverEpoch === cutoverEpochAtStart &&
        readEpoch === state.readEpoch
      ) {
        state.knownLength = atStart.size + (state.appendedBytes - appendedAtStart);
        if (state.appendedBytes === appendedAtStart) state.knownRevision = atStart.revision;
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
    const guard = state.writeGuard;
    const prior = state.flushPromise ?? state.ready;
    const priorSettled = prior.then(
      () => undefined,
      () => undefined,
    );
    const rewrite = priorSettled.then(async () => {
      if (guard !== undefined && (!guard() || this.modified(state, this.diskState(scope, key)))) {
        const error = this.createStorageError(StorageErrors.codes.STORAGE_LOCKED, 'Write guard declined journal rewrite', {
          details: { scope, key },
        });
        if (options?.onError === undefined) throw error;
        options.onError(error);
        return false;
      }
      try {
        state.rewriteInFlight = encoded.length;
        const receipt = options?.onCommit && new TrackedRewrite();
        await this.storage.write(scope, key, encoded, receipt ?? { atomic: true });
        state.rewriteInFlight = undefined;
        state.storageFailure = undefined;
        state.recovery = undefined;
        state.committedBeforeRewrite = 0;
        state.guardWarned = false;
        state.knownLength = encoded.length;
        const disk = this.diskState(scope, key);
        state.knownRevision = receipt?.after?.revision ?? disk?.revision;
        if (options?.onCommit !== undefined && disk?.size === encoded.length && sameRevision(receipt?.after, disk)) {
          this.confirm(encoded, disk, undefined, () => options.onCommit);
        }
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
    return state !== undefined && this.modified(state, this.diskState(scope, key));
  }

  private modified(state: LogState, disk: StorageRevision | undefined): boolean {
    if (state.recovery?.externallyModifiedAtStart === true) return true;
    const known = state.knownLength;
    if (known === undefined) return false;
    if (disk === undefined) return state.writeGuard !== undefined;
    if (state.rewriteInFlight === disk.size) return false;
    const inFlight = state.recovery?.encoded.length ?? state.inFlightBytes;
    if (disk.size < known || disk.size > known + inFlight) return true;
    return inFlight === 0 && state.knownRevision !== undefined && disk.revision !== state.knownRevision;
  }

  bindWriteGuard(scope: string, key: string, guard: () => boolean): AppendLogDisposable {
    const state = this.state(scope, key);
    state.writeGuard = guard;
    return disposable(() => {
      if (state.writeGuard === guard && !state.retired && state.pending.length === 0) {
        delete state.writeGuard;
      }
    });
  }

  private checkAppend(scope: string, key: string, state: LogState) {
    const guard = state.writeGuard;
    if (guard === undefined || guard()) {
      const disk = this.diskState(scope, key);
      const modified = this.modified(state, disk);
      if (guard === undefined || !modified) {
        state.guardWarned = false;
        return { disk, modified };
      }
    }
    if (!state.guardWarned) {
      state.guardWarned = true;
      console.warn(`[append-log] ${scope}/${key}: write guard declined; keeping writes in memory`);
    }
    return undefined;
  }

  private diskState(scope: string, key: string): StorageRevision | undefined {
    try {
      if (this.storage.revisionSync === undefined) return { size: this.storage.sizeSync(scope, key) ?? 0 };
      return this.storage.revisionSync(scope, key) ?? { size: 0 };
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
        failureWarned: false,
        stuckWatch: undefined,
        cutoverEpoch: 0,
        committedBeforeRewrite: 0,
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
          if (state.guardWarned) break;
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

  private reportListenerError(error: unknown): void {
    try {
      this.unexpectedError(error);
    } catch (handlerError) {
      log.error({ err: error, handlerError }, 'append log error handler failed');
    }
  }

  private confirm(
    encoded: Uint8Array,
    disk: StorageRevision,
    base: StorageRevision | undefined,
    listener: (index: number) => AppendLogOptions['onCommit'],
  ): void {
    const offset = disk.size - encoded.length;
    let start = 0;
    let index = 0;
    for (let lf = encoded.indexOf(LF); lf !== -1; lf = encoded.indexOf(LF, start)) {
      const end = lf + 1;
      try {
        listener(index++)?.({ start: offset + start, end: offset + end, disk, base });
      } catch (error) {
        this.reportListenerError(error);
      }
      start = end;
    }
  }

  private dequeue(state: LogState, count: number): void {
    state.pending.splice(0, count);
    state.confirmations?.splice(0, count);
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
    if (state.committedBeforeRewrite > 0) {
      this.dequeue(state, state.committedBeforeRewrite);
      state.committedBeforeRewrite = 0;
    }
    let wrote = false;
    while (state.pending.length > 0) {
      const recovery = state.recovery;
      const batch = recovery?.batch ?? state.pending.slice();
      const encoded = recovery?.encoded ?? encodeBatch(batch);
      let offset = 0;
      if (recovery !== undefined) {
        try {
          offset = await this.recoveryOffset(scope, key, recovery);
        } catch (error) {
          if (isStorageError(error, StorageErrors.codes.STORAGE_CORRUPTED)) {
            if (state.storageFailure === undefined) {
              state.storageFailure = { error };
              state.failureWarned = false;
            }
            throw state.storageFailure.error;
          }
          throw error;
        }
        if (state.cutoverEpoch !== cutoverEpoch) return wrote;
      }
      const start = this.checkAppend(scope, key, state);
      if (start === undefined) return wrote;
      const base = recovery?.base ?? start.disk;
      const externallyModifiedAtStart = recovery?.externallyModifiedAtStart ?? start.modified;
      const checkpoint = recovery === undefined ? base : recovery.checkpoint;
      const receipt = state.confirmations && new TrackedAppend();
      try {
        state.inFlightBytes = encoded.length - offset;
        await this.storage.append(scope, key, encoded.subarray(offset), receipt ?? { durable: true });
        state.inFlightBytes = 0;
        state.recovery = undefined;
        wrote = true;
        if (state.knownLength !== undefined) state.knownLength += encoded.length;
        const confirmations = state.confirmations;
        const adopt = !externallyModifiedAtStart && (state.readEpoch > 0 || state.knownLength !== undefined);
        const disk = adopt || confirmations !== undefined ? this.diskState(scope, key) : undefined;
        const continued = receipt?.continuedFrom(checkpoint);
        if (adopt && (receipt?.before === undefined || continued)) {
          state.knownRevision = receipt?.after?.revision ?? disk?.revision;
        }
        if (
          confirmations !== undefined && base !== undefined && disk?.size === base.size + encoded.length &&
          continued && sameRevision(receipt?.after, disk)
        ) {
          this.confirm(encoded, disk, base, (index) => confirmations[index]);
        }
        state.appendedBytes += encoded.length;
        if (wroteBox !== undefined) wroteBox.value = true;
      } catch (error) {
        state.inFlightBytes = 0;
        if (base === undefined) {
          if (state.storageFailure === undefined) {
            state.storageFailure = { error };
            state.failureWarned = false;
          }
          throw state.storageFailure.error;
        }
        state.recovery = {
          batch, encoded, base, externallyModifiedAtStart,
          checkpoint: receipt?.continuedFrom(checkpoint) ? receipt.after : checkpoint,
        };
        throw error;
      }
      if (state.cutoverEpoch !== cutoverEpoch) {
        state.committedBeforeRewrite = batch.length;
        return wrote;
      }
      this.dequeue(state, batch.length);
    }
    return wrote;
  }

  private async recoveryOffset(scope: string, key: string, recovery: AppendRecovery): Promise<number> {
    const diskLength = (await this.storage.size(scope, key)) ?? 0;
    const suffixLength = diskLength - recovery.base.size;
    if (suffixLength < 0 || suffixLength > recovery.encoded.length) {
      throw this.recoveryConflict(scope, key, recovery);
    }
    if (suffixLength === 0) return 0;
    let offset = 0;
    for await (const chunk of this.storage.readStream(scope, key, {
      start: recovery.base.size,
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
      { details: { scope, key, baseLength: recovery.base.size } },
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

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0]!;
  let byteLength = 0;
  for (const chunk of chunks) byteLength += chunk.byteLength;
  const merged = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}
