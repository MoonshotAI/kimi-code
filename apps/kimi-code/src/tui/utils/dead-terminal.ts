import type { EventEmitter } from 'node:events';

const DEAD_TERMINAL_ERROR_CODES = new Set<string>(['EIO', 'EPIPE', 'ENOTCONN']);

const exitGuardedStreams = new WeakSet<EventEmitter>();

export function isDeadTerminalError(error: unknown): boolean {
  if (error === null || typeof error !== 'object' || !('code' in error)) {
    return false;
  }
  const code = (error as NodeJS.ErrnoException).code;
  return code !== undefined && DEAD_TERMINAL_ERROR_CODES.has(code);
}

export function ignoreDeadTerminalErrorsDuringExit(streams: readonly EventEmitter[]): () => void {
  const disposers: Array<() => void> = [];
  for (const stream of streams) {
    if (exitGuardedStreams.has(stream)) continue;
    exitGuardedStreams.add(stream);
    const listener = (error: unknown): void => {
      if (isDeadTerminalError(error)) return;
      if (stream.listenerCount('error') === 1) throw error;
    };
    stream.on('error', listener);
    disposers.push(() => {
      stream.off('error', listener);
      exitGuardedStreams.delete(stream);
    });
  }
  return () => {
    for (const dispose of disposers.splice(0)) dispose();
  };
}
