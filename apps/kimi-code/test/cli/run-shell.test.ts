import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { createKimiDeviceId as createKimiDeviceIdFn } from '@moonshot-ai/kimi-code-oauth';
import { normalize } from 'pathe';

import { runShell, type RunShellChildProcess } from '#/cli/run-shell';
import { OptionConflictError } from '#/cli/options';
import { t } from '#/i18n';
import { resetKimiRegionCache } from '#/utils/region';

import { captureProcessWrite, ExitCalled, mockProcessExit } from '../helpers/process';
import { setEnv, restoreEnvs } from '../helpers/stubs';

const requireReal = createRequire(import.meta.url);

type CreateKimiDeviceId = typeof createKimiDeviceIdFn;

const mocks = (() => {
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

  const lifecycleTrack = jest.fn();

  return {
    loadTuiConfig: jest.fn(),
    detectTerminalTheme: jest.fn(),
    kimiHarnessConstructor: jest.fn(),
    harnessEnsureConfigFile: jest.fn(),
    harnessGetConfig: jest.fn(async () => ({
      providers: {},
      defaultModel: 'k2',
      telemetry: true,
    })),
    harnessGetConfigDiagnostics: jest.fn(async () => ({ warnings: [] as readonly string[] })),
    harnessGetExperimentalFeatures: jest.fn(
      (): Promise<readonly { id: string; enabled: boolean }[]> => Promise.resolve([]),
    ),
    harnessGetWorkspaceTrustInfo: jest.fn(() => Promise.resolve({ trusted: true })),
    harnessCreateWorktree: jest.fn((..._args: unknown[]): Promise<unknown> => Promise.resolve()),
    harnessRunWorktreeSetupScript: jest.fn(() => Promise.resolve({ exitCode: 0 })),
    harnessListWorktrees: jest.fn((repoRoot: string): Promise<unknown> =>
      Promise.resolve({
        repoRoot,
        currentCheckoutRoot: repoRoot,
        bare: false,
        worktrees: [] as unknown[],
      }),
    ),
    harnessGetCachedAccessToken: jest.fn(),
    harnessClose: jest.fn(),
    detectPendingMigration: jest.fn<() => Promise<unknown>>(async () => null),
    harnessTrack: jest.fn(),
    harnessSetEngineLocale: jest.fn(),
    kimiTuiConstructor: jest.fn(),
    tuiStart: jest.fn(),
    tuiGetStartupMcpMs: jest.fn(async () => 0),
    tuiGetCurrentSessionId: jest.fn(() => ''),
    tuiHasSessionContent: jest.fn(() => false),
    tuiPromptSshPassword: jest.fn(async () => 'secret'),
    createKimiDeviceId: jest.fn<CreateKimiDeviceId>(() => 'device-1'),
    initializeTelemetry: jest.fn(),
    setCrashPhase: jest.fn(),
    shutdownTelemetry: jest.fn(),
    telemetryTrack: jest.fn(),
    setTelemetryContext: jest.fn(),
    lifecycleTrack,
    withTelemetryContext: jest.fn(() => ({
      track: lifecycleTrack,
    })),
    resolveKimiHome: jest.fn((homeDir?: string) => homeDir ?? '/tmp/kimi-code-test-home'),
    flushDiagnosticLogsSync: jest.fn(),
    harnessCreatesDeviceIdOnConstruction: false,
    execFileSync: jest.fn(() => ''),
    spawnSync: jest.fn(),
    resolveCommandPath: jest.fn(() => '/bin/stty' as string | undefined),
    TuiConfigParseError,
  };
})();

function childProcessStub(): RunShellChildProcess {
  return {
    execFileSync: mocks.execFileSync as unknown as RunShellChildProcess['execFileSync'],
    spawnSync: mocks.spawnSync as unknown as RunShellChildProcess['spawnSync'],
  };
}

jest.mock('@moonshot-ai/kimi-code-sdk', () => {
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
      getExperimentalFeatures: mocks.harnessGetExperimentalFeatures,
      getWorkspaceTrustInfo: mocks.harnessGetWorkspaceTrustInfo,
      createWorktree: mocks.harnessCreateWorktree,
      runWorktreeSetupScript: mocks.harnessRunWorktreeSetupScript,
      listWorktrees: mocks.harnessListWorktrees,
      close: mocks.harnessClose,
      track: mocks.harnessTrack,
      setEngineLocale: mocks.harnessSetEngineLocale,
    };
  };
  return {
    ...requireReal('@moonshot-ai/kimi-code-sdk'),
    resolveKimiHome: mocks.resolveKimiHome,
    flushDiagnosticLogsSync: mocks.flushDiagnosticLogsSync,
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

jest.mock('@moonshot-ai/kimi-code-oauth', () => ({
  ...requireReal('@moonshot-ai/kimi-code-oauth'),
  createKimiDeviceId: mocks.createKimiDeviceId,
  KIMI_CODE_PROVIDER_NAME: 'kimi-code',
}));

jest.mock('@moonshot-ai/kimi-telemetry', () => ({
  initializeTelemetry: mocks.initializeTelemetry,
  setCrashPhase: mocks.setCrashPhase,
  shutdownTelemetry: mocks.shutdownTelemetry,
  track: mocks.telemetryTrack,
  setTelemetryContext: mocks.setTelemetryContext,
  withTelemetryContext: mocks.withTelemetryContext,
}));

jest.mock('../../src/tui/config', () => ({
  loadTuiConfig: mocks.loadTuiConfig,
  TuiConfigParseError: mocks.TuiConfigParseError,
}));

jest.mock('../../src/tui/index', () => ({
  KimiTUI: class {
    onExit?: () => Promise<void>;

    readonly state = { ui: { mode: 'regular' as const } };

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

jest.mock('../../src/tui/theme/detect', () => ({
  detectTerminalTheme: mocks.detectTerminalTheme,
}));

jest.mock('../../src/migration/index', () => ({
  ...requireReal('../../src/migration/index'),
  detectPendingMigration: mocks.detectPendingMigration,
}));

jest.mock('../../src/utils/process/resolve-command', () => ({
  resolveCommandPath: mocks.resolveCommandPath,
}));

describe('runShell', () => {
  beforeEach(() => {
    // Pin region to cn: the telemetry endpoint assertion below must not
    // follow the dev machine's own login/marker state.
    setEnv('KIMI_CODE_OAUTH_HOST', 'https://auth.kimi.com');
    setEnv('KIMI_CODE_EXPERIMENTAL_FLAG', '');
    setEnv('KIMI_CODE_TUI_FULL_SCREEN', '');
    setEnv('KIMI_CODE_TUI_ANIMATION_FPS', '');
    setEnv('TERM', 'xterm-256color');
    setEnv('TERMUX_VERSION', '');
    setEnv('TMUX', '');
    resetKimiRegionCache();
  });

  afterEach(() => {
    jest.clearAllMocks();
    restoreEnvs();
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
    mocks.harnessCreatesDeviceIdOnConstruction = false;
  });

  const minimalCliOptions = {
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

  function stubTuiStartup(): void {
    mocks.loadTuiConfig.mockResolvedValue({
      theme: 'dark',
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
    });
    mocks.tuiStart.mockResolvedValue(undefined);
  }

  function withEnv(
    patch: Record<string, string | undefined>,
    fn: () => Promise<void>,
  ): Promise<void> {
    const saved: Record<string, string | undefined> = {};
    for (const key of Object.keys(patch)) {
      saved[key] = process.env[key];
      const value = patch[key];
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    return fn().finally(() => {
      for (const key of Object.keys(patch)) {
        const value = saved[key];
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    });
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
    expect(mocks.tuiPromptSshPassword).toHaveBeenCalledTimes(1);
    expect(mocks.tuiPromptSshPassword).toHaveBeenCalledWith('dev-box');
    expect(options.sshPassword.askpassCommand).toEqual([
      process.execPath,
      ...process.execArgv,
      process.argv[1]!,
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
      environment: undefined,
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
      addDirs: ['../shared', '/tmp/extra'],
    };

    await runShell(cliOptions, '1.2.3-test', {
      childProcess: childProcessStub(),
    });

    expect(mocks.kimiHarnessConstructor).toHaveBeenCalledWith(
      expect.objectContaining({
        identity: expect.objectContaining({
          productName: 'kimi-code-cli',
          version: '1.2.3-test',
        }),
        sessionStartedProperties: { yolo: true, auto: false, plan: true, afk: false },
      }),
    );
    expect(mocks.harnessEnsureConfigFile).toHaveBeenCalledTimes(1);
    expect(mocks.harnessEnsureConfigFile.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.harnessGetConfig.mock.invocationCallOrder[0]!,
    );
    // stty is resolved to an absolute path before the trust gate and skipped
    // entirely on Windows (a bare `stty` name would resolve into the
    // untrusted cwd).
    if (process.platform !== 'win32') {
      expect(mocks.execFileSync).toHaveBeenCalledWith('/bin/stty', ['-ixon'], {
        stdio: ['inherit', 'ignore', 'ignore'],
      });
    } else {
      expect(mocks.execFileSync).not.toHaveBeenCalled();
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
      region: 'mainland-cn',
      regionSource: 'env',
      resolveRegion: expect.any(Function),
      endpoint: expect.any(Function),
      getAccessToken: expect.any(Function),
      onUnexpectedError: expect.any(Function),
    });
    // The endpoint resolver defers to the active region profile at flush time.
    const telemetryOptions = mocks.initializeTelemetry.mock.calls[0]![0] as {
      endpoint: () => string;
    };
    expect(telemetryOptions.endpoint()).toBe('https://telemetry-logs.kimi.com/v1/event');
    expect(mocks.setCrashPhase).toHaveBeenCalledWith('runtime');

    const [, harness, startupInput] = mocks.kimiTuiConstructor.mock.calls[0]!;
    expect(typeof harness).toBe('object');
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
      resolvedTuiMode: 'regular',
      telemetryDisabled: false,
    });
    expect(mocks.tuiStart).toHaveBeenCalledTimes(1);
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

  it('never runs stty on Windows, where it would resolve into the untrusted cwd', async () => {
    stubTuiStartup();
    const originalPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      await runShell(minimalCliOptions, '1.2.3-test', {
        childProcess: childProcessStub(),
      });
      expect(mocks.execFileSync).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform });
    }
  });

  it('skips stty when it cannot be resolved outside the untrusted cwd', async () => {
    stubTuiStartup();
    if (process.platform === 'win32') return;
    mocks.resolveCommandPath.mockReturnValue(undefined);
    await runShell(minimalCliOptions, '1.2.3-test', {
      childProcess: childProcessStub(),
    });
    expect(mocks.resolveCommandPath).toHaveBeenCalledWith('stty');
    expect(mocks.execFileSync).not.toHaveBeenCalled();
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
        agent: 'reviewer',
        agentFiles: [],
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

  it('forwards skillsDirs from CLI options to the harness', async () => {
    mocks.loadTuiConfig.mockResolvedValue({
      theme: 'dark',
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
    });
    mocks.tuiStart.mockResolvedValue(undefined);

    await runShell(
      {
        environment: undefined,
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
      },
      '1.2.3-test',
    );

    expect(mocks.kimiHarnessConstructor).toHaveBeenCalledWith(
      expect.objectContaining({ skillDirs: ['/skills'] }),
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
        environment: undefined,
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
      },
      '1.2.3-test',
    );

    expect(mocks.detectTerminalTheme).toHaveBeenCalledTimes(1);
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

  it('passes the KIMI_CODE_TUI_ANIMATION_FPS frame rate to the TUI', async () => {
    setEnv('KIMI_CODE_TUI_ANIMATION_FPS', '25');
    stubTuiStartup();

    await runShell(minimalCliOptions, '1.2.3-test');

    const [, , startupInput] = mocks.kimiTuiConstructor.mock.calls[0]!;
    expect(startupInput).toMatchObject({ animationFrameRate: 25, startupNotice: undefined });
  });

  it('adds an ignored KIMI_CODE_TUI_ANIMATION_FPS to the startup notice after a tui.toml warning', async () => {
    setEnv('KIMI_CODE_TUI_ANIMATION_FPS', 'fast');
    mocks.loadTuiConfig.mockRejectedValue(
      new mocks.TuiConfigParseError({
        theme: 'dark',
        editorCommand: null,
        notifications: { enabled: true, condition: 'unfocused' },
      }),
    );
    mocks.tuiStart.mockResolvedValue(undefined);

    await runShell(minimalCliOptions, '1.2.3-test');

    const [, , startupInput] = mocks.kimiTuiConstructor.mock.calls[0]!;
    expect(startupInput).toMatchObject({
      animationFrameRate: undefined,
      startupNotice:
        'Invalid TUI config in ~/.kimi-code/tui.toml; using defaults.\n' +
        'Ignored KIMI_CODE_TUI_ANIMATION_FPS="fast": expected a whole number from 1 to 60.',
    });
  });

  it('forwards per-field tui.toml warnings into the startup notice', async () => {
    mocks.loadTuiConfig.mockImplementationOnce(
      (_filePath?: string, warn?: (message: string) => void) => {
        warn?.(
          '[tui.toml] ignoring invalid wheel_scroll_lines value: 0.5 (expected "auto" or a positive integer)',
        );
        return Promise.resolve({
          theme: 'dark',
          editorCommand: null,
          notifications: { enabled: true, condition: 'unfocused' },
        });
      },
    );
    mocks.tuiStart.mockResolvedValue(undefined);

    await runShell(minimalCliOptions, '1.2.3-test');

    const startupInput = mocks.kimiTuiConstructor.mock.calls[0]?.[2];
    expect(startupInput).toMatchObject({
      startupNotice:
        '[tui.toml] ignoring invalid wheel_scroll_lines value: 0.5 (expected "auto" or a positive integer)',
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
        environment: undefined,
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
      },
      '1.2.3-test',
    );

    // Diagnostics render in warning yellow via `showConfigWarningsIfAny` at
    // `finishStartup`; the (dim) startup notice stays reserved for things like
    // tui.toml parse errors, so the same warning is not shown twice.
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

    const processOnSpy = jest.spyOn(process, 'on');
    const stdout = captureProcessWrite('stdout');
    const exitSpy = mockProcessExit();

    try {
      await runShell(
        {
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
        },
        '1.2.3-test',
      );

      const handler = (processOnSpy.mock.calls as Array<[string, (error: unknown) => void]>).find(
        ([event]) => event === 'uncaughtException',
      )?.[1] as ((error: unknown) => void) | undefined;
      expect(handler).toBeDefined();

      // The async log sink cannot flush before process.exit() runs, so the
      // crash handler must force a synchronous flush or the crash reason is
      // lost (regression: uncaughtException logs never reached disk).
      expect(() => handler?.(new Error('boom'))).toThrow(ExitCalled);
      expect(mocks.flushDiagnosticLogsSync).toHaveBeenCalledTimes(1);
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

    const processOnSpy = jest.spyOn(process, 'on');
    const stdout = captureProcessWrite('stdout');
    const exitSpy = mockProcessExit();

    try {
      await runShell(
        {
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
        },
        '1.2.3-test',
      );

      const handler = (processOnSpy.mock.calls as Array<[string, (error: unknown) => void]>).find(
        ([event]) => event === 'unhandledRejection',
      )?.[1] as ((reason: unknown) => void) | undefined;
      expect(handler).toBeDefined();

      expect(() => handler?.(new Error('boom'))).toThrow(ExitCalled);
      expect(mocks.flushDiagnosticLogsSync).toHaveBeenCalledTimes(1);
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
    expect(mocks.shutdownTelemetry).toHaveBeenCalledTimes(1);
    expect(mocks.harnessClose).toHaveBeenCalledTimes(1);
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
        },
        '1.2.3-test',
      );
      const [tui] = mocks.kimiTuiConstructor.mock.calls[0]!;
      mocks.harnessTrack.mockClear();
      mocks.lifecycleTrack.mockClear();
      mocks.withTelemetryContext.mockClear();

      await expect((tui as { onExit: () => Promise<void> }).onExit()).rejects.toBeInstanceOf(
        ExitCalled,
      );

      expect(mocks.setCrashPhase).toHaveBeenCalledWith('shutdown');
      expect(mocks.withTelemetryContext).toHaveBeenCalledWith({ sessionId: 'ses-1' });
      expect(mocks.lifecycleTrack).toHaveBeenCalledWith('exit', {
        duration_ms: expect.any(Number),
        tui_mode: 'regular',
        tui_mode_config: 'unset',
        tui_mode_fallback: undefined,
      });
      expect(mocks.harnessTrack).not.toHaveBeenCalledWith('exit', expect.anything());
      expect(mocks.shutdownTelemetry).toHaveBeenCalledTimes(1);
      expect(stdout.text()).toBe(' Bye!\n');
      expect(stderr.text()).toContain(' To resume this session: kimi -r ses-1');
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
        },
        '1.2.3-test',
      );
      const [tui] = mocks.kimiTuiConstructor.mock.calls[0]!;
      const openedUrl = 'http://127.0.0.1:58627/sessions/ses-1#token=tok-1';
      (tui as { exitOpenUrl?: string }).exitOpenUrl = openedUrl;

      await expect((tui as { onExit: () => Promise<void> }).onExit()).rejects.toBeInstanceOf(
        ExitCalled,
      );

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

    // A broken config.toml must fail loudly — `kimi migrate` must not swallow
    // it and proceed, or the user never learns their config is broken.
    await expect(
      runShell(
        {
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
        },
        '1.2.3-test',
        { migrateOnly: true },
      ),
    ).rejects.toThrow('Invalid configuration');
    expect(mocks.tuiStart).not.toHaveBeenCalled();
  });

  it('refuses migration when KIMI_SHARE_DIR resolves to the Kimi Code home', async () => {
    const stderrSpy = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      await withEnv({ KIMI_SHARE_DIR: '/tmp/kimi-code-test-home' }, async () => {
        await runShell(minimalCliOptions, '1.2.3-test', { migrateOnly: true });
      });
      expect(mocks.detectPendingMigration).not.toHaveBeenCalled();
      expect(mocks.harnessClose).toHaveBeenCalledTimes(1);
      expect(mocks.tuiStart).not.toHaveBeenCalled();
      expect(stderrSpy).toHaveBeenCalledWith(expect.stringContaining('KIMI_SHARE_DIR'));
    } finally {
      stderrSpy.mockRestore();
    }
  });

  describe('-w/--worktree', () => {
    function sampleCreated() {
      return {
        worktree: {
          path: '/tmp/home/worktrees/wd_repo/fix-login',
          name: 'fix-login',
          head: '1234567890abcdef',
          branch: undefined,
          missing: false,
          managed: true,
        },
        repoRoot: '/repo',
        sourceRoot: '/repo',
        cwd: '/tmp/home/worktrees/wd_repo/fix-login',
        cwdFallback: false,
        copiedFiles: [],
        sourceDirty: false,
        setupScript: undefined,
      };
    }

    it('rejects -w before starting the TUI while the worktree flag is off', async () => {
      stubTuiStartup();
      mocks.harnessGetExperimentalFeatures.mockResolvedValueOnce([{ id: 'worktree', enabled: false }]);

      const failure = await runShell(
        { ...minimalCliOptions, worktree: 'fix-login' },
        '1.2.3-test',
      ).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(OptionConflictError);
      expect((failure as Error).message).toBe(
        `${t('errorCodes.worktreeDisabled')}. ${t('errorCodes.worktreeDisabledAction')}`,
      );
      expect(mocks.harnessClose).toHaveBeenCalledTimes(1);
      expect(mocks.harnessCreateWorktree).not.toHaveBeenCalled();
      expect(mocks.kimiTuiConstructor).not.toHaveBeenCalled();
    });

    it('creates a worktree and starts the TUI in its cwd with launch-relative paths', async () => {
      stubTuiStartup();
      const launchDir = await mkdtemp(join(tmpdir(), 'kimi-shell-worktree-launch-'));
      await writeFile(
        join(launchDir, 'local.md'),
        '---\nname: local-agent\ndescription: Local.\n---\n\nPrompt.\n',
      );
      const cwdSpy = jest.spyOn(process, 'cwd').mockReturnValue(launchDir);
      const created = sampleCreated();
      mocks.harnessGetExperimentalFeatures.mockResolvedValueOnce([{ id: 'worktree', enabled: true }]);
      mocks.harnessCreateWorktree.mockResolvedValueOnce(created);
      mocks.harnessListWorktrees.mockResolvedValueOnce({
        repoRoot: '/repo',
        currentCheckoutRoot: '/repo',
        bare: false,
        worktrees: [created.worktree],
      });

      try {
        await runShell(
          {
            ...minimalCliOptions,
            worktree: '',
            worktreeBase: 'v1.2.0',
            agentFiles: ['./local.md'],
            addDirs: ['../shared'],
          },
          '1.2.3-test',
        );

        expect(mocks.harnessCreateWorktree).toHaveBeenCalledWith({
          cwd: launchDir,
          name: '',
          base: 'v1.2.0',
        });
        const [, , startupInput] = mocks.kimiTuiConstructor.mock.calls[0]! as [
          unknown,
          unknown,
          {
            workDir: string;
            agentProfile?: string;
            startupNotice?: string;
            additionalDirs?: readonly string[];
            cliOptions: { agentFiles: readonly string[]; environment?: string };
          },
        ];
        expect(startupInput.workDir).toBe(created.cwd);
        expect(startupInput.agentProfile).toBe('local-agent');
        expect(startupInput.cliOptions.environment).toBe('local');
        expect(startupInput.cliOptions.agentFiles).toEqual([
          normalize(join(launchDir, 'local.md')),
        ]);
        expect(startupInput.additionalDirs).toEqual([normalize(join(launchDir, '../shared'))]);
        expect(startupInput.startupNotice).toContain(
          t('tui.statusMessages.worktreeCreated', {
            path: created.worktree.path,
            checkout: t('tui.statusMessages.worktreeDetachedAt', { sha: '1234567' }),
          }),
        );
      } finally {
        cwdSpy.mockRestore();
        await rm(launchDir, { recursive: true, force: true });
      }
    });

    it('reports a creation failure and exits without starting the TUI', async () => {
      stubTuiStartup();
      mocks.harnessGetExperimentalFeatures.mockResolvedValueOnce([{ id: 'worktree', enabled: true }]);
      mocks.harnessCreateWorktree.mockRejectedValueOnce(new Error('git worktree add failed'));
      const stderrSpy = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
      try {
        await runShell({ ...minimalCliOptions, worktree: 'fix-login' }, '1.2.3-test');

        expect(stderrSpy).toHaveBeenCalledWith(expect.stringContaining('error: git worktree add failed'));
        expect(mocks.harnessClose).toHaveBeenCalledTimes(1);
        expect(mocks.kimiTuiConstructor).not.toHaveBeenCalled();
        expect(process.exitCode).toBe(1);
      } finally {
        process.exitCode = 0;
        stderrSpy.mockRestore();
      }
    });

    it('reports the retained worktree path when the setup script fails', async () => {
      stubTuiStartup();
      const created = {
        ...sampleCreated(),
        setupScript: '/tmp/home/worktrees/wd_repo/fix-login/.kimi-code/worktree-setup.sh',
      };
      mocks.harnessGetExperimentalFeatures.mockResolvedValueOnce([{ id: 'worktree', enabled: true }]);
      mocks.harnessCreateWorktree.mockResolvedValueOnce(created);
      mocks.harnessRunWorktreeSetupScript.mockResolvedValueOnce({ exitCode: 2 });
      mocks.harnessListWorktrees.mockResolvedValueOnce({
        repoRoot: '/repo',
        currentCheckoutRoot: '/repo',
        bare: false,
        worktrees: [created.worktree],
      });
      const stderrSpy = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
      try {
        await runShell({ ...minimalCliOptions, worktree: 'fix-login' }, '1.2.3-test');

        expect(mocks.kimiTuiConstructor).not.toHaveBeenCalled();
        expect(process.exitCode).toBe(1);
        expect(stderrSpy).toHaveBeenCalledWith(
          expect.stringContaining(
            t('tui.statusMessages.mainError', {
              message: t('tui.statusMessages.worktreeSetupFailed', {
                script: '.kimi-code/worktree-setup.sh',
                code: 2,
              }),
            }),
          ),
        );
        expect(stderrSpy).toHaveBeenCalledWith(
          expect.stringContaining(
            t('tui.statusMessages.worktreeCreated', {
              path: created.worktree.path,
              checkout: t('tui.statusMessages.worktreeDetachedAt', { sha: '1234567' }),
            }),
          ),
        );
      } finally {
        process.exitCode = 0;
        stderrSpy.mockRestore();
      }
    });

    it('refuses -w when the project is not trusted', async () => {
      stubTuiStartup();
      mocks.harnessGetExperimentalFeatures.mockResolvedValueOnce([{ id: 'worktree', enabled: true }]);
      mocks.harnessGetWorkspaceTrustInfo.mockResolvedValueOnce({ trusted: false });
      const stderrSpy = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
      try {
        await runShell({ ...minimalCliOptions, worktree: 'fix-login' }, '1.2.3-test');

        expect(mocks.harnessCreateWorktree).not.toHaveBeenCalled();
        expect(stderrSpy).toHaveBeenCalledWith(
          expect.stringContaining(t('tui.statusMessages.worktreeNotTrusted')),
        );
        expect(mocks.kimiTuiConstructor).not.toHaveBeenCalled();
        expect(process.exitCode).toBe(1);
      } finally {
        process.exitCode = 0;
        stderrSpy.mockRestore();
      }
    });

    it('leaves runs without -w alone', async () => {
      stubTuiStartup();
      await runShell(minimalCliOptions, '1.2.3-test');

      expect(mocks.harnessGetExperimentalFeatures).not.toHaveBeenCalled();
      expect(mocks.harnessCreateWorktree).not.toHaveBeenCalled();
      const [, , startupInput] = mocks.kimiTuiConstructor.mock.calls[0]! as [
        unknown,
        unknown,
        { workDir: string },
      ];
      expect(startupInput.workDir).toBe(process.cwd());
    });
  });
});
