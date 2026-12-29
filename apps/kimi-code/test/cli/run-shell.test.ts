import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { createKimiDeviceId as createKimiDeviceIdFn } from '@moonshot-ai/kimi-code-account';
import { log } from '@moonshot-ai/kimi-code-sdk';
import { Box, TuiEvent } from '@moonshot-ai/pi-tui/dom';
import { normalize } from 'pathe';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { runShell } from '#/cli/run-shell';
import { CLI_SHUTDOWN_TIMEOUT_MS, HEADLESS_FORCE_EXIT_GRACE_MS } from '#/constant/app';
import type { WorktreeExitOutcome } from '#/tui/controllers/worktree-exit';
import { DEFAULT_LOCALE, setLocale } from '#/tui/i18n';
import { resetKimiRegionCache } from '#/utils/region';
import { quoteShellArg } from '#/utils/shell-quote';

import { captureProcessWrite, ExitCalled, mockProcessExit, restoreProcessListenersAfterTest } from '../helpers/process';

type CreateKimiDeviceId = typeof createKimiDeviceIdFn;

const mocks = vi.hoisted(() => {
  type TuiConfigFallback = {
    theme: 'dark' | 'light' | 'auto';
    editorCommand: string | null;
    notifications: { enabled: boolean; condition: 'unfocused' | 'always' };
  };

  class TuiConfigParseError extends Error {
    readonly fallback: TuiConfigFallback;

    constructor(fallback: TuiConfigFallback) {
      super('Invalid TUI config in ~/.kimi-code/tui.toml; using defaults.');
      this.fallback = fallback;
    }
  }

  const lifecycleTrack = vi.fn();

  return {
    loadTuiConfig: vi.fn(),
    detectTerminalTheme: vi.fn(),
    kimiHarnessConstructor: vi.fn(),
    harnessEnsureConfigFile: vi.fn(),
    harnessGetConfig: vi.fn(async () => ({
      providers: {},
      defaultModel: 'k2',
      telemetry: true,
    })),
    harnessGetConfigDiagnostics: vi.fn(async () => ({ warnings: [] as readonly string[] })),
    harnessResolveWorkLocation: vi.fn(
      async (cwd: string): Promise<{
        cwd: string;
        projectRoot: string;
        isGitRepo: boolean;
        worktree?: { root: string; name: string; repoRoot: string };
      }> => ({ cwd, projectRoot: cwd, isGitRepo: false }),
    ),
    harnessGetExperimentalFeatures: vi.fn(async (): Promise<{ id: string; enabled: boolean }[]> => []),
    harnessGetCachedAccessToken: vi.fn(),
    harnessClose: vi.fn(),
    detectPendingMigration: vi.fn<() => Promise<unknown>>(async () => null),
    harnessTrack: vi.fn(),
    kimiTuiConstructor: vi.fn(),
    tuiStart: vi.fn(),
    tuiGetStartupMcpMs: vi.fn(async () => 0),
    tuiGetCurrentSessionId: vi.fn(() => ''),
    tuiHasSessionContent: vi.fn(() => false),
    tuiPromptSshPassword: vi.fn(async () => 'secret'),
    createKimiDeviceId: vi.fn<CreateKimiDeviceId>(() => 'device-1'),
    initializeTelemetry: vi.fn(),
    setCrashPhase: vi.fn(),
    flushTelemetry: vi.fn(async () => {}),
    shutdownTelemetry: vi.fn(),
    telemetryTrack: vi.fn(),
    setTelemetryContext: vi.fn(),
    lifecycleTrack,
    withTelemetryContext: vi.fn(() => ({
      track: lifecycleTrack,
    })),
    resolveKimiHome: vi.fn((homeDir?: string) => homeDir ?? '/tmp/kimi-code-test-home'),
    flushDiagnosticLogsSync: vi.fn(),
    harnessCreatesDeviceIdOnConstruction: false,
    execFileSync: vi.fn<(_cmd: string) => string>(() => ''),
    spawnSync: vi.fn(),
    resolveCommandPath: vi.fn<(_cmd: string) => string | undefined>(() => '/bin/stty'),
    TuiConfigParseError,
  };
});

vi.mock('@moonshot-ai/kimi-code-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/kimi-code-sdk')>();
  const makeHarnessStub = (args: unknown[]) => {
    const options = args[0] as { readonly homeDir?: string } | undefined;
    const homeDir = options?.homeDir ?? '/tmp/kimi-code-test-home';
    return {
      homeDir,
      auth: {
        getCachedAccessToken: mocks.harnessGetCachedAccessToken,
      },
      ensureConfigFile: mocks.harnessEnsureConfigFile,
      getConfig: mocks.harnessGetConfig,
      getConfigDiagnostics: mocks.harnessGetConfigDiagnostics,
      resolveWorkLocation: mocks.harnessResolveWorkLocation,
      getExperimentalFeatures: mocks.harnessGetExperimentalFeatures,
      close: mocks.harnessClose,
      track: mocks.harnessTrack,
    };
  };
  return {
    ...actual,
    createKimiHarness: (...args: unknown[]) => {
      const options = args[0] as { readonly homeDir?: string } | undefined;
      const homeDir = options?.homeDir ?? '/tmp/kimi-code-test-home';
      if (mocks.harnessCreatesDeviceIdOnConstruction) {
        mocks.createKimiDeviceId(homeDir);
      }
      mocks.kimiHarnessConstructor(...args);
      return makeHarnessStub(args);
    },
  };
});

vi.mock('@moonshot-ai/kimi-code-sdk/lite', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/kimi-code-sdk/lite')>();
  return {
    ...actual,
    resolveKimiHome: mocks.resolveKimiHome,
    flushDiagnosticLogsSync: mocks.flushDiagnosticLogsSync,
  };
});

vi.mock('@moonshot-ai/kimi-code-account', async () => {
  const actual = await vi.importActual<typeof import('@moonshot-ai/kimi-code-account')>(
    '@moonshot-ai/kimi-code-account',
  );
  return {
    ...actual,
    createKimiDeviceId: mocks.createKimiDeviceId,
    KIMI_CODE_PROVIDER_NAME: 'kimi-code',
  };
});

vi.mock('@moonshot-ai/kimi-telemetry', () => ({
  initializeTelemetry: mocks.initializeTelemetry,
  setCrashPhase: mocks.setCrashPhase,
  flushTelemetry: mocks.flushTelemetry,
  shutdownTelemetry: mocks.shutdownTelemetry,
  track: mocks.telemetryTrack,
  setTelemetryContext: mocks.setTelemetryContext,
  setTelemetryIdentity: vi.fn(),
  withTelemetryContext: mocks.withTelemetryContext,
}));

vi.mock('../../src/tui/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/tui/config.js')>()),
  loadTuiConfig: mocks.loadTuiConfig,
  TuiConfigParseError: mocks.TuiConfigParseError,
}));

vi.mock('../../src/tui/index', () => ({
  KimiTUI: class {
    onExit?: () => Promise<void>;

    readonly state = { ui: { mode: 'regular' as const } };

    readonly worktreeExit: { outcome?: unknown } = {};

    constructor(...args: unknown[]) {
      mocks.kimiTuiConstructor(this, ...args);
    }

    start = mocks.tuiStart;
    getStartupMcpMs = mocks.tuiGetStartupMcpMs;
    getCurrentSessionId = mocks.tuiGetCurrentSessionId;
    hasSessionContent = mocks.tuiHasSessionContent;
    promptSshPassword = mocks.tuiPromptSshPassword;
  },
}));

vi.mock('../../src/tui/theme/detect', () => ({
  detectTerminalTheme: mocks.detectTerminalTheme,
}));

vi.mock('../../src/migration/index', async (importOriginal) => ({
  ...(await importOriginal()),
  detectPendingMigration: mocks.detectPendingMigration,
}));

vi.mock('node:child_process', () => ({
  execFile: vi.fn(),
  execFileSync: mocks.execFileSync,
  spawnSync: mocks.spawnSync,
}));

vi.mock('../../src/utils/process/resolve-command', () => ({
  resolveCommandPath: mocks.resolveCommandPath,
}));

describe('runShell', () => {
  beforeEach(() => {
    restoreProcessListenersAfterTest('uncaughtException', 'unhandledRejection');
    vi.stubEnv('KIMI_CODE_OAUTH_HOST', 'https://auth.kimi.com');
    vi.stubEnv('KIMI_CODE_TUI_FULL_SCREEN', '');
    vi.stubEnv('KIMI_CODE_TUI_ANIMATION_FPS', '');
    vi.stubEnv('TERM', 'xterm-256color');
    vi.stubEnv('TERMUX_VERSION', '');
    vi.stubEnv('TMUX', '');
    resetKimiRegionCache();
  });

  afterEach(() => {
    vi.clearAllMocks();
    setLocale(DEFAULT_LOCALE);
    resetKimiRegionCache();
    mocks.harnessGetConfig.mockResolvedValue({
      providers: {},
      defaultModel: 'k2',
      telemetry: true,
    });
    mocks.tuiGetStartupMcpMs.mockResolvedValue(0);
    mocks.tuiGetCurrentSessionId.mockReturnValue('');
    mocks.tuiHasSessionContent.mockReturnValue(false);
    mocks.createKimiDeviceId.mockImplementation(() => 'device-1');
    mocks.resolveKimiHome.mockImplementation(
      (homeDir?: string) => homeDir ?? '/tmp/kimi-code-test-home',
    );
    mocks.resolveCommandPath.mockImplementation(() => '/bin/stty');
    mocks.execFileSync.mockImplementation(() => '');
    mocks.harnessCreatesDeviceIdOnConstruction = false;
  });

  const minimalCliOptions = {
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

  function stubTuiStartup(): void {
    mocks.loadTuiConfig.mockResolvedValue({
      theme: 'dark',
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
    });
    mocks.tuiStart.mockResolvedValue(undefined);
  }

  async function withEnv(patch: Record<string, string | undefined>, fn: () => Promise<void>): Promise<void> {
    for (const [key, value] of Object.entries(patch)) vi.stubEnv(key, value);
    await fn();
  }

  it('builds the harness through the SDK factory', async () => {
    stubTuiStartup();
    await runShell(minimalCliOptions, '1.2.3-test');
    expect(mocks.kimiHarnessConstructor).toHaveBeenCalledTimes(1);
  });

  it('routes SSH password requests to the TUI after startup', async () => {
    stubTuiStartup();
    await runShell(minimalCliOptions, '1.2.3-test');
    const options = mocks.kimiHarnessConstructor.mock.calls[0]![0] as {
      sshPassword: {
        prompt: (environmentId: string) => Promise<string | undefined>;
        askpassCommand: readonly string[];
      };
    };
    await expect(options.sshPassword.prompt('dev-box')).resolves.toBe('secret');
    expect(mocks.tuiPromptSshPassword).toHaveBeenCalledExactlyOnceWith('dev-box');
    expect(options.sshPassword.askpassCommand).toEqual([
      process.execPath,
      ...process.execArgv,
      process.argv[1],
    ]);
  });

  it('constructs KimiHarness and KimiTUI with startup input', async () => {
    mocks.loadTuiConfig.mockResolvedValue({
      theme: 'dark',
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
    });
    mocks.tuiStart.mockResolvedValue(undefined);
    mocks.tuiGetStartupMcpMs.mockResolvedValue(47);
    mocks.tuiGetCurrentSessionId.mockReturnValue('ses-startup');

    const cliOptions = {
      session: undefined,
      continue: false,
      yolo: true,
      auto: false,
      plan: true,
      model: undefined,
      outputFormat: undefined,
      prompt: undefined,
      skillsDirs: [],
      agent: undefined,
      agentFiles: [],
      environment: undefined,
      addDirs: ['../shared', '/tmp/extra'],
    };

    await runShell(cliOptions, '1.2.3-test');

    expect(mocks.kimiHarnessConstructor).toHaveBeenCalledWith(
      expect.objectContaining({
        identity: expect.objectContaining({
          productName: 'kimi-code-cli',
          version: '1.2.3-test',
        }),
        sessionStartedProperties: { yolo: true, auto: false, plan: true, afk: false },
      }),
    );
    expect(mocks.harnessEnsureConfigFile).toHaveBeenCalledOnce();
    expect(mocks.harnessEnsureConfigFile.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.harnessGetConfig.mock.invocationCallOrder[0]!,
    );
    if (process.platform !== 'win32') {
      expect(execFileSync).toHaveBeenCalledWith('/bin/stty', ['-ixon'], {
        stdio: ['inherit', 'ignore', 'ignore'],
      });
    } else {
      expect(execFileSync).not.toHaveBeenCalled();
    }
    expect(mocks.kimiTuiConstructor).toHaveBeenCalledTimes(1);
    expect(mocks.createKimiDeviceId).toHaveBeenCalledWith(
      '/tmp/kimi-code-test-home',
      expect.any(Object),
    );
    expect(mocks.initializeTelemetry).toHaveBeenCalledWith({
      homeDir: '/tmp/kimi-code-test-home',
      deviceId: 'device-1',
      enabled: true,
      appName: 'kimi-code-cli',
      version: '1.2.3-test',
      uiMode: 'shell',
      model: 'k2',
      sessionId: undefined,
      resendSavedEventsAfter: expect.any(Promise),
      region: 'mainland-cn',
      regionSource: 'env',
      resolveRegion: expect.any(Function),
      endpoint: expect.any(Function),
      getAccessToken: expect.any(Function),
      getIdentity: expect.any(Function),
      onUnexpectedError: expect.any(Function),
    });
    const telemetryOptions = mocks.initializeTelemetry.mock.calls[0]![0] as {
      endpoint: () => string;
    };
    expect(telemetryOptions.endpoint()).toBe('https://telemetry-logs.kimi.com/v1/event');
    expect(mocks.setCrashPhase).toHaveBeenCalledWith('runtime');

    const [, harness, startupInput] = mocks.kimiTuiConstructor.mock.calls[0]!;
    expect(harness).toBeTypeOf('object');
    expect(startupInput).toMatchObject({
      cliOptions,
      additionalDirs: ['../shared', '/tmp/extra'],
      tuiConfig: {
        theme: 'dark',
        editorCommand: null,
        notifications: { enabled: true, condition: 'unfocused' },
      },
      version: '1.2.3-test',
      workDir: process.cwd(),
      resolvedTuiMode: 'fullscreen',
      telemetryDisabled: false,
    });
    expect(mocks.tuiStart).toHaveBeenCalledOnce();
    expect(mocks.withTelemetryContext).toHaveBeenCalledWith({ sessionId: 'ses-startup' });
    expect(mocks.lifecycleTrack).toHaveBeenCalledWith('startup_perf', {
      duration_ms: expect.any(Number),
      config_ms: expect.any(Number),
      init_ms: expect.any(Number),
      mcp_ms: 47,
      tui_mode: 'regular',
      tui_mode_config: 'unset',
      tui_mode_fallback: undefined,
    });
  });

  it('passes resolved worktree location metadata to the TUI when launched inside a Kimi worktree', async () => {
    stubTuiStartup();
    const worktree = {
      root: '/home/me/.kimi-code/worktrees/wd_repo/fix-login',
      name: 'fix-login',
      repoRoot: '/home/me/repo',
    };
    mocks.harnessResolveWorkLocation.mockResolvedValueOnce({
      cwd: `${worktree.root}/pkg`,
      projectRoot: '/home/me/repo',
      isGitRepo: true,
      worktree,
    });

    await runShell(minimalCliOptions, '1.2.3-test');

    expect(mocks.harnessResolveWorkLocation).toHaveBeenCalledExactlyOnceWith(process.cwd());
    const [, , startupInput] = mocks.kimiTuiConstructor.mock.calls[0]!;
    expect(startupInput).toMatchObject({
      workDir: `${worktree.root}/pkg`,
      projectRoot: '/home/me/repo',
      isGitRepo: true,
      worktree,
    });
  });

  it('passes -w to the TUI and leaves runs without -w alone', async () => {
    stubTuiStartup();

    await runShell({ ...minimalCliOptions, worktree: '', worktreeBase: 'v1.2.0' }, '1.2.3-test');
    const [, , startupInput] = mocks.kimiTuiConstructor.mock.calls[0]!;
    expect(startupInput).toMatchObject({ cliOptions: { worktree: '', worktreeBase: 'v1.2.0' } });

    await runShell(minimalCliOptions, '1.2.3-test');
    expect(mocks.kimiTuiConstructor.mock.calls[1]![2]).toHaveProperty('cliOptions', minimalCliOptions);
  });

  it('tells the TUI whether the tui_dom experimental flag is on', async () => {
    stubTuiStartup();
    mocks.harnessGetExperimentalFeatures.mockResolvedValueOnce([{ id: 'tui_dom', enabled: true }]);

    await runShell(minimalCliOptions, '1.2.3-test');
    await runShell(minimalCliOptions, '1.2.3-test');

    expect(mocks.kimiTuiConstructor.mock.calls.map(([, , startupInput]) => startupInput.tuiDom)).toEqual([true, false]);
  });

  it('resolves relative --agent-file against the launch directory when -w is set', async () => {
    stubTuiStartup();
    const launchDir = await mkdtemp(join(tmpdir(), 'kimi-shell-agent-launch-'));
    await writeFile(
      join(launchDir, 'local.md'),
      '---\nname: local-agent\ndescription: Local.\n---\n\nPrompt.\n',
    );
    const cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(launchDir);
    try {
      await runShell(
        { ...minimalCliOptions, worktree: 'fix-login', agentFiles: ['./local.md'] },
        '1.2.3-test',
      );
      const [, , startupInput] = mocks.kimiTuiConstructor.mock.calls[0]!;
      expect(startupInput).toMatchObject({ agentProfile: 'local-agent', cliOptions: { worktree: 'fix-login' } });
      expect(mocks.kimiHarnessConstructor).toHaveBeenCalledWith(
        expect.objectContaining({ agentFiles: [normalize(join(launchDir, 'local.md'))] }),
      );
    } finally {
      cwdSpy.mockRestore();
      await rm(launchDir, { recursive: true, force: true });
    }
  });

  async function expectSuccessfulExit(onExit: () => Promise<void>, exit: ReturnType<typeof mockProcessExit>): Promise<void> {
    const windows = process.platform === 'win32';
    const previous = process.exitCode;
    vi.useFakeTimers();
    try {
      const done = onExit().catch((error: unknown) => {
        if (!(error instanceof ExitCalled)) throw error;
        return error.code;
      });
      await vi.advanceTimersByTimeAsync(CLI_SHUTDOWN_TIMEOUT_MS);
      expect(await done).toBe(windows ? undefined : 0);
      expect(exit.mock.calls).toEqual(windows ? [] : [[0]]);
      expect(process.exitCode).toBe(windows ? 0 : previous);
    } finally {
      vi.useRealTimers();
      process.exitCode = previous;
    }
  }

  describe('Windows terminal shutdown', () => {
    beforeEach(() => {
      const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
      const previous = process.exitCode;
      Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' });
      onTestFinished(() => {
        vi.useRealTimers();
        process.exitCode = previous;
        Object.defineProperty(process, 'platform', platform);
      });
      stubTuiStartup();
    });

    it.each(['drained', 'blocked'])('keeps the successful status and bounds cleanup with %s output', async (state) => {
      await runShell(minimalCliOptions, '1.2.3-test');
      const [tui] = mocks.kimiTuiConstructor.mock.calls[0]! as [{ onExit: () => Promise<void> }];
      vi.useFakeTimers();
      process.exitCode = 9;
      const exit = vi.spyOn(process, 'exit').mockImplementation(vi.fn<() => never>());
      onTestFinished(() => { exit.mockRestore(); });
      const flush = new Map<string, () => void>();
      for (const name of ['stdout', 'stderr'] as const) {
        const write = vi.spyOn(process[name], 'write').mockImplementation(((_chunk: string, cb?: () => void) => {
          if (typeof cb === 'function') flush.set(name, cb);
          return false;
        }) as never);
        onTestFinished(() => { write.mockRestore(); });
      }
      let finished = false;
      const done = tui.onExit().then(() => { finished = true; });
      await vi.advanceTimersByTimeAsync(0);
      expect(exit).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(0);
      expect(flush.size).toBe(2);
      flush.get('stdout')!();
      await vi.advanceTimersByTimeAsync(1);
      expect(finished).toBe(false);
      if (state === 'drained') {
        flush.get('stderr')!();
      } else {
        await vi.advanceTimersByTimeAsync(CLI_SHUTDOWN_TIMEOUT_MS - 1);
      }
      await done;
      await vi.advanceTimersByTimeAsync(HEADLESS_FORCE_EXIT_GRACE_MS - 1);
      expect(exit).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(exit).toHaveBeenCalledExactlyOnceWith(0);
    });

    it('leaves the exit code and process lifetime to the foreground task', async () => {
      await runShell(minimalCliOptions, '1.2.3-test');
      const [tui] = mocks.kimiTuiConstructor.mock.calls[0]! as [{
        onExit: () => Promise<void>;
        exitForegroundTask: (code: number) => Promise<void>;
      }];
      const exit = mockProcessExit();
      const task = vi.fn(async (_code: number) => {});
      tui.exitForegroundTask = task;
      process.exitCode = 7;
      vi.useFakeTimers();
      const stdout = captureProcessWrite('stdout');
      try {
        await tui.onExit();
        await vi.advanceTimersByTimeAsync(CLI_SHUTDOWN_TIMEOUT_MS + HEADLESS_FORCE_EXIT_GRACE_MS);
        expect(task).toHaveBeenCalledExactlyOnceWith(0);
        expect(process.exitCode).toBe(7);
        expect(exit).not.toHaveBeenCalled();
      } finally {
        exit.mockRestore();
        stdout.restore();
      }
    });

    it('still forces a requested interrupt to exit immediately with 130', async () => {
      await runShell(minimalCliOptions, '1.2.3-test');
      const [tui] = mocks.kimiTuiConstructor.mock.calls[0]! as [{ onExit: (code: number) => Promise<void> }];
      const exit = mockProcessExit();
      const stdout = captureProcessWrite('stdout');
      try {
        await expect(tui.onExit(130)).rejects.toBeInstanceOf(ExitCalled);
        expect(exit).toHaveBeenCalledExactlyOnceWith(130);
      } finally {
        exit.mockRestore();
        stdout.restore();
      }
    });
  });

  it('prints the TUI exit error instead of Bye', async () => {
    stubTuiStartup();
    const stdout = captureProcessWrite('stdout');
    const stderr = captureProcessWrite('stderr');
    const exitSpy = mockProcessExit();
    try {
      await runShell(minimalCliOptions, '1.2.3-test');
      const [tui] = mocks.kimiTuiConstructor.mock.calls[0]! as [
        { exitError?: string; onExit: (code?: number) => Promise<void> },
      ];
      tui.exitError = 'error: A worktree already exists at /wt/fix-login.';
      await expect(tui.onExit(1)).rejects.toBeInstanceOf(ExitCalled);
      expect(exitSpy).toHaveBeenCalledExactlyOnceWith(1);
      expect(stdout.text()).toBe('');
      expect(stderr.text()).toBe('error: A worktree already exists at /wt/fix-login.\n');
    } finally {
      exitSpy.mockRestore();
      stdout.restore();
      stderr.restore();
    }
  });

  it('prints what happened to the worktree on stderr before Bye', async () => {
    stubTuiStartup();
    mocks.tuiGetCurrentSessionId.mockReturnValue('ses-1');
    mocks.tuiHasSessionContent.mockReturnValue(true);
    const exitSpy = mockProcessExit();
    const output: string[] = [];
    const spies: { mockRestore(): void }[] = [];
    try {
      await withEnv({ HOME: '/home/user', USERPROFILE: '/home/user' }, async () => {
        await runShell(minimalCliOptions, '1.2.3-test');
        const [tui] = mocks.kimiTuiConstructor.mock.calls[0]! as [
          { worktreeExit: { outcome?: WorktreeExitOutcome }; onExit: () => Promise<void> },
        ];
        tui.worktreeExit.outcome = {
          kind: 'kept',
          name: 'fix-login',
          path: '/home/user/.kimi-code/worktrees/wd_repo_abc/fix-login',
          branch: undefined,
          uniqueCommits: 2,
          uncommittedFiles: 0,
        };
        for (const stream of ['stdout', 'stderr'] as const) {
          spies.push(
            vi.spyOn(process[stream], 'write').mockImplementation(((chunk: string) => {
              if (chunk !== '') output.push(`${stream}:${chunk}`);
              return true;
            }) as never),
          );
        }
        await expectSuccessfulExit(tui.onExit, exitSpy);
      });
      expect(output).toEqual([
        'stderr: Kept worktree fix-login at ~/.kimi-code/worktrees/wd_repo_abc/fix-login (detached HEAD).\n' +
          ' 2 commits exist only in this worktree. To keep them on a branch:\n' +
          `   git -C ${quoteShellArg('/home/user/.kimi-code/worktrees/wd_repo_abc/fix-login')} switch -c <branch-name>\n`,
        'stdout: Bye!\n',
        'stderr:\n To resume this session: kimi -r ses-1\n',
      ]);
    } finally {
      for (const spy of spies) spy.mockRestore();
      exitSpy.mockRestore();
    }
  });

  it('never runs stty on Windows, where it would resolve into the untrusted cwd', async () => {
    stubTuiStartup();
    const originalPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      await runShell(minimalCliOptions, '1.2.3-test');
      expect(execFileSync).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform });
    }
  });

  it.skipIf(process.platform === 'win32')('skips stty when it cannot be resolved outside the untrusted cwd', async () => {
    stubTuiStartup();
    mocks.resolveCommandPath.mockReturnValue(undefined);
    await runShell(minimalCliOptions, '1.2.3-test');
    expect(mocks.resolveCommandPath).toHaveBeenCalledWith('stty');
    expect(execFileSync).not.toHaveBeenCalled();
  });

  it('resolves the --agent profile into the TUI startup input', async () => {
    mocks.loadTuiConfig.mockResolvedValue({
      theme: 'dark',
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
    });
    mocks.tuiStart.mockResolvedValue(undefined);

    await runShell(
      {
        session: undefined,
        continue: false,
        yolo: false,
        auto: false,
        plan: false,
        model: undefined,
        outputFormat: undefined,
        prompt: undefined,
        skillsDirs: [],
        agent: 'reviewer',
        agentFiles: [],
        environment: undefined,
      },
      '1.2.3-test',
    );

    const [, , startupInput] = mocks.kimiTuiConstructor.mock.calls[0]!;
    expect(startupInput).toMatchObject({ agentProfile: 'reviewer' });
  });

  it('forwards the telemetry opt-out from config to the TUI startup input', async () => {
    stubTuiStartup();
    mocks.harnessGetConfig.mockResolvedValue({
      providers: {},
      defaultModel: 'k2',
      telemetry: false,
    });

    await runShell(minimalCliOptions, '1.2.3-test');

    const [, , startupInput] = mocks.kimiTuiConstructor.mock.calls[0]!;
    expect(startupInput).toMatchObject({ telemetryDisabled: true });
  });

  it('wires flushTelemetry into the harness telemetry client', async () => {
    stubTuiStartup();

    await runShell(minimalCliOptions, '1.2.3-test');

    const [harnessOptions] = mocks.kimiHarnessConstructor.mock.calls[0]!;
    await harnessOptions.telemetry.flush();
    expect(mocks.flushTelemetry).toHaveBeenCalledOnce();
  });

  it('forwards skillsDirs from CLI options to the harness', async () => {
    mocks.loadTuiConfig.mockResolvedValue({
      theme: 'dark',
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
    });
    mocks.tuiStart.mockResolvedValue(undefined);

    await runShell(
      {
        session: undefined,
        continue: false,
        yolo: false,
        auto: false,
        plan: false,
        model: undefined,
        outputFormat: undefined,
        prompt: undefined,
        skillsDirs: ['/skills'],
        agent: undefined,
        agentFiles: [],
        environment: undefined,
      },
      '1.2.3-test',
    );

    expect(mocks.kimiHarnessConstructor).toHaveBeenCalledWith(
      expect.objectContaining({ skillDirs: ['/skills'] }),
    );
  });

  it('resolves a relative --skills-dir from the directory the command was started in', async () => {
    mocks.loadTuiConfig.mockResolvedValue({
      theme: 'dark',
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
    });
    mocks.tuiStart.mockResolvedValue(undefined);
    const repository = await mkdtemp(join(tmpdir(), 'kimi-launch-paths-'));
    const launchDir = join(repository, 'src');
    await mkdir(join(repository, '.git'));
    await mkdir(launchDir);
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(launchDir);

    try {
      await runShell(
        {
          session: undefined,
          continue: false,
          yolo: false,
          auto: false,
          plan: false,
          model: undefined,
          outputFormat: undefined,
          prompt: undefined,
          skillsDirs: ['./local-skills'],
          agent: undefined,
          agentFiles: [],
          environment: undefined,
        },
        '1.2.3-test',
      );
    } finally {
      cwd.mockRestore();
      await rm(repository, { recursive: true, force: true });
    }

    expect(mocks.kimiHarnessConstructor).toHaveBeenCalledWith(
      expect.objectContaining({ skillDirs: [normalize(join(repository, 'local-skills'))] }),
    );
  });

  it('tracks first launch when device id creation reports first launch', async () => {
    mocks.loadTuiConfig.mockResolvedValue({
      theme: 'dark',
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
    });
    mocks.tuiStart.mockResolvedValue(undefined);
    mocks.createKimiDeviceId.mockImplementationOnce((homeDir, options) => {
      const deviceId = `device-for-${homeDir}`;
      options?.onFirstLaunch?.(deviceId);
      return deviceId;
    });

    await runShell(
      {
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
      '1.2.3-test',
    );

    expect(mocks.createKimiDeviceId).toHaveBeenCalledWith(
      '/tmp/kimi-code-test-home',
      expect.objectContaining({ onFirstLaunch: expect.any(Function) }),
    );
    expect(mocks.harnessTrack).toHaveBeenCalledWith('first_launch');
  });

  it('registers first launch before harness construction can create the device id', async () => {
    mocks.loadTuiConfig.mockResolvedValue({
      theme: 'dark',
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
    });
    mocks.tuiStart.mockResolvedValue(undefined);
    mocks.harnessCreatesDeviceIdOnConstruction = true;
    const createdHomes = new Set<string>();
    mocks.createKimiDeviceId.mockImplementation((homeDir, options) => {
      const deviceId = `device-for-${homeDir}`;
      if (!createdHomes.has(homeDir)) {
        createdHomes.add(homeDir);
        options?.onFirstLaunch?.(deviceId);
      }
      return deviceId;
    });

    await runShell(
      {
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
      '1.2.3-test',
    );

    expect(mocks.createKimiDeviceId).toHaveBeenNthCalledWith(
      1,
      '/tmp/kimi-code-test-home',
      expect.objectContaining({ onFirstLaunch: expect.any(Function) }),
    );
    expect(mocks.createKimiDeviceId.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.kimiHarnessConstructor.mock.invocationCallOrder[0]!,
    );
    expect(mocks.kimiHarnessConstructor).toHaveBeenCalledWith(
      expect.objectContaining({ homeDir: '/tmp/kimi-code-test-home' }),
    );
    expect(mocks.harnessTrack).toHaveBeenCalledWith('first_launch');
  });

  it('binds startup_perf to the session captured before MCP metrics resolve', async () => {
    mocks.loadTuiConfig.mockResolvedValue({
      theme: 'dark',
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
    });
    mocks.tuiStart.mockResolvedValue(undefined);
    let currentSessionId = 'ses-startup';
    mocks.tuiGetCurrentSessionId.mockImplementation(() => currentSessionId);
    mocks.tuiGetStartupMcpMs.mockImplementation(async () => {
      currentSessionId = 'ses-later';
      return 47;
    });

    await runShell(
      {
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
      '1.2.3-test',
    );

    expect(mocks.withTelemetryContext).toHaveBeenCalledWith({ sessionId: 'ses-startup' });
    expect(mocks.withTelemetryContext).not.toHaveBeenCalledWith({ sessionId: 'ses-later' });
    expect(mocks.lifecycleTrack).toHaveBeenCalledWith('startup_perf', {
      duration_ms: expect.any(Number),
      config_ms: expect.any(Number),
      init_ms: expect.any(Number),
      mcp_ms: 47,
      tui_mode: 'regular',
      tui_mode_config: 'unset',
      tui_mode_fallback: undefined,
    });
  });

  it('bridges OAuth refresh outcomes to telemetry', async () => {
    mocks.loadTuiConfig.mockResolvedValue({
      theme: 'dark',
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
    });
    mocks.tuiStart.mockResolvedValue(undefined);

    await runShell(
      {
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
      '1.2.3-test',
    );

    const [harnessOptions] = mocks.kimiHarnessConstructor.mock.calls[0] as [
      {
        readonly onOAuthRefresh: (
          outcome:
            | { readonly success: true }
            | { readonly success: false; readonly reason: 'unauthorized' | 'network_or_other' },
        ) => void;
      },
    ];

    harnessOptions.onOAuthRefresh({ success: true });
    harnessOptions.onOAuthRefresh({ success: false, reason: 'unauthorized' });
    harnessOptions.onOAuthRefresh({ success: false, reason: 'network_or_other' });

    expect(mocks.telemetryTrack).toHaveBeenCalledWith('oauth_refresh', { outcome: 'success' });
    expect(mocks.telemetryTrack).toHaveBeenCalledWith('oauth_refresh', {
      outcome: 'error',
      reason: 'unauthorized',
    });
    expect(mocks.telemetryTrack).toHaveBeenCalledWith('oauth_refresh', {
      outcome: 'error',
      reason: 'network_or_other',
    });
  });

  it('detects auto theme and forwards config parse warnings as startup notice', async () => {
    mocks.loadTuiConfig.mockRejectedValue(
      new mocks.TuiConfigParseError({
        theme: 'auto',
        editorCommand: 'vim',
        notifications: { enabled: true, condition: 'always' },
      }),
    );
    mocks.detectTerminalTheme.mockResolvedValue('light');
    mocks.tuiStart.mockResolvedValue(undefined);

    await runShell(
      {
        session: '',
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
      '1.2.3-test',
    );

    expect(mocks.detectTerminalTheme).toHaveBeenCalledOnce();
    const [, , startupInput] = mocks.kimiTuiConstructor.mock.calls[0]!;
    expect(startupInput).toMatchObject({
      startupNotice: 'Invalid TUI config in ~/.kimi-code/tui.toml; using defaults.',
      tuiConfig: {
        theme: 'auto',
        editorCommand: 'vim',
        notifications: { enabled: true, condition: 'always' },
      },
    });
  });

  it('forwards per-field tui.toml warnings into the startup notice', async () => {
    mocks.loadTuiConfig.mockImplementationOnce(
      async (_filePath?: string, warn?: (message: string) => void) => {
        warn?.(
          '[tui.toml] ignoring invalid wheel_scroll_lines value: 0.5 (expected "auto" or a positive integer)',
        );
        return {
          theme: 'dark',
          editorCommand: null,
          notifications: { enabled: true, condition: 'unfocused' },
        };
      },
    );
    mocks.tuiStart.mockResolvedValue(undefined);

    await runShell(minimalCliOptions, '1.2.3-test');

    const [, , startupInput] = mocks.kimiTuiConstructor.mock.calls[0]!;
    expect(startupInput).toMatchObject({
      startupNotice:
        '[tui.toml] ignoring invalid wheel_scroll_lines value: 0.5 (expected "auto" or a positive integer)',
    });
  });

  it('passes the KIMI_CODE_TUI_ANIMATION_FPS frame rate to the TUI', async () => {
    vi.stubEnv('KIMI_CODE_TUI_ANIMATION_FPS', '25');
    mocks.loadTuiConfig.mockResolvedValue({
      theme: 'dark',
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
    });
    mocks.tuiStart.mockResolvedValue(undefined);

    await runShell(
      {
        session: '',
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
      '1.2.3-test',
    );

    const [, , startupInput] = mocks.kimiTuiConstructor.mock.calls[0]!;
    expect(startupInput).toMatchObject({ animationFrameRate: 25, startupNotice: undefined });
  });

  it('adds an ignored KIMI_CODE_TUI_ANIMATION_FPS to the startup notice after a tui.toml warning', async () => {
    vi.stubEnv('KIMI_CODE_TUI_ANIMATION_FPS', 'fast');
    mocks.loadTuiConfig.mockRejectedValue(
      new mocks.TuiConfigParseError({
        theme: 'dark',
        editorCommand: null,
        notifications: { enabled: true, condition: 'unfocused' },
      }),
    );
    mocks.tuiStart.mockResolvedValue(undefined);

    await runShell(
      {
        session: '',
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
      '1.2.3-test',
    );

    const [, , startupInput] = mocks.kimiTuiConstructor.mock.calls[0]!;
    expect(startupInput).toMatchObject({
      animationFrameRate: undefined,
      startupNotice: 'Invalid TUI config in ~/.kimi-code/tui.toml; using defaults.\n' +
        'Ignored KIMI_CODE_TUI_ANIMATION_FPS="fast": expected a whole number from 1 to 60.',
    });
  });

  it('leaves config.toml diagnostics to the TUI instead of the startup notice', async () => {
    mocks.loadTuiConfig.mockResolvedValue({
      theme: 'dark',
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
    });
    mocks.harnessGetConfigDiagnostics.mockResolvedValue({
      warnings: ['Ignored invalid config in config.toml: loop_control.'],
    });
    mocks.tuiStart.mockResolvedValue(undefined);

    await runShell(
      {
        session: '',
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
      '1.2.3-test',
    );

    const [, , startupInput] = mocks.kimiTuiConstructor.mock.calls[0]!;
    expect(startupInput).toMatchObject({
      startupNotice: undefined,
    });
  });

  it('flushes diagnostic logs synchronously before exiting on a runtime crash', async () => {
    mocks.loadTuiConfig.mockResolvedValue({
      theme: 'dark',
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
    });
    mocks.tuiStart.mockResolvedValue(undefined);

    const processOnSpy = vi.spyOn(process, 'on');
    const stdout = captureProcessWrite('stdout');
    const exitSpy = mockProcessExit();

    try {
      await runShell(
        {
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
        '1.2.3-test',
      );

      const handler = processOnSpy.mock.calls.find(
        ([event]) => event === 'uncaughtException',
      )?.[1] as ((error: unknown) => void) | undefined;
      expect(handler).toBeDefined();

      expect(() => handler?.(new Error('boom'))).toThrow(ExitCalled);
      expect(mocks.flushDiagnosticLogsSync).toHaveBeenCalledOnce();
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(mocks.flushDiagnosticLogsSync.mock.invocationCallOrder[0]!).toBeLessThan(
        exitSpy.mock.invocationCallOrder[0]!,
      );
    } finally {
      processOnSpy.mockRestore();
      exitSpy.mockRestore();
      stdout.restore();
    }
  });

  it('flushes diagnostic logs synchronously before exiting on an unhandled rejection', async () => {
    mocks.loadTuiConfig.mockResolvedValue({
      theme: 'dark',
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
    });
    mocks.tuiStart.mockResolvedValue(undefined);

    const processOnSpy = vi.spyOn(process, 'on');
    const stdout = captureProcessWrite('stdout');
    const exitSpy = mockProcessExit();

    try {
      await runShell(
        {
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
        '1.2.3-test',
      );

      const handler = processOnSpy.mock.calls.find(
        ([event]) => event === 'unhandledRejection',
      )?.[1] as ((reason: unknown) => void) | undefined;
      expect(handler).toBeDefined();

      expect(() => handler?.(new Error('boom'))).toThrow(ExitCalled);
      expect(mocks.flushDiagnosticLogsSync).toHaveBeenCalledOnce();
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(mocks.flushDiagnosticLogsSync.mock.invocationCallOrder[0]!).toBeLessThan(
        exitSpy.mock.invocationCallOrder[0]!,
      );
    } finally {
      processOnSpy.mockRestore();
      exitSpy.mockRestore();
      stdout.restore();
    }
  });

  it('logs an error that a TUI callback throws, and goes on', async () => {
    stubTuiStartup();
    const logError = vi.spyOn(log, 'error').mockImplementation(() => {});
    const stdout = captureProcessWrite('stdout');
    const exitSpy = mockProcessExit();

    try {
      await runShell(minimalCliOptions, '1.2.3-test');
      const error = new Error('listener failed');
      const listened: string[] = [];
      const box = new Box();
      box.addEventListener('change', () => {
        throw error;
      });
      box.addEventListener('change', () => listened.push('second'));
      box.dispatchEvent(new TuiEvent('change'));

      expect(logError).toHaveBeenCalledExactlyOnceWith('TUI callback threw an error', { error });
      expect(listened).toEqual(['second']);
      expect(exitSpy).not.toHaveBeenCalled();
    } finally {
      logError.mockRestore();
      exitSpy.mockRestore();
      stdout.restore();
    }
  });

  it('closes the harness when TUI startup fails', async () => {
    mocks.loadTuiConfig.mockResolvedValue({
      theme: 'dark',
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
    });
    mocks.tuiStart.mockRejectedValue(new Error('boom'));

    await expect(
      runShell(
        {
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
        '1.2.3-test',
      ),
    ).rejects.toThrow('boom');

    expect(mocks.setCrashPhase).toHaveBeenCalledWith('shutdown');
    expect(mocks.harnessTrack).toHaveBeenCalledWith('exit', {
      duration_ms: expect.any(Number),
      tui_mode: 'regular',
      tui_mode_config: 'unset',
      tui_mode_fallback: undefined,
    });
    expect(mocks.shutdownTelemetry).toHaveBeenCalledOnce();
    expect(mocks.harnessClose).toHaveBeenCalledOnce();
  });

  it.each(['succeeds', 'fails'])('resends saved telemetry only after startup %s', async (outcome) => {
    mocks.loadTuiConfig.mockResolvedValue({
      theme: 'dark',
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
    });
    const start = Promise.withResolvers<void>();
    mocks.tuiStart.mockReturnValue(start.promise);
    const running = runShell(
      {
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
      '1.2.3-test',
    );
    const finished = Promise.allSettled([running]);
    await vi.waitFor(() => {
      expect(mocks.tuiStart).toHaveBeenCalled();
    });
    const { resendSavedEventsAfter } = mocks.initializeTelemetry.mock.calls[0]![0] as {
      resendSavedEventsAfter: Promise<void>;
    };
    const waiting = Symbol('waiting');
    expect(await Promise.race([resendSavedEventsAfter, Promise.resolve(waiting)])).toBe(waiting);

    if (outcome === 'succeeds') start.resolve();
    else start.reject(new Error('boom'));

    await expect(resendSavedEventsAfter).resolves.toBeUndefined();
    await finished;
  });

  it('tracks exit and prints resume instructions from the TUI exit handler', async () => {
    mocks.loadTuiConfig.mockResolvedValue({
      theme: 'dark',
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
    });
    mocks.tuiStart.mockResolvedValue(undefined);
    mocks.tuiGetCurrentSessionId.mockReturnValue('ses-1');
    mocks.tuiHasSessionContent.mockReturnValue(true);

    const stdout = captureProcessWrite('stdout');
    const stderr = captureProcessWrite('stderr');
    const exitSpy = mockProcessExit();

    try {
      await runShell(
        {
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
        '1.2.3-test',
      );
      const [tui] = mocks.kimiTuiConstructor.mock.calls[0]!;
      mocks.harnessTrack.mockClear();
      mocks.lifecycleTrack.mockClear();
      mocks.withTelemetryContext.mockClear();

      await expectSuccessfulExit((tui as { onExit: () => Promise<void> }).onExit, exitSpy);

      expect(mocks.setCrashPhase).toHaveBeenCalledWith('shutdown');
      expect(mocks.withTelemetryContext).toHaveBeenCalledWith({ sessionId: 'ses-1' });
      expect(mocks.lifecycleTrack).toHaveBeenCalledWith('exit', {
        duration_ms: expect.any(Number),
        tui_mode: 'regular',
        tui_mode_config: 'unset',
        tui_mode_fallback: undefined,
      });
      expect(mocks.harnessTrack).not.toHaveBeenCalledWith('exit', expect.anything());
      expect(mocks.shutdownTelemetry).toHaveBeenCalledOnce();
      expect(stdout.text()).toBe(' Bye!\n');
      expect(stderr.text()).toContain(' To resume this session: kimi -r ses-1');
    } finally {
      exitSpy.mockRestore();
      stdout.restore();
      stderr.restore();
    }
  });

  it('says goodbye in the language of tui.toml', async () => {
    stubTuiStartup();
    mocks.loadTuiConfig.mockResolvedValue({
      theme: 'dark',
      language: 'zh',
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
    });
    mocks.tuiGetCurrentSessionId.mockReturnValue('ses-1');
    mocks.tuiHasSessionContent.mockReturnValue(true);
    const stdout = captureProcessWrite('stdout');
    const stderr = captureProcessWrite('stderr');
    const exitSpy = mockProcessExit();
    try {
      await runShell(minimalCliOptions, '1.2.3-test');
      const [tui] = mocks.kimiTuiConstructor.mock.calls[0]! as [{ onExit: () => Promise<void> }];

      await expectSuccessfulExit(tui.onExit, exitSpy);

      expect(stdout.text()).toBe(' 再见！\n');
      expect(stderr.text()).toContain(' 恢复本次会话：kimi -r ses-1');
    } finally {
      exitSpy.mockRestore();
      stdout.restore();
      stderr.restore();
    }
  });

  it('leaves out the resume instructions when nothing was said', async () => {
    stubTuiStartup();
    mocks.tuiGetCurrentSessionId.mockReturnValue('ses-1');
    const stdout = captureProcessWrite('stdout');
    const stderr = captureProcessWrite('stderr');
    const exitSpy = mockProcessExit();
    try {
      await runShell(minimalCliOptions, '1.2.3-test');
      const [tui] = mocks.kimiTuiConstructor.mock.calls[0]! as [{ onExit: () => Promise<void> }];

      await expectSuccessfulExit(tui.onExit, exitSpy);

      expect(stdout.text()).toBe(' Bye!\n');
      expect(stderr.text()).toBe('');
    } finally {
      exitSpy.mockRestore();
      stdout.restore();
      stderr.restore();
    }
  });

  it('prints the opened web URL from the TUI exit handler when set', async () => {
    mocks.loadTuiConfig.mockResolvedValue({
      theme: 'dark',
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
    });
    mocks.tuiStart.mockResolvedValue(undefined);
    mocks.tuiGetCurrentSessionId.mockReturnValue('ses-1');
    mocks.tuiHasSessionContent.mockReturnValue(true);

    const stdout = captureProcessWrite('stdout');
    const stderr = captureProcessWrite('stderr');
    const exitSpy = mockProcessExit();

    try {
      await runShell(
        {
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
        '1.2.3-test',
      );
      const [tui] = mocks.kimiTuiConstructor.mock.calls[0]!;
      const openedUrl = 'http://127.0.0.1:58627/sessions/ses-1#token=tok-1';
      (tui as { exitOpenUrl?: string }).exitOpenUrl = openedUrl;

      await expectSuccessfulExit((tui as { onExit: () => Promise<void> }).onExit, exitSpy);

      expect(stderr.text()).toContain(' To resume this session: kimi -r ses-1');
      expect(stderr.text()).toContain('open ');
      expect(stderr.text()).toContain(openedUrl);
    } finally {
      exitSpy.mockRestore();
      stdout.restore();
      stderr.restore();
    }
  });

  it('surfaces an invalid target config as an error for kimi migrate, not silently', async () => {
    mocks.loadTuiConfig.mockResolvedValue({
      theme: 'dark',
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
    });
    mocks.detectPendingMigration.mockResolvedValue({ totalSessions: 1 });
    mocks.harnessGetConfig.mockRejectedValue(
      new Error('Invalid configuration in ~/.kimi-code/config.toml'),
    );

    await expect(
      runShell(
        {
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
        '1.2.3-test',
        { migrateOnly: true },
      ),
    ).rejects.toThrow('Invalid configuration');
    expect(mocks.tuiStart).not.toHaveBeenCalled();
  });

  it('refuses migration when KIMI_SHARE_DIR resolves to the Kimi Code home', async () => {
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      await withEnv({ KIMI_SHARE_DIR: '/tmp/kimi-code-test-home' }, async () => {
        await runShell(minimalCliOptions, '1.2.3-test', { migrateOnly: true });
      });
      expect(mocks.detectPendingMigration).not.toHaveBeenCalled();
      expect(mocks.harnessClose).toHaveBeenCalledOnce();
      expect(mocks.tuiStart).not.toHaveBeenCalled();
      expect(stderrSpy).toHaveBeenCalledWith(expect.stringContaining('KIMI_SHARE_DIR'));
    } finally {
      stderrSpy.mockRestore();
    }
  });

  it('resolves fullscreen by default when tui_mode is unset', async () => {
    stubTuiStartup();
    await runShell(minimalCliOptions, '1.2.3-test');

    const [, , startupInput] = mocks.kimiTuiConstructor.mock.calls[0]!;
    expect(startupInput).toMatchObject({ resolvedTuiMode: 'fullscreen' });
    expect(mocks.harnessTrack).toHaveBeenCalledWith(
      'startup_perf',
      expect.objectContaining({
        tui_mode_config: 'unset',
        tui_mode_fallback: undefined,
      }),
    );
  });

  it('keeps explicit regular in tui.toml', async () => {
    mocks.loadTuiConfig.mockResolvedValue({
      theme: 'dark',
      tuiMode: 'regular',
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
    });
    mocks.tuiStart.mockResolvedValue(undefined);

    await runShell(minimalCliOptions, '1.2.3-test');

    const [, , startupInput] = mocks.kimiTuiConstructor.mock.calls[0]!;
    expect(startupInput).toMatchObject({ resolvedTuiMode: 'regular' });
    expect(mocks.harnessTrack).toHaveBeenCalledWith(
      'startup_perf',
      expect.objectContaining({
        tui_mode_config: 'regular',
        tui_mode_fallback: undefined,
      }),
    );
  });

  it('records tui_mode_fallback when fullscreen is downgraded by tmux -CC control mode', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' });
    onTestFinished(() => {
      Object.defineProperty(process, 'platform', platform);
    });
    mocks.loadTuiConfig.mockResolvedValue({
      theme: 'dark',
      tuiMode: 'fullscreen',
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
    });
    mocks.tuiStart.mockResolvedValue(undefined);
    mocks.resolveCommandPath.mockImplementation((cmd: string) =>
      cmd === 'tmux' ? '/usr/bin/tmux' : '/bin/stty',
    );
    mocks.execFileSync.mockImplementation((cmd: string) => (cmd === '/usr/bin/tmux' ? '1\n' : ''));

    await withEnv(
      {
        TMUX: '/tmp/tmux-501/default,123,0',
        TERM_PROGRAM: 'tmux',
        TERM: 'tmux-256color',
      },
      async () => {
        await runShell(minimalCliOptions, '1.2.3-test');
      },
    );

    const [, , startupInput] = mocks.kimiTuiConstructor.mock.calls[0]!;
    expect(startupInput).toMatchObject({ resolvedTuiMode: 'regular' });
    expect(mocks.harnessTrack).toHaveBeenCalledWith(
      'startup_perf',
      expect.objectContaining({
        tui_mode: 'regular',
        tui_mode_config: 'fullscreen',
        tui_mode_fallback: 'tmux_cc',
      }),
    );
  });

  it('forwards programResumeToken to KimiTUI only when provided', async () => {
    stubTuiStartup();
    await runShell(minimalCliOptions, '1.2.3-test');
    const [, , defaultStartupInput] = mocks.kimiTuiConstructor.mock.calls[0]! as [
      unknown,
      unknown,
      Record<string, unknown>,
    ];
    expect('programResumeToken' in defaultStartupInput).toBe(false);

    mocks.kimiTuiConstructor.mockClear();
    await runShell(minimalCliOptions, '1.2.3-test', { programResumeToken: 'shell-token' });
    const [, , tokenStartupInput] = mocks.kimiTuiConstructor.mock.calls[0]! as [
      unknown,
      unknown,
      Record<string, unknown>,
    ];
    expect(tokenStartupInput['programResumeToken']).toBe('shell-token');
  });
});
