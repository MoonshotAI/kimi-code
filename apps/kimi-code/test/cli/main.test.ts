import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCodes, KimiError } from '@moonshot-ai/kimi-code-sdk/lite';

import { OptionConflictError, validateOptions } from '#/cli/options';
import type { CLIOptions } from '#/cli/options';
import type * as OptionsModule from '#/cli/options';
import { runPrompt } from '#/cli/run-prompt';
import { runShell } from '#/cli/run-shell';
import { formatStartupError } from '#/cli/startup-error';
import { runUpdatePreflight } from '#/cli/update/preflight';
import { handleMainCommand, handleUpgradeCommand, main } from '#/cli/main';

const mocks = vi.hoisted(() => {
  const parse = vi.fn();
  return {
    parse,
    createProgram: vi.fn(() => ({ parse })),
    getVersion: vi.fn(() => '0.0.1-alpha.2'),
    validateOptions: vi.fn(),
    runUpdatePreflight: vi.fn(),
    runForcedUpgradePreflight: vi.fn(async () => 'continue'),
    runShell: vi.fn(),
    runPrompt: vi.fn(),
    resolvePromptInput: vi.fn(async (opts: CLIOptions) => opts),
    installCrashHandlers: vi.fn(),
    track: vi.fn(),
    setTelemetryContext: vi.fn(),
    withTelemetryContext: vi.fn(),
    shutdownTelemetry: vi.fn(),
    createCliTelemetryBootstrap: vi.fn(() => ({
      homeDir: '/tmp/kimi-home',
      deviceId: 'device-id',
      firstLaunch: false,
    })),
    initializeCliTelemetry: vi.fn(),
    handleUpgrade: vi.fn(),
    flushDiagnosticLogs: vi.fn(),
    finalizeHeadlessRun: vi.fn(),
    log: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    },
    harness: {
      homeDir: '/tmp/kimi-home',
      ensureConfigFile: vi.fn(),
      getConfig: vi.fn(),
      close: vi.fn(),
      track: vi.fn(),
    },
    KimiHarness: vi.fn(),
    createKimiHarness: vi.fn(),
    maybeRelaunch: vi.fn(async (_deps?: { readonly env: NodeJS.ProcessEnv }) => false),
    runUpdateDownloadCommand: vi.fn(async () => 0),
  };
});

vi.mock('@moonshot-ai/kimi-telemetry', () => ({
  installCrashHandlers: mocks.installCrashHandlers,
  flushTelemetry: vi.fn(async () => {}),
  track: mocks.track,
  setTelemetryContext: mocks.setTelemetryContext,
  setTelemetryIdentity: vi.fn(),
  withTelemetryContext: mocks.withTelemetryContext,
  shutdownTelemetry: mocks.shutdownTelemetry,
}));

vi.mock('@moonshot-ai/kimi-code-sdk', async () => {
  const actual = await vi.importActual<typeof import('@moonshot-ai/kimi-code-sdk')>(
    '@moonshot-ai/kimi-code-sdk',
  );
  return {
    ...actual,
    createKimiHarness: (...args: unknown[]) => {
      mocks.createKimiHarness(...args);
      return mocks.harness;
    },
  };
});

vi.mock('@moonshot-ai/kimi-code-sdk/lite', async () => {
  const actual = await vi.importActual<typeof import('@moonshot-ai/kimi-code-sdk/lite')>(
    '@moonshot-ai/kimi-code-sdk/lite',
  );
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
    ...actual,
    flushDiagnosticLogs: mocks.flushDiagnosticLogs,
    KimiHarness: MockKimiHarness,
    log: mocks.log,
  };
});

vi.mock('../../src/cli/telemetry', () => ({
  createCliTelemetryBootstrap: mocks.createCliTelemetryBootstrap,
  initializeCliTelemetry: mocks.initializeCliTelemetry,
}));

vi.mock('../../src/cli/sub/upgrade', () => ({
  handleUpgrade: mocks.handleUpgrade,
}));

vi.mock('../../src/cli/commands', () => ({
  createProgram: mocks.createProgram,
}));

vi.mock('../../src/cli/version', async () => {
  const actual = await vi.importActual<typeof import('../../src/cli/version.js')>(
    '../../src/cli/version.js',
  );
  return {
    ...actual,
    getVersion: mocks.getVersion,
  };
});

vi.mock('../../src/cli/options', async () => {
  const actual = await vi.importActual<typeof OptionsModule>('../../src/cli/options.js');
  return {
    ...actual,
    validateOptions: mocks.validateOptions,
  };
});

vi.mock('../../src/cli/update/preflight', () => ({
  runUpdatePreflight: mocks.runUpdatePreflight,
}));

vi.mock('../../src/cli/update/forced', () => ({
  runForcedUpgradePreflight: mocks.runForcedUpgradePreflight,
}));

vi.mock('../../src/cli/update/native-swap', () => ({
  maybeRelaunchWithStagedNativeUpdate: mocks.maybeRelaunch,
}));

vi.mock('../../src/cli/sub/update-download', () => ({
  runUpdateDownloadCommand: mocks.runUpdateDownloadCommand,
}));

vi.mock('../../src/cli/run-shell', () => ({
  runShell: mocks.runShell,
}));

vi.mock('../../src/cli/run-prompt', () => ({
  resolvePromptInput: mocks.resolvePromptInput,
  runPrompt: mocks.runPrompt,
}));

vi.mock('../../src/cli/headless-exit', () => ({
  finalizeHeadlessRun: mocks.finalizeHeadlessRun,
}));

class ExitCalled extends Error {
  constructor(readonly code: number) {
    super(`exit(${code})`);
  }
}

function defaultOpts(): CLIOptions {
  return {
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

async function waitForProgramArgs(): Promise<unknown[]> {
  await waitForAssertion(() => {
    expect(mocks.createProgram).toHaveBeenCalled();
  });
  return mocks.createProgram.mock.calls[0] as unknown as unknown[];
}

async function runHandleMainCommand(opts: CLIOptions): Promise<number | null> {
  const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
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
  const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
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
    vi.clearAllMocks();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.harness.ensureConfigFile.mockResolvedValue(undefined);
    mocks.harness.getConfig.mockResolvedValue({
      defaultModel: 'kimi-k2',
      telemetry: true,
    });
    mocks.harness.close.mockResolvedValue(undefined);
    mocks.shutdownTelemetry.mockResolvedValue(undefined);
    mocks.handleUpgrade.mockResolvedValue(0);
    mocks.flushDiagnosticLogs.mockResolvedValue(undefined);
    mocks.resolvePromptInput.mockImplementation(async (opts: CLIOptions) => opts);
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
      configuredChannel: undefined,
    });
    expect(mocks.runUpdatePreflight.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.runShell.mock.invocationCallOrder[0]!,
    );
    expect(runShell).toHaveBeenCalledWith(opts, '0.0.1-alpha.2');
  });

  it('runs prompt mode without loading config or running update preflights', async () => {
    const opts: CLIOptions = {
      ...defaultOpts(),
      print: true,
      prompt: undefined,
      promptStdin: true,
    };
    const resolvedOpts: CLIOptions = { ...opts, prompt: 'explain the repo\n', promptStdin: false };
    mocks.validateOptions
      .mockReturnValueOnce({ options: opts, uiMode: 'print' })
      .mockReturnValueOnce({ options: resolvedOpts, uiMode: 'print' });
    mocks.resolvePromptInput.mockResolvedValueOnce(resolvedOpts);
    mocks.runPrompt.mockResolvedValue(void 0);

    const exitCode = await runHandleMainCommand(opts);

    expect(exitCode).toBeNull();
    expect(mocks.harness.getConfig).not.toHaveBeenCalled();
    expect(mocks.runForcedUpgradePreflight).not.toHaveBeenCalled();
    expect(runUpdatePreflight).not.toHaveBeenCalled();
    expect(mocks.resolvePromptInput).toHaveBeenCalledWith(opts);
    expect(runPrompt).toHaveBeenCalledWith(resolvedOpts, '0.0.1-alpha.2');
    expect(runShell).not.toHaveBeenCalled();
  });

  it('validates resolved prompt input again and exits 1 when stdin or file content is empty', async () => {
    const opts: CLIOptions = {
      ...defaultOpts(),
      print: true,
      prompt: undefined,
      promptStdin: true,
    };
    const resolvedOpts: CLIOptions = { ...opts, prompt: '  \n', promptStdin: false };
    mocks.validateOptions
      .mockReturnValueOnce({ options: opts, uiMode: 'print' })
      .mockImplementationOnce(() => {
        throw new OptionConflictError('Prompt cannot be empty.');
      });
    mocks.resolvePromptInput.mockResolvedValueOnce(resolvedOpts);
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockReturnValue(true);

    try {
      const exitCode = await runHandleMainCommand(opts);

      expect(exitCode).toBe(1);
      expect(mocks.resolvePromptInput).toHaveBeenCalledWith(opts);
      expect(validateOptions).toHaveBeenNthCalledWith(2, resolvedOpts);
      expect(stderrSpy).toHaveBeenCalledWith('error: Prompt cannot be empty.\n');
      expect(runPrompt).not.toHaveBeenCalled();
    } finally {
      stderrSpy.mockRestore();
    }
  });

  it('does not resolve prompt input in shell mode', async () => {
    const opts = defaultOpts();
    mocks.validateOptions.mockReturnValue({ options: opts, uiMode: 'shell' });
    mocks.runUpdatePreflight.mockResolvedValue('continue');
    mocks.runShell.mockResolvedValue(void 0);

    const exitCode = await runHandleMainCommand(opts);

    expect(exitCode).toBeNull();
    expect(mocks.resolvePromptInput).not.toHaveBeenCalled();
    expect(runShell).toHaveBeenCalledWith(opts, '0.0.1-alpha.2');
  });

  it('does not force-exit from the reusable handler in print mode', async () => {
    const opts: CLIOptions = { ...defaultOpts(), prompt: 'explain the repo' };
    mocks.validateOptions.mockReturnValue({ options: opts, uiMode: 'print' });
    mocks.runUpdatePreflight.mockResolvedValue('continue');
    mocks.runPrompt.mockResolvedValue(void 0);

    const outcome = await handleMainCommand(opts, '0.0.1-alpha.2');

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
    const programArgs = await waitForProgramArgs();
    const mainAction = programArgs[1] as (opts: CLIOptions) => void;
    mainAction(opts);

    await waitForAssertion(() => {
      expect(mocks.finalizeHeadlessRun).toHaveBeenCalledTimes(1);
    });
    const forceExitArgs = mocks.finalizeHeadlessRun.mock.calls[0] as unknown as unknown[];
    expect(typeof forceExitArgs[2]).toBe('function');
  });

  it('sets the failure exit code before awaiting startup failure logging', async () => {
    const originalExitCode = process.exitCode;
    const opts: CLIOptions = { ...defaultOpts(), prompt: 'explain the repo' };
    mocks.validateOptions.mockReturnValue({ options: opts, uiMode: 'print' });
    mocks.runUpdatePreflight.mockResolvedValue('continue');
    mocks.runPrompt.mockRejectedValue(new Error('provider failed'));
    mocks.flushDiagnosticLogs.mockImplementation(() => new Promise(() => {}));
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new ExitCalled(Number(code ?? 0));
    });

    try {
      main();
      const programArgs = await waitForProgramArgs();
      const mainAction = programArgs[1] as (opts: CLIOptions) => void;
      mainAction(opts);

      await waitForAssertion(() => {
        expect(mocks.flushDiagnosticLogs).toHaveBeenCalledTimes(1);
      });
      expect(process.exitCode).toBe(1);
      expect(exitSpy).not.toHaveBeenCalled();
    } finally {
      exitSpy.mockRestore();
      process.exitCode = originalExitCode;
    }
  });

  it('attributes prompt input read failures to run prompt when -p has no inline text', async () => {
    const originalExitCode = process.exitCode;
    const opts: CLIOptions = {
      ...defaultOpts(),
      print: true,
      prompt: undefined,
      promptFile: 'missing.txt',
    };
    mocks.validateOptions.mockReturnValue({ options: opts, uiMode: 'print' });
    mocks.resolvePromptInput.mockRejectedValueOnce(
      new Error('Failed to read prompt file "missing.txt": ENOENT'),
    );
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

    try {
      main();
      const programArgs = await waitForProgramArgs();
      const mainAction = programArgs[1] as (opts: CLIOptions) => void;
      mainAction(opts);

      await waitForAssertion(() => {
        expect(exitSpy).toHaveBeenCalledWith(1);
      });
      expect(stderrSpy).toHaveBeenCalledWith(
        'error: failed to run prompt: Failed to read prompt file "missing.txt": ENOENT\n',
      );
      expect(process.exitCode).toBe(1);
      expect(runPrompt).not.toHaveBeenCalled();
    } finally {
      exitSpy.mockRestore();
      stderrSpy.mockRestore();
      process.exitCode = originalExitCode;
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
      configuredChannel: undefined,
    });
    expect(runShell).toHaveBeenCalledWith(opts, '0.0.1-alpha.2');
  });

  it('passes the resolved updateChannel from SDK config into shell preflight and closes the reader harness', async () => {
    const opts = defaultOpts();
    mocks.validateOptions.mockReturnValue({ options: opts, uiMode: 'shell' });
    mocks.harness.getConfig.mockResolvedValue({ telemetry: true, updateChannel: 'stable' });
    mocks.runUpdatePreflight.mockResolvedValue('continue');
    mocks.runForcedUpgradePreflight.mockResolvedValue('continue');

    await handleMainCommand(opts, '0.0.1-alpha.2');

    expect(runUpdatePreflight).toHaveBeenCalledWith('0.0.1-alpha.2', {
      track: expect.any(Function),
      configuredChannel: 'stable',
    });
    expect(mocks.runForcedUpgradePreflight).toHaveBeenCalledWith('0.0.1-alpha.2', {
      track: expect.any(Function),
      configuredChannel: 'stable',
    });
    expect(mocks.harness.close).toHaveBeenCalled();
  });

  it('skips update processing when interactive config resolution fails', async () => {
    const opts = defaultOpts();
    mocks.validateOptions.mockReturnValue({ options: opts, uiMode: 'shell' });
    mocks.harness.getConfig.mockRejectedValue(new Error('config unavailable'));
    mocks.runShell.mockResolvedValue(undefined);

    await handleMainCommand(opts, '0.0.1-alpha.2');

    expect(mocks.runForcedUpgradePreflight).not.toHaveBeenCalled();
    expect(mocks.runUpdatePreflight).not.toHaveBeenCalled();
    expect(mocks.harness.close).toHaveBeenCalled();
    expect(mocks.runShell).toHaveBeenCalledWith(opts, '0.0.1-alpha.2');
  });

  it('installs crash handlers before parsing CLI arguments', async () => {
    main();

    expect(mocks.installCrashHandlers).toHaveBeenCalledTimes(1);
    await waitForAssertion(() => {
      expect(mocks.installCrashHandlers.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.createProgram.mock.invocationCallOrder[0]!,
      );
      expect(mocks.parse).toHaveBeenCalledWith(process.argv);
    });
  });

  it('runs the staged-swap check before bootstrap and skips startup when it relaunches', async () => {
    mocks.maybeRelaunch.mockResolvedValueOnce(true);

    main();

    await waitForAssertion(() => {
      expect(mocks.maybeRelaunch).toHaveBeenCalledTimes(1);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.createProgram).not.toHaveBeenCalled();
  });

  it('passes the runtime context to the staged-swap check', async () => {
    main();

    await waitForAssertion(() => {
      expect(mocks.maybeRelaunch).toHaveBeenCalledWith(
        expect.objectContaining({
          exePath: process.execPath,
          argv: process.argv,
          currentVersion: '0.0.1-alpha.2',
          isNative: false,
        }),
      );
    });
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

  it('exits with SIGINT status when the forced upgrade prompt is interrupted', async () => {
    const opts = defaultOpts();
    mocks.validateOptions.mockReturnValue({ options: opts, uiMode: 'shell' });
    mocks.runForcedUpgradePreflight.mockResolvedValueOnce('interrupt');

    const exitCode = await runHandleMainCommand(opts);

    expect(exitCode).toBe(130);
    expect(mocks.runUpdatePreflight).not.toHaveBeenCalled();
    expect(mocks.runShell).not.toHaveBeenCalled();
  });

  it('exits without starting the shell once a forced upgrade is done', async () => {
    const opts = defaultOpts();
    mocks.validateOptions.mockReturnValue({ options: opts, uiMode: 'shell' });
    mocks.runForcedUpgradePreflight.mockResolvedValueOnce('exit');

    const exitCode = await runHandleMainCommand(opts);

    expect(exitCode).toBe(0);
    expect(mocks.runUpdatePreflight).not.toHaveBeenCalled();
    expect(mocks.runShell).not.toHaveBeenCalled();
  });

  it('still starts when the check for a downloaded update fails', async () => {
    mocks.maybeRelaunch.mockRejectedValueOnce(new Error('update state is damaged'));

    main();
    await waitForProgramArgs();

    expect(mocks.parse).toHaveBeenCalledWith(process.argv);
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
    expect(mocks.createKimiHarness).toHaveBeenCalledWith(expect.objectContaining({
      homeDir: '/tmp/kimi-home',
      telemetry: {
        track: mocks.track,
        withContext: mocks.withTelemetryContext,
        setContext: mocks.setTelemetryContext,
        setIdentity: expect.any(Function),
        flush: expect.any(Function),
      },
    }));
    expect(mocks.harness.ensureConfigFile).toHaveBeenCalledTimes(1);
    expect(mocks.initializeCliTelemetry).toHaveBeenCalledWith(expect.objectContaining({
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
    }));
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
      'Git Bash was not found on this Windows host. Checked: C:\\Program Files\\Git\\bin\\bash.exe.',
    );
    const red = (text: string): string => `\u001B[31m${text}\u001B[39m`;

    expect(formatStartupError(error, { errorStyle: red })).toBe(
      [
        '\u001B[31merror: Git Bash not found\u001B[39m',
        '',
        '\u001B[31mmessage:\u001B[39m',
        '\u001B[31mGit Bash was not found on this Windows host. Checked: C:\\Program Files\\Git\\bin\\bash.exe.\u001B[39m',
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

  it('keeps OSC7577_TOKEN for staged swap, strips it in bootstrap, and forwards it only to the interactive main shell', async () => {
    vi.stubEnv('OSC7577_TOKEN', 'osc-main-token');
    const opts = defaultOpts();
    let swapToken: string | undefined;
    let preflightToken: string | undefined = 'unobserved';
    let shellToken: string | undefined = 'unobserved';

    mocks.maybeRelaunch.mockImplementationOnce(async (deps) => {
      swapToken = deps?.env['OSC7577_TOKEN'];
      return false;
    });
    mocks.validateOptions.mockReturnValue({ options: opts, uiMode: 'shell' });
    mocks.runUpdatePreflight.mockImplementation(async () => {
      preflightToken = process.env['OSC7577_TOKEN'];
      return 'continue';
    });
    mocks.runShell.mockImplementation(async () => {
      shellToken = process.env['OSC7577_TOKEN'];
    });

    main();
    const programArgs = await waitForProgramArgs();
    expect(swapToken).toBe('osc-main-token');
    expect(process.env['OSC7577_TOKEN']).toBeUndefined();

    const mainAction = programArgs[1] as (options: CLIOptions) => void;
    mainAction(opts);
    await waitForAssertion(() => {
      expect(mocks.runShell).toHaveBeenCalledTimes(1);
    });
    expect(preflightToken).toBeUndefined();
    expect(shellToken).toBeUndefined();
    expect(mocks.runShell).toHaveBeenCalledWith(opts, '0.0.1-alpha.2', {
      programResumeToken: 'osc-main-token',
    });

    const migrateAction = programArgs[2] as (options: {
      run?: boolean;
      configOnly?: boolean;
    }) => void;
    migrateAction({ run: false, configOnly: false });
    await waitForAssertion(() => {
      expect(mocks.runShell).toHaveBeenCalledTimes(2);
    });
    expect(mocks.runShell).toHaveBeenNthCalledWith(
      2,
      expect.any(Object),
      '0.0.1-alpha.2',
      { migrateOnly: true },
    );
  });

  it('strips OSC7577_TOKEN before runPrompt in print mode', async () => {
    vi.stubEnv('OSC7577_TOKEN', 'osc-print-token');
    const opts: CLIOptions = { ...defaultOpts(), prompt: 'explain the repo' };
    let promptToken: string | undefined = 'unobserved';

    mocks.validateOptions.mockReturnValue({ options: opts, uiMode: 'print' });
    mocks.runPrompt.mockImplementation(async () => {
      promptToken = process.env['OSC7577_TOKEN'];
    });
    mocks.finalizeHeadlessRun.mockResolvedValue(void 0);

    main();
    const programArgs = await waitForProgramArgs();
    const mainAction = programArgs[1] as (options: CLIOptions) => void;
    mainAction(opts);

    await waitForAssertion(() => {
      expect(mocks.runPrompt).toHaveBeenCalledTimes(1);
    });
    expect(mocks.runForcedUpgradePreflight).not.toHaveBeenCalled();
    expect(mocks.runUpdatePreflight).not.toHaveBeenCalled();
    expect(promptToken).toBeUndefined();
  });
});

describe('subcommands started from the main entry', () => {
  type Action = (...args: never[]) => void;

  let originalExitCode: typeof process.exitCode;
  let stderr: string[];
  let exit: ReturnType<typeof vi.spyOn>;
  let home: string;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.flushDiagnosticLogs.mockResolvedValue(undefined);
    mocks.shutdownTelemetry.mockResolvedValue(undefined);
    mocks.harness.close.mockResolvedValue(undefined);
    originalExitCode = process.exitCode;
    process.exitCode = undefined;
    stderr = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderr.push(String(chunk));
      return true;
    });
    exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    home = mkdtempSync(join(tmpdir(), 'kimi-main-'));
    vi.stubEnv('KIMI_CODE_HOME', join(home, 'new'));
    vi.stubEnv('KIMI_SHARE_DIR', join(home, 'old'));
  });

  afterEach(() => {
    process.exitCode = originalExitCode;
    vi.restoreAllMocks();
    rmSync(home, { recursive: true, force: true });
  });

  async function action(position: number): Promise<(...args: unknown[]) => void> {
    main();
    return (await waitForProgramArgs())[position] as Action as (...args: unknown[]) => void;
  }

  function logHint(): string {
    return `See log: ${join(home, 'new', 'logs', 'kimi-code.log')}\n`;
  }

  it('hands the exit code of a finished prompt run to the forced exit', async () => {
    const opts: CLIOptions = { ...defaultOpts(), prompt: 'ship it' };
    mocks.validateOptions.mockReturnValue({ options: opts, uiMode: 'print' });
    mocks.runPrompt.mockResolvedValue(void 0);

    (await action(1))(opts);
    await vi.waitFor(() => {
      expect(mocks.finalizeHeadlessRun).toHaveBeenCalledOnce();
    });
    const exitCodeOf = mocks.finalizeHeadlessRun.mock.calls[0]?.[2] as () => number;

    expect(exitCodeOf()).toBe(0);
    process.exitCode = 3;
    expect(exitCodeOf()).toBe(3);
  });

  it('refuses kimi migrate --config-only without --run and starts nothing', async () => {
    (await action(2))({ run: false, configOnly: true });
    await vi.waitFor(() => {
      expect(process.exitCode).toBe(2);
    });

    expect(stderr).toEqual(['error: --config-only requires --run\n']);
    expect(mocks.runShell).not.toHaveBeenCalled();
  });

  it('migrates without a terminal for kimi migrate --run and reports the result as the exit code', async () => {
    mkdirSync(join(home, 'old'));
    writeFileSync(join(home, 'old', 'config.toml'), 'default_thinking = true\n');
    const stdout: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      stdout.push(String(chunk));
      return true;
    });

    (await action(2))({ run: true, configOnly: true });
    await vi.waitFor(() => {
      expect(process.exitCode).toBe(0);
    });
    expect(stdout.at(-1)).toMatch(/ result: complete — .*\n$/);
    expect(existsSync(join(home, 'new', 'migration-report.json'))).toBe(true);

    vi.stubEnv('KIMI_SHARE_DIR', join(home, 'new'));
    (await action(2))({ run: true, configOnly: true });
    await vi.waitFor(() => {
      expect(process.exitCode).toBe(2);
    });
    expect(stdout.at(-1)).toMatch(/ error: source and target are the same directory; refusing to migrate\n$/);
    expect(mocks.runShell).not.toHaveBeenCalled();
  });

  it('explains a failed interactive migration and exits 1', async () => {
    mocks.runShell.mockRejectedValueOnce(new Error('disk full'));

    (await action(2))({ run: false, configOnly: false });
    await vi.waitFor(() => {
      expect(exit).toHaveBeenCalled();
    });

    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(stderr.join('')).toBe(`error: failed to run migration: disk full\n${logHint()}`);
  });

  it('explains a failed upgrade, closes what it opened and exits 1', async () => {
    mocks.harness.ensureConfigFile.mockRejectedValueOnce(new Error('disk full'));

    (await action(4))(true);
    await vi.waitFor(() => {
      expect(exit).toHaveBeenCalled();
    });

    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(stderr.join('')).toBe(`error: failed to upgrade: disk full\n${logHint()}`);
    expect(mocks.handleUpgrade).not.toHaveBeenCalled();
    expect(mocks.harness.close).toHaveBeenCalledOnce();
  });

  it('exits with the result of an update download, and with 1 when the download crashes', async () => {
    mocks.runUpdateDownloadCommand.mockResolvedValueOnce(7);
    const download = await action(5);

    download('1.2.3', true, 'upgrade', 'stable');
    await vi.waitFor(() => {
      expect(exit).toHaveBeenCalledExactlyOnceWith(7);
    });
    expect(mocks.runUpdateDownloadCommand).toHaveBeenCalledExactlyOnceWith('1.2.3', true, 'upgrade', 'stable');

    exit.mockClear();
    mocks.runUpdateDownloadCommand.mockRejectedValueOnce(new Error('disk full'));
    download('1.2.3', false, undefined, undefined);
    await vi.waitFor(() => {
      expect(exit).toHaveBeenCalledExactlyOnceWith(1);
    });
  });

  it('refuses to run the executor on anything but standard input and output', async () => {
    (await action(6))('tcp://0.0.0.0:9000');
    await vi.waitFor(() => {
      expect(process.exitCode).toBe(2);
    });

    expect(stderr).toEqual([
      'error: exec-server supports only "--listen stdio" (got "--listen tcp://0.0.0.0:9000")\n',
    ]);
  });

  describe('running a script of a plugin', () => {
    let originalArgv: string[];

    beforeEach(() => {
      originalArgv = process.argv;
      mkdirSync(join(home, 'plugin'));
    });

    afterEach(() => {
      process.argv = originalArgv;
    });

    function script(folder: string, name: string): string {
      const path = join(home, folder, name);
      writeFileSync(
        path,
        "import { writeFileSync } from 'node:fs';\nwriteFileSync(process.argv[2], JSON.stringify(process.argv.slice(2)));\n",
      );
      return path;
    }

    it('passes the arguments on as if node had started the script', async () => {
      vi.stubEnv('KIMI_PLUGIN_ROOT', join(home, 'plugin'));
      const output = join(home, 'args.json');

      (await action(3))(script('plugin', 'server.mjs'), [output, '--port', '1']);
      await vi.waitFor(() => {
        expect(existsSync(output)).toBe(true);
      });

      expect(JSON.parse(readFileSync(output, 'utf8'))).toEqual([output, '--port', '1']);
      expect(process.argv[1]).toMatch(/server\.mjs$/);
      expect(exit).not.toHaveBeenCalled();
    });

    it.each([
      { problem: 'lies outside the plugin', root: 'plugin', message: 'Plugin node entry must be inside KIMI_PLUGIN_ROOT: ' },
      { problem: 'is started outside a plugin', root: undefined, message: 'KIMI_PLUGIN_ROOT is required to run a plugin node entry.' },
    ])('refuses a script that $problem and exits 1', async ({ root, message }) => {
      vi.stubEnv('KIMI_PLUGIN_ROOT', root === undefined ? undefined : join(home, root));
      const output = join(home, 'args.json');

      (await action(3))(script('.', 'elsewhere.mjs'), [output]);
      await vi.waitFor(() => {
        expect(exit).toHaveBeenCalled();
      });

      expect(exit).toHaveBeenCalledExactlyOnceWith(1);
      expect(stderr.join('')).toContain(message);
      expect(existsSync(output)).toBe(false);
    });
  });
});
