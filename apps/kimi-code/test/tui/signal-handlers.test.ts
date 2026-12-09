import { afterEach, beforeEach, describe, expect, it, jest, spyOn } from 'bun:test';

import { KimiTUI, type KimiTUIStartupInput, type TUIState } from '#/tui/kimi-tui';

interface SignalDriver {
  state: TUIState;
  registerSignalHandlers(): void;
  unregisterSignalHandlers(): void;
  emergencyTerminalExit(): never;
  stop(): Promise<void>;
}

function makeStartupInput(): KimiTUIStartupInput {
  return {
    cliOptions: {
      session: undefined,
      continue: false,
      yolo: false,
      auto: false,
      plan: false,
      model: undefined,
      outputFormat: undefined,
      prompt: undefined,
      skillsDirs: [],
      agent: undefined,
      agentFiles: [],
      environment: undefined,
    },
    tuiConfig: {
      theme: 'dark',
      disablePasteBurst: false,
      locale: 'en',
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
      upgrade: { autoInstall: true },
      transcript: { toolCallDensity: 'compact' as const, thinking: 'grouped' as const },
      statusLine: { items: null, command: null },
    },
    version: '0.0.0-test',
    workDir: '/tmp/proj-signals',
  };
}

function makeHarness() {
  return {
    getConfig: jest.fn(async () => ({})),
    onConfigSectionChanged: jest.fn(() => jest.fn()),
    onConfigDiagnosticsChanged: jest.fn(() => jest.fn()),
    createSession: jest.fn(),
    resumeSession: jest.fn(),
    listSessions: jest.fn(async () => []),
    close: jest.fn(async () => {}),
    track: jest.fn(),
    setTelemetryContext: jest.fn(),
    getWorkspaceTrustInfo: jest.fn(async () => ({      trusted: true,
      projectRoot: '/tmp/proj-signals',
      gatedMcpServers: [],
      gatedAdditionalDirs: [],
      additionalDirSources: [],
      warnings: [],
      instructionSources: { agentsMdPaths: [], skills: [], agentProfiles: [], paths: [] },
    })),
    auth: {
      status: jest.fn(async () => ({ providers: [] })),
      login: jest.fn(),
      logout: jest.fn(),
      getManagedUsage: jest.fn(),
    },
  };
}

function makeDriver(): { driver: SignalDriver; tui: KimiTUI } {
  const tui = new KimiTUI(makeHarness() as never, makeStartupInput());
  const driver = tui as unknown as SignalDriver;
  return { driver, tui };
}

/**
 * Record which timers are armed at `delayMs` and which handles are cleared,
 * so a test can assert that a bounded wait released its timer.
 */
function recordTimersAt(delayMs: number): {
  armed: unknown[];
  cleared: unknown[];
  restore: () => void;
} {
  const realSetTimeout = globalThis.setTimeout.bind(globalThis);
  const realClearTimeout = globalThis.clearTimeout.bind(globalThis);
  const armed: unknown[] = [];
  const cleared: unknown[] = [];
  globalThis.setTimeout = ((callback: () => void, delay?: number) => {
    const handle = realSetTimeout(callback, delay);
    if (delay === delayMs) armed.push(handle);
    return handle;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((handle: unknown) => {
    cleared.push(handle);
    realClearTimeout(handle as ReturnType<typeof setTimeout>);
  }) as typeof clearTimeout;
  return {
    armed,
    cleared,
    restore: () => {
      globalThis.setTimeout = realSetTimeout;
      globalThis.clearTimeout = realClearTimeout;
    },
  };
}

// Capture handlers via process.prependListener spy so we can invoke them
// directly without going through `process.emit`. Routing through emit also
// fires unrelated listeners that vitest installs on its worker process, and
// those listeners exit the worker.
interface CapturedHandlers {
  signalHandlers: Map<NodeJS.Signals, (...args: unknown[]) => void>;
  stdoutErrorHandler?: (error: Error) => void;
  stderrErrorHandler?: (error: Error) => void;
  restore: () => void;
}

function captureHandlers(driver: SignalDriver): CapturedHandlers {
  const signalHandlers = new Map<NodeJS.Signals, (...args: unknown[]) => void>();
  // The Node typings give `process.prependListener` a long list of overloads
  // (one per signal). We bypass that by typing the spy through `unknown`.
  const prependSpy = jest.spyOn(process, 'prependListener');
  (prependSpy as unknown as { mockImplementation: (fn: unknown) => unknown }).mockImplementation(
    (event: string | symbol, listener: (...args: unknown[]) => void): NodeJS.Process => {
      if (event === 'SIGTERM' || event === 'SIGHUP') {
        signalHandlers.set(event, listener);
      }
      return process;
    },
  );

  let stdoutErrorHandler: ((error: Error) => void) | undefined;
  let stderrErrorHandler: ((error: Error) => void) | undefined;
  const stdoutOnSpy = jest.spyOn(process.stdout, 'on');
  (stdoutOnSpy as unknown as { mockImplementation: (fn: unknown) => unknown }).mockImplementation(
    (event: string | symbol, listener: (...args: unknown[]) => void) => {
      if (event === 'error') {
        stdoutErrorHandler = listener as (error: Error) => void;
      }
      return process.stdout;
    },
  );
  const stderrOnSpy = jest.spyOn(process.stderr, 'on');
  (stderrOnSpy as unknown as { mockImplementation: (fn: unknown) => unknown }).mockImplementation(
    (event: string | symbol, listener: (...args: unknown[]) => void) => {
      if (event === 'error') {
        stderrErrorHandler = listener as (error: Error) => void;
      }
      return process.stderr;
    },
  );

  driver.registerSignalHandlers();

  return {
    signalHandlers,
    get stdoutErrorHandler() {
      return stdoutErrorHandler;
    },
    get stderrErrorHandler() {
      return stderrErrorHandler;
    },
    restore: () => {
      prependSpy.mockRestore();
      stdoutOnSpy.mockRestore();
      stderrOnSpy.mockRestore();
    },
  } as unknown as CapturedHandlers;
}

describe('KimiTUI signal handlers', () => {
  let exitSpy: ReturnType<typeof jest.spyOn>;
  let platformDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    exitSpy = spyOn(process, 'exit').mockImplementation(
      (() => undefined) as unknown as typeof process.exit,
    );
    platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  });

  afterEach(() => {
    exitSpy.mockRestore();
    if (platformDescriptor !== undefined) {
      Object.defineProperty(process, 'platform', platformDescriptor);
    }
  });

  it('emergencyTerminalExit exits with code 129', () => {
    const { driver } = makeDriver();
    driver.emergencyTerminalExit();
    expect(exitSpy).toHaveBeenCalledWith(129);
  });

  it('registers SIGTERM and SIGHUP on POSIX, only SIGTERM on Windows', () => {
    // POSIX
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    const posix = makeDriver();
    const posixCaptured = captureHandlers(posix.driver);
    expect(posixCaptured.signalHandlers.has('SIGTERM')).toBe(true);
    expect(posixCaptured.signalHandlers.has('SIGHUP')).toBe(true);
    posixCaptured.restore();
    posix.driver.unregisterSignalHandlers();

    // Windows
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    const win = makeDriver();
    const winCaptured = captureHandlers(win.driver);
    expect(winCaptured.signalHandlers.has('SIGTERM')).toBe(true);
    expect(winCaptured.signalHandlers.has('SIGHUP')).toBe(false);
    winCaptured.restore();
    win.driver.unregisterSignalHandlers();
  });

  it('SIGHUP handler calls emergencyTerminalExit (process.exit(129)) without going through stop()', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    const { driver, tui } = makeDriver();
    const stopSpy = jest.spyOn(tui, 'stop').mockResolvedValue(undefined);
    const captured = captureHandlers(driver);

    const sighup = captured.signalHandlers.get('SIGHUP');
    expect(sighup).toBeDefined();
    sighup?.();

    expect(exitSpy).toHaveBeenCalledWith(129);
    expect(stopSpy).not.toHaveBeenCalled();

    stopSpy.mockRestore();
    captured.restore();
    driver.unregisterSignalHandlers();
  });

  it('SIGTERM handler falls back to emergency exit (code 143) when stop() rejects', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    const { driver, tui } = makeDriver();
    const stopSpy = jest.spyOn(tui, 'stop').mockRejectedValue(new Error('cleanup boom'));
    const captured = captureHandlers(driver);

    const sigterm = captured.signalHandlers.get('SIGTERM');
    expect(sigterm).toBeDefined();
    sigterm?.();

    // Allow the rejected stop() promise to settle so the .catch() chain runs.
    await Promise.resolve();
    await Promise.resolve();

    // 143 = 128 + SIGTERM(15). Supervisors key off this to detect signal-driven
    // exits; we must not collapse it to the SIGHUP code (129) or to 0.
    expect(stopSpy).toHaveBeenCalledWith(143);
    expect(exitSpy).toHaveBeenCalledWith(143);
    expect(exitSpy).not.toHaveBeenCalledWith(129);
    expect(exitSpy).not.toHaveBeenCalledWith(0);

    stopSpy.mockRestore();
    captured.restore();
    driver.unregisterSignalHandlers();
  });

  it('SIGTERM handler routes through stop(143) and forces exit 143 on success', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    const { driver, tui } = makeDriver();
    // `stop()` resolving without exiting models the defensive fallback path
    // where `onExit` was not wired up. The handler must still exit 143 so
    // supervisors see signal termination.
    const stopSpy = jest.spyOn(tui, 'stop').mockResolvedValue(undefined);
    const captured = captureHandlers(driver);

    const sigterm = captured.signalHandlers.get('SIGTERM');
    expect(sigterm).toBeDefined();
    sigterm?.();

    await Promise.resolve();
    await Promise.resolve();

    expect(stopSpy).toHaveBeenCalledWith(143);
    expect(exitSpy).toHaveBeenCalledWith(143);
    expect(exitSpy).not.toHaveBeenCalledWith(0);

    stopSpy.mockRestore();
    captured.restore();
    driver.unregisterSignalHandlers();
  });

  it('SIGTERM stops without asking about the Kimi worktree it runs in', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    const harness = {
      ...makeHarness(),
      inspectWorktreeRemoval: jest.fn(),
      removeWorktree: jest.fn(),
    };
    const tui = new KimiTUI(harness as never, {
      ...makeStartupInput(),
      workDir: '/tmp/wt-signals',
      projectRoot: '/tmp/proj-signals',
      isGitRepo: true,
      worktree: { root: '/tmp/wt-signals', name: 'wt', repoRoot: '/tmp/proj-signals' },
    });
    const driver = tui as unknown as SignalDriver;
    const stopSpy = jest.spyOn(tui, 'stop').mockResolvedValue(undefined);
    const captured = captureHandlers(driver);

    captured.signalHandlers.get('SIGTERM')?.();
    await Promise.resolve();
    await Promise.resolve();

    expect(stopSpy).toHaveBeenCalledWith(143);
    expect(harness.inspectWorktreeRemoval).not.toHaveBeenCalled();
    expect(harness.removeWorktree).not.toHaveBeenCalled();
    expect(tui.worktreeExit.outcome).toBeUndefined();

    stopSpy.mockRestore();
    captured.restore();
    driver.unregisterSignalHandlers();
  });

  it('emergencyTerminalExit accepts a custom exit code', () => {
    const { driver } = makeDriver();
    (driver as unknown as { emergencyTerminalExit(code?: number): never }).emergencyTerminalExit(
      143,
    );
    expect(exitSpy).toHaveBeenCalledWith(143);
  });

  it('stdout EIO error triggers emergency exit; ENOENT does not', () => {
    const { driver } = makeDriver();
    const captured = captureHandlers(driver);

    const eio = Object.assign(new Error('write EIO'), { code: 'EIO' });
    captured.stdoutErrorHandler?.(eio);
    expect(exitSpy).toHaveBeenCalledWith(129);

    exitSpy.mockClear();
    const enoent = Object.assign(new Error('not found'), { code: 'ENOENT' });
    captured.stdoutErrorHandler?.(enoent);
    expect(exitSpy).not.toHaveBeenCalled();

    captured.restore();
    driver.unregisterSignalHandlers();
  });

  it('stderr EPIPE error triggers emergency exit', () => {
    const { driver } = makeDriver();
    const captured = captureHandlers(driver);

    const epipe = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
    captured.stderrErrorHandler?.(epipe);
    expect(exitSpy).toHaveBeenCalledWith(129);

    captured.restore();
    driver.unregisterSignalHandlers();
  });

  it('registerSignalHandlers is idempotent (second call replaces first)', () => {
    const { driver } = makeDriver();
    const beforeSigterm = process.listenerCount('SIGTERM');

    driver.registerSignalHandlers();
    driver.registerSignalHandlers();

    expect(process.listenerCount('SIGTERM')).toBe(beforeSigterm + 1);

    driver.unregisterSignalHandlers();
    expect(process.listenerCount('SIGTERM')).toBe(beforeSigterm);
  });

  it('stop() unregisters previously-installed signal handlers', async () => {
    const { driver, tui } = makeDriver();
    // Suppress real stop work for this test — focus on the cleanup contract.
    jest.spyOn(tui, 'stop').mockImplementation(async () => {
      (tui as unknown as SignalDriver).unregisterSignalHandlers();
    });
    const beforeSigterm = process.listenerCount('SIGTERM');
    driver.registerSignalHandlers();
    expect(process.listenerCount('SIGTERM')).toBe(beforeSigterm + 1);

    await tui.stop();
    expect(process.listenerCount('SIGTERM')).toBe(beforeSigterm);
  });

  it('stop() drains terminal input before stopping the UI and exiting', async () => {
    const { driver, tui } = makeDriver();
    const events: string[] = [];
    const drainInput = jest
      .spyOn(driver.state.terminal, 'drainInput')
      .mockImplementation(async () => {
        events.push('drain');
      });
    const uiStop = jest.spyOn(driver.state.ui, 'stop').mockImplementation(() => {
      events.push('ui.stop');
    });
    tui.onExit = jest.fn(async () => {
      events.push('exit');
    });

    await tui.stop();

    expect(drainInput).toHaveBeenCalledTimes(1);
    expect(uiStop).toHaveBeenCalledTimes(1);
    expect(tui.onExit).toHaveBeenCalledTimes(1);
    expect(events).toEqual(['drain', 'ui.stop', 'exit']);
  });

  it('start() unregisters signal handlers when initialization throws', async () => {
    const { tui } = makeDriver();
    // Force the very first awaited call inside start() to reject. We don't
    // care which method blows up — only that the failure surfaces and any
    // listeners we installed up front get cleaned up before the throw escapes.
    jest
      .spyOn(tui as unknown as { initMainTui(): Promise<boolean> }, 'initMainTui')
      .mockRejectedValue(new Error('init boom'));
    // Stub state.ui.stop so the failure-path cleanup does not touch the real
    // event loop.
    jest
      .spyOn((tui as unknown as { state: { ui: { stop(): void } } }).state.ui, 'stop')
      .mockImplementation(() => {});

    const beforeSigterm = process.listenerCount('SIGTERM');
    const beforeSighup = process.listenerCount('SIGHUP');
    const beforeStdout = process.stdout.listenerCount('error');
    const beforeStderr = process.stderr.listenerCount('error');

    await expect(tui.start()).rejects.toThrow(/init boom/);

    expect(process.listenerCount('SIGTERM')).toBe(beforeSigterm);
    expect(process.listenerCount('SIGHUP')).toBe(beforeSighup);
    expect(process.stdout.listenerCount('error')).toBe(beforeStdout);
    expect(process.stderr.listenerCount('error')).toBe(beforeStderr);
  });

  it('clears the shutdown drain bound once the provider refresh wins', async () => {
    const { tui } = makeDriver();
    // The startup refresh already finished, so the bounded wait resolves at
    // once; its 1.5 s timer must not stay armed and keep the loop alive.
    (tui as unknown as { backgroundRefreshPromise?: Promise<void> }).backgroundRefreshPromise =
      Promise.resolve();

    const { armed, cleared, restore } = recordTimersAt(1500);
    try {
      await (tui as unknown as { stop(): Promise<void> }).stop();
    } finally {
      restore();
    }

    expect(armed).toHaveLength(1);
    expect(cleared).toContain(armed[0]);
  });

  it('invokes onEmergencyExit during emergencyTerminalExit and never runs onExit twice on forceExitDuringShutdown', async () => {
    const onEmergencyExit = jest.fn();
    const tui = new KimiTUI(makeHarness() as never, {
      ...makeStartupInput(),
      onEmergencyExit,
    });
    const exitSpy = jest.spyOn(process, 'exit').mockImplementation((_code?: number | string | null) => {
      throw new Error('exit');
    });
    try {
      expect(() => (tui as unknown as SignalDriver).emergencyTerminalExit()).toThrow('exit');
      expect(onEmergencyExit).toHaveBeenCalledTimes(1);
      expect(exitSpy).toHaveBeenCalledWith(129);
    } finally {
      exitSpy.mockRestore();
    }

    const tui2 = new KimiTUI(makeHarness() as never, makeStartupInput());
    const onExit = jest.fn(async () => {});
    tui2.onExit = onExit;
    (tui2 as unknown as { forceExitDuringShutdown(): void }).forceExitDuringShutdown();
    await (tui2 as unknown as { stop(): Promise<void> }).stop();
    expect(onExit).toHaveBeenCalledTimes(1);
  });
});
