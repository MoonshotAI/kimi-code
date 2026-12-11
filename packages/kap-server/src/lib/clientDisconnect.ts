import type { ServerResponse } from 'node:http';

export async function withClientDisconnectSignal<T>(
  reply: unknown,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const { raw } = reply as { raw: ServerResponse };
  const disconnect = new AbortController();
  const onClose = (): void => {
    if (raw.writableFinished) return;
    disconnect.abort();
  };
  raw.once('close', onClose);
  try {
    return await run(disconnect.signal);
  } finally {
    raw.off('close', onClose);
  }
}
