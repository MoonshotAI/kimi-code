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

export function ignoreDeadTerminalErrorsUntilExit(streams: readonly EventEmitter[]): void {
  for (const stream of streams) {
    if (exitGuardedStreams.has(stream)) continue;
    exitGuardedStreams.add(stream);
    stream.on('error', (error: unknown) => {
      if (isDeadTerminalError(error)) return;
      if (stream.listenerCount('error') === 1) throw error;
    });
  }
}
