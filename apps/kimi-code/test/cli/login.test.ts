import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { KIMI_REGION_PROFILES, OAuthAccessDeniedError } from '@moonshot-ai/kimi-code-oauth';

const mockLogin = vi.fn();
const mockGetAccountProfile = vi.fn();

vi.mock('@moonshot-ai/kimi-code-sdk', async () => {
  const actual = await vi.importActual<typeof import('@moonshot-ai/kimi-code-sdk')>(
    '@moonshot-ai/kimi-code-sdk',
  );
  return {
    ...actual,
    createKimiHarness: vi.fn(() => ({
      configPath: '/tmp/kimi-login-test/config.toml',
      auth: {
        login: mockLogin,
        getAccountProfile: mockGetAccountProfile,
        getCachedAccessToken: vi.fn().mockResolvedValue(undefined),
      },
    })),
  };
});

vi.mock('@moonshot-ai/kimi-telemetry', async () => {
  const actual = await vi.importActual<typeof import('@moonshot-ai/kimi-telemetry')>(
    '@moonshot-ai/kimi-telemetry',
  );
  return {
    ...actual,
    initializeTelemetry: vi.fn(),
    flushTelemetry: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('#/utils/open-url', () => ({ openUrl: vi.fn() }));

import { createKimiHarness, type ManagedWorkspace } from '@moonshot-ai/kimi-code-sdk';
import { flushTelemetry, initializeTelemetry } from '@moonshot-ai/kimi-telemetry';

import { registerLoginCommand } from '#/cli/sub/login';
import { CLI_SHUTDOWN_TIMEOUT_MS } from '#/constant/app';
import { currentKimiProfile } from '#/utils/region';
import { openUrl } from '#/utils/open-url';

class ExitCalled extends Error {
  constructor(public code: number | string | null | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

describe('kimi login', () => {
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let stderrSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    mockLogin.mockReset();
    mockGetAccountProfile.mockReset();
    mockGetAccountProfile.mockResolvedValue({
      kind: 'ok',
      profile: {
        userId: 'user-1',
        nickname: 'Alice',
        userLevelName: 'Pro',
        workspaces: [],
        hasBusinessWorkspace: false,
        activeWorkspaceName: 'Personal workspace',
      },
    });
    vi.mocked(openUrl).mockReset();
    vi.mocked(createKimiHarness).mockClear();
    vi.mocked(initializeTelemetry).mockClear();
    vi.mocked(flushTelemetry).mockClear();
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number | string | null) => {
      throw new ExitCalled(code);
    }) as never);
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    exitSpy.mockRestore();
    stderrSpy.mockRestore();
  });

  it('registers a `login` subcommand on the program', () => {
    const program = new Command('kimi');
    registerLoginCommand(program);

    const login = program.commands.find((c) => c.name() === 'login');
    expect(login).toBeDefined();
    expect(login?.description()).toMatch(/[Aa]uthenticat/);
  });

  it('invokes harness.auth.login and exits 0 on success', async () => {
    mockLogin.mockResolvedValue({ providerName: 'kimi-code', ok: true });

    const program = new Command('kimi').exitOverride();
    registerLoginCommand(program);

    await expect(program.parseAsync(['node', 'kimi', 'login'])).rejects.toThrow(ExitCalled);

    expect(mockLogin).toHaveBeenCalledTimes(1);
    expect(mockLogin).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({
        signal: expect.any(AbortSignal),
        onDeviceCode: expect.any(Function),
      }),
    );
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('initializes telemetry with the profile endpoint and flushes before exiting', async () => {
    mockLogin.mockResolvedValue({ providerName: 'kimi-code', ok: true });

    const program = new Command('kimi').exitOverride();
    registerLoginCommand(program);

    await expect(program.parseAsync(['node', 'kimi', 'login'])).rejects.toThrow(ExitCalled);

    expect(initializeTelemetry).toHaveBeenCalledTimes(1);
    const endpoint = vi.mocked(initializeTelemetry).mock.calls[0]![0].endpoint;
    expect(typeof endpoint).toBe('function');
    const resolved = typeof endpoint === 'function' ? endpoint() : endpoint;
    expect(resolved).toBe(currentKimiProfile().telemetryEndpoint);
    expect(resolved?.length).toBeGreaterThan(0);
    expect(flushTelemetry).toHaveBeenCalledWith({ timeoutMs: CLI_SHUTDOWN_TIMEOUT_MS });
    expect(vi.mocked(flushTelemetry).mock.invocationCallOrder[0]).toBeLessThan(
      exitSpy.mock.invocationCallOrder[0]!,
    );
  });

  it('routes telemetry to the requested --region instead of the persisted profile', async () => {
    mockLogin.mockRejectedValue(new Error('access_denied'));
    const requested = currentKimiProfile() === KIMI_REGION_PROFILES.global ? 'mainland-cn' : 'global';

    const program = new Command('kimi').exitOverride();
    registerLoginCommand(program);

    await expect(
      program.parseAsync(['node', 'kimi', 'login', '--region', requested]),
    ).rejects.toThrow(ExitCalled);

    const init = vi.mocked(initializeTelemetry).mock.calls[0]![0];
    expect(init.region).toBe(requested);
    expect(init.resolveRegion?.().region).toBe(requested);
    const endpoint = typeof init.endpoint === 'function' ? init.endpoint() : init.endpoint;
    expect(endpoint).toBe(KIMI_REGION_PROFILES[requested].telemetryEndpoint);
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('prints device code prompt to stderr', async () => {
    mockLogin.mockImplementation(
      async (
        _providerName: string | undefined,
        options: {
          onDeviceCode?: (data: {
            userCode: string;
            verificationUri: string;
            verificationUriComplete: string;
            expiresIn: number | null;
          }) => void | Promise<void>;
        },
      ) => {
        await options.onDeviceCode?.({
          userCode: 'ABCD-EFGH',
          verificationUri: 'https://example.com/v',
          verificationUriComplete: 'https://example.com/v?code=ABCD-EFGH',
          expiresIn: 600,
        });
        return { providerName: 'kimi-code', ok: true };
      },
    );

    const program = new Command('kimi').exitOverride();
    registerLoginCommand(program);

    await expect(program.parseAsync(['node', 'kimi', 'login'])).rejects.toThrow(ExitCalled);

    const writtenChunks = stderrSpy.mock.calls.map((call: unknown[]) => String(call[0]));
    expect(writtenChunks.some((chunk: string) => chunk.includes('ABCD-EFGH'))).toBe(true);
    expect(writtenChunks.some((chunk: string) => chunk.includes('https://example.com/v'))).toBe(
      true,
    );
    expect(openUrl).toHaveBeenCalledWith('https://example.com/v?code=ABCD-EFGH');
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('still prints device code prompt when opening the browser fails', async () => {
    vi.mocked(openUrl).mockImplementation(() => {
      throw new Error('no browser');
    });
    mockLogin.mockImplementation(
      async (
        _providerName: string | undefined,
        options: {
          onDeviceCode?: (data: {
            userCode: string;
            verificationUri: string;
            verificationUriComplete: string;
            expiresIn: number | null;
          }) => void | Promise<void>;
        },
      ) => {
        await options.onDeviceCode?.({
          userCode: 'ABCD-EFGH',
          verificationUri: 'https://example.com/v',
          verificationUriComplete: 'https://example.com/v?code=ABCD-EFGH',
          expiresIn: 600,
        });
        return { providerName: 'kimi-code', ok: true };
      },
    );

    const program = new Command('kimi').exitOverride();
    registerLoginCommand(program);

    await expect(program.parseAsync(['node', 'kimi', 'login'])).rejects.toThrow(ExitCalled);

    const writtenChunks = stderrSpy.mock.calls.map((call: unknown[]) => String(call[0]));
    expect(writtenChunks.some((chunk: string) => chunk.includes('ABCD-EFGH'))).toBe(true);
    expect(writtenChunks.some((chunk: string) => chunk.includes('https://example.com/v'))).toBe(
      true,
    );
    expect(openUrl).toHaveBeenCalledWith('https://example.com/v?code=ABCD-EFGH');
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('exits 1 when auth.login throws', async () => {
    mockLogin.mockRejectedValue(new Error('boom'));

    const program = new Command('kimi').exitOverride();
    registerLoginCommand(program);

    await expect(program.parseAsync(['node', 'kimi', 'login'])).rejects.toThrow(ExitCalled);

    const writtenChunks = stderrSpy.mock.calls.map((call: unknown[]) => String(call[0]));
    expect(writtenChunks.some((chunk: string) => chunk.includes('boom'))).toBe(true);
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('prints "Login cancelled" with the original message when the user denies authorization', async () => {
    mockLogin.mockRejectedValue(
      new OAuthAccessDeniedError('Authorization denied: The resource owner denied the request'),
    );

    const program = new Command('kimi').exitOverride();
    registerLoginCommand(program);

    await expect(program.parseAsync(['node', 'kimi', 'login'])).rejects.toThrow(ExitCalled);

    const writtenChunks = stderrSpy.mock.calls.map((call: unknown[]) => String(call[0]));
    expect(
      writtenChunks.some((chunk: string) =>
        chunk.includes('Login cancelled: Authorization denied: The resource owner denied the request'),
      ),
    ).toBe(true);
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  const PERSONAL_WORKSPACE: Extract<ManagedWorkspace, { kind: 'personal' }> = {
    kind: 'personal',
    key: 'personal',
    target: { kind: 'personal' },
    name: 'Alice',
    kindLabel: 'Personal workspace',
    current: false,
    disabled: false,
    switchable: true,
    roles: ['ROLE_OWNER'],
  };

  const ACME_BUSINESS_WORKSPACE: Extract<ManagedWorkspace, { kind: 'business' }> = {
    kind: 'business',
    key: 'business:biz-1',
    target: { kind: 'business', businessId: 'biz-1' },
    businessId: 'biz-1',
    name: 'Acme Studio',
    status: 'STATUS_ACTIVE',
    kindLabel: 'Business workspace',
    current: true,
    disabled: false,
    switchable: true,
    roles: ['ROLE_MEMBER'],
  };

  it('prints the active business workspace and /workspace switch hint for multi-workspace accounts', async () => {
    mockLogin.mockResolvedValue({ providerName: 'managed:kimi-code', ok: true });
    mockGetAccountProfile.mockResolvedValue({
      kind: 'ok',
      profile: {
        userId: 'user-1',
        nickname: 'Alice',
        userLevelName: 'Premium',
        workspaceName: 'Acme Studio',
        workspaces: [PERSONAL_WORKSPACE, ACME_BUSINESS_WORKSPACE],
        hasBusinessWorkspace: true,
        activeWorkspaceName: 'Acme Studio',
      },
    });

    const program = new Command('kimi').exitOverride();
    registerLoginCommand(program);

    await expect(program.parseAsync(['node', 'kimi', 'login'])).rejects.toThrow(ExitCalled);

    const written = stderrSpy.mock.calls.map((call: unknown[]) => String(call[0])).join('');
    expect(written).toContain('Logged in to Acme Studio. Run /workspace to switch.\n');
    expect(mockGetAccountProfile).toHaveBeenCalledWith('managed:kimi-code');
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('prints Personal workspace and /workspace switch hint when a multi-workspace account logs into personal workspace', async () => {
    mockLogin.mockResolvedValue({ providerName: 'managed:kimi-code', ok: true });
    mockGetAccountProfile.mockResolvedValue({
      kind: 'ok',
      profile: {
        userId: 'user-1',
        nickname: 'Alice',
        userLevelName: 'Pro',
        workspaces: [
          { ...PERSONAL_WORKSPACE, current: true },
          { ...ACME_BUSINESS_WORKSPACE, current: false },
        ],
        hasBusinessWorkspace: true,
        activeWorkspaceName: 'Personal workspace',
      },
    });

    const program = new Command('kimi').exitOverride();
    registerLoginCommand(program);

    await expect(program.parseAsync(['node', 'kimi', 'login'])).rejects.toThrow(ExitCalled);

    const written = stderrSpy.mock.calls.map((call: unknown[]) => String(call[0])).join('');
    expect(written).toContain('Logged in to Personal workspace. Run /workspace to switch.\n');
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('prints the active business workspace without /workspace switch hint for single-business-workspace accounts', async () => {
    mockLogin.mockResolvedValue({ providerName: 'managed:kimi-code', ok: true });
    mockGetAccountProfile.mockResolvedValue({
      kind: 'ok',
      profile: {
        userId: 'user-1',
        nickname: 'Alice',
        userLevelName: 'Premium',
        workspaceName: 'Acme Studio',
        workspaces: [ACME_BUSINESS_WORKSPACE],
        hasBusinessWorkspace: true,
        activeWorkspaceName: 'Acme Studio',
      },
    });

    const program = new Command('kimi').exitOverride();
    registerLoginCommand(program);

    await expect(program.parseAsync(['node', 'kimi', 'login'])).rejects.toThrow(ExitCalled);

    const written = stderrSpy.mock.calls.map((call: unknown[]) => String(call[0])).join('');
    expect(written).toContain('Logged in to Acme Studio.\n');
    expect(written).not.toContain('Run /workspace to switch.');
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it.each([
    {
      name: 'single-workspace personal account',
      setup: () =>
        mockGetAccountProfile.mockResolvedValue({
          kind: 'ok',
          profile: {
            userId: 'user-2',
            nickname: 'Bob',
            userLevelName: 'Pro',
            workspaces: [],
            hasBusinessWorkspace: false,
            activeWorkspaceName: 'Personal workspace',
          },
        }),
    },
    {
      name: 'blank activeWorkspaceName',
      setup: () =>
        mockGetAccountProfile.mockResolvedValue({
          kind: 'ok',
          profile: {
            userId: 'user-3',
            nickname: 'Carol',
            userLevelName: 'Premium',
            workspaces: [],
            hasBusinessWorkspace: true,
            activeWorkspaceName: '   ',
          },
        }),
    },
    {
      name: 'getAccountProfile error result',
      setup: () =>
        mockGetAccountProfile.mockResolvedValue({
          kind: 'error',
          status: 502,
          message: 'Upstream unavailable',
        }),
    },
    {
      name: 'getAccountProfile rejection',
      setup: () => mockGetAccountProfile.mockRejectedValue(new Error('network down')),
    },
  ])(
    'falls back to the provider login message on $name',
    async ({ setup }) => {
      mockLogin.mockResolvedValue({ providerName: 'kimi-code', ok: true });
      setup();

      const program = new Command('kimi').exitOverride();
      registerLoginCommand(program);

      await expect(program.parseAsync(['node', 'kimi', 'login'])).rejects.toThrow(ExitCalled);

      const written = stderrSpy.mock.calls.map((call: unknown[]) => String(call[0])).join('');
      expect(written).toContain('Logged in to kimi-code.\n');
      expect(written).not.toContain('Run /workspace to switch.');
      expect(exitSpy).toHaveBeenCalledWith(0);
    },
  );
});
