import { app } from 'electron';
import { log } from '../diagnostics/log';
import { extractDeepLink } from './deep-link';
import { markCleanExit } from './launch-state';
import { restoreRuntimeEnvironmentForRelaunch } from './runtime-environment';

const BEFORE_RESTART_TIMEOUT_MS = 2_000;

export async function runBeforeRestart(
  beforeRestart: (() => Promise<void>) | undefined,
  label = 'pre-restart',
): Promise<void> {
  if (beforeRestart === undefined) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const cleanup = Promise.resolve()
    .then(beforeRestart)
    .then(
      () => 'done' as const,
      (error: unknown) => {
        if (!timedOut) {
          log.warn(
            `[kimi-desktop] ${label} cleanup failed (${error instanceof Error ? error.message : String(error)})`,
          );
        }
        return 'failed' as const;
      },
    );
  try {
    const outcome = await Promise.race([
      cleanup,
      new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => {
          timedOut = true;
          resolve('timeout');
        }, BEFORE_RESTART_TIMEOUT_MS);
        timer.unref?.();
      }),
    ]);
    if (outcome === 'timeout') {
      log.warn(`[kimi-desktop] ${label} cleanup timed out after ${BEFORE_RESTART_TIMEOUT_MS} ms`);
    }
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function scheduleDesktopRelaunch(): void {
  restoreRuntimeEnvironmentForRelaunch();
  setImmediate(() => {
    markCleanExit();
    const filteredArgs = process.argv
      .slice(1)
      .filter((arg) => arg !== '--no-pr-preview' && extractDeepLink([arg]) === undefined);
    app.relaunch({ args: filteredArgs });
    app.exit(0);
  });
}
