export const ENGINE_RPC_PROTOCOL_VERSION = 1;

export interface RpcPort {
  postMessage(message: unknown): void;
  onMessage(listener: (message: unknown) => void): () => void;
  onClose(listener: () => void): () => void;
  close(): void;
}

export interface RpcSide {
  readonly requests: Record<string, (...args: never[]) => Promise<unknown>>;
  readonly notifications: Record<string, (...args: never[]) => void>;
}

type Args<F> = F extends (...args: infer A) => unknown ? A : never;
type Result<F> = F extends (...args: never[]) => Promise<infer R> ? R : never;

export interface RpcHandlers<Local extends RpcSide> {
  readonly requests: { readonly [K in keyof Local['requests']]: (signal: AbortSignal, ...args: Args<Local['requests'][K]>) => Promise<Result<Local['requests'][K]>> | Result<Local['requests'][K]> };
  readonly notifications: { readonly [K in keyof Local['notifications']]: (...args: Args<Local['notifications'][K]>) => void };
}

export interface RpcEndpoint<Remote extends RpcSide> {
  request<K extends keyof Remote['requests'] & string>(method: K, args: Args<Remote['requests'][K]>, signal?: AbortSignal): Promise<Result<Remote['requests'][K]>>;
  notify<K extends keyof Remote['notifications'] & string>(method: K, ...args: Args<Remote['notifications'][K]>): void;
  onDidClose(listener: (error: Error) => void): () => void;
  close(): void;
}

interface SerializedError {
  readonly name: string;
  readonly message: string;
  readonly code?: string;
  readonly stack?: string;
}

type Frame =
  | { readonly t: 'hello'; readonly version: number }
  | { readonly t: 'req'; readonly id: number; readonly method: string; readonly args: readonly unknown[] }
  | { readonly t: 'res'; readonly id: number; readonly ok: true; readonly value: unknown }
  | { readonly t: 'res'; readonly id: number; readonly ok: false; readonly error: SerializedError }
  | { readonly t: 'cancel'; readonly id: number }
  | { readonly t: 'note'; readonly method: string; readonly args: readonly unknown[] };

export class RpcClosedError extends Error {
  constructor(message = 'The engine connection is closed') {
    super(message);
    this.name = 'RpcClosedError';
  }
}

export class RpcRemoteError extends Error {
  readonly code: string | undefined;

  constructor(error: SerializedError) {
    super(error.message);
    this.name = error.name;
    this.code = error.code;
    if (error.stack !== undefined) this.stack = error.stack;
  }
}

function serializeError(error: unknown): SerializedError {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return {
      name: error.name,
      message: error.message,
      ...(typeof code === 'string' ? { code } : {}),
      ...(error.stack === undefined ? {} : { stack: error.stack }),
    };
  }
  return { name: 'Error', message: describeThrown(error) };
}

function describeThrown(value: unknown): string {
  try {
    return String(value);
  } catch {
    return Object.prototype.toString.call(value);
  }
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new DOMException('The operation was aborted.', 'AbortError');
}

function isFrame(value: unknown): value is Frame {
  return typeof value === 'object' && value !== null && typeof (value as { t?: unknown }).t === 'string';
}

export function createRpcEndpoint<Local extends RpcSide, Remote extends RpcSide>(
  port: RpcPort,
  handlers: RpcHandlers<Local>,
  onError: (error: unknown) => void,
  version: number = ENGINE_RPC_PROTOCOL_VERSION,
): RpcEndpoint<Remote> {
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  const running = new Map<number, AbortController>();
  const closeListeners = new Set<(error: Error) => void>();
  let nextId = 1;
  let closedWith: Error | undefined;

  const send = (frame: Frame): void => {
    if (closedWith === undefined) port.postMessage(frame);
  };

  const isolate = (run: () => void): void => {
    try {
      run();
    } catch (error) {
      onError(error);
    }
  };

  const shutdown = (error: Error): void => {
    if (closedWith !== undefined) return;
    closedWith = error;
    unsubscribeMessage();
    unsubscribeClose();
    for (const call of pending.values()) call.reject(error);
    pending.clear();
    for (const controller of running.values()) controller.abort(error);
    running.clear();
    for (const listener of Array.from(closeListeners)) isolate(() => listener(error));
    closeListeners.clear();
    port.close();
  };

  const runRequest = (id: number, method: string, args: readonly unknown[]): void => {
    const handler = (handlers.requests as Record<string, ((signal: AbortSignal, ...args: unknown[]) => unknown) | undefined>)[method];
    if (handler === undefined) {
      send({ t: 'res', id, ok: false, error: { name: 'RpcMethodNotFoundError', message: `Unknown engine RPC method: ${method}` } });
      return;
    }
    const controller = new AbortController();
    running.set(id, controller);
    void Promise.resolve()
      .then(() => handler(controller.signal, ...args))
      .then(
        (value): Frame => ({ t: 'res', id, ok: true, value }),
        (error: unknown): Frame => ({ t: 'res', id, ok: false, error: serializeError(error) }),
      )
      .then((frame) => {
        if (!running.delete(id)) return;
        try {
          send(frame);
        } catch (error) {
          send({ t: 'res', id, ok: false, error: serializeError(error) });
        }
      })
      .catch((error: unknown) => {
        onError(error);
        shutdown(new RpcClosedError());
      });
  };

  const receive = (message: unknown): void => {
    if (!isFrame(message)) return;
    switch (message.t) {
      case 'hello':
        if (message.version !== version) {
          shutdown(new RpcClosedError(`Engine RPC protocol ${message.version} does not match ${version}`));
        }
        return;
      case 'req':
        runRequest(message.id, message.method, message.args);
        return;
      case 'cancel': {
        const controller = running.get(message.id);
        running.delete(message.id);
        controller?.abort(new DOMException('The operation was aborted.', 'AbortError'));
        return;
      }
      case 'res': {
        const call = pending.get(message.id);
        if (call === undefined) return;
        pending.delete(message.id);
        if (message.ok) call.resolve(message.value);
        else call.reject(new RpcRemoteError(message.error));
        return;
      }
      case 'note': {
        const listener = (handlers.notifications as Record<string, ((...args: unknown[]) => void) | undefined>)[message.method];
        if (listener !== undefined) isolate(() => listener(...message.args));
        return;
      }
    }
  };

  const unsubscribeMessage = port.onMessage(receive);
  const unsubscribeClose = port.onClose(() => shutdown(new RpcClosedError()));
  send({ t: 'hello', version });

  return {
    request: (method, args, signal) => {
      if (closedWith !== undefined) return Promise.reject(closedWith);
      if (signal?.aborted === true) return Promise.reject(abortReason(signal));
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const onAbort = (): void => {
          if (signal === undefined || !pending.delete(id)) return;
          send({ t: 'cancel', id });
          reject(abortReason(signal));
        };
        pending.set(id, {
          resolve: (value) => {
            signal?.removeEventListener('abort', onAbort);
            resolve(value as never);
          },
          reject: (error) => {
            signal?.removeEventListener('abort', onAbort);
            reject(error);
          },
        });
        signal?.addEventListener('abort', onAbort, { once: true });
        try {
          send({ t: 'req', id, method, args });
        } catch (error) {
          pending.delete(id);
          signal?.removeEventListener('abort', onAbort);
          reject(error as Error);
        }
      });
    },
    notify: (method, ...args) => {
      send({ t: 'note', method, args });
    },
    onDidClose: (listener) => {
      if (closedWith !== undefined) {
        const error = closedWith;
        isolate(() => listener(error));
        return () => {};
      }
      closeListeners.add(listener);
      return () => { closeListeners.delete(listener); };
    },
    close: () => shutdown(new RpcClosedError()),
  };
}

interface NodeMessagePortLike {
  postMessage(message: unknown): void;
  on(event: 'message', listener: (message: unknown) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
  off(event: 'message', listener: (message: unknown) => void): unknown;
  off(event: 'close', listener: () => void): unknown;
  close(): void;
}

export function nodeMessagePort(port: NodeMessagePortLike): RpcPort {
  return {
    postMessage: (message) => port.postMessage(message),
    onMessage: (listener) => {
      port.on('message', listener);
      return () => { port.off('message', listener); };
    },
    onClose: (listener) => {
      port.on('close', listener);
      return () => { port.off('close', listener); };
    },
    close: () => port.close(),
  };
}

interface ParentPortLike {
  postMessage(message: unknown): void;
  on(event: 'message', listener: (event: { data: unknown }) => void): unknown;
  off(event: 'message', listener: (event: { data: unknown }) => void): unknown;
}

export function utilityParentPort(port: ParentPortLike): RpcPort {
  return {
    postMessage: (message) => port.postMessage(message),
    onMessage: (listener) => {
      const onMessage = (event: { data: unknown }): void => listener(event.data);
      port.on('message', onMessage);
      return () => { port.off('message', onMessage); };
    },
    onClose: () => () => {},
    close: () => {},
  };
}
