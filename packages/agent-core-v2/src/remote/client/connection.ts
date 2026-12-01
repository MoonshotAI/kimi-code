import type { IHostTimerHandle, IHostTimers } from '#/os/interface/hostTimers';
import { encodeFrame, LineFrameDecoder } from '#/remote/protocol/codec';
import type { ConnectionCloseInfo, ExecChannel } from '#/remote/protocol/channel';
import { ConnectionClosedError, RequestTimeoutError, RpcError, RpcErrorCode } from '#/remote/protocol/errors';
import {
  classifyMessage,
  isErrorResponse,
  isNotification,
  isRequest,
  isResponse,
  ProtocolViolationError,
  type RequestId,
} from '#/remote/protocol/messages';
import {
  compareVersions,
  INITIALIZE_METHOD,
  MIN_EXECUTOR_VERSION,
  PING_METHOD,
  PROCESS_WRITE_METHOD,
  SERVER_NOTIFICATION_METHODS,
  type InitializeResult,
  type RemoteEnvironmentInfo,
} from '#/remote/protocol/methods';
import type { BytePipe } from './execBridge';

export const DEFAULT_INITIALIZE_TIMEOUT_MS = 10_000;
export const DEFAULT_REQUEST_CALL_TIMEOUT_MS = 60_000;
export const DEFAULT_PROCESS_WRITE_TIMEOUT_MS = 60_000;
export const DEFAULT_LIVENESS_INTERVAL_MS = 30_000;
export const DEFAULT_LIVENESS_TIMEOUT_MS = 10_000;

export interface ConnectOptions {
  readonly clientName: string;
  readonly clientVersion: string;
  readonly minExecutorVersion?: string;
  readonly initializeTimeoutMs?: number;
  readonly requestCallTimeoutMs?: number;
  readonly processWriteTimeoutMs?: number;
  readonly livenessIntervalMs?: number;
  readonly livenessTimeoutMs?: number;
  readonly handshakeTimers?: IHostTimers;
}

const SYSTEM_HANDSHAKE_TIMERS: IHostTimers = {
  _serviceBrand: undefined,
  setClampedTimeout: (callback, timeoutMs) => globalThis.setTimeout(callback, timeoutMs),
  setTimeout: (callback, timeoutMs) => globalThis.setTimeout(callback, timeoutMs),
  clearTimeout: (handle) => {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  },
};

export type HandshakeErrorKind = 'timeout' | 'executor-exit' | 'incompatible' | 'authentication';

export interface HandshakeErrorDetails {
  readonly kind?: HandshakeErrorKind;
  readonly exitCode?: number | null;
  readonly executorVersion?: string;
  readonly minExecutorVersion?: string;
  readonly cause?: unknown;
}

export class HandshakeError extends Error {
  readonly kind?: HandshakeErrorKind;
  readonly exitCode?: number | null;
  readonly executorVersion?: string;
  readonly minExecutorVersion?: string;

  constructor(message: string, details: HandshakeErrorDetails = {}) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause });
    this.name = 'HandshakeError';
    this.kind = details.kind;
    this.exitCode = details.exitCode;
    this.executorVersion = details.executorVersion;
    this.minExecutorVersion = details.minExecutorVersion;
  }
}

type PendingCall = {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer?: NodeJS.Timeout;
};

export class RemoteExecConnection implements ExecChannel {
  private readonly decoder = new LineFrameDecoder();
  private readonly pending = new Map<RequestId, PendingCall>();
  private readonly notificationHandlers = new Map<string, Set<(params: unknown) => void>>();
  private readonly closeListeners = new Set<(info: ConnectionCloseInfo) => void>();
  private nextId = 1;
  private state: 'handshake' | 'ready' | 'closed' = 'handshake';
  private handshakeComplete = false;
  private handshakeTimer: IHostTimerHandle | undefined;
  private handshakeTimers: IHostTimers = SYSTEM_HANDSHAKE_TIMERS;
  private requestCallTimeoutMs = DEFAULT_REQUEST_CALL_TIMEOUT_MS;
  private processWriteTimeoutMs = DEFAULT_PROCESS_WRITE_TIMEOUT_MS;
  private closeInfo: ConnectionCloseInfo | undefined;
  private livenessIntervalMs = DEFAULT_LIVENESS_INTERVAL_MS;
  private livenessTimeoutMs = DEFAULT_LIVENESS_TIMEOUT_MS;
  private livenessTimer: NodeJS.Timeout | undefined;
  private pongTimer: NodeJS.Timeout | undefined;
  private pingInFlight = false;
  private lastInboundAt = Date.now();

  private constructor(private readonly pipe: BytePipe) {}

  static async connect(pipe: BytePipe, options: ConnectOptions): Promise<RemoteExecConnection> {
    const connection = new RemoteExecConnection(pipe);
    return connection.handshake(options);
  }

  get environment(): RemoteEnvironmentInfo {
    return this.environmentValue;
  }

  get executorVersion(): string {
    return this.executorVersionValue;
  }

  get closed(): boolean {
    return this.state === 'closed';
  }

  get closeReason(): ConnectionCloseInfo | undefined {
    return this.closeInfo;
  }

  private environmentValue!: RemoteEnvironmentInfo;
  private executorVersionValue!: string;

  private handshake(options: ConnectOptions): Promise<RemoteExecConnection> {
    return new Promise<RemoteExecConnection>((resolve, reject) => {
      const timeoutMs = options.initializeTimeoutMs ?? DEFAULT_INITIALIZE_TIMEOUT_MS;
      this.requestCallTimeoutMs = options.requestCallTimeoutMs ?? DEFAULT_REQUEST_CALL_TIMEOUT_MS;
      this.processWriteTimeoutMs =
        options.processWriteTimeoutMs ?? DEFAULT_PROCESS_WRITE_TIMEOUT_MS;
      this.livenessIntervalMs = options.livenessIntervalMs ?? DEFAULT_LIVENESS_INTERVAL_MS;
      this.livenessTimeoutMs = options.livenessTimeoutMs ?? DEFAULT_LIVENESS_TIMEOUT_MS;
      this.handshakeTimers = options.handshakeTimers ?? SYSTEM_HANDSHAKE_TIMERS;
      this.handshakeTimer = this.handshakeTimers.setTimeout(() => {
        this.fail(new HandshakeError(`initialize timed out after ${timeoutMs}ms`, { kind: 'timeout' }));
      }, timeoutMs);
      this.handshakeTimer.unref?.();

      this.pipe.onData((chunk) => {
        this.onData(chunk);
      });
      this.pipe.onEnd(() => {
        this.onPipeEnd();
      });
      this.pipe.onError((error) => {
        this.fail(new ConnectionClosedError(`pipe error: ${error.message}`), 'pipe_error');
      });

      this.onHandshakeResponse = (error) => {
        if (error !== undefined) {
          reject(error);
          return;
        }
        const gate = this.gateEnvironment(options.minExecutorVersion ?? MIN_EXECUTOR_VERSION);
        if (gate !== undefined) {
          this.teardown();
          reject(gate);
          return;
        }
        this.state = 'ready';
        this.startLiveness();
        resolve(this);
      };

      const id = this.nextId++;
      this.pending.set(id, {
        resolve: (result) => {
          this.onInitializeResult(result as InitializeResult);
        },
        reject: (error: Error) => {

          this.onHandshakeResponse(error);
          this.teardown();
        },
      });
      try {
        this.pipe.write(
          encodeFrame({
            id,
            method: INITIALIZE_METHOD,
            params: { clientName: options.clientName, clientVersion: options.clientVersion },
          }),
        );
      } catch (error) {
        this.pending.delete(id);
        if (this.handshakeTimer !== undefined) {
          this.handshakeTimers.clearTimeout(this.handshakeTimer);
          this.handshakeTimer = undefined;
        }
        this.teardown();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private onHandshakeResponse: (error?: Error) => void = () => {};

  private onInitializeResult(result: InitializeResult): void {
    if (this.handshakeTimer !== undefined) {
      this.handshakeTimers.clearTimeout(this.handshakeTimer);
      this.handshakeTimer = undefined;
    }
    const parsed = this.validateInitializeResult(result);
    if (parsed instanceof Error) {
      this.onHandshakeResponse(parsed);
      this.teardown();
      return;
    }
    this.executorVersionValue = parsed.executorVersion;
    this.environmentValue = parsed.environment;
    this.handshakeComplete = true;
    this.onHandshakeResponse(undefined);
  }

  private validateInitializeResult(result: InitializeResult): InitializeResult | Error {
    if (result === null || typeof result !== 'object') {
      return new HandshakeError('initialize response must be an object');
    }
    if (typeof result.executorVersion !== 'string' || result.executorVersion.length === 0) {
      return new HandshakeError('initialize response must carry executorVersion');
    }
    const environment = result.environment;
    if (environment === null || typeof environment !== 'object') {
      return new HandshakeError('initialize response must carry an environment object');
    }
    for (const field of [
      'osKind',
      'osArch',
      'osVersion',
      'shellName',
      'shellPath',
      'pathClass',
      'homeDir',
      'cwd',
      'tempDir',
    ] as const) {
      if (typeof environment[field] !== 'string' || environment[field].length === 0) {
        return new HandshakeError(`environment.${field} must be a non-empty string`);
      }
    }
    return result;
  }

  private gateEnvironment(minExecutorVersion: string): Error | undefined {
    if (compareVersions(this.executorVersionValue, minExecutorVersion) < 0) {
      return new HandshakeError(
        `executor version ${this.executorVersionValue} is below the minimum ${minExecutorVersion}; upgrade the remote executor (kimi exec-server) and retry`,
        {
          kind: 'incompatible',
          executorVersion: this.executorVersionValue,
          minExecutorVersion,
        },
      );
    }
    if (this.environmentValue.pathClass !== 'posix' && this.environmentValue.pathClass !== 'win32') {
      return new HandshakeError(
        `executor environment ${this.environmentValue.osKind} has unsupported path class ${this.environmentValue.pathClass}`,
        { kind: 'incompatible' },
      );
    }
    if (this.environmentValue.pathClass === 'win32' && this.environmentValue.windowsProcessLifecycle !== true) {
      return new HandshakeError(
        'Windows executor does not support the required process lifecycle; upgrade the remote executor (kimi exec-server) and retry',
        { kind: 'incompatible' },
      );
    }
    return undefined;
  }

  call(method: string, params?: unknown): Promise<unknown> {
    if (this.state !== 'ready') {
      return Promise.reject(
        new ConnectionClosedError(
          this.closeInfo === undefined
            ? 'connection is not ready'
            : `connection is closed: ${this.closeInfo.reason}`,
        ),
      );
    }
    const id = this.nextId++;
    let frame: Uint8Array;
    try {
      frame = encodeFrame({ id, method, params });
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    return new Promise<unknown>((resolve, reject) => {
      const pending: PendingCall = { resolve, reject };
      const timeoutMs =
        method === PROCESS_WRITE_METHOD ? this.processWriteTimeoutMs : this.requestCallTimeoutMs;
      pending.timer = setTimeout(() => {
        this.expireRequest(id, method, timeoutMs);
      }, timeoutMs);
      pending.timer.unref?.();
      this.pending.set(id, pending);
      try {
        this.pipe.write(frame);
      } catch (error) {
        this.pending.delete(id);
        if (pending.timer !== undefined) clearTimeout(pending.timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  notify(method: string, params?: unknown): void {
    if (this.state !== 'ready') return;
    let frame: Uint8Array;
    try {
      frame = encodeFrame({ method, params });
    } catch (error) {
      this.fail(error instanceof Error ? error : new ProtocolViolationError(String(error)));
      return;
    }
    try {
      this.pipe.write(frame);
    } catch (error) {
      this.fail(
        new ConnectionClosedError(`pipe error: ${error instanceof Error ? error.message : String(error)}`),
        'pipe_error',
      );
    }
  }

  onNotification(method: string, handler: (params: unknown) => void): () => void {
    let handlers = this.notificationHandlers.get(method);
    if (handlers === undefined) {
      handlers = new Set();
      this.notificationHandlers.set(method, handlers);
    }
    handlers.add(handler);
    return () => {
      handlers.delete(handler);
    };
  }

  onDidClose(listener: (info: ConnectionCloseInfo) => void): void {
    if (this.closeInfo !== undefined) {
      listener(this.closeInfo);
      return;
    }
    this.closeListeners.add(listener);
  }

  close(): void {
    this.fail(new ConnectionClosedError('connection closed by client'), 'client_closed');
  }

  private startLiveness(): void {
    this.livenessTimer = setInterval(() => {
      this.onLivenessTick();
    }, this.livenessIntervalMs);
    this.livenessTimer.unref?.();
  }

  private stopLiveness(): void {
    if (this.livenessTimer !== undefined) {
      clearInterval(this.livenessTimer);
      this.livenessTimer = undefined;
    }
    if (this.pongTimer !== undefined) {
      clearTimeout(this.pongTimer);
      this.pongTimer = undefined;
    }
    this.pingInFlight = false;
  }

  private onLivenessTick(): void {
    if (this.state !== 'ready' || this.pingInFlight) return;
    if (Date.now() - this.lastInboundAt < this.livenessIntervalMs) return;
    this.pingInFlight = true;
    this.pongTimer = setTimeout(() => {
      this.fail(
        new ConnectionClosedError(`liveness ping timed out after ${this.livenessTimeoutMs}ms`),
        'liveness',
      );
    }, this.livenessTimeoutMs);
    this.pongTimer.unref?.();
    this.call(PING_METHOD).then(
      () => {
        this.settlePing();
      },
      (error: unknown) => {
        if (error instanceof RpcError && error.code === RpcErrorCode.MethodNotFound) {
          this.stopLiveness();
          return;
        }
        this.settlePing();
      },
    );
  }

  private settlePing(): void {
    if (this.pongTimer !== undefined) {
      clearTimeout(this.pongTimer);
      this.pongTimer = undefined;
    }
    this.pingInFlight = false;
  }

  private onData(chunk: Uint8Array): void {
    if (this.closed) return;
    this.lastInboundAt = Date.now();
    let frames: unknown[];
    try {
      frames = this.decoder.push(chunk);
    } catch (error) {
      this.fail(error instanceof Error ? error : new ProtocolViolationError(String(error)));
      return;
    }
    for (const frame of frames) {
      if (this.closed) return;
      this.onFrame(frame);
    }
  }

  private onFrame(frame: unknown): void {
    let message;
    try {
      message = classifyMessage(frame);
    } catch (error) {
      this.fail(error instanceof Error ? error : new ProtocolViolationError(String(error)));
      return;
    }
    if (isResponse(message) || isErrorResponse(message)) {
      const pending = this.pending.get(message.id);
      if (pending === undefined) {
        return;
      }
      this.pending.delete(message.id);
      if (pending.timer !== undefined) clearTimeout(pending.timer);
      if (isResponse(message)) {
        pending.resolve(message.result);
      } else {
        pending.reject(RpcError.fromErrorBody(message.error));
      }
      return;
    }
    if (!this.handshakeComplete) {
      this.fail(new ProtocolViolationError('received a message before the initialize response'));
      return;
    }
    if (isRequest(message)) {
      this.fail(new ProtocolViolationError(`unexpected server request ${message.method}`));
      return;
    }
    if (isNotification(message)) {
      if (!SERVER_NOTIFICATION_METHODS.has(message.method)) {
        this.fail(new ProtocolViolationError(`unknown notification ${message.method}`));
        return;
      }
      const handlers = this.notificationHandlers.get(message.method);
      if (handlers !== undefined) {
        for (const handler of handlers) {
          try {
            handler(message.params);
          } catch {

          }
        }
      }
      return;
    }
  }

  private expireRequest(id: RequestId, method: string, timeoutMs: number): void {
    const pending = this.pending.get(id);
    if (pending === undefined) return;
    this.pending.delete(id);
    pending.reject(new RequestTimeoutError(method, timeoutMs));
  }

  private onPipeEnd(): void {
    this.fail(new ConnectionClosedError('pipe ended'), 'eof');
  }

  private fail(error: Error, kind: ConnectionCloseInfo['kind'] = error instanceof ProtocolViolationError ? 'protocol_error' : 'other'): void {
    if (this.state === 'closed') return;
    this.state = 'closed';
    this.closeInfo = { reason: error.message, kind };
    if (this.handshakeTimer !== undefined) {
      this.handshakeTimers.clearTimeout(this.handshakeTimer);
      this.handshakeTimer = undefined;
    }
    this.stopLiveness();
    if (!this.handshakeComplete) {
      this.onHandshakeResponse(error);
    }
    const failure = error instanceof ConnectionClosedError ? error : new ConnectionClosedError(error.message);
    for (const pending of this.pending.values()) {
      if (pending.timer !== undefined) clearTimeout(pending.timer);
      pending.reject(failure);
    }
    this.pending.clear();

    for (const listener of this.closeListeners) listener(this.closeInfo);
    this.closeListeners.clear();
    this.teardown();
  }

  private teardown(): void {
    try {
      this.pipe.end();
    } catch {
    }
  }
}
