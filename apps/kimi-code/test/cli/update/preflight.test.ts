import type * as ChildProcess from 'node:child_process';
import { EventEmitter } from 'node:events';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readUpdateCache } from '#/cli/update/cache';
import {
  emptyUpdateInstallState,
  readUpdateInstallState,
  writeUpdateInstallState,
} from '#/cli/update/install-state';
import { installCommandFor, installUpdate, runUpdatePreflight } from '#/cli/update/preflight';
import { runForcedUpgradePreflight } from '#/cli/update/forced';
import { promptForInstallChoice } from '#/cli/update/prompt';
import type * as PromptModule from '#/cli/update/prompt';
import { refreshUpdateCache } from '#/cli/update/refresh';
import type * as RefreshModule from '#/cli/update/refresh';
import type * as RolloutModule from '#/cli/update/rollout';
import { detectInstallSource } from '#/cli/update/source';
import {
  emptyUpdateCache,
  type ActionableUpdatePlan,
  type UpdateCache,
  type UpdateChannel,
  type UpdateInstallState,
  type UpdateManifest,
} from '#/cli/update/types';
import type { TuiConfig } from '#/tui/config';
import { resetKimiRegionCache } from '#/utils/region';

const mocks = vi.hoisted(() => ({
  checkNpmUpdateTarget: vi.fn(),
  verifyNpmUpdate: vi.fn(),
  readUpdateCache: vi.fn(),
  readUpdateInstallState: vi.fn(),
  writeUpdateInstallState: vi.fn(),
  tryAcquireUpdateInstallLock: vi.fn(),
  loadTuiConfig: vi.fn(),
  detectInstallSource: vi.fn(),
  promptForInstallChoice: vi.fn(),
  promptForForcedUpgradeChoice: vi.fn(),
  fetchClientConfig: vi.fn(),
  refreshUpdateCache: vi.fn(),
  resolveUpdateDeviceId: vi.fn(),
  appendRolloutDecisionLog: vi.fn(),
  spawn: vi.fn(),
  resolveCommandPath: vi.fn((cmd: string) => cmd as string | undefined),
}));

vi.mock('#/utils/process/resolve-command', () => ({
  resolveCommandPath: mocks.resolveCommandPath,
}));

vi.mock('../../../src/cli/update/npm-install', () => ({
  checkNpmUpdateTarget: mocks.checkNpmUpdateTarget,
  verifyNpmUpdate: mocks.verifyNpmUpdate,
}));

vi.mock('../../../src/cli/update/cache', () => ({
  readUpdateCache: mocks.readUpdateCache,
}));

vi.mock('../../../src/cli/update/install-lock', () => ({
  tryAcquireUpdateInstallLock: mocks.tryAcquireUpdateInstallLock,
}));

vi.mock('../../../src/cli/update/install-state', () => ({
  emptyUpdateInstallState: () => ({
    active: null,
    lastFailure: null,
    lastSuccess: null,
  }),
  readUpdateInstallState: mocks.readUpdateInstallState,
  writeUpdateInstallState: mocks.writeUpdateInstallState,
}));

vi.mock('../../../src/tui/config', () => ({
  loadTuiConfig: mocks.loadTuiConfig,
  TuiConfigParseError: class TuiConfigParseError extends Error {
    readonly fallback: TuiConfig;

    constructor(fallback: TuiConfig) {
      super('Invalid client preferences in ~/.kimi-code/tui.toml; using defaults.');
      this.fallback = fallback;
    }
  },
}));

vi.mock('../../../src/cli/update/source', () => ({
  detectInstallSource: mocks.detectInstallSource,
}));

vi.mock('../../../src/cli/update/prompt', async () => {
  const actual = await vi.importActual<typeof PromptModule>('../../../src/cli/update/prompt.js');
  return {
    ...actual,
    promptForInstallChoice: mocks.promptForInstallChoice,
  };
});

vi.mock('../../../src/cli/update/forced-prompt', () => ({
  promptForForcedUpgradeChoice: mocks.promptForForcedUpgradeChoice,
}));

vi.mock('../../../src/utils/client-configs', () => ({
  clientConfigs: { fetch: mocks.fetchClientConfig },
}));

vi.mock('../../../src/cli/update/refresh', async () => {
  const actual = await vi.importActual<typeof RefreshModule>('../../../src/cli/update/refresh.js');
  return {
    ...actual,
    refreshUpdateCache: mocks.refreshUpdateCache,
  };
});

vi.mock('../../../src/cli/update/rollout', async () => {
  const actual = await vi.importActual<typeof RolloutModule>('../../../src/cli/update/rollout.js');
  return {
    ...actual,
    resolveUpdateDeviceId: mocks.resolveUpdateDeviceId,
    appendRolloutDecisionLog: mocks.appendRolloutDecisionLog,
  };
});

vi.mock('node:child_process', async () => {
  const actual = await vi.importActual<typeof ChildProcess>('node:child_process');
  return {
    ...actual,
    spawn: mocks.spawn,
  };
});

function cacheWith(version: string): UpdateCache {
  return {
    source: 'cdn',
    channel: 'latest',
    checkedAt: '2026-04-23T08:00:00.000Z',
    latest: version,
    manifest: null,
  };
}

function manifestFor(version: string, overrides: Partial<UpdateManifest> = {}): UpdateManifest {
  return {
    version,
    publishedAt: '2020-01-01T00:00:00.000Z',
    rollout: [],
    ...overrides,
  };
}

function cacheWithManifest(manifest: UpdateManifest): UpdateCache {
  return {
    source: 'cdn',
    channel: 'latest',
    checkedAt: '2026-04-23T08:00:00.000Z',
    latest: manifest.version,
    manifest,
  };
}

function upgradePlan(channel: UpdateChannel, version: string): ActionableUpdatePlan {
  return { kind: 'upgrade', target: { channel, version } };
}

function switchPlan(
  sourceChannel: UpdateChannel,
  targetChannel: UpdateChannel,
  version: string,
): ActionableUpdatePlan {
  return {
    kind: 'switch-channel',
    sourceChannel,
    target: { channel: targetChannel, version },
  };
}

function heldForEveryone(version: string): UpdateManifest {
  return manifestFor(version, {
    publishedAt: new Date(Date.now() - 1_000).toISOString(),
    rollout: [{ percent: 100, delaySeconds: 86_400 }],
  });
}

function releasedForEveryone(version: string): UpdateManifest {
  return manifestFor(version, {
    rollout: [{ percent: 100, delaySeconds: 0 }],
  });
}

function installState(overrides: Partial<UpdateInstallState> = {}): UpdateInstallState {
  return {
    active: null,
    lastFailure: null,
    lastSuccess: null,
    ...overrides,
  };
}

function tuiConfig(overrides: Partial<TuiConfig> = {}): TuiConfig {
  return {
    theme: 'auto',
    disablePasteBurst: false,
    editorCommand: null,
    notifications: { enabled: true, condition: 'unfocused' },
    upgrade: { autoInstall: true },
    transcript: { toolCallDensity: 'compact', thinking: 'grouped' },
    ...overrides,
  };
}

function disableAutoInstall(): void {
  mocks.loadTuiConfig.mockResolvedValue(tuiConfig({ upgrade: { autoInstall: false } }));
}

function captureOutput(): {
  stdout: string[];
  stderr: string[];
  options: {
    stdout: { write(chunk: string): boolean };
    stderr: { write(chunk: string): boolean };
    isTTY: boolean;
  };
} {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    options: {
      stdout: { write: (chunk: string) => { stdout.push(chunk); return true; } },
      stderr: { write: (chunk: string) => { stderr.push(chunk); return true; } },
      isTTY: true,
    },
  };
}

type TestLogFn = ReturnType<typeof vi.fn<(message: string, payload?: unknown) => void>>;

function captureLogger(): {
  info: TestLogFn;
  warn: TestLogFn;
  error: TestLogFn;
  debug: TestLogFn;
} {
  return {
    info: vi.fn<(message: string, payload?: unknown) => void>(),
    warn: vi.fn<(message: string, payload?: unknown) => void>(),
    error: vi.fn<(message: string, payload?: unknown) => void>(),
    debug: vi.fn<(message: string, payload?: unknown) => void>(),
  };
}

function npmArgs(version: string): string[] {
  const args = ['install', '-g', `@moonshot-ai/kimi-code@${version}`];
  return process.platform === 'win32' ? args : [...args, '--ignore-scripts'];
}

function mockSpawnExit(code: number, signal: NodeJS.Signals | null = null): void {
  mocks.spawn.mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
    queueMicrotask(() => { child.emit('exit', code, signal); });
    return child;
  });
}

async function flushBackgroundInstall(): Promise<void> {
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

describe('runUpdatePreflight', () => {
  beforeEach(() => {
    vi.stubEnv('KIMI_CODE_EXPERIMENTAL_FLAG', '');
    vi.stubEnv('KIMI_CODE_UPDATE_CHANNEL', '');
    vi.stubEnv('KIMI_CODE_OAUTH_HOST', 'https://auth.kimi.com');
    resetKimiRegionCache();
    mocks.readUpdateInstallState.mockResolvedValue(emptyUpdateInstallState());
    mocks.writeUpdateInstallState.mockResolvedValue(undefined);
    mocks.loadTuiConfig.mockResolvedValue(tuiConfig());
    mocks.resolveUpdateDeviceId.mockReturnValue('test-device');
    mocks.detectInstallSource.mockResolvedValue('unsupported');
    mocks.appendRolloutDecisionLog.mockResolvedValue(undefined);
    mocks.tryAcquireUpdateInstallLock.mockResolvedValue({
      filePath: '/tmp/kimi-update-install.lock',
      release: vi.fn().mockResolvedValue(undefined),
    });
    mocks.resolveCommandPath.mockImplementation((cmd: string) => cmd);
  });

  afterEach(() => { vi.clearAllMocks(); resetKimiRegionCache(); });

  it('skips all update work when KIMI_CODE_NO_AUTO_UPDATE is set', async () => {
    vi.stubEnv('KIMI_CODE_NO_AUTO_UPDATE', '1');
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    const { options } = captureOutput();

    await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');

    expect(readUpdateCache).not.toHaveBeenCalled();
    expect(refreshUpdateCache).not.toHaveBeenCalled();
    expect(detectInstallSource).not.toHaveBeenCalled();
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('also honors the legacy KIMI_CLI_NO_AUTO_UPDATE alias', async () => {
    vi.stubEnv('KIMI_CLI_NO_AUTO_UPDATE', 'true');
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    const { options } = captureOutput();

    await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');

    expect(readUpdateCache).not.toHaveBeenCalled();
    expect(detectInstallSource).not.toHaveBeenCalled();
  });

  it('starts an automatic update from the first fresh check when the cache is empty', async () => {
    mocks.readUpdateCache.mockResolvedValue(emptyUpdateCache());
    mocks.readUpdateInstallState.mockResolvedValue(installState());
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('npm-global');
    mockSpawnExit(0);
    const { options } = captureOutput();

    await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');
    await flushBackgroundInstall();

    expect(readUpdateCache).toHaveBeenCalledTimes(1);
    expect(refreshUpdateCache).toHaveBeenCalledTimes(1);
    expect(promptForInstallChoice).not.toHaveBeenCalled();
    expect(detectInstallSource).toHaveBeenCalledTimes(1);
    expect(mocks.spawn).toHaveBeenCalledWith(
      process.platform === 'win32' ? '"npm.cmd"' : 'npm',
      npmArgs('0.5.0'),
      {
        detached: true,
        stdio: 'ignore',
        shell: process.platform === 'win32' ? true : undefined,
        windowsHide: process.platform === 'win32' ? true : undefined,
      },
    );
  });

  it('does not start a fresh-check background install when automatic updates are disabled', async () => {
    disableAutoInstall();
    mocks.readUpdateCache.mockResolvedValue(emptyUpdateCache());
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('npm-global');
    const { options } = captureOutput();

    await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');
    await flushBackgroundInstall();

    expect(refreshUpdateCache).toHaveBeenCalledTimes(1);
    expect(detectInstallSource).toHaveBeenCalledTimes(1);
    expect(promptForInstallChoice).not.toHaveBeenCalled();
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('skips when non-interactive', async () => {
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValueOnce(null);
    const { options } = captureOutput();
    await expect(
      runUpdatePreflight('0.4.0', { ...options, isTTY: false }),
    ).resolves.toBe('continue');
    expect(detectInstallSource).toHaveBeenCalledTimes(1);
    expect(detectInstallSource).toHaveBeenCalledWith({ allowGlobalPrefix: false });
  });

  it('does not start a fresh-check background install when non-interactive', async () => {
    mocks.readUpdateCache.mockResolvedValue(emptyUpdateCache());
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    const { options } = captureOutput();

    await expect(
      runUpdatePreflight('0.4.0', { ...options, isTTY: false }),
    ).resolves.toBe('continue');
    await flushBackgroundInstall();

    expect(refreshUpdateCache).toHaveBeenCalledTimes(1);
    expect(detectInstallSource).toHaveBeenCalledTimes(1);
    expect(promptForInstallChoice).not.toHaveBeenCalled();
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('npm-global: prompts and spawns npm install -g when automatic updates are disabled', async () => {
    disableAutoInstall();
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('npm-global');
    mocks.promptForInstallChoice.mockResolvedValue('install');
    mockSpawnExit(0);
    const { stdout, options } = captureOutput();

    await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('exit');
    expect(mocks.promptForInstallChoice).toHaveBeenCalledWith(
      expect.objectContaining({
        installCommand: 'npm install -g @moonshot-ai/kimi-code@0.5.0',
        installSource: 'npm-global',
      }),
    );
    expect(mocks.spawn).toHaveBeenCalledWith(
      process.platform === 'win32' ? '"npm.cmd"' : 'npm',
      npmArgs('0.5.0'),
      { stdio: 'inherit', shell: process.platform === 'win32' ? true : undefined },
    );
    expect(stdout.join('')).toContain('Updated @moonshot-ai/kimi-code to 0.5.0');
  });

  it('refreshes a stale cached target before showing the foreground install prompt', async () => {
    disableAutoInstall();
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.6.0'));
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.7.0'));
    mocks.detectInstallSource.mockResolvedValue('npm-global');
    mocks.promptForInstallChoice.mockResolvedValue('install');
    mockSpawnExit(0);
    const { stdout, options } = captureOutput();

    await expect(runUpdatePreflight('0.5.0', options)).resolves.toBe('exit');

    expect(refreshUpdateCache).toHaveBeenCalledTimes(1);
    expect(mocks.promptForInstallChoice).toHaveBeenCalledWith(
      expect.objectContaining({
        plan: upgradePlan('latest', '0.7.0'),
        installCommand: 'npm install -g @moonshot-ai/kimi-code@0.7.0',
      }),
    );
    expect(mocks.spawn).toHaveBeenCalledWith(
      process.platform === 'win32' ? '"npm.cmd"' : 'npm',
      npmArgs('0.7.0'),
      { stdio: 'inherit', shell: process.platform === 'win32' ? true : undefined },
    );
    expect(stdout.join('')).toContain('Updated @moonshot-ai/kimi-code to 0.7.0');
  });

  it('falls back to the cached foreground prompt target when the refresh hangs', async () => {
    vi.useFakeTimers();
    try {
      disableAutoInstall();
      mocks.readUpdateCache.mockResolvedValue(cacheWith('0.6.0'));
      mocks.refreshUpdateCache.mockReturnValue(new Promise(() => {}));
      mocks.detectInstallSource.mockResolvedValue('npm-global');
      mocks.promptForInstallChoice.mockResolvedValue('skip');
      const { options } = captureOutput();

      const result = runUpdatePreflight('0.5.0', options);
      await vi.advanceTimersByTimeAsync(1_000);

      await expect(result).resolves.toBe('continue');
      expect(mocks.promptForInstallChoice).toHaveBeenCalledWith(
        expect.objectContaining({
          plan: upgradePlan('latest', '0.6.0'),
          installCommand: 'npm install -g @moonshot-ai/kimi-code@0.6.0',
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops a foreground update before npm can replace an unrelated command', async () => {
    mocks.checkNpmUpdateTarget.mockRejectedValueOnce(new Error('conflict at /my/bin/kimi'));
    mockSpawnExit(0);
    await expect(installUpdate('npm-global', upgradePlan('latest', '0.5.0'), 'linux')).rejects.toMatchObject({
      message: 'Could not verify the npm command before updating.',
      hint: 'conflict at /my/bin/kimi',
    });
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(mocks.verifyNpmUpdate).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === 'win32')('stops a background update before npm can replace an unrelated command', async () => {
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('npm-global');
    mocks.checkNpmUpdateTarget.mockRejectedValueOnce(new Error('conflicting command'));
    mockSpawnExit(0);
    const { options } = captureOutput();
    await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');
    await flushBackgroundInstall();
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(writeUpdateInstallState).toHaveBeenLastCalledWith(expect.objectContaining({
      active: null, lastSuccess: null, lastFailure: expect.objectContaining({ version: '0.5.0' }),
    }));
  });

  it('only reports a successful npm update after verifying the installed command', async () => {
    mockSpawnExit(0);
    await installUpdate('npm-global', upgradePlan('latest', '0.5.0'), 'linux');
    expect(mocks.verifyNpmUpdate).toHaveBeenCalledWith('0.5.0');
    mocks.verifyNpmUpdate.mockImplementationOnce(() => { throw new Error('still shadowed'); });
    await expect(installUpdate('npm-global', upgradePlan('latest', '0.6.0'), 'darwin')).rejects.toMatchObject({
      message: 'npm finished but the new kimi command is not ready.',
      hint: 'still shadowed',
    });
  });

  it.skipIf(process.platform === 'win32')('does not record a shadowed background install as ready', async () => {
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('npm-global');
    mocks.verifyNpmUpdate.mockImplementationOnce(() => { throw new Error('still shadowed'); });
    mockSpawnExit(0);
    const { options } = captureOutput();
    await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');
    await flushBackgroundInstall();
    expect(mocks.verifyNpmUpdate).toHaveBeenCalledWith('0.5.0');
    expect(writeUpdateInstallState).toHaveBeenLastCalledWith(expect.objectContaining({
      lastSuccess: null, lastFailure: expect.objectContaining({ version: '0.5.0' }),
    }));
  });

  it('pnpm-global: spawns pnpm add -g', async () => {
    disableAutoInstall();
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('pnpm-global');
    mocks.promptForInstallChoice.mockResolvedValue('install');
    mockSpawnExit(0);
    const { options } = captureOutput();
    await runUpdatePreflight('0.4.0', options);
    expect(mocks.spawn).toHaveBeenCalledWith(
      process.platform === 'win32' ? '"pnpm.cmd"' : 'pnpm',
      ['add', '-g', '@moonshot-ai/kimi-code@0.5.0'],
      { stdio: 'inherit', shell: process.platform === 'win32' ? true : undefined },
    );
  });

  it('pnpm-global on win32: spawns pnpm.cmd through a shell', async () => {
    disableAutoInstall();
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('pnpm-global');
    mocks.promptForInstallChoice.mockResolvedValue('install');
    mockSpawnExit(0);
    const originalPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      const { options } = captureOutput();
      await runUpdatePreflight('0.4.0', options);
      expect(mocks.spawn).toHaveBeenCalledWith(
        '"pnpm.cmd"',
        ['add', '-g', '@moonshot-ai/kimi-code@0.5.0'],
        { stdio: 'inherit', shell: true },
      );
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform });
    }
  });

  it('yarn-global: spawns yarn global add', async () => {
    disableAutoInstall();
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('yarn-global');
    mocks.promptForInstallChoice.mockResolvedValue('install');
    mockSpawnExit(0);
    const { options } = captureOutput();
    await runUpdatePreflight('0.4.0', options);
    expect(mocks.spawn).toHaveBeenCalledWith(
      process.platform === 'win32' ? '"yarn.cmd"' : 'yarn',
      ['global', 'add', '@moonshot-ai/kimi-code@0.5.0'],
      { stdio: 'inherit', shell: process.platform === 'win32' ? true : undefined },
    );
  });

  it('bun-global: spawns bun add -g', async () => {
    disableAutoInstall();
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('bun-global');
    mocks.promptForInstallChoice.mockResolvedValue('install');
    mockSpawnExit(0);
    const { options } = captureOutput();
    await runUpdatePreflight('0.4.0', options);
    expect(mocks.spawn).toHaveBeenCalledWith(
      process.platform === 'win32' ? '"bun.exe"' : 'bun',
      ['add', '-g', '@moonshot-ai/kimi-code@0.5.0'],
      { stdio: 'inherit', shell: process.platform === 'win32' ? true : undefined },
    );
  });

  it('homebrew: prints manual brew upgrade command, does not spawn', async () => {
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('homebrew');
    const { stdout, options } = captureOutput();
    await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');
    expect(stdout.join('')).toContain('brew upgrade kimi-code');
    expect(stdout.join('')).toContain('Third-party sources may lag behind the official release.');
    expect(stdout.join('')).toContain('https://www.kimi.com/code');
    expect(promptForInstallChoice).not.toHaveBeenCalled();
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('native: self-spawns the staged downloader sub-command', async () => {
    disableAutoInstall();
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('native');
    mocks.promptForInstallChoice.mockResolvedValue('install');
    mockSpawnExit(0);
    const originalPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    try {
      const { stdout, options } = captureOutput();
      await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('exit');
      expect(mocks.spawn).toHaveBeenCalledWith(
        process.execPath,
        ['__update_download', '0.5.0', '--manual'],
        expect.objectContaining({ stdio: 'inherit' }),
      );
      expect(stdout.join('')).toContain('Updated @moonshot-ai/kimi-code to 0.5.0');
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform });
    }
  });

  it('native on win32: auto-installs via the staged downloader sub-command', async () => {
    disableAutoInstall();
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('native');
    mocks.promptForInstallChoice.mockResolvedValue('install');
    mockSpawnExit(0);
    const originalPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      const { stdout, options } = captureOutput();
      await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('exit');
      expect(mocks.spawn).toHaveBeenCalledWith(
        process.execPath,
        ['__update_download', '0.5.0', '--manual'],
        expect.objectContaining({ stdio: 'inherit' }),
      );
      expect(stdout.join('')).toContain('Updated @moonshot-ai/kimi-code to 0.5.0');
      expect(stdout.join('')).not.toContain('Auto-update is not supported');
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform });
    }
  });

  it('global region: derives install commands and site links from the .ai profile', async () => {
    vi.stubEnv('KIMI_CODE_OAUTH_HOST', 'https://auth.kimi.ai');
    resetKimiRegionCache();
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    const originalPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      expect(installCommandFor('native', '0.5.0', 'win32')).toBe(
        'irm https://code.kimi.ai/kimi-code/install.ps1 | iex',
      );

      mocks.detectInstallSource.mockResolvedValue('homebrew');
      const brew = captureOutput();
      await expect(runUpdatePreflight('0.4.0', brew.options)).resolves.toBe('continue');
      expect(brew.stdout.join('')).toContain('https://www.kimi.ai/code');
      expect(mocks.spawn).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform });
      resetKimiRegionCache();
    }
  });

  it('unsupported: prints fallback npm command', async () => {
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('unsupported');
    const { stdout, options } = captureOutput();
    await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');
    expect(stdout.join('')).toContain('npm install -g @moonshot-ai/kimi-code@0.5.0');
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('declined install continues without spawn', async () => {
    disableAutoInstall();
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('npm-global');
    mocks.promptForInstallChoice.mockResolvedValue('skip');
    const { options } = captureOutput();
    await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('warns and continues when spawn exits non-zero, without claiming success', async () => {
    disableAutoInstall();
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('npm-global');
    mocks.promptForInstallChoice.mockResolvedValue('install');
    mockSpawnExit(1);
    const { stdout, stderr, options } = captureOutput();
    await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');
    expect(stderr.join('')).toContain('warning: failed to install');
    expect(stdout.join('')).not.toContain('Updated @moonshot-ai/kimi-code');
  });

  it('spawns the resolved absolute path instead of the bare command name', async () => {
    disableAutoInstall();
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('npm-global');
    mocks.promptForInstallChoice.mockResolvedValue('install');
    const resolvedCommand = process.platform === 'win32' ? 'C:\\Program Files\\nodejs\\npm.cmd' : '/usr/local/bin/npm';
    mocks.resolveCommandPath.mockReturnValue(resolvedCommand);
    mockSpawnExit(0);
    const { options } = captureOutput();

    await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('exit');

    expect(mocks.resolveCommandPath).toHaveBeenCalledWith(process.platform === 'win32' ? 'npm.cmd' : 'npm');
    expect(mocks.spawn).toHaveBeenCalledWith(
      process.platform === 'win32' ? `"${resolvedCommand}"` : resolvedCommand,
      npmArgs('0.5.0'),
      { stdio: 'inherit', shell: process.platform === 'win32' ? true : undefined },
    );
  });

  it('warns and continues without spawning when the package manager cannot be resolved', async () => {
    disableAutoInstall();
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('npm-global');
    mocks.promptForInstallChoice.mockResolvedValue('install');
    mocks.resolveCommandPath.mockReturnValue(undefined);
    const { stdout, stderr, options } = captureOutput();

    await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');

    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(stderr.join('')).toContain('warning: failed to install');
    expect(stdout.join('')).not.toContain('Updated @moonshot-ai/kimi-code');
  });

  it('records a background install failure without spawning when the package manager cannot be resolved', async () => {
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.readUpdateInstallState.mockResolvedValue(installState());
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('npm-global');
    mocks.resolveCommandPath.mockReturnValue(undefined);
    const { stderr, options } = captureOutput();

    await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');
    await flushBackgroundInstall();

    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(stderr.join('')).toBe('');
    expect(writeUpdateInstallState).toHaveBeenLastCalledWith(expect.objectContaining({
      active: null,
      lastFailure: expect.objectContaining({
        version: '0.5.0',
        attempts: 1,
      }),
      lastSuccess: null,
    }));
  });

  it('starts an automatic update in the background by default', async () => {
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.readUpdateInstallState.mockResolvedValue(installState());
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('npm-global');
    mockSpawnExit(0);
    const { options } = captureOutput();

    await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');
    expect(promptForInstallChoice).not.toHaveBeenCalled();
    expect(mocks.spawn).toHaveBeenCalledWith(
      process.platform === 'win32' ? '"npm.cmd"' : 'npm',
      npmArgs('0.5.0'),
      {
        detached: true,
        stdio: 'ignore',
        shell: process.platform === 'win32' ? true : undefined,
        windowsHide: process.platform === 'win32' ? true : undefined,
      },
    );
    expect(writeUpdateInstallState).toHaveBeenCalledWith(expect.objectContaining({
      active: expect.objectContaining({
        version: '0.5.0',
        source: 'npm-global',
        startedAt: expect.any(String),
      }),
      lastFailure: null,
    }));

    await flushBackgroundInstall();

    expect(writeUpdateInstallState).toHaveBeenLastCalledWith(expect.objectContaining({
      active: null,
      lastFailure: null,
      lastSuccess: expect.objectContaining({
        version: '0.5.0',
        installedAt: expect.any(String),
        notifiedAt: null,
      }),
    }));
  });

  it('win32 background auto-update hides the console window', async () => {
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.readUpdateInstallState.mockResolvedValue(installState());
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('npm-global');
    mockSpawnExit(0);
    const originalPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      const { options } = captureOutput();
      await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');
      expect(mocks.spawn).toHaveBeenCalledWith(
        '"npm.cmd"',
        npmArgs('0.5.0'),
        { detached: true, stdio: 'ignore', shell: true, windowsHide: true },
      );
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform });
    }
  });

  it('native: retries the background install when an old active record has no live lock', async () => {
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.readUpdateInstallState.mockResolvedValue(installState({
      active: {
        version: '0.5.0',
        source: 'native',
        startedAt: new Date(Date.now() - 120_000).toISOString(),
      },
    }));
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('native');
    mockSpawnExit(0);
    const { options } = captureOutput();

    await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');
    expect(mocks.spawn).toHaveBeenCalledWith(
      process.execPath,
      ['__update_download', '0.5.0'],
      expect.objectContaining({ detached: true, stdio: 'ignore' }),
    );
  });

  it('native: does not re-spawn while the install lock is genuinely held', async () => {
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.readUpdateInstallState.mockResolvedValue(installState({
      active: {
        version: '0.5.0',
        source: 'native',
        startedAt: new Date(Date.now() - 120_000).toISOString(),
      },
    }));
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('native');
    mocks.tryAcquireUpdateInstallLock.mockResolvedValue(null);
    mockSpawnExit(0);
    const { options } = captureOutput();

    await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('native: trusts a fresh active record within the spawn grace window', async () => {
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.readUpdateInstallState.mockResolvedValue(installState({
      active: {
        version: '0.5.0',
        source: 'native',
        startedAt: new Date().toISOString(),
      },
    }));
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('native');
    mockSpawnExit(0);
    const { options } = captureOutput();

    await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(mocks.tryAcquireUpdateInstallLock).not.toHaveBeenCalled();
  });

  it('tracks and logs successful background update installs', async () => {
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.readUpdateInstallState.mockResolvedValue(installState());
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('npm-global');
    mockSpawnExit(0);
    const { options } = captureOutput();
    const track = vi.fn();
    const logger = captureLogger();

    await expect(runUpdatePreflight('0.4.0', { ...options, track, logger })).resolves.toBe('continue');
    await flushBackgroundInstall();

    expect(track).toHaveBeenCalledWith('update_background_install_started', expect.objectContaining({
      current_version: '0.4.0',
      target_version: '0.5.0',
      source: 'npm-global',
    }));
    expect(track).toHaveBeenCalledWith('update_background_install_succeeded', expect.objectContaining({
      target_version: '0.5.0',
      source: 'npm-global',
    }));
    expect(logger.info).toHaveBeenCalledWith('background update install started', expect.objectContaining({
      currentVersion: '0.4.0',
      targetVersion: '0.5.0',
      source: 'npm-global',
    }));
    expect(logger.info).toHaveBeenCalledWith('background update install succeeded', expect.objectContaining({
      targetVersion: '0.5.0',
      source: 'npm-global',
    }));
  });

  it('defaults to automatic background updates when client preferences cannot be loaded', async () => {
    mocks.loadTuiConfig.mockRejectedValue(new Error('broken tui.toml'));
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.readUpdateInstallState.mockResolvedValue(installState());
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('npm-global');
    mockSpawnExit(0);
    const { options } = captureOutput();

    await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');

    expect(promptForInstallChoice).not.toHaveBeenCalled();
    expect(mocks.spawn).toHaveBeenCalledWith(
      process.platform === 'win32' ? '"npm.cmd"' : 'npm',
      npmArgs('0.5.0'),
      {
        detached: true,
        stdio: 'ignore',
        shell: process.platform === 'win32' ? true : undefined,
        windowsHide: process.platform === 'win32' ? true : undefined,
      },
    );
  });

  it('starts only one background update when two sessions preflight concurrently', async () => {
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.readUpdateInstallState.mockResolvedValue(installState());
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('npm-global');
    let acquired = false;
    mocks.tryAcquireUpdateInstallLock.mockImplementation(async () => {
      if (acquired) return null;
      acquired = true;
      return {
        filePath: '/tmp/kimi-update-install.lock',
        release: vi.fn().mockResolvedValue(undefined),
      };
    });
    mockSpawnExit(0);
    const first = captureOutput();
    const second = captureOutput();

    await expect(Promise.all([
      runUpdatePreflight('0.4.0', first.options),
      runUpdatePreflight('0.4.0', second.options),
    ])).resolves.toEqual(['continue', 'continue']);

    expect(mocks.spawn).toHaveBeenCalledTimes(1);
  });

  it('records the first background failure silently so the next launch can retry', async () => {
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.readUpdateInstallState.mockResolvedValue(installState());
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('npm-global');
    mockSpawnExit(1);
    const { stderr, options } = captureOutput();

    await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');
    await flushBackgroundInstall();

    expect(stderr.join('')).toBe('');
    expect(writeUpdateInstallState).toHaveBeenLastCalledWith(expect.objectContaining({
      active: null,
      lastFailure: expect.objectContaining({
        version: '0.5.0',
        attempts: 1,
        failedAt: expect.any(String),
      }),
      lastSuccess: null,
    }));
  });

  it('tracks and logs background update install failures without writing stderr', async () => {
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.readUpdateInstallState.mockResolvedValue(installState());
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('npm-global');
    mockSpawnExit(1);
    const { stderr, options } = captureOutput();
    const track = vi.fn();
    const logger = captureLogger();

    await expect(runUpdatePreflight('0.4.0', { ...options, track, logger })).resolves.toBe('continue');
    await flushBackgroundInstall();

    expect(stderr.join('')).toBe('');
    expect(track).toHaveBeenCalledWith('update_background_install_failed', expect.objectContaining({
      target_version: '0.5.0',
      source: 'npm-global',
      attempts: 1,
    }));
    expect(logger.warn).toHaveBeenCalledWith('background update install failed', expect.objectContaining({
      targetVersion: '0.5.0',
      source: 'npm-global',
      attempts: 1,
    }));
  });

  it('retries automatic update once after the first background failure', async () => {
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.readUpdateInstallState.mockResolvedValue(installState({
      lastFailure: {
        version: '0.5.0',
        failedAt: '2026-04-23T08:00:00.000Z',
        attempts: 1,
      },
    }));
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('npm-global');
    mockSpawnExit(1);
    const { options } = captureOutput();

    await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');
    await flushBackgroundInstall();

    expect(promptForInstallChoice).not.toHaveBeenCalled();
    expect(mocks.spawn).toHaveBeenCalledTimes(1);
    expect(writeUpdateInstallState).toHaveBeenLastCalledWith(expect.objectContaining({
      lastFailure: expect.objectContaining({
        version: '0.5.0',
        attempts: 2,
      }),
    }));
  });

  it('prompts for manual foreground install after two background failures', async () => {
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.readUpdateInstallState.mockResolvedValue(installState({
      lastFailure: {
        version: '0.5.0',
        failedAt: '2026-04-23T08:00:00.000Z',
        attempts: 2,
      },
    }));
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('npm-global');
    mocks.promptForInstallChoice.mockResolvedValue('skip');
    const { options } = captureOutput();

    await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');

    expect(promptForInstallChoice).toHaveBeenCalledWith(expect.objectContaining({
      plan: upgradePlan('latest', '0.5.0'),
      installSource: 'npm-global',
    }));
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('installs a newer release in the background although the cached one failed twice', async () => {
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.readUpdateInstallState.mockResolvedValue(installState({
      lastFailure: { version: '0.5.0', failedAt: '2026-04-23T08:00:00.000Z', attempts: 2 },
    }));
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.1'));
    mocks.detectInstallSource.mockResolvedValue('npm-global');
    mockSpawnExit(0);
    const { options } = captureOutput();

    await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');

    expect(mocks.spawn).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      npmArgs('0.5.1'),
      expect.objectContaining({ detached: true }),
    );
    expect(promptForInstallChoice).not.toHaveBeenCalled();
  });

  it('prompts with the cached release when the check for a newer one fails', async () => {
    disableAutoInstall();
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.refreshUpdateCache.mockRejectedValue(new Error('network is unreachable'));
    mocks.detectInstallSource.mockResolvedValue('npm-global');
    mocks.promptForInstallChoice.mockResolvedValue('skip');
    const { options } = captureOutput();

    await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');

    expect(promptForInstallChoice).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ plan: upgradePlan('latest', '0.5.0') }),
    );
  });

  it.each([
    { state: 'is still running', minutes: 30, installs: 0 },
    { state: 'was started more than six hours ago', minutes: 361, installs: 1 },
  ])('starts $installs further npm installs when one $state', async ({ minutes, installs }) => {
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.readUpdateInstallState.mockResolvedValue(installState({
      active: {
        version: '0.5.0',
        source: 'npm-global',
        startedAt: new Date(Date.now() - minutes * 60_000).toISOString(),
      },
    }));
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('npm-global');
    mockSpawnExit(0);
    const { options } = captureOutput();

    await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');

    expect(mocks.spawn).toHaveBeenCalledTimes(installs);
    expect(promptForInstallChoice).not.toHaveBeenCalled();
  });

  it('shows a one-shot notice after a background update succeeds and the new version starts', async () => {
    mocks.readUpdateCache.mockResolvedValue(emptyUpdateCache());
    mocks.readUpdateInstallState.mockResolvedValue(installState({
      lastSuccess: {
        version: '0.5.0',
        installedAt: '2026-04-23T08:00:00.000Z',
        notifiedAt: null,
      },
    }));
    mocks.refreshUpdateCache.mockResolvedValue(emptyUpdateCache());
    const { stdout, options } = captureOutput();
    const track = vi.fn();
    const logger = captureLogger();

    await expect(runUpdatePreflight('0.5.0', { ...options, track, logger })).resolves.toBe('continue');

    const rendered = stdout.join('');
    expect(rendered).toContain('Kimi Code updated to v0.5.0');
    expect(rendered).toContain(
      'https://moonshotai.github.io/kimi-code/en/release-notes/changelog.html',
    );
    expect(track).toHaveBeenCalledWith('update_success_notice_shown', expect.objectContaining({
      version: '0.5.0',
      inferred_from_active: false,
    }));
    expect(logger.info).toHaveBeenCalledWith('background update success notice shown', expect.objectContaining({
      version: '0.5.0',
      inferredFromActive: false,
    }));
    expect(writeUpdateInstallState).toHaveBeenCalledWith(expect.objectContaining({
      lastSuccess: expect.objectContaining({
        version: '0.5.0',
        notifiedAt: expect.any(String),
      }),
    }));
    expect(detectInstallSource).toHaveBeenCalledTimes(1);
  });

  it('infers a background update success notice when the active install version is now running', async () => {
    mocks.readUpdateCache.mockResolvedValue(emptyUpdateCache());
    mocks.readUpdateInstallState.mockResolvedValue(installState({
      active: {
        version: '0.5.0',
        source: 'npm-global',
        startedAt: '2026-04-23T08:00:00.000Z',
      },
    }));
    mocks.refreshUpdateCache.mockResolvedValue(emptyUpdateCache());
    const { stdout, options } = captureOutput();

    await expect(runUpdatePreflight('0.5.0', options)).resolves.toBe('continue');

    expect(stdout.join('')).toContain('Kimi Code updated to v0.5.0');
    expect(writeUpdateInstallState).toHaveBeenCalledWith(expect.objectContaining({
      active: null,
      lastFailure: null,
      lastSuccess: expect.objectContaining({
        version: '0.5.0',
        notifiedAt: expect.any(String),
      }),
    }));
  });

  it('tracks update_prompted telemetry', async () => {
    disableAutoInstall();
    mocks.readUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.detectInstallSource.mockResolvedValue('npm-global');
    mocks.promptForInstallChoice.mockResolvedValue('skip');
    const { options } = captureOutput();
    const track = vi.fn();
    await runUpdatePreflight('0.4.0', { ...options, track });
    expect(track).toHaveBeenCalledWith('update_prompted', expect.objectContaining({
      current_version: '0.4.0',
      target_version: '0.5.0',
      decision: 'prompt-install',
      source: 'npm-global',
    }));
  });

  describe('rollout gating', () => {
    it('hides a cached update whose batch is not yet eligible', async () => {
      const held = cacheWithManifest(heldForEveryone('0.5.0'));
      mocks.readUpdateCache.mockResolvedValue(held);
      mocks.refreshUpdateCache.mockResolvedValue(held);
      mocks.detectInstallSource.mockResolvedValue('npm-global');
      const { stdout, options } = captureOutput();

      await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');
      await flushBackgroundInstall();

      expect(stdout.join('')).toBe('');
      expect(promptForInstallChoice).not.toHaveBeenCalled();
      expect(detectInstallSource).toHaveBeenCalledTimes(1);
      expect(mocks.spawn).not.toHaveBeenCalled();
      expect(refreshUpdateCache).toHaveBeenCalledTimes(1);
      expect(mocks.appendRolloutDecisionLog).toHaveBeenCalledWith(expect.objectContaining({
        phase: 'startup-cache',
        reason: 'held',
        current: '0.4.0',
        latest: '0.5.0',
        bucket: expect.any(Number),
        delaySeconds: 86_400,
        eligibleAt: expect.any(String),
      }));
      expect(mocks.appendRolloutDecisionLog).toHaveBeenCalledWith(expect.objectContaining({
        phase: 'background-refresh',
        reason: 'held',
      }));
    });

    it('starts the background install once the device batch is eligible', async () => {
      const released = cacheWithManifest(releasedForEveryone('0.5.0'));
      mocks.readUpdateCache.mockResolvedValue(released);
      mocks.refreshUpdateCache.mockResolvedValue(released);
      mocks.detectInstallSource.mockResolvedValue('npm-global');
      mockSpawnExit(0);
      const { options } = captureOutput();
      const track = vi.fn();

      await expect(runUpdatePreflight('0.4.0', { ...options, track })).resolves.toBe('continue');
      await flushBackgroundInstall();

      expect(mocks.spawn).toHaveBeenCalledWith(
        process.platform === 'win32' ? '"npm.cmd"' : 'npm',
        npmArgs('0.5.0'),
        {
          detached: true,
          stdio: 'ignore',
          shell: process.platform === 'win32' ? true : undefined,
          windowsHide: process.platform === 'win32' ? true : undefined,
        },
      );
      expect(track).toHaveBeenCalledWith('update_background_install_started', expect.objectContaining({
        target_version: '0.5.0',
        rollout_bucket: expect.any(Number),
        rollout_delay_seconds: 0,
        rollout_from_manifest: true,
      }));
      expect(mocks.appendRolloutDecisionLog).toHaveBeenCalledWith(expect.objectContaining({
        phase: 'startup-cache',
        reason: 'eligible',
        target: '0.5.0',
      }));
    });

    it('prompts with rollout telemetry when eligible and auto-install is disabled', async () => {
      disableAutoInstall();
      const released = cacheWithManifest(releasedForEveryone('0.5.0'));
      mocks.readUpdateCache.mockResolvedValue(released);
      mocks.refreshUpdateCache.mockResolvedValue(released);
      mocks.detectInstallSource.mockResolvedValue('npm-global');
      mocks.promptForInstallChoice.mockResolvedValue('skip');
      const { options } = captureOutput();
      const track = vi.fn();

      await expect(runUpdatePreflight('0.4.0', { ...options, track })).resolves.toBe('continue');

      expect(mocks.promptForInstallChoice).toHaveBeenCalledWith(
        expect.objectContaining({ plan: upgradePlan('latest', '0.5.0') }),
      );
      expect(track).toHaveBeenCalledWith('update_prompted', expect.objectContaining({
        target_version: '0.5.0',
        rollout_bucket: expect.any(Number),
        rollout_delay_seconds: 0,
        rollout_from_manifest: true,
      }));
    });

    it('uses the refreshed manifest for rollout telemetry when the prompt target changes', async () => {
      disableAutoInstall();
      const cached = cacheWithManifest(manifestFor('0.6.0', {
        publishedAt: '2020-01-01T00:00:00.000Z',
        rollout: [{ percent: 100, delaySeconds: 0 }],
      }));
      const refreshed = cacheWithManifest(manifestFor('0.7.0', {
        publishedAt: '2020-01-01T00:00:00.000Z',
        rollout: [{ percent: 100, delaySeconds: 43_200 }],
      }));
      mocks.readUpdateCache.mockResolvedValue(cached);
      mocks.refreshUpdateCache.mockResolvedValue(refreshed);
      mocks.detectInstallSource.mockResolvedValue('npm-global');
      mocks.promptForInstallChoice.mockResolvedValue('skip');
      const { options } = captureOutput();
      const track = vi.fn();

      await expect(runUpdatePreflight('0.5.0', { ...options, track })).resolves.toBe('continue');

      expect(mocks.promptForInstallChoice).toHaveBeenCalledWith(
        expect.objectContaining({ plan: upgradePlan('latest', '0.7.0') }),
      );
      expect(track).toHaveBeenCalledWith('update_prompted', expect.objectContaining({
        target_version: '0.7.0',
        rollout_bucket: expect.any(Number),
        rollout_delay_seconds: 43_200,
        rollout_from_manifest: true,
      }));
    });

    it('suppresses the manual-command notice while a homebrew device batch is held', async () => {
      const held = cacheWithManifest(heldForEveryone('0.5.0'));
      mocks.readUpdateCache.mockResolvedValue(held);
      mocks.refreshUpdateCache.mockResolvedValue(held);
      mocks.detectInstallSource.mockResolvedValue('homebrew');
      const { stdout, options } = captureOutput();

      await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');
      await flushBackgroundInstall();

      expect(stdout.join('')).toBe('');
      expect(mocks.spawn).not.toHaveBeenCalled();
    });

    it('does not start a fresh-check background install while the refreshed manifest is held', async () => {
      mocks.readUpdateCache.mockResolvedValue(emptyUpdateCache());
      mocks.refreshUpdateCache.mockResolvedValue(cacheWithManifest(heldForEveryone('0.5.0')));
      mocks.detectInstallSource.mockResolvedValue('npm-global');
      const { options } = captureOutput();

      await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');
      await flushBackgroundInstall();

      expect(refreshUpdateCache).toHaveBeenCalledTimes(1);
      expect(detectInstallSource).toHaveBeenCalledTimes(1);
      expect(mocks.spawn).not.toHaveBeenCalled();
    });

    it('stays silent when the user-visible refresh reveals a held newer version', async () => {
      disableAutoInstall();
      mocks.readUpdateCache.mockResolvedValue(cacheWithManifest(releasedForEveryone('0.6.0')));
      mocks.refreshUpdateCache.mockResolvedValue(cacheWithManifest(heldForEveryone('0.7.0')));
      mocks.detectInstallSource.mockResolvedValue('npm-global');
      const { stdout, options } = captureOutput();

      await expect(runUpdatePreflight('0.5.0', options)).resolves.toBe('continue');

      expect(stdout.join('')).toBe('');
      expect(promptForInstallChoice).not.toHaveBeenCalled();
      expect(mocks.spawn).not.toHaveBeenCalled();
    });

    it('KIMI_CODE_EXPERIMENTAL_FLAG bypasses the rollout: held devices still update', async () => {
      vi.stubEnv('KIMI_CODE_EXPERIMENTAL_FLAG', '1');
      const held = cacheWithManifest(heldForEveryone('0.5.0'));
      mocks.readUpdateCache.mockResolvedValue(held);
      mocks.refreshUpdateCache.mockResolvedValue(held);
      mocks.detectInstallSource.mockResolvedValue('npm-global');
      mockSpawnExit(0);
      const { options } = captureOutput();
      const track = vi.fn();

      await expect(runUpdatePreflight('0.4.0', { ...options, track })).resolves.toBe('continue');
      await flushBackgroundInstall();

      expect(mocks.spawn).toHaveBeenCalledWith(
        process.platform === 'win32' ? '"npm.cmd"' : 'npm',
        npmArgs('0.5.0'),
        {
          detached: true,
          stdio: 'ignore',
          shell: process.platform === 'win32' ? true : undefined,
          windowsHide: process.platform === 'win32' ? true : undefined,
        },
      );
      expect(track).toHaveBeenCalledWith('update_background_install_started', expect.objectContaining({
        target_version: '0.5.0',
        rollout_bypassed: true,
      }));
      expect(mocks.appendRolloutDecisionLog).toHaveBeenCalledWith(expect.objectContaining({
        phase: 'startup-cache',
        reason: 'experimental',
        target: '0.5.0',
      }));
    });

    it('KIMI_CODE_NO_AUTO_UPDATE still wins over the experimental flag', async () => {
      vi.stubEnv('KIMI_CODE_EXPERIMENTAL_FLAG', '1');
      vi.stubEnv('KIMI_CODE_NO_AUTO_UPDATE', '1');
      mocks.readUpdateCache.mockResolvedValue(cacheWithManifest(releasedForEveryone('0.5.0')));
      const { options } = captureOutput();

      await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');

      expect(readUpdateCache).not.toHaveBeenCalled();
      expect(mocks.spawn).not.toHaveBeenCalled();
    });

    it('treats any plan older than 24h as fully rolled out', async () => {
      disableAutoInstall();
      const staleRollout = manifestFor('0.5.0', {
        publishedAt: new Date(Date.now() - 25 * 3_600 * 1_000).toISOString(),
        rollout: [
          { percent: 30, delaySeconds: 0 },
          { percent: 30, delaySeconds: 43_200 },
          { percent: 40, delaySeconds: 86_400 },
        ],
      });
      mocks.readUpdateCache.mockResolvedValue(cacheWithManifest(staleRollout));
      mocks.refreshUpdateCache.mockResolvedValue(cacheWithManifest(staleRollout));
      mocks.detectInstallSource.mockResolvedValue('npm-global');
      mocks.promptForInstallChoice.mockResolvedValue('skip');
      const { options } = captureOutput();

      await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');

      expect(mocks.promptForInstallChoice).toHaveBeenCalledWith(
        expect.objectContaining({ plan: upgradePlan('latest', '0.5.0') }),
      );
    });
  });

  describe('update channels', () => {
    const CANARY = '2.5.0-canary.20261026004300-fedcba9';
    const NEXT_CANARY = '2.5.0-canary.20261027004300-0123456';

    function canaryCache(manifest: UpdateManifest): UpdateCache {
      return { ...cacheWithManifest(manifest), channel: 'canary' };
    }

    it('reads the latest feed for a latest installation when the channel is unset', async () => {
      mocks.readUpdateCache.mockResolvedValue(emptyUpdateCache());
      mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.4.0'));
      const { options } = captureOutput();

      await expect(runUpdatePreflight('0.4.0', options)).resolves.toBe('continue');
      await flushBackgroundInstall();

      expect(refreshUpdateCache).toHaveBeenCalledWith({ channel: 'latest' });
      expect(mocks.appendRolloutDecisionLog).toHaveBeenCalledWith(expect.objectContaining({
        phase: 'startup-cache',
        channel: 'latest',
        reason: 'no-latest',
      }));
    });

    it('follows a canary installation by default and uses the normal eligible rollout path', async () => {
      const released = canaryCache(manifestFor(NEXT_CANARY));
      mocks.readUpdateCache.mockResolvedValue(released);
      mocks.refreshUpdateCache.mockResolvedValue(released);
      mocks.detectInstallSource.mockResolvedValue('npm-global');
      mockSpawnExit(0);
      const { options } = captureOutput();

      await expect(runUpdatePreflight(CANARY, options)).resolves.toBe('continue');
      await flushBackgroundInstall();

      expect(mocks.spawn).toHaveBeenCalledWith(
        process.platform === 'win32' ? '"npm.cmd"' : 'npm',
        npmArgs(NEXT_CANARY),
        {
          detached: true,
          stdio: 'ignore',
          shell: process.platform === 'win32' ? true : undefined,
          windowsHide: process.platform === 'win32' ? true : undefined,
        },
      );
      expect(refreshUpdateCache).toHaveBeenCalledWith({ channel: 'canary' });
      expect(mocks.appendRolloutDecisionLog).toHaveBeenCalledWith(expect.objectContaining({
        phase: 'startup-cache',
        channel: 'canary',
        reason: 'eligible',
        target: NEXT_CANARY,
      }));
    });

    it('requires confirmation for a cached channel switch even when automatic install is enabled', async () => {
      vi.stubEnv('KIMI_CODE_UPDATE_CHANNEL', 'canary');
      const cached = canaryCache(manifestFor(CANARY));
      mocks.readUpdateCache.mockResolvedValue(cached);
      mocks.refreshUpdateCache.mockResolvedValue(cached);
      mocks.detectInstallSource.mockResolvedValue('npm-global');
      mocks.promptForInstallChoice.mockResolvedValue('skip');
      const { options } = captureOutput();

      await expect(runUpdatePreflight('2.5.0', options)).resolves.toBe('continue');
      await flushBackgroundInstall();

      expect(mocks.spawn).not.toHaveBeenCalled();
      expect(mocks.promptForInstallChoice).toHaveBeenCalledWith(expect.objectContaining({
        plan: switchPlan('latest', 'canary', CANARY),
      }));
    });

    it('refreshes and prompts during the same interactive startup when a cold cache selects another channel', async () => {
      vi.stubEnv('KIMI_CODE_UPDATE_CHANNEL', 'canary');
      mocks.readUpdateCache.mockResolvedValue(emptyUpdateCache());
      mocks.refreshUpdateCache.mockResolvedValue(canaryCache(manifestFor(CANARY)));
      mocks.detectInstallSource.mockResolvedValue('npm-global');
      mocks.promptForInstallChoice.mockResolvedValue('skip');
      const { options } = captureOutput();

      await expect(runUpdatePreflight('2.5.0', options)).resolves.toBe('continue');

      expect(refreshUpdateCache).toHaveBeenCalledWith({ channel: 'canary' });
      expect(mocks.promptForInstallChoice).toHaveBeenCalledWith(expect.objectContaining({
        plan: switchPlan('latest', 'canary', CANARY),
      }));
      expect(mocks.spawn).not.toHaveBeenCalled();
    });

    it('does not switch channels in a non-interactive startup', async () => {
      vi.stubEnv('KIMI_CODE_UPDATE_CHANNEL', 'canary');
      const cached = canaryCache(manifestFor(CANARY));
      mocks.readUpdateCache.mockResolvedValue(cached);
      mocks.refreshUpdateCache.mockResolvedValue(cached);
      mocks.detectInstallSource.mockResolvedValue('npm-global');
      const { options } = captureOutput();

      await expect(runUpdatePreflight('2.5.0', { ...options, isTTY: false })).resolves.toBe('continue');
      await flushBackgroundInstall();

      expect(mocks.promptForInstallChoice).not.toHaveBeenCalled();
      expect(mocks.spawn).not.toHaveBeenCalled();
    });

    it('ignores a cache written for the other channel', async () => {
      vi.stubEnv('KIMI_CODE_UPDATE_CHANNEL', 'canary');
      mocks.readUpdateCache.mockResolvedValue(cacheWithManifest(releasedForEveryone('0.6.0')));
      mocks.refreshUpdateCache.mockResolvedValue(canaryCache(releasedForEveryone('0.5.0')));
      const { options } = captureOutput();

      await expect(runUpdatePreflight('0.5.0', options)).resolves.toBe('continue');
      await flushBackgroundInstall();

      expect(mocks.spawn).not.toHaveBeenCalled();
      expect(mocks.appendRolloutDecisionLog).toHaveBeenCalledWith(expect.objectContaining({
        phase: 'startup-cache',
        reason: 'no-latest',
      }));
    });

    it('warns about an invalid channel value and follows the installed canary channel', async () => {
      vi.stubEnv('KIMI_CODE_UPDATE_CHANNEL', 'nightly');
      mocks.readUpdateCache.mockResolvedValue(emptyUpdateCache());
      mocks.refreshUpdateCache.mockResolvedValue(canaryCache(manifestFor(CANARY)));
      const { stderr, options } = captureOutput();

      await expect(runUpdatePreflight(CANARY, options)).resolves.toBe('continue');

      expect(stderr.join('')).toContain('Using canary');
      expect(refreshUpdateCache).toHaveBeenCalledWith({ channel: 'canary' });
      expect(mocks.appendRolloutDecisionLog).toHaveBeenCalledWith(expect.objectContaining({
        channel: 'canary',
        invalidChannel: 'nightly',
      }));
    });

    it('keeps Homebrew on latest when canary is explicitly selected', async () => {
      vi.stubEnv('KIMI_CODE_UPDATE_CHANNEL', 'canary');
      mocks.readUpdateCache.mockResolvedValue(cacheWith('0.6.0'));
      mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.6.0'));
      mocks.detectInstallSource.mockResolvedValue('homebrew');
      const { stdout, options } = captureOutput();

      await expect(runUpdatePreflight('0.5.0', options)).resolves.toBe('continue');

      expect(refreshUpdateCache).toHaveBeenCalledWith({ channel: 'latest' });
      expect(stdout.join('')).toContain('brew upgrade');
      expect(stdout.join('')).not.toContain('canary');
    });

    it('native channel switch passes the canary channel and switch flag to the staged downloader', async () => {
      mockSpawnExit(0);
      const plan = switchPlan('latest', 'canary', CANARY);
      expect(installCommandFor('native', CANARY, 'darwin', 'canary')).toBe(
        'KIMI_CODE_UPDATE_CHANNEL=canary kimi update --yes',
      );
      expect(installCommandFor('native', CANARY, 'win32', 'canary')).toBe(
        "$env:KIMI_CODE_UPDATE_CHANNEL='canary'; kimi update --yes",
      );

      await installUpdate('native', plan, 'darwin');

      expect(mocks.spawn).toHaveBeenCalledWith(
        process.execPath,
        ['__update_download', CANARY, '--channel', 'canary', '--manual', '--switch-channel'],
        expect.objectContaining({ stdio: 'inherit' }),
      );
    });
  });
});


describe('runForcedUpgradePreflight', () => {
  beforeEach(() => {
    mocks.fetchClientConfig.mockResolvedValue({ cliMinVersion: '0.6.0', desktopMinVersion: null });
    mocks.promptForForcedUpgradeChoice.mockResolvedValue('skip');
    mocks.detectInstallSource.mockResolvedValue('npm-global');
    mocks.refreshUpdateCache.mockResolvedValue(cacheWithManifest(heldForEveryone('0.6.0')));
  });

  afterEach(() => { vi.clearAllMocks(); });

  it('does not fetch or prompt in non-interactive mode', async () => {
    await expect(runForcedUpgradePreflight('0.5.0', { isTTY: false })).resolves.toBe('continue');
    expect(mocks.fetchClientConfig).not.toHaveBeenCalled();
    expect(mocks.refreshUpdateCache).not.toHaveBeenCalled();
    expect(mocks.promptForForcedUpgradeChoice).not.toHaveBeenCalled();
  });

  it('falls back to passive updates for an unsupported install source', async () => {
    mocks.detectInstallSource.mockResolvedValue('unsupported');
    const track = vi.fn();

    await expect(runForcedUpgradePreflight('0.5.0', { isTTY: true, track })).resolves.toBe('continue');

    expect(mocks.refreshUpdateCache).not.toHaveBeenCalled();
    expect(mocks.promptForForcedUpgradeChoice).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
  });

  it('allows a version equal to the minimum without checking the update feed', async () => {
    await expect(runForcedUpgradePreflight('0.6.0', { isTTY: true })).resolves.toBe('continue');
    expect(mocks.refreshUpdateCache).not.toHaveBeenCalled();
    expect(mocks.promptForForcedUpgradeChoice).not.toHaveBeenCalled();
  });

  it('bypasses rollout and skips only the current launch', async () => {
    const track = vi.fn();
    await expect(runForcedUpgradePreflight('0.5.0', { isTTY: true, track })).resolves.toBe('skip-passive');

    expect(mocks.fetchClientConfig).toHaveBeenCalledWith(
      'client_upgrade_policy',
      expect.anything(),
      { timeoutMs: 2_000 },
    );
    expect(mocks.refreshUpdateCache).toHaveBeenCalledWith({ channel: 'latest', timeoutMs: 10_000 });
    expect(mocks.promptForForcedUpgradeChoice).toHaveBeenCalledWith(expect.objectContaining({
      currentVersion: '0.5.0',
      minimumVersion: '0.6.0',
      targetVersion: '0.6.0',
    }));
    expect(track).toHaveBeenCalledWith('forced_upgrade_prompt_shown', expect.objectContaining({ client: 'cli' }));
    expect(track).toHaveBeenCalledWith('forced_upgrade_action', expect.objectContaining({
      action: 'skip',
      trigger: 'initial',
    }));
  });

  it('accepts a channel-switch plan during a forced upgrade', async () => {
    const target = '2.5.0-canary.20261026004300-fedcba9';
    vi.stubEnv('KIMI_CODE_UPDATE_CHANNEL', 'canary');
    mocks.fetchClientConfig.mockResolvedValue({ cliMinVersion: '2.4.1', desktopMinVersion: null });
    mocks.refreshUpdateCache.mockResolvedValue({ ...cacheWith(target), channel: 'canary' });
    mocks.promptForForcedUpgradeChoice.mockResolvedValue('install');
    mockSpawnExit(0);

    await expect(runForcedUpgradePreflight('2.4.0', { isTTY: true })).resolves.toBe('exit');

    expect(mocks.promptForForcedUpgradeChoice).toHaveBeenCalledWith(expect.objectContaining({
      targetVersion: target,
      error: undefined,
      canInstall: true,
    }));
    expect(mocks.spawn).toHaveBeenCalledWith(
      process.platform === 'win32' ? '"npm.cmd"' : 'npm',
      npmArgs(target),
      { stdio: 'inherit', shell: process.platform === 'win32' ? true : undefined },
    );
  });

  it('does not install a target below the required minimum', async () => {
    mocks.fetchClientConfig.mockResolvedValue({ cliMinVersion: '0.7.0', desktopMinVersion: null });
    const track = vi.fn();
    await expect(runForcedUpgradePreflight('0.5.0', { isTTY: true, track })).resolves.toBe('skip-passive');

    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(track).toHaveBeenCalledWith('forced_upgrade_state_changed', expect.objectContaining({
      error_class: 'target_below_minimum',
    }));
  });

  it('explains a failed update check, checks again on retry and then upgrades', async () => {
    mocks.refreshUpdateCache.mockRejectedValueOnce(new Error('network is unreachable'));
    mocks.promptForForcedUpgradeChoice.mockResolvedValue('install');
    mockSpawnExit(0);
    const { stdout, options } = captureOutput();

    await expect(runForcedUpgradePreflight('0.5.0', options)).resolves.toBe('exit');

    expect(mocks.promptForForcedUpgradeChoice.mock.calls.map(([shown]) => shown as unknown)).toEqual([
      expect.objectContaining({ error: 'Failed to check for updates: network is unreachable', targetVersion: undefined, canInstall: true }),
      expect.objectContaining({ error: undefined, targetVersion: '0.6.0', canInstall: true }),
    ]);
    expect(mocks.spawn).toHaveBeenCalledOnce();
    expect(stdout).toEqual(['Updated @moonshot-ai/kimi-code to 0.6.0. Restart the CLI to use the new version.\n']);
  });

  it('tells when the required version is not out yet and lets the user leave', async () => {
    mocks.refreshUpdateCache.mockResolvedValue(cacheWith('0.5.0'));
    mocks.promptForForcedUpgradeChoice.mockResolvedValue('exit');

    await expect(runForcedUpgradePreflight('0.5.0', { isTTY: true })).resolves.toBe('interrupt');

    expect(mocks.promptForForcedUpgradeChoice).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      error: 'Version 0.6.0 or newer is not available in the latest channel yet.',
      targetVersion: undefined,
    }));
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('shows why the installation failed instead of claiming success', async () => {
    mocks.promptForForcedUpgradeChoice.mockResolvedValueOnce('install').mockResolvedValueOnce('skip');
    mockSpawnExit(9);
    const { stdout, options } = captureOutput();

    await expect(runForcedUpgradePreflight('0.5.0', options)).resolves.toBe('skip-passive');

    expect(mocks.promptForForcedUpgradeChoice).toHaveBeenLastCalledWith(expect.objectContaining({
      error: 'Failed to install @moonshot-ai/kimi-code@0.6.0: update install exited with code 9',
      targetVersion: '0.6.0',
      canInstall: true,
    }));
    expect(mocks.spawn).toHaveBeenCalledOnce();
    expect(stdout).toEqual([]);
  });

  it('prints the command to run when a Homebrew installation has to be upgraded by hand', async () => {
    mocks.detectInstallSource.mockResolvedValue('homebrew');
    const { stdout, options } = captureOutput();

    await expect(runForcedUpgradePreflight('0.5.0', options)).resolves.toBe('skip-passive');

    expect(stdout.join('')).toContain('To update manually, run: brew upgrade kimi-code\n');
    expect(mocks.promptForForcedUpgradeChoice).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ canInstall: false }));
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('ignores the global minimum on stable when no channel minimum is configured', async () => {
    vi.stubEnv('KIMI_CODE_UPDATE_CHANNEL', '');
    mocks.fetchClientConfig.mockResolvedValue({ cliMinVersion: '0.9.0', desktopMinVersion: null, channels: {} });
    await expect(
      runForcedUpgradePreflight('0.5.0', {
        isTTY: true,
        configuredChannel: 'stable',
      }),
    ).resolves.toBe('continue');
    expect(mocks.refreshUpdateCache).not.toHaveBeenCalled();
    expect(mocks.promptForForcedUpgradeChoice).not.toHaveBeenCalled();
  });

  it('uses the stable minimum and fetches the stable feed when configured', async () => {
    vi.stubEnv('KIMI_CODE_UPDATE_CHANNEL', '');
    mocks.fetchClientConfig.mockResolvedValue({
      cliMinVersion: '0.9.0',
      desktopMinVersion: null,
      channels: { stable: { cliMinVersion: '0.6.0', desktopMinVersion: null } },
    });
    mocks.refreshUpdateCache.mockResolvedValue({
      ...cacheWithManifest(heldForEveryone('0.6.0')),
      channel: 'stable',
    });
    const track = vi.fn();
    await expect(
      runForcedUpgradePreflight('0.5.0', {
        isTTY: true,
        track,
        configuredChannel: 'stable',
      }),
    ).resolves.toBe('skip-passive');

    expect(mocks.refreshUpdateCache).toHaveBeenCalledWith({ channel: 'stable', timeoutMs: 10_000 });
    expect(track).toHaveBeenCalledWith('forced_upgrade_prompt_shown', expect.objectContaining({
      channel: 'stable',
      minimum_version: '0.6.0',
    }));
  });
});

describe('runUpdatePreflight stable channel', () => {
  beforeEach(() => {
    vi.stubEnv('KIMI_CODE_UPDATE_CHANNEL', '');
    mocks.readUpdateInstallState.mockResolvedValue(emptyUpdateInstallState());
    mocks.writeUpdateInstallState.mockResolvedValue(undefined);
    mocks.loadTuiConfig.mockResolvedValue(tuiConfig());
    mocks.resolveUpdateDeviceId.mockReturnValue('test-device');
    mocks.appendRolloutDecisionLog.mockResolvedValue(undefined);
    mocks.tryAcquireUpdateInstallLock.mockResolvedValue({
      filePath: '/tmp/kimi-update-install.lock',
      release: vi.fn().mockResolvedValue(undefined),
    });
  });

  afterEach(() => { vi.clearAllMocks(); });

  it('auto-installs a newer stable release on native with --channel stable', async () => {
    mocks.detectInstallSource.mockResolvedValue('native');
    const feed = { ...cacheWithManifest(releasedForEveryone('0.6.0')), channel: 'stable' as const };
    mocks.readUpdateCache.mockResolvedValue(feed);
    mocks.refreshUpdateCache.mockResolvedValue(feed);
    mockSpawnExit(0);
    const { options } = captureOutput();

    await expect(
      runUpdatePreflight('0.5.0', {
        ...options,
        configuredChannel: 'stable',
      }),
    ).resolves.toBe('continue');
    await flushBackgroundInstall();

    expect(mocks.promptForInstallChoice).not.toHaveBeenCalled();
    expect(mocks.spawn).toHaveBeenCalledWith(
      process.execPath,
      ['__update_download', '0.6.0', '--channel', 'stable'],
      expect.objectContaining({ detached: true }),
    );
  });

  it('waits without prompting or downgrading when the stable pointer is older', async () => {
    mocks.detectInstallSource.mockResolvedValue('npm-global');
    const feed = { ...cacheWithManifest(releasedForEveryone('0.4.0')), channel: 'stable' as const };
    mocks.readUpdateCache.mockResolvedValue(feed);
    mocks.refreshUpdateCache.mockResolvedValue(feed);
    const { options } = captureOutput();

    await expect(
      runUpdatePreflight('0.5.0', {
        ...options,
        configuredChannel: 'stable',
      }),
    ).resolves.toBe('continue');
    await flushBackgroundInstall();

    expect(mocks.promptForInstallChoice).not.toHaveBeenCalled();
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('refreshes a caught-up stable pointer in the background', async () => {
    mocks.detectInstallSource.mockResolvedValue('npm-global');
    const feed = { ...cacheWithManifest(releasedForEveryone('0.5.0')), channel: 'stable' as const };
    mocks.readUpdateCache.mockResolvedValue(feed);
    mocks.refreshUpdateCache.mockReturnValue(new Promise(() => {}));
    const { options } = captureOutput();

    await expect(
      runUpdatePreflight('0.5.0', {
        ...options,
        configuredChannel: 'stable',
      }),
    ).resolves.toBe('continue');

    expect(mocks.refreshUpdateCache).toHaveBeenCalledWith({ channel: 'stable' });
    expect(mocks.promptForInstallChoice).not.toHaveBeenCalled();
  });
});
