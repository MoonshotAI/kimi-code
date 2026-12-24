import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { logsDirMock, trackDesktopEventMock, removeFailure } = vi.hoisted(() => ({
  logsDirMock: vi.fn((): string => ''),
  trackDesktopEventMock: vi.fn(),
  removeFailure: { error: undefined as Error | undefined },
}));

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return {
    ...fs,
    rmSync: (...args: Parameters<typeof fs.rmSync>) => {
      if (removeFailure.error !== undefined) throw removeFailure.error;
      fs.rmSync(...args);
    },
  };
});

vi.mock('../../../src/main/diagnostics/log', () => ({ logsDir: logsDirMock, launchChannel: () => 'canary' }));
vi.mock('../../../src/main/diagnostics/track', () => ({ trackDesktopEvent: trackDesktopEventMock }));

import { reportEngineExit, reportHeldEngineExit } from '../../../src/main/diagnostics/engine-exit-report';

const RESTARTING = { reason: 'crashed', exit_code: 1, uptime_ms: 4_000, restart_count: 2, will_restart: true };
const GAVE_UP = { reason: 'oom', exit_code: 134, uptime_ms: 900, restart_count: 5, will_restart: false, working_set_bytes: 512_000_000 };

describe('engine exit reports', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'kimi-engine-exit-'));
    logsDirMock.mockReturnValue(join(root, 'logs'));
    trackDesktopEventMock.mockReset();
  });

  afterEach(() => {
    removeFailure.error = undefined;
    rmSync(root, { recursive: true, force: true });
  });

  it('sends the exit at once while the engine is about to restart', () => {
    reportEngineExit(RESTARTING);

    expect(trackDesktopEventMock.mock.calls).toEqual([['engine_process_exit', RESTARTING]]);
  });

  it('holds the exit that ends the restarts until the next engine can send it, and sends it once', () => {
    reportEngineExit(GAVE_UP);
    expect(trackDesktopEventMock).toHaveBeenCalledTimes(0);

    reportHeldEngineExit();
    reportHeldEngineExit();

    expect(trackDesktopEventMock.mock.calls).toEqual([['engine_process_exit', GAVE_UP]]);
  });

  it('sends a held exit after the app itself was restarted', async () => {
    reportEngineExit(GAVE_UP);
    vi.resetModules();
    const afterRestart = await import('../../../src/main/diagnostics/engine-exit-report');

    afterRestart.reportHeldEngineExit();

    expect(trackDesktopEventMock.mock.calls).toEqual([['engine_process_exit', GAVE_UP]]);
  });

  it('waits to send a held exit while its file cannot be removed', () => {
    reportEngineExit(GAVE_UP);
    removeFailure.error = Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });

    reportHeldEngineExit();
    expect(trackDesktopEventMock).toHaveBeenCalledTimes(0);
    removeFailure.error = undefined;
    reportHeldEngineExit();

    expect(trackDesktopEventMock.mock.calls).toEqual([['engine_process_exit', GAVE_UP]]);
  });

  it('drops a held file that is not an engine exit', () => {
    reportEngineExit(GAVE_UP);
    writeFileSync(join(root, 'logs', 'desktop-engine-exit-canary.json'), '{"reason":"oom"}');

    reportHeldEngineExit();
    reportEngineExit(RESTARTING);
    reportHeldEngineExit();

    expect(trackDesktopEventMock.mock.calls).toEqual([['engine_process_exit', RESTARTING]]);
  });
});
