import type { ServerResponse } from 'node:http';

const serverShutdownSignals = new WeakMap<object, AbortSignal>();

export const SERVER_SHUTTING_DOWN_MESSAGE = 'Server is shutting down';

export interface RequestAbortControl {
  readonly signal: AbortSignal;
  readonly clientDisconnected: () => boolean;
  readonly serverShuttingDown: () => boolean;
  readonly dispose: () => void;
}

export function bindServerShutdownSignal(raw: object, signal: AbortSignal): void {
  serverShutdownSignals.set(raw, signal);
}

export function serverShutdownSignalOf(raw: object | undefined): AbortSignal | undefined {
  return raw === undefined ? undefined : serverShutdownSignals.get(raw);
}

export function createRequestAbortControl(reply: unknown): RequestAbortControl {
  const raw = (reply as { raw?: ServerResponse } | undefined)?.raw;
  const shutdown = serverShutdownSignalOf(raw);
  const controller = new AbortController();
  let disconnected = raw !== undefined && raw.destroyed && !raw.writableFinished;
  const onClose = (): void => {
    if (raw?.writableFinished === true) return;
    disconnected = true;
    controller.abort();
  };
  const onShutdown = (): void => {
    controller.abort(shutdown?.reason);
  };
  if (raw !== undefined && typeof raw.once === 'function') {
    raw.once('close', onClose);
  }
  shutdown?.addEventListener('abort', onShutdown, { once: true });
  if (disconnected) {
    controller.abort();
  } else if (shutdown?.aborted === true) {
    controller.abort(shutdown.reason);
  }
  return {
    signal: controller.signal,
    clientDisconnected: () =>
      disconnected || (raw !== undefined && raw.destroyed && !raw.writableFinished),
    serverShuttingDown: () => shutdown?.aborted === true,
    dispose: () => {
      if (raw !== undefined && typeof raw.off === 'function') {
        raw.off('close', onClose);
      }
      shutdown?.removeEventListener('abort', onShutdown);
    },
  };
}

export async function withClientDisconnectSignal<T>(
  reply: unknown,
  run: (signal: AbortSignal, control: RequestAbortControl) => Promise<T>,
): Promise<T> {
  const control = createRequestAbortControl(reply);
  try {
    return await run(control.signal, control);
  } finally {
    control.dispose();
  }
}
