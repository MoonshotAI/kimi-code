import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';

import { ErrorCodes, KimiError } from '@moonshot-ai/kimi-code-sdk';
import * as sdkModule from '@moonshot-ai/kimi-code-sdk';

import * as optionsModule from '#/cli/options';
import { OptionConflictError, validateOptions } from '#/cli/options';
import type { CLIOptions } from '#/cli/options';
import { runPrompt } from '#/cli/run-prompt';
import { runShell } from '#/cli/run-shell';
import { formatStartupError } from '#/cli/startup-error';
import { runUpdatePreflight } from '#/cli/update/preflight';
import * as versionModule from '#/cli/version';
import { handleMainCommand, handleUpgradeCommand, main, workerInstallWarnings } from '#/cli/main';
import type { WorkerInstallDescriptor } from '#/cli/main';

const mocks = (() => {
  const parse = mock();
  return {
    parse,
    createProgram: mock(() => ({ parse })),
    getVersion: mock(() => '0.0.1-alpha.2'),
    validateOptions: mock(),
    runUpdatePreflight: mock(),
    runForcedUpgradePreflight: mock(async () => 'continue'),
    runShell: mock(),
    runPrompt: mock(),
    installCrashHandlers: mock(),
    track: mock(),
    setTelemetryContext: mock(),
    withTelemetryContext: mock(),
    shutdownTelemetry: mock(),
    createCliTelemetryBootstrap: mock(() => ({
      homeDir: '/tmp/kimi-home',
      deviceId: 'device-id',
      firstLaunch: false,
    })),
    initializeCliTelemetry: mock(),
    handleUpgrade: mock(),
    runUpdateDownloadCommand: mock(async () => 0),
    flushDiagnosticLogs: mock(),
    finalizeHeadlessRun: mock(),
    log: {
      info: mock(),
      warn: mock(),
      error: mock(),
      debug: mock(),
    },
    harness: {
      homeDir: '/tmp/kimi-home',
      ensureConfigFile: mock(),
      getConfig: mock(),
      close: mock(),
      track: mock(),
    },
    KimiHarness: mock(),
    createKimiHarness: mock(),
  };
})();

void mock.module('@moonshot-ai/kimi-telemetry', () => ({
  installCrashHandlers: mocks.installCrashHandlers,
  track: mocks.track,
  setTelemetryContext: mocks.setTelemetryContext,
  withTelemetryContext: mocks.withTelemetryContext,
  shutdownTelemetry: mocks.shutdownTelemetry,
}));

void mock.module('@moonshot-ai/kimi-code-sdk', () => {
  class MockKimiHarness {
    readonly homeDir = mocks.harness.homeDir;
    readonly ensureConfigFile = mocks.harness.ensureConfigFile;
    readonly getConfig = mocks.harness.getConfig;
    readonly close = mocks.harness.close;
    readonly track = mocks.harness.track;

    constructor(...args: unknown[]) {
      mocks.KimiHarness(...args);
    }
  }
  return {
    ...sdkModule,
    createKimiHarness: (...args: unknown[]) => {
      mocks.createKimiHarness(...args);
      return mocks.harness;
    },
    flushDiagnosticLogs: mocks.flushDiagnosticLogs,
    KimiHarness: MockKimiHarness,
    log: mocks.log,
  };
});

void mock.module('#/cli/telemetry', () => ({
  createCliTelemetryBootstrap: mocks.createCliTelemetryBootstrap,
  initializeCliTelemetry: mocks.initializeCliTelemetry,
}));

void mock.module('#/cli/sub/upgrade', () => ({
  handleUpgrade: mocks.handleUpgrade,
}));

void mock.module('#/cli/sub/update-download', () => ({
  runUpdateDownloadCommand: mocks.runUpdateDownloadCommand,
}));

void mock.module('#/cli/commands', () => ({
  createProgram: mocks.createProgram,
}));

void mock.module('#/cli/update/native-swap', () => ({
  maybeRelaunchWithStagedNativeUpdate: mock(() => Promise.resolve(false)),
}));

void mock.module('#/cli/version', () => {
  return {
    ...versionModule,
    getVersion: mocks.getVersion,
  };
});

void mock.module('#/cli/options', () => {
  return {
    ...optionsModule,
    validateOptions: mocks.validateOptions,
  };
});

void mock.module('#/cli/update/preflight', () => ({
  runUpdatePreflight: mocks.runUpdatePreflight,
}));

void mock.module('#/cli/update/forced', () => ({
  runForcedUpgradePreflight: mocks.runForcedUpgradePreflight,
}));

void mock.module('#/cli/run-shell', () => ({
  runShell: mocks.runShell,
}));

void mock.module('#/cli/run-prompt', () => ({
  runPrompt: mocks.runPrompt,
}));

void mock.module('#/cli/headless-exit', () => ({
  finalizeHeadlessRun: mocks.finalizeHeadlessRun,
}));

class ExitCalled extends Error {
  constructor(readonly code: number) {
    super(`exit(${code})`);
  }
}

function defaultOpts(): CLIOptions {
  return {
    environment: undefined,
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
  };
}

async function waitForAssertion(assertion: () => void): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      assertion();
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  throw lastError;
}

/**
 * `main()` defers `createProgram` until the staged-native-update relaunch
 * check settles (a microtask), so tests must wait for the call before
 * grabbing the command action from its arguments.
 */
async function waitForProgramCall(): Promise<unknown[]> {
  await waitForAssertion(() => {
    expect(mocks.createProgram).toHaveBeenCalledTimes(1);
  });
  return mocks.createProgram.mock.calls[0] as unknown as unknown[];
}

async function runHandleMainCommand(opts: CLIOptions): Promise<number | null> {
  const exitSpy = spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
    throw new ExitCalled(Number(code ?? 0));
  });
  try {
    await handleMainCommand(opts, '0.0.1-alpha.2');
    return null;
  } catch (error) {
    if (error instanceof ExitCalled) {
      return error.code;
    }
    throw error;
  } finally {
    exitSpy.mockRestore();
  }
}

async function runHandleUpgradeCommand(yes = false): Promise<number> {
  const exitSpy = spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
    throw new ExitCalled(Number(code ?? 0));
  });
  try {
    await handleUpgradeCommand('0.0.1-alpha.2', yes);
    throw new Error('expected process.exit');
  } catch (error) {
    if (error instanceof ExitCalled) {
      return error.code;
    }
    throw error;
  } finally {
    exitSpy.mockRestore();
  }
}

describe('main entry command handling', () => {
  afterEach(() => {
    mock.clearAllMocks();
  });

  beforeEach(() => {
    mock.clearAllMocks();
    mocks.harness.ensureConfigFile.mockResolvedValue(undefined);
    mocks.harness.getConfig.mockResolvedValue({
      defaultModel: 'kimi-k2',
      telemetry: true,
    });
    mocks.harness.close.mockResolvedValue(undefined);
    mocks.shutdownTelemetry.mockResolvedValue(undefined);
    mocks.handleUpgrade.mockResolvedValue(0);
    mocks.flushDiagnosticLogs.mockResolvedValue(undefined);
  });

  it('runs update preflight before starting the shell', async () => {
    const opts = defaultOpts();
    mocks.validateOptions.mockReturnValue({ options: opts, uiMode: 'shell' });
    mocks.runUpdatePreflight.mockResolvedValue('continue');
    mocks.runShell.mockResolvedValue(void 0);

    const exitCode = await runHandleMainCommand(opts);

    expect(exitCode).toBeNull();
    expect(validateOptions).toHaveBeenCalledWith(opts);
    expect(runUpdatePreflight).toHaveBeenCalledWith('0.0.1-alpha.2', {
      track: expect.any(Function),
    });
    expect(mocks.runUpdatePreflight.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.runShell.mock.invocationCallOrder[0]!,
    );
    expect(runShell).toHaveBeenCalledWith(opts, '0.0.1-alpha.2', { startupWarnings: [] });
  });

  it('runs prompt mode without interactive update preflight', async () => {
    const opts: CLIOptions = {
      ...defaultOpts(),
      prompt: 'explain the repo',
    environment: undefined,
    };
    mocks.validateOptions.mockReturnValue({ options: opts, uiMode: 'print' });
    mocks.runUpdatePreflight.mockResolvedValue('continue');
    mocks.runPrompt.mockResolvedValue(void 0);

    const exitCode = await runHandleMainCommand(opts);

    expect(exitCode).toBeNull();
    expect(runUpdatePreflight).toHaveBeenCalledWith('0.0.1-alpha.2', {
      track: expect.any(Function),
      isTTY: false,
    });
    expect(runPrompt).toHaveBeenCalledWith(opts, '0.0.1-alpha.2');
    expect(runShell).not.toHaveBeenCalled();
  });

  it('prints an option error raised after startup checks and exits 1', async () => {
    const opts = defaultOpts();
    mocks.validateOptions.mockReturnValue({ options: opts, uiMode: 'shell' });
    mocks.runUpdatePreflight.mockResolvedValue('continue');
    mocks.runShell.mockRejectedValueOnce(new OptionConflictError('-w/--worktree is experimental.'));
    const stderr = spyOn(process.stderr, 'write').mockImplementation(() => true);

    try {
      expect(await runHandleMainCommand(opts)).toBe(1);
      expect(stderr).toHaveBeenCalledWith('error: -w/--worktree is experimental.\n');
    } finally {
      stderr.mockRestore();
    }
  });

  it('does not force-exit from the reusable handler in print mode', async () => {
    const opts: CLIOptions = { ...defaultOpts(), prompt: 'explain the repo' };
    mocks.validateOptions.mockReturnValue({ options: opts, uiMode: 'print' });
    mocks.runUpdatePreflight.mockResolvedValue('continue');
    mocks.runPrompt.mockResolvedValue(void 0);

    const outcome = await handleMainCommand(opts, '0.0.1-alpha.2');

    // Process disposition belongs to the entrypoint, never to this reusable,
    // unit-tested handler: arming a process.exit here would kill the test runner
    // or any embedding host. The handler only reports what ran.
    expect(mocks.finalizeHeadlessRun).not.toHaveBeenCalled();
    expect(outcome).toEqual({ headlessCompleted: true });
  });

  it('reports no headless completion for interactive (shell) mode', async () => {
    const opts = defaultOpts();
    mocks.validateOptions.mockReturnValue({ options: opts, uiMode: 'shell' });
    mocks.runUpdatePreflight.mockResolvedValue('continue');
    mocks.runShell.mockResolvedValue(void 0);

    const outcome = await handleMainCommand(opts, '0.0.1-alpha.2');

    expect(outcome).toEqual({ headlessCompleted: false });
    expect(mocks.finalizeHeadlessRun).not.toHaveBeenCalled();
  });

  it('arms the force-exit fallback at the entrypoint after a completed headless run', async () => {
    const opts: CLIOptions = { ...defaultOpts(), prompt: 'explain the repo' };
    mocks.validateOptions.mockReturnValue({ options: opts, uiMode: 'print' });
    mocks.runUpdatePreflight.mockResolvedValue('continue');
    mocks.runPrompt.mockResolvedValue(void 0);
    mocks.finalizeHeadlessRun.mockResolvedValue(void 0);

    main();
    const programArgs = await waitForProgramCall();
    const mainAction = programArgs[1] as (opts: CLIOptions) => void;
    mainAction(opts);

    await waitForAssertion(() => {
      expect(mocks.finalizeHeadlessRun).toHaveBeenCalledTimes(1);
    });
    // The exit code is resolved lazily so a goal turn that sets process.exitCode wins.
    const forceExitArgs = mocks.finalizeHeadlessRun.mock.calls[0] as unknown as unknown[];
    expect(typeof forceExitArgs[2]).toBe('function');
  });

  it('forwards the update-download intent and channel to the staged downloader', async () => {
    const exitSpy = spyOn(process, 'exit').mockImplementation(() => undefined as never);
    try {
      main();
      const programArgs = await waitForProgramCall();
      const onUpdateDownload = programArgs[5] as (
        version: string,
        manual: boolean,
        intent: 'switch-channel',
        channel: 'canary',
      ) => void;

      onUpdateDownload('0.7.0-canary.1', true, 'switch-channel', 'canary');

      await waitForAssertion(() => {
        expect(mocks.runUpdateDownloadCommand).toHaveBeenCalledWith(
          '0.7.0-canary.1',
          true,
          'switch-channel',
          'canary',
        );
      });
    } finally {
      exitSpy.mockRestore();
    }
  });

  it('sets the failure exit code before awaiting startup failure logging', async () => {
    const originalExitCode = process.exitCode;
    const opts: CLIOptions = { ...defaultOpts(), prompt: 'explain the repo' };
    mocks.validateOptions.mockReturnValue({ options: opts, uiMode: 'print' });
    mocks.runUpdatePreflight.mockResolvedValue('continue');
    mocks.runPrompt.mockRejectedValue(new Error('provider failed'));
    mocks.flushDiagnosticLogs.mockImplementation(() => new Promise(() => {}));
    const exitSpy = spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new ExitCalled(Number(code ?? 0));
    });

    try {
      main();
      const programArgs = await waitForProgramCall();
      const mainAction = programArgs[1] as (opts: CLIOptions) => void;
      mainAction(opts);

      await waitForAssertion(() => {
        expect(mocks.flushDiagnosticLogs).toHaveBeenCalledTimes(1);
      });
      expect(process.exitCode).toBe(1);
      expect(exitSpy).not.toHaveBeenCalled();
    } finally {
      exitSpy.mockRestore();
      // Bun's `process.exitCode` is a non-configurable accessor that ignores
      // assigning `undefined`, so restore the effective "unset" state with 0.
      process.exitCode = originalExitCode ?? 0;
    }
  });

  it('keeps shell mode update preflight interactive by default', async () => {
    const opts = defaultOpts();
    mocks.validateOptions.mockReturnValue({ options: opts, uiMode: 'shell' });
    mocks.runUpdatePreflight.mockResolvedValue('continue');
    mocks.runShell.mockResolvedValue(void 0);

    const exitCode = await runHandleMainCommand(opts);

    expect(exitCode).toBeNull();
    expect(runUpdatePreflight).toHaveBeenCalledWith('0.0.1-alpha.2', {
      track: expect.any(Function),
    });
    expect(runShell).toHaveBeenCalledWith(opts, '0.0.1-alpha.2', { startupWarnings: [] });
  });

  it('forwards startup warnings to runShell', async () => {
    const opts = defaultOpts();
    mocks.validateOptions.mockReturnValue({ options: opts, uiMode: 'shell' });
    mocks.runUpdatePreflight.mockResolvedValue('continue');
    mocks.runShell.mockResolvedValue(void 0);

    await handleMainCommand(opts, '0.0.1-alpha.2', ['minidb is degraded']);

    expect(runShell).toHaveBeenCalledWith(opts, '0.0.1-alpha.2', {
      startupWarnings: ['minidb is degraded'],
    });
  });

  it('installs crash handlers before parsing CLI arguments', async () => {
    main();

    await waitForAssertion(() => {
      expect(mocks.createProgram).toHaveBeenCalledTimes(1);
    });
    expect(mocks.installCrashHandlers).toHaveBeenCalledTimes(1);
    expect(mocks.installCrashHandlers.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.createProgram.mock.invocationCallOrder[0]!,
    );
    expect(mocks.parse).toHaveBeenCalledWith(process.argv);
  });

  it('sets the process title during startup', () => {
    const originalTitle = process.title;
    try {
      process.title = 'kimi-test-runner';
      main();

      expect(process.title).toBe('kimi-code');
    } finally {
      process.title = originalTitle;
    }
  });

  it('does not require Bun when imported as a module', async () => {
    // The entrypoint's Bun fast-fail is gated on `import.meta.main`. A module
    // import (this test, the ACP host, embedders) must not exit the host
    // process. `globalThis.Bun` is left untouched on purpose: under Bun it is
    // a non-configurable, non-writable global (deleting or reassigning it
    // throws), and under Node it is already absent — the non-Bun case this
    // test simulates is covered by the Node run and untestable under Bun.
    main();

    const programArgs = await waitForProgramCall();
    expect(programArgs).toBeDefined();
    // Node leaves the unset code as `undefined`; Bun's accessor reports 0.
    // Either way `main()` must not arm a failure exit code.
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('exits with SIGINT status when the forced upgrade prompt is interrupted', async () => {
    const opts = defaultOpts();
    mocks.validateOptions.mockReturnValue({ options: opts, uiMode: 'shell' });
    mocks.runForcedUpgradePreflight.mockResolvedValueOnce('interrupt');

    const exitCode = await runHandleMainCommand(opts);

    expect(exitCode).toBe(130);
    expect(runUpdatePreflight).not.toHaveBeenCalled();
    expect(runShell).not.toHaveBeenCalled();
  });

  it('exits early when update preflight requests process exit', async () => {
    const opts = defaultOpts();
    mocks.validateOptions.mockReturnValue({ options: opts, uiMode: 'shell' });
    mocks.runUpdatePreflight.mockResolvedValue('exit');
    mocks.runShell.mockResolvedValue(void 0);

    const exitCode = await runHandleMainCommand(opts);

    expect(exitCode).toBe(0);
    expect(runShell).not.toHaveBeenCalled();
  });

  it('initializes and flushes telemetry around the upgrade command', async () => {
    const exitCode = await runHandleUpgradeCommand();

    expect(exitCode).toBe(0);
    expect(mocks.createCliTelemetryBootstrap).toHaveBeenCalledTimes(1);
    expect(mocks.createKimiHarness).toHaveBeenCalledWith(
      expect.objectContaining({
        homeDir: '/tmp/kimi-home',
        telemetry: {
          track: mocks.track,
          withContext: mocks.withTelemetryContext,
          setContext: mocks.setTelemetryContext,
        },
      }),
    );
    expect(mocks.harness.ensureConfigFile).toHaveBeenCalledTimes(1);
    expect(mocks.initializeCliTelemetry).toHaveBeenCalledWith(
      expect.objectContaining({
        harness: expect.objectContaining({
          homeDir: '/tmp/kimi-home',
        }),
        bootstrap: {
          homeDir: '/tmp/kimi-home',
          deviceId: 'device-id',
          firstLaunch: false,
        },
        config: {
          defaultModel: 'kimi-k2',
          telemetry: true,
        },
        version: '0.0.1-alpha.2',
        uiMode: 'shell',
      }),
    );
    expect(mocks.handleUpgrade).toHaveBeenCalledWith('0.0.1-alpha.2', {
      track: mocks.track,
      logger: mocks.log,
      yes: false,
    });
    expect(mocks.shutdownTelemetry).toHaveBeenCalledWith({ timeoutMs: 3000 });
    expect(mocks.harness.close).toHaveBeenCalledTimes(1);
  });

  it('formats Kimi startup errors with structured fields', () => {
    const error = new KimiError(
      ErrorCodes.SHELL_GIT_BASH_NOT_FOUND,
      'No bash shell was found on this Windows host. Checked: C:\\Program Files\\Git\\bin\\bash.exe.',
    );
    const red = (text: string): string => `\u001B[31m${text}\u001B[39m`;

    expect(formatStartupError(error, { errorStyle: red })).toBe(
      [
        '\u001B[31merror: Git Bash not found\u001B[39m',
        '',
        '\u001B[31mmessage:\u001B[39m',
        '\u001B[31mNo bash shell was found on this Windows host. Checked: C:\\Program Files\\Git\\bin\\bash.exe.\u001B[39m',
        '',
      ].join('\n'),
    );
  });

  it('keeps generic startup errors on the legacy fallback path', () => {
    expect(formatStartupError(new Error('Provider not set'), { errorStyle: (text) => text })).toBe(
      'error: failed to start shell: Provider not set\n',
    );
  });

  it('formats generic prompt mode errors without saying shell', () => {
    expect(
      formatStartupError(new Error('Provider not set'), {
        errorStyle: (text) => text,
        operation: 'run prompt',
      }),
    ).toBe('error: failed to run prompt: Provider not set\n');
  });
});

describe('workerInstallWarnings', () => {
  const installs = (
    status: WorkerInstallDescriptor['status'],
  ): readonly WorkerInstallDescriptor[] => [{ label: 'minidb-text-build', status }];

  it('reports a failed install with its error code', () => {
    const warnings = workerInstallWarnings(installs({ status: 'failed', errorCode: 'EACCES' }));

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('minidb-text-build');
    expect(warnings[0]).toContain('EACCES');
  });

  it('reports a missing native asset', () => {
    const warnings = workerInstallWarnings(installs({ status: 'asset-missing' }));

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('minidb-text-build');
  });

  it('stays silent for installed and not-packaged workers', () => {
    expect(
      workerInstallWarnings(
        installs({ status: 'installed', assetSha256: 'abc', basename: 'worker.js' }),
      ),
    ).toEqual([]);
    expect(workerInstallWarnings(installs({ status: 'not-packaged' }))).toEqual([]);
  });

  it('reports each degraded worker separately', () => {
    const warnings = workerInstallWarnings([
      { label: 'minidb-text-build', status: { status: 'failed', errorCode: 'ENOSPC' } },
      { label: 'kap-search', status: { status: 'asset-missing' } },
    ]);

    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain('minidb-text-build');
    expect(warnings[1]).toContain('kap-search');
  });
});
