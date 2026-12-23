import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
      upgrade: { autoInstall: true },
      transcript: { toolCallDensity: 'compact', thinking: 'grouped' },
      statusLine: { items: null, command: null },
    },
    version: '0.0.0-test',
    workDir: '/tmp/proj-signals',
  };
}

function makeHarness() {
  return {
    getConfig: vi.fn(async () => ({})),
    onConfigSectionChanged: vi.fn(() => vi.fn()),
    onConfigDiagnosticsChanged: vi.fn(() => vi.fn()),
    createSession: vi.fn(),
    resumeSession: vi.fn(),
    listSessions: vi.fn(async () => []),
    close: vi.fn(async () => {}),
    track: vi.fn(),
    setTelemetryContext: vi.fn(),
    getWorkspaceTrustInfo: vi.fn(async () => ({
      trusted: true,
      projectRoot: '/tmp/proj-signals',
      gatedMcpServers: [],
      gatedAdditionalDirs: [], additionalDirSources: [], warnings: [],
      instructionSources: { agentsMdPaths: [], skills: [], agentProfiles: [], paths: [] },
    })),
    auth: {
      status: vi.fn(async () => ({ providers: [] })),
      login: vi.fn(),
      logout: vi.fn(),
      getManagedUsage: vi.fn(),
    },
  };
}

function makeDriver(): { driver: SignalDriver; tui: KimiTUI } {
  const tui = new KimiTUI(makeHarness() as never, makeStartupInput());
  const driver = tui as unknown as SignalDriver;
  return { driver, tui };
}

interface CapturedHandlers {
  signalHandlers: Map<NodeJS.Signals, (...args: unknown[]) => void>;
  stdoutErrorHandler?: (error: Error) => void;
  stderrErrorHandler?: (error: Error) => void;
  restore: () => void;
}

function captureHandlers(driver: SignalDriver): CapturedHandlers {
  const signalHandlers = new Map<NodeJS.Signals, (...args: unknown[]) => void>();
  const prependSpy = vi.spyOn(process, 'prependListener');
  (prependSpy as unknown as { mockImplementation: (fn: unknown) => unknown }).mockImplementation(
    (event: string | symbol, listener: (...args: unknown[]) => void): NodeJS.Process => {
      if (event === 'SIGTERM' || event === 'SIGINT' || event === 'SIGHUP' || event === 'SIGCONT') {
        signalHandlers.set(event, listener);
      }
      return process;
    },
  );

  let stdoutErrorHandler: ((error: Error) => void) | undefined;
  let stderrErrorHandler: ((error: Error) => void) | undefined;
  const stdoutOnSpy = vi.spyOn(process.stdout, 'on');
  (stdoutOnSpy as unknown as { mockImplementation: (fn: unknown) => unknown }).mockImplementation(
    (event: string | symbol, listener: (...args: unknown[]) => void) => {
      if (event === 'error') {
        stdoutErrorHandler = listener as (error: Error) => void;
      }
      return process.stdout;
    },
  );
  const stderrOnSpy = vi.spyOn(process.stderr, 'on');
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
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let platformDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    exitSpy = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as unknown as typeof process.exit);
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

  it('registers SIGTERM, SIGINT and SIGHUP on every platform, and SIGCONT only on POSIX', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    const posix = makeDriver();
    const posixCaptured = captureHandlers(posix.driver);
    expect(posixCaptured.signalHandlers.has('SIGTERM')).toBe(true);
    expect(posixCaptured.signalHandlers.has('SIGINT')).toBe(true);
    expect(posixCaptured.signalHandlers.has('SIGHUP')).toBe(true);
    expect(posixCaptured.signalHandlers.has('SIGCONT')).toBe(true);
    posixCaptured.restore();
    posix.driver.unregisterSignalHandlers();

    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    const win = makeDriver();
    const winCaptured = captureHandlers(win.driver);
    expect(winCaptured.signalHandlers.has('SIGTERM')).toBe(true);
    expect(winCaptured.signalHandlers.has('SIGINT')).toBe(true);
    expect(winCaptured.signalHandlers.has('SIGHUP')).toBe(true);
    expect(winCaptured.signalHandlers.has('SIGCONT')).toBe(false);
    winCaptured.restore();
    win.driver.unregisterSignalHandlers();
  });

  it('SIGHUP handler calls emergencyTerminalExit (process.exit(129)) without going through stop()', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    const { driver, tui } = makeDriver();
    const stopSpy = vi.spyOn(tui, 'stop').mockResolvedValue(undefined);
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
    const stopSpy = vi.spyOn(tui, 'stop').mockRejectedValue(new Error('cleanup boom'));
    const captured = captureHandlers(driver);

    const sigterm = captured.signalHandlers.get('SIGTERM');
    expect(sigterm).toBeDefined();
    sigterm?.();

    await Promise.resolve();
    await Promise.resolve();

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
    const stopSpy = vi.spyOn(tui, 'stop').mockResolvedValue(undefined);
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

  it('SIGINT from outside the terminal routes through stop(130) and exits 130', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    const { driver, tui } = makeDriver();
    const stopSpy = vi.spyOn(tui, 'stop').mockResolvedValue(undefined);
    const captured = captureHandlers(driver);

    captured.signalHandlers.get('SIGINT')?.();
    await Promise.resolve();
    await Promise.resolve();

    expect(stopSpy).toHaveBeenCalledWith(130);
    expect(exitSpy).toHaveBeenCalledWith(130);

    stopSpy.mockRestore();
    captured.restore();
    driver.unregisterSignalHandlers();
  });

  it('leaves SIGINT to the external editor while it runs', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    const { driver, tui } = makeDriver();
    const stopSpy = vi.spyOn(tui, 'stop').mockResolvedValue(undefined);
    driver.state.externalEditorRunning = true;
    const captured = captureHandlers(driver);

    captured.signalHandlers.get('SIGINT')?.();

    expect(stopSpy).not.toHaveBeenCalled();
    expect(exitSpy).not.toHaveBeenCalled();

    stopSpy.mockRestore();
    captured.restore();
    driver.unregisterSignalHandlers();
  });

  describe('while stop() is still closing the harness', () => {
    let finishClose: () => void;
    let closeHarness: ReturnType<typeof vi.fn>;
    let tui: KimiTUI;
    let driver: SignalDriver;
    const listenerCounts = () => ({
      SIGTERM: process.listenerCount('SIGTERM'),
      SIGINT: process.listenerCount('SIGINT'),
      SIGHUP: process.listenerCount('SIGHUP'),
    });
    let before: ReturnType<typeof listenerCounts>;
    const terminalErrorListenerCounts = () => ({
      stdout: process.stdout.listenerCount('error'),
      stderr: process.stderr.listenerCount('error'),
    });
    let terminalErrorListenersBefore: ReturnType<typeof terminalErrorListenerCounts>;

    beforeEach(() => {
      Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
      before = listenerCounts();
      terminalErrorListenersBefore = terminalErrorListenerCounts();
      const closed = new Promise<void>((resolve) => {
        finishClose = resolve;
      });
      closeHarness = vi.fn(() => closed);
      const harness = { ...makeHarness(), close: closeHarness };
      tui = new KimiTUI(harness as never, makeStartupInput());
      driver = tui as unknown as SignalDriver;
      vi.spyOn(driver.state.terminal, 'write').mockImplementation(() => {});
      vi.spyOn(driver.state.terminal, 'drainInput').mockResolvedValue(undefined);
      vi.spyOn(driver.state.ui, 'stop').mockImplementation(() => {});
      vi.spyOn(driver.state.ui, 'requestRender').mockImplementation(() => {});
      driver.registerSignalHandlers();
    });

    afterEach(() => {
      finishClose();
      driver.unregisterSignalHandlers();
    });

    const ownHandler = (signal: NodeJS.Signals) => process.listeners(signal)[0] as (signal: NodeJS.Signals) => void;

    it('keeps its handlers so a SIGHUP exits 129 at once instead of taking the default action', async () => {
      const stopping = tui.stop();
      await vi.waitFor(() => {
        expect(closeHarness).toHaveBeenCalledOnce();
      });
      expect(exitSpy).not.toHaveBeenCalled();

      expect(listenerCounts()).toEqual({ SIGTERM: before.SIGTERM + 1, SIGINT: before.SIGINT + 1, SIGHUP: before.SIGHUP + 1 });
      ownHandler('SIGHUP')('SIGHUP');
      expect(exitSpy).toHaveBeenCalledWith(129);

      finishClose();
      await stopping;
      expect(listenerCounts()).toEqual(before);
    });

    it('exits 130 at once on a second SIGINT', async () => {
      ownHandler('SIGINT')('SIGINT');
      await vi.waitFor(() => {
        expect(closeHarness).toHaveBeenCalledOnce();
      });
      expect(exitSpy).not.toHaveBeenCalled();

      ownHandler('SIGINT')('SIGINT');
      expect(exitSpy).toHaveBeenCalledExactlyOnceWith(130);

      finishClose();
      await vi.waitFor(() => {
        expect(exitSpy).toHaveBeenCalledTimes(2);
      });
    });

    it('exits 143 at once on a second SIGTERM', async () => {
      ownHandler('SIGTERM')('SIGTERM');
      expect(exitSpy).not.toHaveBeenCalled();

      ownHandler('SIGTERM')('SIGTERM');
      expect(exitSpy).toHaveBeenCalledExactlyOnceWith(143);

      finishClose();
      await vi.waitFor(() => {
        expect(exitSpy).toHaveBeenCalledTimes(2);
      });
    });

    it('hands the signals back before a forced quit with Ctrl+C runs the exit hook', async () => {
      const inputListeners: Array<(data: string) => unknown> = [];
      vi.spyOn(driver.state.ui, 'addInputListener').mockImplementation((listener) => {
        inputListeners.push(listener);
        return () => {};
      });
      let countsAtExit: ReturnType<typeof listenerCounts> | undefined;
      tui.onExit = vi.fn(async () => {
        countsAtExit = listenerCounts();
      });
      const stopping = tui.stop();
      await vi.waitFor(() => {
        expect(closeHarness).toHaveBeenCalledOnce();
      });

      inputListeners.at(-1)?.('\u0003');

      expect(tui.onExit).toHaveBeenCalledWith(130);
      expect(countsAtExit).toEqual(before);
      finishClose();
      await stopping;
    });

    it('keeps shutting down when a Kitty keyboard terminal reports that Ctrl+C was let go', async () => {
      const inputListeners: Array<(data: string) => unknown> = [];
      vi.spyOn(driver.state.ui, 'addInputListener').mockImplementation((listener) => {
        inputListeners.push(listener);
        return () => {};
      });
      tui.onExit = vi.fn(async () => {});
      const stopping = tui.stop();
      await vi.waitFor(() => {
        expect(closeHarness).toHaveBeenCalledOnce();
      });

      expect(inputListeners.at(-1)?.('\u001B[99;5:3u')).toBeUndefined();
      expect(tui.onExit).not.toHaveBeenCalled();

      finishClose();
      await stopping;
      expect(tui.onExit).toHaveBeenCalledExactlyOnceWith(undefined);
    });

    it('still force quits when Ctrl+C is pressed again in a Kitty keyboard terminal', async () => {
      const inputListeners: Array<(data: string) => unknown> = [];
      vi.spyOn(driver.state.ui, 'addInputListener').mockImplementation((listener) => {
        inputListeners.push(listener);
        return () => {};
      });
      tui.onExit = vi.fn(async () => {});
      const stopping = tui.stop();
      await vi.waitFor(() => {
        expect(closeHarness).toHaveBeenCalledOnce();
      });

      inputListeners.at(-1)?.('\u001B[99;5:3u');
      expect(inputListeners.at(-1)?.('\u001B[99;5u')).toEqual({ consume: true });

      expect(tui.onExit).toHaveBeenCalledWith(130);
      finishClose();
      await stopping;
    });

    it('keeps swallowing dead-terminal write errors while the exit hook flushes', async () => {
      const eio = Object.assign(new Error('write EIO'), { code: 'EIO' });
      const epipe = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
      tui.onExit = vi.fn(async () => {
        await Promise.resolve();
        process.stdout.emit('error', eio);
        process.stderr.emit('error', epipe);
      });

      const stopping = tui.stop();
      finishClose();

      await expect(stopping).resolves.toBeUndefined();
      expect(tui.onExit).toHaveBeenCalledOnce();
      expect(exitSpy).not.toHaveBeenCalled();
      expect(terminalErrorListenerCounts()).toEqual(terminalErrorListenersBefore);
    });

    it('keeps swallowing dead-terminal write errors after a forced quit hands off to the exit hook', async () => {
      const inputListeners: Array<(data: string) => unknown> = [];
      vi.spyOn(driver.state.ui, 'addInputListener').mockImplementation((listener) => {
        inputListeners.push(listener);
        return () => {};
      });
      const eio = Object.assign(new Error('write EIO'), { code: 'EIO' });
      let exitHook: Promise<void> | undefined;
      tui.onExit = vi.fn((code?: number) => {
        exitHook = (async () => {
          await Promise.resolve();
          process.stdout.emit('error', eio);
        })();
        return code === 130 ? exitHook : Promise.resolve();
      });
      const stopping = tui.stop();
      await vi.waitFor(() => {
        expect(closeHarness).toHaveBeenCalledOnce();
      });

      inputListeners.at(-1)?.('\u0003');

      expect(tui.onExit).toHaveBeenCalledWith(130);
      await expect(exitHook).resolves.toBeUndefined();
      expect(exitSpy).not.toHaveBeenCalled();
      finishClose();
      await stopping;
      expect(terminalErrorListenerCounts()).toEqual(terminalErrorListenersBefore);
    });

    it('drops its handlers once stop() finishes', async () => {
      const stopping = tui.stop();
      finishClose();
      await stopping;

      expect(listenerCounts()).toEqual(before);
    });
  });

  it('SIGTERM stops without asking about the Kimi worktree it runs in', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    const harness = { ...makeHarness(), inspectWorktreeRemoval: vi.fn(), removeWorktree: vi.fn() };
    const tui = new KimiTUI(harness as never, {
      ...makeStartupInput(),
      workDir: '/tmp/wt-signals',
      projectRoot: '/tmp/proj-signals',
      isGitRepo: true,
      worktree: { root: '/tmp/wt-signals', name: 'wt', repoRoot: '/tmp/proj-signals' },
    });
    const driver = tui as unknown as SignalDriver;
    const stopSpy = vi.spyOn(tui, 'stop').mockResolvedValue(undefined);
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
    vi.spyOn(tui, 'stop').mockImplementation(async () => {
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
    const drainInput = vi.spyOn(driver.state.terminal, 'drainInput').mockImplementation(async () => {
      events.push('drain');
    });
    const uiStop = vi.spyOn(driver.state.ui, 'stop').mockImplementation(() => {
      events.push('ui.stop');
    });
    tui.onExit = vi.fn(async () => {
      events.push('exit');
    });

    await tui.stop();

    expect(drainInput).toHaveBeenCalledOnce();
    expect(uiStop).toHaveBeenCalledOnce();
    expect(tui.onExit).toHaveBeenCalledOnce();
    expect(events).toEqual(['drain', 'ui.stop', 'exit']);
  });

  it('start() unregisters signal handlers when initialization throws', async () => {
    const { tui } = makeDriver();
    vi.spyOn(tui as unknown as { initMainTui(): Promise<boolean> }, 'initMainTui').mockRejectedValue(
      new Error('init boom'),
    );
    vi.spyOn(
      (tui as unknown as { state: { ui: { stop(): void } } }).state.ui,
      'stop',
    ).mockImplementation(() => {});

    const beforeSigterm = process.listenerCount('SIGTERM');
    const beforeSighup = process.listenerCount('SIGHUP');
    const beforeSigcont = process.listenerCount('SIGCONT');
    const beforeStdout = process.stdout.listenerCount('error');
    const beforeStderr = process.stderr.listenerCount('error');

    await expect(tui.start()).rejects.toThrow(/init boom/);

    expect(process.listenerCount('SIGTERM')).toBe(beforeSigterm);
    expect(process.listenerCount('SIGHUP')).toBe(beforeSighup);
    expect(process.listenerCount('SIGCONT')).toBe(beforeSigcont);
    expect(process.stdout.listenerCount('error')).toBe(beforeStdout);
    expect(process.stderr.listenerCount('error')).toBe(beforeStderr);
  });

  it('republishes OSC 7577 on SIGCONT unless the external editor is running or shutting down', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    const harness = makeHarness();
    const tui = new KimiTUI(harness as never, {
      ...makeStartupInput(),
      programResumeToken: 'sigcont-token',
    });
    const driver = tui as unknown as SignalDriver;
    const writes: string[] = [];
    vi.spyOn(driver.state.terminal, 'write').mockImplementation((chunk: string) => {
      writes.push(chunk);
    });
    vi.spyOn(driver.state.terminal, 'drainInput').mockResolvedValue(undefined);
    vi.spyOn(driver.state.ui, 'stop').mockImplementation(() => {});
    vi.spyOn(driver.state.ui, 'requestRender').mockImplementation(() => {});

    tui.setAppState({ sessionId: 'ses-sigcont' });
    tui.appendTranscriptEntry({
      id: 'entry-1',
      kind: 'user',
      renderMode: 'plain',
      content: 'hello',
    });
    const oscWrites = () => writes.filter((item) => item.startsWith('\u001B]7577;'));
    expect(oscWrites()).toHaveLength(1);

    const captured = captureHandlers(driver);
    const sigcont = captured.signalHandlers.get('SIGCONT');
    expect(sigcont).toBeDefined();

    sigcont?.();
    expect(oscWrites()).toHaveLength(2);
    expect(oscWrites()[1]).toContain(':argv=');

    tui.setExternalEditorRunning(true);
    sigcont?.();
    expect(oscWrites()).toHaveLength(2);

    tui.setExternalEditorRunning(false);
    expect(oscWrites()).toHaveLength(3);

    await tui.stop();
    expect(oscWrites()).toHaveLength(4);
    expect(oscWrites()[3]).toContain(':clear=1:mac=');
    sigcont?.();
    expect(oscWrites()).toHaveLength(4);

    captured.restore();
    driver.unregisterSignalHandlers();
  });

  it('clears OSC 7577 on normal stop(), preserves it on SIGTERM and SIGHUP, and force-clears on second Ctrl+C', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });

    const makeReportedDriver = (harnessOverrides: Record<string, unknown> = {}) => {
      const harness = { ...makeHarness(), ...harnessOverrides };
      const tui = new KimiTUI(harness as never, {
        ...makeStartupInput(),
        programResumeToken: 'sig-token',
      });
      const driver = tui as unknown as SignalDriver;
      const writes: string[] = [];
      vi.spyOn(driver.state.terminal, 'write').mockImplementation((chunk: string) => {
        writes.push(chunk);
      });
      vi.spyOn(driver.state.terminal, 'drainInput').mockResolvedValue(undefined);
      vi.spyOn(driver.state.ui, 'stop').mockImplementation(() => {});
      vi.spyOn(driver.state.ui, 'requestRender').mockImplementation(() => {});
      tui.setAppState({ sessionId: 'ses-sig' });
      tui.appendTranscriptEntry({
        id: 'entry-1',
        kind: 'user',
        renderMode: 'plain',
        content: 'hello',
      });
      const oscWrites = () => writes.filter((item) => item.startsWith('\u001B]7577;'));
      expect(oscWrites()).toHaveLength(1);
      expect(oscWrites()[0]).toContain(':argv=');
      return { tui, driver, oscWrites };
    };

    const normal = makeReportedDriver();
    await normal.tui.stop();
    expect(normal.oscWrites()).toHaveLength(2);
    expect(normal.oscWrites()[1]).toContain(':clear=1:mac=');

    const sigterm = makeReportedDriver();
    const sigtermCaptured = captureHandlers(sigterm.driver);
    sigtermCaptured.signalHandlers.get('SIGTERM')?.();
    await vi.waitFor(() => {
      expect(exitSpy).toHaveBeenCalledWith(143);
    });
    expect(sigterm.oscWrites()).toHaveLength(1);
    expect(sigterm.oscWrites()[0]).toContain(':argv=');
    sigtermCaptured.restore();
    sigterm.driver.unregisterSignalHandlers();

    exitSpy.mockClear();
    const sighup = makeReportedDriver();
    const sighupCaptured = captureHandlers(sighup.driver);
    sighupCaptured.signalHandlers.get('SIGHUP')?.();
    expect(exitSpy).toHaveBeenCalledWith(129);
    expect(sighup.oscWrites()).toHaveLength(1);
    expect(sighup.oscWrites()[0]).toContain(':argv=');
    sighupCaptured.restore();
    sighup.driver.unregisterSignalHandlers();

    exitSpy.mockClear();
    let finishClose!: () => void;
    const forceQuit = makeReportedDriver({
      close: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finishClose = resolve;
          }),
      ),
    });
    const inputListeners: Array<(data: string) => unknown> = [];
    vi.spyOn(forceQuit.driver.state.ui, 'addInputListener').mockImplementation((listener) => {
      inputListeners.push(listener);
      return () => {};
    });
    const forceCaptured = captureHandlers(forceQuit.driver);
    forceCaptured.signalHandlers.get('SIGTERM')?.();
    await vi.waitFor(() => {
      expect(finishClose).toBeDefined();
    });
    expect(forceQuit.oscWrites()).toHaveLength(1);

    inputListeners.at(-1)?.('\u0003');
    expect(forceQuit.oscWrites()).toHaveLength(2);
    expect(forceQuit.oscWrites()[1]).toContain(':clear=1:mac=');
    expect(exitSpy).toHaveBeenCalledWith(130);

    finishClose();
    forceCaptured.restore();
    forceQuit.driver.unregisterSignalHandlers();
  });
});
