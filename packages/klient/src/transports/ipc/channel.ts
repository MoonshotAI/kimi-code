/**
 * IPC client channel — connects to a `serveKlientIpc` host over a unix
 * domain socket. Calls are correlated by client-chosen ids with a per-call
 * deadline; event subscriptions are registered before the handshake
 * completes and flushed once it does. There is no automatic reconnect: a
 * broken socket rejects in-flight calls and stays closed (the WS transport
 * owns the resumable-connection story).
 */

import { createConnection, type Socket } from 'node:net';

import type {
  CallOptions,
  EventSourceRef,
  IDisposable,
  KlientChannel,
  ScopeRef,
} from '../../core/channel.js';
import { RPCError } from '../../core/errors.js';
import { trimTrailingUndefined } from '../args.js';
import { encodeFrame, NdjsonDecoder, type IpcFrame } from './codec.js';

const DEFAULT_CALL_TIMEOUT_MS = 30_000;

export interface IpcChannelOptions {
  readonly socketPath: string;
  readonly token?: string;
  /** Per-call deadline (ms). Default `30000`; `0` disables. */
  readonly callTimeoutMs?: number;
  /** Byte cap on a single incoming frame; the connection is dropped past it. */
  readonly maxFrameBytes?: number;
}

interface PendingCall {
  readonly resolve: (data: unknown) => void;
  readonly reject: (err: Error) => void;
  readonly timer: ReturnType<typeof setTimeout> | undefined;
}

/**
 * Async queue for streaming responses. The server pushes chunks via
 * `stream_data` frames; the client pulls them with `next()`. Back-pressure
 * is implicit: the queue buffers until the consumer drains.
 */
interface PendingStream {
  push(chunk: unknown): void;
  end(): void;
  error(err: Error): void;
}

function scopeKindOf(scope: ScopeRef): 'core' | 'workspace' | 'session' | 'agent' {
  if (scope.agentId !== undefined) return 'agent';
  if (scope.sessionId !== undefined) return 'session';
  if (scope.workspaceId !== undefined) return 'workspace';
  return 'core';
}

export class IpcChannel implements KlientChannel {
  private readonly socket: Socket;
  private readonly decoder: NdjsonDecoder;
  private readonly callTimeoutMs: number;
  private readonly pending = new Map<string, PendingCall>();
  private readonly streams = new Map<string, PendingStream>();
  private readonly listens = new Map<
    string,
    { handler: (data: unknown) => void; onError?: (error: Error) => void }
  >();
  private readonly ready: Promise<void>;
  private closed = false;
  private seq = 0;
  private readonly idPrefix = `i${Date.now().toString(36)}`;

  constructor(options: IpcChannelOptions) {
    this.callTimeoutMs = options.callTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
    this.decoder = new NdjsonDecoder(
      options.maxFrameBytes === undefined ? {} : { maxFrameBytes: options.maxFrameBytes },
    );
    this.socket = createConnection(options.socketPath);
    this.ready = new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        reject(error);
      };
      this.socket.once('error', onError);
      this.socket.once('connect', () => {
        // The host sends `ready` immediately; answer with the handshake.
        this.send({ type: 'hello', token: options.token });
        this.socket.off('error', onError);
        resolve();
      });
    });
    // The promise is consumed lazily by call/listen; never let it reject unhandled.
    this.ready.catch(() => {});

    this.socket.on('data', (chunk) => {
      let frames: IpcFrame[];
      try {
        frames = this.decoder.push(chunk);
      } catch {
        // An over-long frame means the peer is broken or hostile: drop the
        // connection instead of buffering without bound.
        this.socket.destroy();
        return;
      }
      for (const frame of frames) {
        this.onFrame(frame);
      }
    });
    this.socket.on('close', () => {
      this.closed = true;
      this.failAll(new Error('ipc closed'));
    });
    this.socket.on('error', () => {
      // 'close' always follows; teardown lives there.
    });
  }

  async call(
    scope: ScopeRef,
    service: string,
    method: string,
    args: unknown[],
    options?: CallOptions,
  ): Promise<unknown> {
    await this.ready;
    if (this.closed) throw new Error('ipc closed');
    const timeoutMs = options?.timeoutMs ?? this.callTimeoutMs;
    const id = this.nextId();
    const promise = new Promise<unknown>((resolve, reject) => {
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              this.pending.delete(id);
              reject(new RPCError(50001, `call timed out after ${timeoutMs}ms`));
            }, timeoutMs)
          : undefined;
      this.pending.set(id, { resolve, reject, timer });
    });
    this.send({
      type: 'call',
      id,
      scope: scopeKindOf(scope),
      service,
      method,
      // NDJSON is JSON: trailing optional args would cross as `null` and
      // defeat the host's default parameters — trim them.
      arg: trimTrailingUndefined(args),
      workspaceId: scope.workspaceId,
      sessionId: scope.sessionId,
      agentId: scope.agentId,
    });
    return promise;
  }

  stream(
    scope: ScopeRef,
    service: string,
    method: string,
    args: unknown[],
    options?: CallOptions,
  ): AsyncIterable<unknown> {
    return {
      [Symbol.asyncIterator]: () => {
        // Simple queue: push/pull with deferred promises. `buffer` holds
        // already-received chunks waiting for a `next()` call; `waiters`
        // holds unresolved `next()` calls waiting for a chunk.
        const buffer: Array<IteratorResult<unknown>> = [];
        const waiters: Array<{
          resolve: (result: IteratorResult<unknown>) => void;
          reject: (err: Error) => void;
        }> = [];
        let done = false;
        let cancelled = false;
        let streamId: string | undefined;

        // Bound the whole iteration when the caller asked for a deadline. A
        // stream whose terminal frame is lost (a dropped stream_end, a dead
        // peer) otherwise waits forever; the default keeps waiting, exactly
        // as before.
        let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
        const clearDeadline = (): void => {
          if (deadlineTimer !== undefined) {
            clearTimeout(deadlineTimer);
            deadlineTimer = undefined;
          }
        };

        const pending: PendingStream = {
          push(chunk: unknown) {
            if (done) return;
            const result: IteratorResult<unknown> = { done: false, value: chunk };
            const waiter = waiters.shift();
            if (waiter !== undefined) {
              waiter.resolve(result);
            } else {
              buffer.push(result);
            }
          },
          end: () => {
            clearDeadline();
            // Drop the registry entry before the `done` short-circuit: a
            // terminal frame that arrives after the iteration already settled
            // (`return()`, a deadline, a closed socket) must still release the
            // entry, or it stays in `streams` for the channel's lifetime.
            if (streamId !== undefined) this.streams.delete(streamId);
            if (done) return;
            done = true;
            const terminal: IteratorResult<unknown> = { done: true, value: undefined };
            const waiter = waiters.shift();
            if (waiter !== undefined) {
              waiter.resolve(terminal);
            } else {
              buffer.push(terminal);
            }
            // Resolve remaining waiters with done
            for (const w of waiters) {
              w.resolve({ done: true, value: undefined });
            }
            waiters.length = 0;
          },
          error: (err: Error) => {
            clearDeadline();
            if (streamId !== undefined) this.streams.delete(streamId);
            if (done) return;
            done = true;
            const waiter = waiters.shift();
            if (waiter !== undefined) {
              waiter.reject(err);
            } else {
              // Store as a throwing result
              buffer.push({ done: true, value: err } as IteratorResult<unknown>);
            }
            for (const w of waiters) {
              w.reject(err);
            }
            waiters.length = 0;
          },
        };

        if (options?.timeoutMs !== undefined) {
          deadlineTimer = setTimeout(() => {
            // Tell the host to stop before failing the iteration: abandoning
            // the iterator alone leaves the host pulling the engine stream into
            // a socket nobody reads (the channel stays open for other calls),
            // so the server-side work runs to completion for a consumer that
            // already gave up.
            if (streamId !== undefined) this.send({ type: 'stream_cancel', id: streamId });
            pending.error(new RPCError(50001, `stream timed out after ${options.timeoutMs}ms`));
          }, options.timeoutMs);
          deadlineTimer.unref?.();
        }

        // Start the stream after the handshake is done.
        let started = false;
        const ensureStarted = (): void => {
          if (started) return;
          started = true;
          void this.ready.then(
            () => {
              // The consumer gave up (or the iteration already failed) while
              // the handshake was in flight: never allocate an id, never
              // register the entry and never send `stream` — the host would
              // otherwise run the whole stream to completion into a dead
              // iterator and the entry would leak in `streams` forever.
              if (cancelled || done) return;
              if (this.closed) {
                pending.error(new Error('ipc closed'));
                return;
              }
              streamId = this.nextId();
              this.streams.set(streamId, pending);
              this.send({
                type: 'stream',
                id: streamId,
                scope: scopeKindOf(scope),
                service,
                method,
                arg: trimTrailingUndefined(args),
                workspaceId: scope.workspaceId,
                sessionId: scope.sessionId,
                agentId: scope.agentId,
              });
            },
            (error: unknown) => {
              // The handshake failed, so the stream frame never went out and no
              // terminal frame can arrive: fail the iteration instead of leaving
              // `next()` pending (a stream has no default deadline).
              pending.error(error instanceof Error ? error : new Error(String(error)));
            },
          );
        };

        return {
          next(): Promise<IteratorResult<unknown>> {
            ensureStarted();
            const buffered = buffer.shift();
            if (buffered !== undefined) {
              // Check if this is an error stored as { done: true, value: Error }
              if (buffered.done && buffered.value instanceof Error) {
                return Promise.reject(buffered.value);
              }
              return Promise.resolve(buffered);
            }
            if (done) return Promise.resolve({ done: true, value: undefined });
            return new Promise((resolve, reject) => {
              waiters.push({ resolve, reject });
            });
          },
          return: (): Promise<IteratorResult<unknown>> => {
            cancelled = true;
            clearDeadline();
            if (!done) {
              done = true;
              if (streamId !== undefined) {
                this.streams.delete(streamId);
                this.send({ type: 'stream_cancel', id: streamId });
              }
              // Resolve any pending waiters
              for (const w of waiters) {
                w.resolve({ done: true, value: undefined });
              }
              waiters.length = 0;
            }
            return Promise.resolve({ done: true, value: undefined });
          },
        };
      },
    };
  }

  listen(
    scope: ScopeRef,
    source: EventSourceRef,
    handler: (data: unknown) => void,
    onError?: (error: Error) => void,
  ): IDisposable {
    const id = this.nextId();
    this.listens.set(id, { handler, onError });
    const base = {
      type: 'listen',
      id,
      scope: scopeKindOf(scope),
      workspaceId: scope.workspaceId,
      sessionId: scope.sessionId,
      agentId: scope.agentId,
    };
    const frame: IpcFrame =
      source.kind === 'stream'
        ? { ...base, event: source.name }
        : { ...base, service: source.service, event: source.event };
    void this.ready.then(
      () => {
        this.send(frame);
      },
      (error: unknown) => {
        // The handshake never completed, so the frame was never sent: report
        // the failure once instead of leaving the listener waiting forever.
        this.failListens(error instanceof Error ? error : new Error(String(error)));
      },
    );
    return {
      dispose: () => {
        if (!this.listens.delete(id)) return;
        void this.ready.then(
          () => {
            this.send({ type: 'unlisten', id });
          },
          () => {
            // Nothing was registered on the wire; the failure is reported by
            // the `listen` handler above.
          },
        );
      },
    };
  }

  close(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.closed = true;
    this.failAll(new Error('ipc closed'));
    this.socket.end();
    return Promise.resolve();
  }

  // -------------------------------------------------------------------------

  private nextId(): string {
    this.seq += 1;
    return `${this.idPrefix}_${this.seq}`;
  }

  private onFrame(frame: IpcFrame): void {
    const id = typeof frame.id === 'string' ? frame.id : '';
    switch (frame.type) {
      case 'ready':
        return;
      case 'result': {
        const p = this.take(id);
        p?.resolve(frame.data);
        return;
      }
      case 'error': {
        const error = new RPCError(
          typeof frame.code === 'number' ? frame.code : 50001,
          frame.msg ?? 'error',
          frame.data,
        );
        const p = this.take(id);
        if (p !== undefined) {
          p.reject(error);
          return;
        }
        const sub = this.listens.get(id);
        if (sub !== undefined) {
          this.listens.delete(id);
          sub.onError?.(error);
        }
        return;
      }
      case 'listen_result':
        return;
      case 'event': {
        this.listens.get(id)?.handler(frame.data);
        return;
      }
      case 'stream_data': {
        this.streams.get(id)?.push(frame.data);
        return;
      }
      case 'stream_end': {
        this.streams.get(id)?.end();
        return;
      }
      case 'stream_error': {
        const s = this.streams.get(id);
        if (s !== undefined) {
          s.error(
            new RPCError(
              typeof frame.code === 'number' ? frame.code : 50001,
              frame.msg ?? 'stream error',
            ),
          );
        }
        return;
      }
      default:
        return;
    }
  }

  private take(id: string): PendingCall | undefined {
    const p = this.pending.get(id);
    if (p !== undefined) {
      this.pending.delete(id);
      if (p.timer !== undefined) clearTimeout(p.timer);
    }
    return p;
  }

  private failAll(err: Error): void {
    for (const p of this.pending.values()) {
      if (p.timer !== undefined) clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
    for (const s of this.streams.values()) {
      s.error(err);
    }
    this.streams.clear();
    this.failListens(err);
  }

  /**
   * Deliver a terminal failure to every pending listener. A listener whose
   * subscription never made it to the wire would otherwise stay silent while
   * `ready` is rejected — the same failure the memory transport reports
   * through `onError`.
   */
  private failListens(error: Error): void {
    for (const entry of this.listens.values()) {
      entry.onError?.(error);
    }
    this.listens.clear();
  }

  private send(frame: IpcFrame): void {
    if (this.closed || this.socket.destroyed) return;
    try {
      this.socket.write(encodeFrame(frame));
    } catch {
      // best-effort; the close handler handles teardown
    }
  }
}
