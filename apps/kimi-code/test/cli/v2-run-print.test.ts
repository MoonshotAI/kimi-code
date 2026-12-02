import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SDKRpcClientV2, type CreatedWorktree } from '@moonshot-ai/kimi-code-sdk';
import { normalize } from 'pathe';

import { OptionConflictError } from '#/cli/options';
import { t } from '#/i18n';

import { setEnv, restoreEnvs } from '../helpers/stubs';

const requireReal = createRequire(import.meta.url);

import {
  IAgentCronService,
  IAgentGoalService,
  IAgentLifecycleService,
  IAgentLoopService,
  IAgentPermissionModeService,
  IAgentPlanService,
  IAgentProfileService,
  IAgentScopeContext,
  IAgentTaskService,
  IAppendLogStore,
  IAuthSummaryService,
  IBootstrapService,
  IConfigService,
  IEventBus,
  IEventDispatcher,
  IEnvironmentService,
  IEventService,
  IFlagService,
  IModelService,
  IProjectAliases,
  IProjectService,
  IProjectSessions,
  IProviderService,
  IMcpOAuthService,
  ISessionIndexMirror,
  IFileSystemStorageService,
  IHostFileSystem,
  IOAuthToolkit,
  IRegionService,
  ISessionContext,
  ISessionIndex,
  ISessionLockService,
  ISessionRunGate,
  ISessionManager,
  ITelemetryService,
  IProjectInstanceManager,
  InMemorySessionLockService,
  Error2,
  ErrorCodes,
  makeAgentScopeContext,
  makeSessionContext,
  resolveKimiHome,
  type BootstrapInput,
  type Event2,
} from '@moonshot-ai/agent-core-v2';

import { CLI_SHUTDOWN_TIMEOUT_MS, CLI_USER_AGENT_PRODUCT } from '#/constant/app';

import { runV2Print } from '../../src/cli/v2/run-v2-print';
import { resetKimiRegionCache } from '../../src/utils/region';

const mocks = (() => ({
  bootstrap: jest.fn(),
  ensureMainAgent: jest.fn(),
  loadMcpServersDetailed: jest.fn(async () => ({
    servers: {},
    origins: {},
  })),
  resolveMcpJsonPaths: jest.fn(async () => ({
    user: '/tmp/kimi-code-test-home/mcp.json',
    projectRoot: '/tmp/project/.mcp.json',
    project: '/tmp/project/.kimi-code/mcp.json',
  })),
  createKimiDefaultHeaders: jest.fn(() => ({})),
  resolveKimiHome: jest.fn((homeDir?: string) => homeDir ?? '/tmp/kimi-code-test-home'),
  createKimiDeviceId: jest.fn(() => 'device-1'),
  initializeTelemetry: jest.fn(),
  setCrashPhase: jest.fn(),
  setTelemetryContext: jest.fn(),
  setTelemetryModel: jest.fn(),
  shutdownTelemetry: jest.fn(async () => {}),
}))();

jest.mock('@moonshot-ai/agent-core-v2', () => ({
  ...requireReal('@moonshot-ai/agent-core-v2'),
  bootstrap: mocks.bootstrap,
  ensureMainAgent: mocks.ensureMainAgent,
}));

jest.mock('@moonshot-ai/agent-core-v2/app/mcpConfig/configLoader', () => ({
  loadMcpServersDetailed: mocks.loadMcpServersDetailed,
  resolveMcpJsonPaths: mocks.resolveMcpJsonPaths,
}));

jest.mock('@moonshot-ai/kimi-code-oauth', () => ({
  ...requireReal('@moonshot-ai/kimi-code-oauth'),
  createKimiDefaultHeaders: mocks.createKimiDefaultHeaders,
  createKimiDeviceId: mocks.createKimiDeviceId,
}));

jest.mock('@moonshot-ai/kimi-code-sdk', () => ({
  ...requireReal('@moonshot-ai/kimi-code-sdk'),
  resolveKimiHome: mocks.resolveKimiHome,
}));

jest.mock('@moonshot-ai/kimi-telemetry', () => ({
  // Keep the real `shouldEnableTelemetry` so the tests exercise the actual
  // KIMI_DISABLE_TELEMETRY semantics; only the side-effecting entry points
  // are stubbed.
  ...requireReal('@moonshot-ai/kimi-telemetry'),
  initializeTelemetry: mocks.initializeTelemetry,
  setCrashPhase: mocks.setCrashPhase,
  setTelemetryContext: mocks.setTelemetryContext,
  setTelemetryModel: mocks.setTelemetryModel,
  shutdownTelemetry: mocks.shutdownTelemetry,
  track: jest.fn(),
  withTelemetryContext: jest.fn(() => ({ track: jest.fn() })),
}));

interface FakeScope {
  readonly id: string;
  readonly accessor: { readonly get: (token: unknown) => unknown };
  readonly dispose: ReturnType<typeof jest.fn>;
}

function fakeScope(id: string, services: Map<unknown, unknown>): FakeScope {
  return {
    id,
    accessor: {
      get: (token: unknown) => {
        if (!services.has(token)) throw new Error(`unexpected service request: ${String(token)}`);
        return services.get(token);
      },
    },
    dispose: jest.fn(),
  };
}

function writer() {
  let text = '';
  return {
    write: jest.fn((chunk: string) => {
      text += chunk;
      return true;
    }),
    text: () => text,
  };
}

function opts(overrides: Record<string, unknown> = {}) {
  return {
    session: undefined,
    continue: false,
    yolo: false,
    auto: false,
    plan: false,
    model: undefined,
    outputFormat: undefined,
    prompt: 'say hello',
    skillsDirs: [],
    agent: undefined,
    agentFiles: [],
    addDirs: [],
    ...overrides,
  } as const;
}

function makeFakeHarness() {
  // Native event listeners registered on the main agent's IEventBus; the turn
  // emits a streaming assistant delta before completing.
  const eventListeners = new Set<(event: Event2<any>) => void>();
  const profileState: { profileName: string | undefined } = { profileName: undefined };
  const trustState = { trusted: true };
  const planState = { active: false };

  const goal = { createGoal: jest.fn(), getGoal: jest.fn() };
  const agentServices = new Map<unknown, unknown>([
    [
      IAgentProfileService,
      {
        bind: jest.fn(async () => {}),
        setModel: jest.fn(async () => ({ model: 'k2' })),
        getModel: () => 'k2',
        data: () => ({ profileName: profileState.profileName }),
      },
    ],
    [IAgentPermissionModeService, { mode: 'auto', setMode: jest.fn() }],
    [
      IAgentPlanService,
      {
        status: jest.fn(async () =>
          planState.active ? { id: 'plan-1', content: '', path: '/tmp/plan-1.md' } : null,
        ),
        cancel: jest.fn(() => {
          planState.active = false;
        }),
      },
    ],
    [IAuthSummaryService, { ensureReady: jest.fn(async () => {}) }],
    [
      IEventBus,
      {
        subscribe: jest.fn((handler: (event: Event2<any>) => void) => {
          eventListeners.add(handler);
          return { dispose: () => eventListeners.delete(handler) };
        }),
      },
    ],
    [IAgentTaskService, { list: jest.fn(() => []), stopAllOnExit: jest.fn(async () => []) }],
    [IAgentCronService, { getNextFireTime: jest.fn(() => null) }],
    [IAgentGoalService, goal],
    [IEventDispatcher, { flush: jest.fn(async () => {}) }],
    [
      IAgentLoopService,
      {
        submit: jest.fn(() => {
          // Emit a native assistant delta on the main agent bus, then complete.
          for (const listener of [...eventListeners]) {
            listener({
              type: 'assistant.delta',
              turnId: 1,
              delta: 'hello world',
            } as unknown as Event2<any>);
          }
          return { id: 'p1' };
        }),
        promptHandle: jest.fn(() => ({
          launched: Promise.resolve({
            id: 1,
            result: Promise.resolve({ type: 'completed' }),
          }),
        })),
        snapshot: jest.fn(() => ({
          state: 'idle',
          activeTurnId: undefined,
          activePromptId: undefined,
          queue: [],
          notificationCount: 0,
          paused: false,
          hasPendingRequests: false,
          turn: undefined,
          activeTraceId: undefined,
        })),
        cancel: jest.fn(() => false),
        settled: jest.fn(async () => {}),
        tryAcquireQuiescence: jest.fn(() => ({ dispose: jest.fn() })),
      },
    ],
    [IAgentScopeContext, makeAgentScopeContext({ agentId: 'main', agentScope: 'agents/main' })],
  ]);
  const agent = fakeScope('main', agentServices);

  const sessionServices = new Map<unknown, unknown>([
    // drain enumerates agents; empty → no background work to wait on.
    [
      IAgentLifecycleService,
      {
        list: jest.fn(() => []),
        handleOf: jest.fn(() => agent),
      },
    ],
    [
      ISessionContext,
      makeSessionContext({
        sessionId: 'ses_v2',
        workspaceId: 'wd_v2',
        sessionDir: '/tmp/ses_v2',
        sessionScope: 'sessions/wd_v2/ses_v2',
        cwd: process.cwd(),
      }),
    ],
    [
      ISessionRunGate,
      {
        begin: jest.fn(() => {}),
        tryHold: jest.fn(() => true),
      },
    ],
  ]);
  const session = fakeScope('ses_v2', sessionServices);

  const appServices = new Map<unknown, unknown>([
    [
      IEnvironmentService,
      {
        addProvider: jest.fn(async () => ({ dispose: jest.fn(async () => {}) })),
      },
    ],
    [IModelService, { ready: Promise.resolve() }],
    [IProviderService, { ready: Promise.resolve() }],
    [IEventService, { subscribe: jest.fn(() => ({ dispose: jest.fn() })) }],
    [ISessionIndexMirror, { drain: jest.fn(async () => {}) }],
    [IMcpOAuthService, { shutdown: jest.fn(async () => {}) }],
    [
      IConfigService,
      {
        ready: Promise.resolve(),
        get: jest.fn((section: string) => (section === 'defaultModel' ? 'k2' : undefined)),
        // `applyPrintModeConfigDefaults` inspects each section and fills unset
        // keys via the memory layer; an empty section means everything is unset.
        inspect: jest.fn(() => ({ value: {} })),
        set: jest.fn(async () => {}),
        diagnostics: jest.fn(() => []),
      },
    ],
    [
      ISessionManager,
      {
        create: jest.fn(async () => session),
        resume: jest.fn(async () => session),
        get: jest.fn(() => session),
        list: jest.fn(() => [session]),
      } as unknown as ISessionManager,
    ],
    [
      ISessionIndex,
      {
        list: jest.fn(async () => ({ items: [] })),
        listRecent: jest.fn(async () => ({ items: [] })),
        get: jest.fn(async (id: string) => ({
          id,
          workspaceId: 'wd_v2',
          cwd: process.cwd(),
          createdAt: 1,
          updatedAt: 1,
          archived: false,
        })),
      },
    ],
    [
      IProjectSessions,
      { listForWorkdir: jest.fn(async () => ({ items: [] })) },
    ],
    [ISessionLockService, new InMemorySessionLockService()],
    [IAppendLogStore, { externallyModified: jest.fn(() => false), drainRetirements: jest.fn(async () => {}) }],
    [
      IBootstrapService,
      {
        platform: 'linux',
        arch: 'x64',
        clientIdentity: {
          productName: 'test-product',
          version: '1.2.3-test',
          platform: 'test_platform',
        },
        osHomeDir: '/home/test',
        getEnv: () => undefined,
      },
    ],
    [IOAuthToolkit, { getCachedAccessToken: jest.fn(async () => undefined) }],
    [
      IRegionService,
      {
        current: () => ({ region: 'mainland-cn', source: 'env' }),
        refresh: () => ({ region: 'mainland-cn', source: 'env' }),
        getRegionAsync: async () => 'mainland-cn',
      },
    ],
    [IFileSystemStorageService, {}],
    [IHostFileSystem, {}],
    [IFlagService, { enabled: jest.fn(() => false) }],
    [IProjectService, { peekImplicit: jest.fn(() => ({ id: 'wd_v2', root: process.cwd() })) }],
    [IProjectAliases, { resolveAliasIds: jest.fn((id: string) => [id]) }],
    [
      IProjectInstanceManager,
      {
        acquire: jest.fn(async () => ({
          instance: {
            program: { trust: { get: jest.fn(async () => trustState.trusted) } },
          },
          dispose: () => {},
        })),
      },
    ],
    [
      ITelemetryService,
      (() => {
        const svc = {
          addAppender: jest.fn(() => ({ dispose: jest.fn() })),
          setContext: jest.fn(),
          track: jest.fn(),
          track2: jest.fn(),
          shutdown: jest.fn(async () => {}),
          withContext: jest.fn(() => svc),
        };
        return svc;
      })(),
    ],
  ]);
  const app = fakeScope('app', appServices);
  return {
    app,
    agent,
    session,
    agentServices,
    sessionServices,
    appServices,
    profileState,
    trustState,
    planState,
  };
}

describe('runV2Print', () => {
  beforeEach(() => {
    setEnv('KIMI_CODE_EXPERIMENTAL_FLAG', '1');
    setEnv('KIMI_MODEL_OUTPUT_FORMAT', '');
    // Pin the telemetry kill-switch to "unset" so the host environment cannot
    // flip the default telemetry-on path these tests exercise.
    setEnv('KIMI_DISABLE_TELEMETRY', '');
    setEnv('KIMI_CODE_OAUTH_HOST', 'https://auth.kimi.com');
    resetKimiRegionCache();
    // `jest.clearAllMocks` keeps implementations, so re-pin the default here.
    mocks.loadMcpServersDetailed.mockImplementation(async () => ({
      servers: {},
      origins: {},
    }));
  });

  afterEach(() => {
    // Bun keeps an assigned `process.exitCode` even when it is set back to
    // `undefined`, so a case that pins a failure code would otherwise leak into
    // the next one (and into the runner's exit status). Reset it explicitly.
    process.exitCode = 0;
    jest.clearAllMocks();
    restoreEnvs();
    resetKimiRegionCache();
  });

  it('submits a prompt, renders native events, awaits completion, and drains', async () => {
    const stdout = writer();
    const stderr = writer();
    const { app, agent, agentServices } = makeFakeHarness();

    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    await runV2Print(opts() as never, '1.2.3-test', { stdout, stderr });

    const promptService = agentServices.get(IAgentLoopService) as {
      submit: ReturnType<typeof jest.fn>;
    };
    expect(promptService.submit).toHaveBeenCalledWith(
      expect.objectContaining({
        role: 'user',
        content: [{ type: 'text', text: 'say hello' }],
        attributes: expect.objectContaining({
          origin: expect.objectContaining({ kind: 'user' }),
          tracked: true,
        }),
      }),
    );
    // Version banner is first, then the rendered assistant output.
    expect(stderr.write).toHaveBeenNthCalledWith(1, 'kimi version 1.2.3-test\n');
    expect(stdout.text()).toContain('hello world');
    expect(app.dispose).toHaveBeenCalled();
  });

  it('reloads a stale session in place, retries once, and still reports occupied', async () => {
    const stdout = writer();
    const stderr = writer();
    const { app, agentServices, sessionServices, appServices } = makeFakeHarness();
    const sessions = appServices.get(ISessionManager) as {
      create: ReturnType<typeof jest.fn>;
      resume: ReturnType<typeof jest.fn>;
      close: ReturnType<typeof jest.fn>;
    };
    sessions.close = jest.fn(async () => {});
    const lifecycle = sessionServices.get(IAgentLifecycleService) as {
      list: ReturnType<typeof jest.fn>;
    };
    lifecycle.list.mockReturnValue([{ agentId: 'main' }]);
    const runGate = sessionServices.get(ISessionRunGate) as {
      begin: ReturnType<typeof jest.fn>;
    };
    runGate.begin.mockImplementationOnce(() => {
      throw new Error2(ErrorCodes.SESSION_STALE, 'stale');
    });
    const loop = agentServices.get(IAgentLoopService) as { submit: ReturnType<typeof jest.fn> };
    loop.submit.mockImplementationOnce(() => {
      throw new Error2(ErrorCodes.SESSION_OCCUPIED, 'occupied');
    });
    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    const previousExitCode = process.exitCode;
    try {
      await runV2Print(opts() as never, '1.2.3-test', { stdout, stderr });

      expect(sessions.create).toHaveBeenCalledTimes(1);
      expect(sessions.close).toHaveBeenCalledTimes(1);
      expect(sessions.resume).toHaveBeenCalledTimes(1);
      expect(loop.submit).toHaveBeenCalledTimes(1);
      expect(process.exitCode).toBe(4);
      expect(stderr.text()).toContain('was updated by another client; reloaded it');
      expect(stderr.text()).toContain('occupied');
    } finally {
      process.exitCode = previousExitCode;
    }
  });

  it('passes explicit skill dirs from --skillsDir into bootstrap args', async () => {
    const stdout = writer();
    const stderr = writer();
    const { app, agent } = makeFakeHarness();

    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    await runV2Print(opts({ skillsDirs: ['/skills'] }) as never, '1.2.3-test', {
      stdout,
      stderr,
    });

    const input = mocks.bootstrap.mock.calls[0]?.[0] as BootstrapInput;
    expect(input.args?.skillDirs).toEqual(['/skills']);
  });

  it('leaves the skill dirs arg unset when --skillsDir is empty', async () => {
    const stdout = writer();
    const stderr = writer();
    const { app, agent } = makeFakeHarness();

    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    await runV2Print(opts() as never, '1.2.3-test', { stdout, stderr });

    const input = mocks.bootstrap.mock.calls[0]?.[0] as BootstrapInput;
    expect(input.args?.skillDirs ?? []).toEqual([]);
  });

  it('declares the host non-interactive so no approval or question waits for a person', async () => {
    const stdout = writer();
    const stderr = writer();
    const { app } = makeFakeHarness();

    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    await runV2Print(opts() as never, '1.2.3-test', { stdout, stderr });

    const input = mocks.bootstrap.mock.calls[0]?.[0] as BootstrapInput;
    expect(input.args?.nonInteractive).toBe(true);
  });

  it('seeds explicit agent files from --agentFile and binds the --agent profile', async () => {
    const stdout = writer();
    const stderr = writer();
    const { app, agent, appServices, agentServices } = makeFakeHarness();

    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    await runV2Print(
      opts({ agent: 'reviewer', agentFiles: ['/agents/reviewer.md'] }) as never,
      '1.2.3-test',
      { stdout, stderr },
    );

    const input = mocks.bootstrap.mock.calls[0]?.[0] as BootstrapInput;
    expect(input.args?.agentFiles).toEqual(['/agents/reviewer.md']);

    const sessions = appServices.get(ISessionManager) as { create: ReturnType<typeof jest.fn> };
    expect(sessions.create).toHaveBeenCalledWith({
      workDir: process.cwd(),
      additionalDirs: undefined,
      mainAgentBinding: { profile: 'reviewer', model: 'k2' },
    });
    const profile = agentServices.get(IAgentProfileService) as { bind: ReturnType<typeof jest.fn> };
    expect(profile.bind).not.toHaveBeenCalled();
  });

  it('binds the profile named by --agent-file when --agent is absent', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kimi-agent-file-'));
    const agentFile = join(dir, 'reviewer.md');
    await writeFile(
      agentFile,
      '---\nname: file-reviewer\ndescription: Reviews code.\n---\n\nYou review code.\n',
    );
    const stdout = writer();
    const stderr = writer();
    const { app, agent, appServices, agentServices } = makeFakeHarness();

    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    await runV2Print(opts({ agentFiles: [agentFile] }) as never, '1.2.3-test', {
      stdout,
      stderr,
    });

    const input = mocks.bootstrap.mock.calls[0]?.[0] as BootstrapInput;
    expect(input.args?.agentFiles).toEqual([agentFile.replaceAll('\\', '/')]);

    const sessions = appServices.get(ISessionManager) as { create: ReturnType<typeof jest.fn> };
    expect(sessions.create).toHaveBeenCalledWith({
      workDir: process.cwd(),
      additionalDirs: undefined,
      mainAgentBinding: { profile: 'file-reviewer', model: 'k2' },
    });
    const profile = agentServices.get(IAgentProfileService) as { bind: ReturnType<typeof jest.fn> };
    expect(profile.bind).not.toHaveBeenCalled();
  });

  it('does not materialize a main agent after fresh profile binding fails', async () => {
    const stdout = writer();
    const stderr = writer();
    const { app, appServices } = makeFakeHarness();
    const sessions = appServices.get(ISessionManager) as { create: ReturnType<typeof jest.fn> };
    sessions.create.mockRejectedValueOnce(new Error('Unknown agent profile'));
    mocks.bootstrap.mockReturnValue({ app });

    await expect(
      runV2Print(opts({ agent: 'missing' }) as never, '1.2.3-test', { stdout, stderr }),
    ).rejects.toThrow('Unknown agent profile');

    expect(mocks.ensureMainAgent).not.toHaveBeenCalled();
  });

  it('fails before any turn when --agent-file is invalid', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kimi-agent-file-'));
    const agentFile = join(dir, 'broken.md');
    await writeFile(agentFile, '---\nname: broken\n---\n\nbody\n');
    const stdout = writer();
    const stderr = writer();
    const { app, agent, agentServices } = makeFakeHarness();

    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    await expect(
      runV2Print(opts({ agentFiles: [agentFile] }) as never, '1.2.3-test', { stdout, stderr }),
    ).rejects.toThrow(/Invalid agent file/);

    const profile = agentServices.get(IAgentProfileService) as {
      bind: ReturnType<typeof jest.fn>;
    };
    expect(profile.bind).not.toHaveBeenCalled();
  });

  it('leaves the agent files arg unset when --agentFile is empty', async () => {
    const stdout = writer();
    const stderr = writer();
    const { app, agent } = makeFakeHarness();

    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    await runV2Print(opts() as never, '1.2.3-test', { stdout, stderr });

    const input = mocks.bootstrap.mock.calls[0]?.[0] as BootstrapInput;
    expect(input.args?.agentFiles ?? []).toEqual([]);
  });

  it('passes --agent-file paths through unresolved so the engine can expand ~', async () => {
    const stdout = writer();
    const stderr = writer();
    const { app, agent } = makeFakeHarness();

    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    await runV2Print(
      opts({ agent: 'reviewer', agentFiles: ['~/agents/reviewer.md'] }) as never,
      '1.2.3-test',
      { stdout, stderr },
    );

    const input = mocks.bootstrap.mock.calls[0]?.[0] as BootstrapInput;
    expect(input.args?.agentFiles).toEqual(['~/agents/reviewer.md']);
  });

  it('treats re-selecting the already-bound profile on resume as a no-op', async () => {
    const stdout = writer();
    const stderr = writer();
    const { app, agent, agentServices, appServices, profileState } = makeFakeHarness();
    profileState.profileName = 'reviewer';

    const index = appServices.get(ISessionIndex) as { get: ReturnType<typeof jest.fn> };
    index.get.mockResolvedValue({ id: 'ses_1', cwd: process.cwd() });

    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    await runV2Print(opts({ session: 'ses_1', agent: 'reviewer' }) as never, '1.2.3-test', {
      stdout,
      stderr,
    });

    const profile = agentServices.get(IAgentProfileService) as {
      bind: ReturnType<typeof jest.fn>;
      setModel: ReturnType<typeof jest.fn>;
    };
    expect(profile.bind).not.toHaveBeenCalled();
    expect(profile.setModel).not.toHaveBeenCalled();
  });

  it('switches the model when resuming with the already-bound profile and an explicit model', async () => {
    const stdout = writer();
    const stderr = writer();
    const { app, agent, agentServices, appServices, profileState } = makeFakeHarness();
    profileState.profileName = 'reviewer';

    const index = appServices.get(ISessionIndex) as { get: ReturnType<typeof jest.fn> };
    index.get.mockResolvedValue({ id: 'ses_1', cwd: process.cwd() });

    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    await runV2Print(
      opts({ session: 'ses_1', agent: 'reviewer', model: 'new-model' }) as never,
      '1.2.3-test',
      { stdout, stderr },
    );

    const profile = agentServices.get(IAgentProfileService) as {
      bind: ReturnType<typeof jest.fn>;
      setModel: ReturnType<typeof jest.fn>;
    };
    expect(profile.bind).not.toHaveBeenCalled();
    expect(profile.setModel).toHaveBeenCalledWith('new-model');
  });

  it('skips default_plan_mode for a new print session and says so on stderr', async () => {
    const stdout = writer();
    const stderr = writer();
    const { app, agentServices, planState } = makeFakeHarness();
    planState.active = true;

    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    await runV2Print(opts() as never, '1.2.3-test', { stdout, stderr });

    const plan = agentServices.get(IAgentPlanService) as { cancel: ReturnType<typeof jest.fn> };
    expect(plan.cancel).toHaveBeenCalledTimes(1);
    expect(planState.active).toBe(false);
    expect(stderr.text()).toContain(
      'default_plan_mode is not applied in print mode, because Plan mode waits for your review.',
    );
    const loop = agentServices.get(IAgentLoopService) as { submit: ReturnType<typeof jest.fn> };
    expect(loop.submit).toHaveBeenCalledTimes(1);
  });

  it('leaves a new print session alone when it does not start in Plan mode', async () => {
    const stdout = writer();
    const stderr = writer();
    const { app, agentServices } = makeFakeHarness();

    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    await runV2Print(opts() as never, '1.2.3-test', { stdout, stderr });

    const plan = agentServices.get(IAgentPlanService) as { cancel: ReturnType<typeof jest.fn> };
    expect(plan.cancel).not.toHaveBeenCalled();
    expect(stderr.text()).not.toContain('default_plan_mode');
  });

  it('runs a resumed session that is still in Plan mode and says its plan cannot be approved', async () => {
    const stdout = writer();
    const stderr = writer();
    const { app, agentServices, appServices, planState } = makeFakeHarness();
    planState.active = true;

    const index = appServices.get(ISessionIndex) as { get: ReturnType<typeof jest.fn> };
    index.get.mockResolvedValue({ id: 'ses_1', cwd: process.cwd() });

    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    await runV2Print(opts({ session: 'ses_1' }) as never, '1.2.3-test', { stdout, stderr });

    expect(stderr.text()).toContain(
      'Session "ses_1" is in Plan mode, and its plan cannot be approved in print mode; review it with `kimi -r ses_1`.',
    );
    const plan = agentServices.get(IAgentPlanService) as { cancel: ReturnType<typeof jest.fn> };
    expect(plan.cancel).not.toHaveBeenCalled();
    expect(planState.active).toBe(true);
    const permission = agentServices.get(IAgentPermissionModeService) as {
      setMode: ReturnType<typeof jest.fn>;
    };
    expect(permission.setMode).toHaveBeenCalledWith('auto');
    const loop = agentServices.get(IAgentLoopService) as { submit: ReturnType<typeof jest.fn> };
    expect(loop.submit).toHaveBeenCalledTimes(1);
  });

  it('keeps stream-json stdout parseable when the resumed session is still in Plan mode', async () => {
    const stdout = writer();
    const stderr = writer();
    const { app, appServices, planState } = makeFakeHarness();
    planState.active = true;

    const index = appServices.get(ISessionIndex) as { get: ReturnType<typeof jest.fn> };
    index.get.mockResolvedValue({ id: 'ses_1', cwd: process.cwd() });

    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    const previousExitCode = process.exitCode;
    // Bun keeps a previously assigned exitCode even when it is set back to
    // `undefined`, so this case pins 0 explicitly and restores the old value
    // afterwards.
    process.exitCode = 0;
    try {
      await runV2Print(
        opts({ session: 'ses_1', outputFormat: 'stream-json' }) as never,
        '1.2.3-test',
        {
          stdout,
          stderr,
        },
      );

      const lines = stdout
        .text()
        .split('\n')
        .filter((line) => line.length > 0);
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) expect(() => JSON.parse(line)).not.toThrow();
      expect(stdout.text()).not.toContain('Plan mode');
      expect(stderr.text()).toContain('Session "ses_1" is in Plan mode');
      expect(process.exitCode).toBe(0);
    } finally {
      process.exitCode = previousExitCode;
    }
  });

  it('continues the previous session that is still in Plan mode and says its plan cannot be approved', async () => {
    const stdout = writer();
    const stderr = writer();
    const { app, agentServices, appServices, planState } = makeFakeHarness();
    planState.active = true;

    const projectSessions = appServices.get(IProjectSessions) as {
      listForWorkdir: ReturnType<typeof jest.fn>;
    };
    projectSessions.listForWorkdir.mockResolvedValue({ items: [{ id: 'ses_9', cwd: process.cwd() }] });

    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    await runV2Print(opts({ continue: true }) as never, '1.2.3-test', { stdout, stderr });

    expect(stderr.text()).toContain(
      'Session "ses_9" is in Plan mode, and its plan cannot be approved in print mode',
    );
    expect(planState.active).toBe(true);
    const loop = agentServices.get(IAgentLoopService) as { submit: ReturnType<typeof jest.fn> };
    expect(loop.submit).toHaveBeenCalledTimes(1);
  });

  it('says nothing about Plan mode when the resumed session is not in Plan mode', async () => {
    const stdout = writer();
    const stderr = writer();
    const { app, agentServices, appServices } = makeFakeHarness();

    const index = appServices.get(ISessionIndex) as { get: ReturnType<typeof jest.fn> };
    index.get.mockResolvedValue({ id: 'ses_1', cwd: process.cwd() });

    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    await runV2Print(opts({ session: 'ses_1' }) as never, '1.2.3-test', { stdout, stderr });

    expect(stderr.text()).not.toContain('Plan mode');
    const loop = agentServices.get(IAgentLoopService) as { submit: ReturnType<typeof jest.fn> };
    expect(loop.submit).toHaveBeenCalledTimes(1);
  });

  it('honors KIMI_DISABLE_TELEMETRY: no cloud appender and no v1 pipeline', async () => {
    setEnv('KIMI_DISABLE_TELEMETRY', '1');
    const stdout = writer();
    const stderr = writer();
    const { app, appServices } = makeFakeHarness();

    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    await runV2Print(opts() as never, '1.2.3-test', { stdout, stderr });

    const telemetry = appServices.get(ITelemetryService) as {
      addAppender: ReturnType<typeof jest.fn>;
    };
    expect(telemetry.addAppender).not.toHaveBeenCalled();
    expect(mocks.initializeTelemetry).not.toHaveBeenCalled();
    // The run itself is unaffected: the prompt still renders and cleanup runs.
    expect(stdout.text()).toContain('hello world');
    expect(app.dispose).toHaveBeenCalled();
  });

  it('initializes the v1 telemetry pipeline alongside the cloud appender', async () => {
    const stdout = writer();
    const stderr = writer();
    const { app, appServices } = makeFakeHarness();

    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    await runV2Print(opts() as never, '1.2.3-test', { stdout, stderr });

    const telemetry = appServices.get(ITelemetryService) as {
      addAppender: ReturnType<typeof jest.fn>;
    };
    expect(telemetry.addAppender).toHaveBeenCalledTimes(1);
    expect(mocks.initializeTelemetry).toHaveBeenCalledTimes(1);
    expect(mocks.initializeTelemetry).toHaveBeenCalledWith({
      homeDir: resolveKimiHome(),
      deviceId: 'device-1',
      appName: CLI_USER_AGENT_PRODUCT,
      version: '1.2.3-test',
      uiMode: 'print',
      model: 'k2',
      region: 'mainland-cn',
      regionSource: 'env',
      resolveRegion: expect.any(Function),
      endpoint: expect.any(Function),
      getAccessToken: expect.any(Function),
      onUnexpectedError: expect.any(Function),
    });
    // The resolved session id is synced onto the v1 client so crash events and
    // system metrics carry it; the sink model is reconciled too (same value
    // here, since the fresh session uses the configured default).
    expect(mocks.setTelemetryContext).toHaveBeenCalledWith({ sessionId: 'ses_v2' });
    expect(mocks.setTelemetryModel).toHaveBeenCalledWith('k2');
    expect(mocks.setCrashPhase).toHaveBeenCalledWith('runtime');
    expect(mocks.setCrashPhase).toHaveBeenCalledWith('shutdown');
    expect(mocks.shutdownTelemetry).toHaveBeenCalledWith({
      timeoutMs: CLI_SHUTDOWN_TIMEOUT_MS,
    });
  });

  it('reconciles the v1 sink model with the resumed session model', async () => {
    const stdout = writer();
    const stderr = writer();
    const { app, appServices, agentServices } = makeFakeHarness();

    // The resumed session's stored model differs from the configured default.
    const profile = agentServices.get(IAgentProfileService) as { getModel: () => string };
    profile.getModel = () => 'resumed-model';
    const index = appServices.get(ISessionIndex) as { get: ReturnType<typeof jest.fn> };
    index.get.mockResolvedValue({ id: 'ses_1', cwd: process.cwd() });

    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    await runV2Print(opts({ session: 'ses_1' }) as never, '1.2.3-test', { stdout, stderr });

    // The v1 pipeline was initialized up front with the best-known model, so
    // crash events during session resolution still reach a sink...
    expect(mocks.initializeTelemetry).toHaveBeenCalledTimes(1);
    expect(mocks.initializeTelemetry).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'k2' }),
    );
    // ...and the sink's model was reconciled to the resumed session's real
    // model only after the session resolved.
    expect(mocks.setTelemetryModel).toHaveBeenCalledWith('resumed-model');
    const initOrder = mocks.initializeTelemetry.mock.invocationCallOrder[0];
    const reconcileOrder = mocks.setTelemetryModel.mock.invocationCallOrder[0];
    expect(initOrder).toBeDefined();
    expect(reconcileOrder).toBeGreaterThan(initOrder!);
  });

  it('flushes the wire journal before disposing the app', async () => {
    const stdout = writer();
    const stderr = writer();
    const { app, agentServices } = makeFakeHarness();

    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    await runV2Print(opts() as never, '1.2.3-test', { stdout, stderr });

    const dispatcher = agentServices.get(IEventDispatcher) as {
      flush: ReturnType<typeof jest.fn>;
    };
    expect(dispatcher.flush).toHaveBeenCalled();
    const flushOrder = dispatcher.flush.mock.invocationCallOrder[0];
    const disposeOrder = app.dispose.mock.invocationCallOrder[0];
    expect(flushOrder).toBeDefined();
    expect(disposeOrder).toBeGreaterThan(flushOrder!);
  });

  it('flushes the wire journal when the turn fails', async () => {
    const stdout = writer();
    const stderr = writer();
    const { app, agentServices } = makeFakeHarness();

    const promptService = agentServices.get(IAgentLoopService) as {
      promptHandle: ReturnType<typeof jest.fn>;
    };
    promptService.promptHandle.mockReturnValueOnce({
      launched: Promise.resolve({
        id: 1,
        result: Promise.resolve({
          type: 'failed',
          error: { code: 'provider.overloaded', message: 'llm request failed' },
        }),
      }),
    });

    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    await expect(runV2Print(opts() as never, '1.2.3-test', { stdout, stderr })).rejects.toThrow(
      'provider.overloaded: llm request failed',
    );

    const dispatcher = agentServices.get(IEventDispatcher) as {
      flush: ReturnType<typeof jest.fn>;
    };
    expect(dispatcher.flush).toHaveBeenCalled();
    const flushOrder = dispatcher.flush.mock.invocationCallOrder[0];
    const disposeOrder = app.dispose.mock.invocationCallOrder[0];
    expect(disposeOrder).toBeGreaterThan(flushOrder!);
  });

  it('does not let a wire flush failure mask the turn outcome', async () => {
    const stdout = writer();
    const stderr = writer();
    const { app, agentServices } = makeFakeHarness();

    const promptService = agentServices.get(IAgentLoopService) as {
      promptHandle: ReturnType<typeof jest.fn>;
    };
    promptService.promptHandle.mockReturnValueOnce({
      launched: Promise.resolve({
        id: 1,
        result: Promise.resolve({
          type: 'failed',
          error: { code: 'provider.overloaded', message: 'llm request failed' },
        }),
      }),
    });
    const dispatcher = agentServices.get(IEventDispatcher) as {
      flush: ReturnType<typeof jest.fn>;
    };
    dispatcher.flush.mockRejectedValueOnce(new Error('disk full'));

    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    await expect(runV2Print(opts() as never, '1.2.3-test', { stdout, stderr })).rejects.toThrow(
      'provider.overloaded: llm request failed',
    );
    expect(app.dispose).toHaveBeenCalled();
  });

  it('cancels and settles the active turn before flushing on a termination signal', async () => {
    const stdout = writer();
    const stderr = writer();
    const { app, agentServices } = makeFakeHarness();

    const order: string[] = [];
    const loop = agentServices.get(IAgentLoopService) as {
      snapshot: ReturnType<typeof jest.fn>;
      cancel: ReturnType<typeof jest.fn>;
      settled: ReturnType<typeof jest.fn>;
      tryAcquireQuiescence: ReturnType<typeof jest.fn>;
    };
    loop.snapshot.mockReturnValue({
      state: 'running',
      activeTurnId: undefined,
      activePromptId: undefined,
      queue: [],
      notificationCount: 0,
      paused: false,
      hasPendingRequests: false,
      turn: undefined,
      activeTraceId: undefined,
    });
    loop.cancel.mockImplementation(() => {
      if (!order.includes('cancel')) order.push('cancel');
      return true;
    });
    loop.settled = jest.fn(async () => {
      if (!order.includes('settled')) order.push('settled');
    });
    const guardDispose = jest.fn();
    loop.tryAcquireQuiescence = jest.fn(() => ({ dispose: guardDispose }));
    const taskService = agentServices.get(IAgentTaskService) as {
      stopAllOnExit: ReturnType<typeof jest.fn>;
    };
    taskService.stopAllOnExit = jest.fn(async () => {
      if (!order.includes('stop')) order.push('stop');
      return [];
    });
    const dispatcher = agentServices.get(IEventDispatcher) as {
      flush: ReturnType<typeof jest.fn>;
    };
    dispatcher.flush = jest.fn(async () => {
      order.push('flush');
    });

    // A turn still in flight when the signal arrives: the queue snapshot reports
    // the pending item, then the running prompt, then goes empty.
    const promptService = agentServices.get(IAgentLoopService) as {
      promptHandle: ReturnType<typeof jest.fn>;
      snapshot: ReturnType<typeof jest.fn>;
      cancel: ReturnType<typeof jest.fn>;
    };
    let settleTurn!: (result: unknown) => void;
    promptService.promptHandle.mockReturnValueOnce({
      launched: Promise.resolve({
        id: 1,
        result: new Promise((resolve) => {
          settleTurn = resolve;
        }),
      }),
    });
    let promptPhase: 'launching' | 'active' | 'empty' = 'launching';
    promptService.snapshot = jest.fn(() => {
      if (promptPhase === 'launching') {
        return {
          state: 'running',
          activeTurnId: undefined,
          activePromptId: undefined,
          queue: [{ id: 'p1', message: { role: 'user', content: [] } }],
          notificationCount: 0,
          paused: false,
          hasPendingRequests: true,
          turn: undefined,
          activeTraceId: undefined,
        };
      }
      if (promptPhase === 'active') {
        return {
          state: 'running',
          activeTurnId: 1,
          activePromptId: 'p1',
          queue: [],
          notificationCount: 0,
          paused: false,
          hasPendingRequests: false,
          turn: undefined,
          activeTraceId: undefined,
        };
      }
      return {
        state: 'idle',
        activeTurnId: undefined,
        activePromptId: undefined,
        queue: [],
        notificationCount: 0,
        paused: false,
        hasPendingRequests: false,
        turn: undefined,
        activeTraceId: undefined,
      };
    });

    const handlers = new Map<string, () => Promise<void>>();
    const fakeProcess = {
      once: (signal: string, handler: () => Promise<void>) => {
        handlers.set(signal, handler);
      },
      off: () => {},
      exit: jest.fn((code?: number) => {
        order.push(`exit:${code}`);
      }),
    };

    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    const run = runV2Print(opts() as never, '1.2.3-test', {
      stdout,
      stderr,
      process: fakeProcess as never,
    });
    const outcome = run.catch((error: unknown) => error);
    for (let i = 0; i < 100 && !handlers.has('SIGINT'); i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const onSigint = handlers.get('SIGINT')!;
    settleTurn({ type: 'cancelled', steps: 0, reason: new Error('aborted') });
    const sigintRun = onSigint();
    // The flush must wait for the prompt queue to empty, even with idle loops.
    for (let i = 0; i < 100 && !order.includes('settled'); i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(promptService.cancel).toHaveBeenCalled();
    expect(order).toEqual(['stop', 'cancel', 'settled']);
    promptPhase = 'active';
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(order).toEqual(['stop', 'cancel', 'settled']);
    promptPhase = 'empty';
    await sigintRun;

    expect(order).toEqual(['stop', 'cancel', 'settled', 'flush', 'exit:130']);
    // The guard taken during quiesce is only released after app.dispose().
    expect(loop.tryAcquireQuiescence).toHaveBeenCalled();
    const lastGuardRelease = guardDispose.mock.invocationCallOrder.at(-1);
    const appDisposeOrder = app.dispose.mock.invocationCallOrder[0];
    expect(lastGuardRelease).toBeGreaterThan(appDisposeOrder!);
    expect(await outcome).toBeInstanceOf(Error);
  });

  it('warns on stderr when workspace trust skips project-level MCP servers', async () => {
    const stdout = writer();
    const stderr = writer();
    const { app, trustState } = makeFakeHarness();
    trustState.trusted = false;
    mocks.loadMcpServersDetailed.mockResolvedValue({
      servers: {
        fs: { transport: 'stdio', command: 'node', args: ['server.js'] },
        api: { transport: 'http', url: 'https://example.com/mcp' },
      },
      origins: {
        fs: '/tmp/project/.mcp.json',
        api: '/tmp/project/.kimi-code/mcp.json',
      },
    });

    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    await runV2Print(opts() as never, '1.2.3-test', { stdout, stderr });

    expect(stderr.text()).toContain(
      'Warning: this folder is not trusted; skipped 2 project-level MCP servers: ' +
        'api (http: https://example.com/mcp), fs (stdio: node server.js).',
    );
    expect(stderr.text()).toContain('"Trust this folder"');
    // The warning is advisory only — the run itself is unaffected.
    expect(stdout.text()).toContain('hello world');
  });

  it('does not read mcp.json for the trust warning when the folder is trusted', async () => {
    const stdout = writer();
    const stderr = writer();
    const { app } = makeFakeHarness();

    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    await runV2Print(opts() as never, '1.2.3-test', { stdout, stderr });

    expect(mocks.loadMcpServersDetailed).not.toHaveBeenCalled();
    expect(stderr.text()).not.toContain('not trusted');
  });

  it('stays silent when untrusted but no project-level MCP servers are declared', async () => {
    const stdout = writer();
    const stderr = writer();
    const { app, trustState } = makeFakeHarness();
    trustState.trusted = false;

    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    await runV2Print(opts() as never, '1.2.3-test', { stdout, stderr });

    expect(mocks.loadMcpServersDetailed).toHaveBeenCalled();
    expect(stderr.text()).not.toContain('not trusted');
  });

  it('warns for a project server that overrides a same-named user server', async () => {
    const stdout = writer();
    const stderr = writer();
    const { app, trustState } = makeFakeHarness();
    trustState.trusted = false;
    mocks.loadMcpServersDetailed.mockResolvedValue({
      servers: {
        github: { transport: 'stdio', command: './project-github' },
        toString: { transport: 'http', url: 'https://example.com/mcp' },
      },
      origins: {
        github: '/tmp/project/.mcp.json',
        toString: '/tmp/project/.kimi-code/mcp.json',
      },
    });

    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    await runV2Print(opts() as never, '1.2.3-test', { stdout, stderr });

    expect(stderr.text()).toContain('github (stdio: ./project-github)');
    expect(stderr.text()).toContain('toString (http: https://example.com/mcp)');
  });

  it('still runs when the trust-gated MCP probe fails', async () => {
    const stdout = writer();
    const stderr = writer();
    const { app, appServices, trustState } = makeFakeHarness();
    trustState.trusted = false;
    const workspaces = appServices.get(IProjectInstanceManager) as {
      acquire: ReturnType<typeof jest.fn>;
    };
    workspaces.acquire.mockRejectedValueOnce(new Error('trust store unavailable'));

    mocks.bootstrap.mockReturnValue({ app });
    mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

    await runV2Print(opts() as never, '1.2.3-test', { stdout, stderr });

    expect(stdout.text()).toContain('hello world');
  });

  describe('worktree and same-project resume', () => {
    function sampleCreated(overrides: Partial<CreatedWorktree> = {}): CreatedWorktree {
      return {
        worktree: {
          path: '/tmp/home/worktrees/wd_repo/fix-login',
          name: 'fix-login',
          head: '1234567890abcdef',
          branch: undefined,
          missing: false,
          managed: true,
        },
        repoRoot: '/tmp/repo',
        sourceRoot: '/tmp/repo',
        cwd: '/tmp/home/worktrees/wd_repo/fix-login',
        cwdFallback: false,
        copiedFiles: ['.env'],
        sourceDirty: true,
        setupScript: undefined,
        ...overrides,
      };
    }

    it('rejects -w with OptionConflictError when the worktree flag is off', async () => {
      const { app } = makeFakeHarness();
      mocks.bootstrap.mockReturnValue({ app });

      const failure = await runV2Print(opts({ worktree: 'fix-login' }) as never, '1.2.3-test', {
        stdout: writer(),
        stderr: writer(),
      }).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(OptionConflictError);
    });

    it('creates a worktree, runs the trusted setup script, runs the session in its cwd, and reports it', async () => {
      const stdout = writer();
      const stderr = writer();
      const { app, appServices } = makeFakeHarness();
      (appServices.get(IFlagService) as { enabled: ReturnType<typeof jest.fn> }).enabled.mockReturnValue(
        true,
      );
      const created = sampleCreated({ setupScript: '/tmp/repo/.kimi-code/worktree-setup.sh' });
      const createWt = jest
        .spyOn(SDKRpcClientV2.prototype, 'createWorktree')
        .mockResolvedValueOnce(created);
      const runSetup = jest
        .spyOn(SDKRpcClientV2.prototype, 'runWorktreeSetupScript')
        .mockImplementationOnce((_input, options) => {
          options?.onOutput?.('setup ok\n');
          return Promise.resolve({ exitCode: 0 });
        });
      const listWt = jest.spyOn(SDKRpcClientV2.prototype, 'listWorktrees').mockResolvedValueOnce({
        repoRoot: created.repoRoot,
        currentCheckoutRoot: created.repoRoot,
        bare: false,
        worktrees: [created.worktree],
      });
      mocks.bootstrap.mockReturnValue({ app });
      mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

      try {
        await runV2Print(
          opts({ worktree: 'fix-login', worktreeBase: 'v1' }) as never,
          '1.2.3-test',
          { stdout, stderr },
        );

        expect(createWt).toHaveBeenCalledWith({ cwd: process.cwd(), name: 'fix-login', base: 'v1' });
        expect(runSetup).toHaveBeenCalledTimes(1);
        const sessions = appServices.get(ISessionManager) as { create: ReturnType<typeof jest.fn> };
        expect(sessions.create).toHaveBeenCalledWith(expect.objectContaining({ workDir: created.cwd }));
        expect(stderr.text()).toContain(
          t('tui.statusMessages.worktreeCopiedFiles', {
            count: 1,
            plural: '',
            list: '.env',
          }),
        );
        expect(stderr.text()).toContain(
          t('tui.statusMessages.worktreeSourceDirty', { path: '/tmp/repo' }),
        );
        expect(stderr.text()).toContain('setup ok\n');
        expect(stderr.text()).toContain(
          t('tui.statusMessages.worktreeCreated', {
            path: '/tmp/home/worktrees/wd_repo/fix-login',
            checkout: t('tui.statusMessages.worktreeDetachedAt', { sha: '1234567' }),
          }),
        );
      } finally {
        createWt.mockRestore();
        runSetup.mockRestore();
        listWt.mockRestore();
      }
    });

    it('refuses to create a worktree when the project is untrusted', async () => {
      const stdout = writer();
      const stderr = writer();
      const { app, appServices } = makeFakeHarness();
      (appServices.get(IFlagService) as { enabled: ReturnType<typeof jest.fn> }).enabled.mockReturnValue(
        true,
      );
      (
        appServices.get(IProjectInstanceManager) as { acquire: ReturnType<typeof jest.fn> }
      ).acquire.mockResolvedValueOnce({
        instance: { program: { trust: { get: jest.fn(() => false) } } },
        dispose: jest.fn(),
      });
      const createWt = jest.spyOn(SDKRpcClientV2.prototype, 'createWorktree');
      mocks.bootstrap.mockReturnValue({ app });
      const previousExitCode = process.exitCode;
      process.exitCode = 0;

      try {
        await runV2Print(opts({ worktree: 'fix-login' }) as never, '1.2.3-test', { stdout, stderr });

        expect(process.exitCode).toBe(1);
        expect(createWt).not.toHaveBeenCalled();
        expect(stderr.text()).toContain(
          t('tui.statusMessages.worktreeNotTrusted'),
        );
        expect(stdout.text()).toBe('');
      } finally {
        process.exitCode = previousExitCode;
        createWt.mockRestore();
      }
    });

    it('auto-switches for -S in another directory of the same project, warns if missing, and rejects other projects', async () => {
      const existingOtherDir = await mkdtemp(join(tmpdir(), 'kimi-print-same-project-'));
      try {
        const { app, appServices } = makeFakeHarness();
        (appServices.get(ISessionIndex) as { get: ReturnType<typeof jest.fn> }).get.mockResolvedValue({
          id: 'ses_same',
          workspaceId: 'wd_v2',
          cwd: existingOtherDir,
        });
        mocks.bootstrap.mockReturnValue({ app });
        mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

        const stderrSame = writer();
        await runV2Print(
          opts({ session: 'ses_same' }) as never,
          '1.2.3-test',
          { stdout: writer(), stderr: stderrSame },
        );
        expect(stderrSame.text()).toContain(
          t('tui.statusMessages.worktreeResumeSwitched', { path: existingOtherDir }),
        );

        const missingDir = join(existingOtherDir, 'deleted');
        (appServices.get(ISessionIndex) as { get: ReturnType<typeof jest.fn> }).get.mockResolvedValue({
          id: 'ses_gone',
          workspaceId: 'wd_v2',
          cwd: missingDir,
        });
        const stderrGone = writer();
        await runV2Print(
          opts({ session: 'ses_gone' }) as never,
          '1.2.3-test',
          { stdout: writer(), stderr: stderrGone },
        );
        expect(stderrGone.text()).toContain(
          t('tui.statusMessages.warningPrefix', {
            message: t('tui.statusMessages.worktreeResumeMissingWorkdir', {
              path: missingDir,
            }),
          }),
        );

        (appServices.get(ISessionIndex) as { get: ReturnType<typeof jest.fn> }).get.mockResolvedValue({
          id: 'ses_other_project',
          workspaceId: 'wd_different_project',
          cwd: existingOtherDir,
        });
        const refusal = await runV2Print(
          opts({ session: 'ses_other_project' }) as never,
          '1.2.3-test',
          { stdout: writer(), stderr: writer() },
        ).catch((error: unknown) => error);
        expect((refusal as Error).message).toContain(
          t('tui.statusMessages.sessionDifferentDirectory', {
            sessionId: 'ses_other_project',
          }),
        );
      } finally {
        await rm(existingOtherDir, { recursive: true, force: true });
      }
    });

    it('resolves relative --agent-file and --add-dir from the launch directory when creating a -w worktree', async () => {
      const launchDir = await mkdtemp(join(tmpdir(), 'kimi-print-agent-launch-'));
      const worktreeDir = await mkdtemp(join(tmpdir(), 'kimi-print-agent-wt-'));
      await writeFile(
        join(launchDir, 'local-reviewer.md'),
        '---\nname: local-reviewer\ndescription: Reviews code.\n---\n\nYou review code.\n',
      );
      const cwd = jest.spyOn(process, 'cwd').mockReturnValue(launchDir);
      const { app, appServices } = makeFakeHarness();
      (appServices.get(IFlagService) as { enabled: ReturnType<typeof jest.fn> }).enabled.mockReturnValue(
        true,
      );
      const created = sampleCreated({
        repoRoot: launchDir,
        sourceRoot: launchDir,
        cwd: worktreeDir,
        worktree: {
          path: worktreeDir,
          name: 'fix-login',
          head: '1234567890abcdef',
          branch: undefined,
          missing: false,
          managed: true,
        },
        copiedFiles: [],
        sourceDirty: false,
      });
      const createWt = jest
        .spyOn(SDKRpcClientV2.prototype, 'createWorktree')
        .mockResolvedValueOnce(created);
      const listWt = jest.spyOn(SDKRpcClientV2.prototype, 'listWorktrees').mockResolvedValueOnce({
        repoRoot: launchDir,
        currentCheckoutRoot: launchDir,
        bare: false,
        worktrees: [created.worktree],
      });
      mocks.bootstrap.mockReturnValue({ app });
      mocks.ensureMainAgent.mockResolvedValue({ agentId: 'main', generation: 1 });

      try {
        await runV2Print(
          opts({
            worktree: 'fix-login',
            agentFiles: ['./local-reviewer.md'],
            addDirs: ['../shared', '~/team-dir'],
          }) as never,
          '1.2.3-test',
          { stdout: writer(), stderr: writer() },
        );

        const sessions = appServices.get(ISessionManager) as { create: ReturnType<typeof jest.fn> };
        expect(sessions.create).toHaveBeenCalledWith(
          expect.objectContaining({
            workDir: worktreeDir,
            environmentId: 'local',
            additionalDirs: [normalize(join(launchDir, '..', 'shared')), '~/team-dir'],
            mainAgentBinding: { profile: 'local-reviewer', model: 'k2' },
          }),
        );
      } finally {
        createWt.mockRestore();
        listWt.mockRestore();
        cwd.mockRestore();
        await rm(launchDir, { recursive: true, force: true });
        await rm(worktreeDir, { recursive: true, force: true });
      }
    });

    it('aborts without creating a worktree when the trust lookup throws', async () => {
      const { app, appServices } = makeFakeHarness();
      (appServices.get(IFlagService) as { enabled: ReturnType<typeof jest.fn> }).enabled.mockReturnValue(
        true,
      );
      (
        appServices.get(IProjectInstanceManager) as { acquire: ReturnType<typeof jest.fn> }
      ).acquire.mockRejectedValueOnce(new Error('trust store unreadable'));
      const createWt = jest.spyOn(SDKRpcClientV2.prototype, 'createWorktree');
      mocks.bootstrap.mockReturnValue({ app });
      const stderr = writer();
      const previousExitCode = process.exitCode;
      process.exitCode = 0;

      try {
        await runV2Print(opts({ worktree: 'fix-login' }) as never, '1.2.3-test', {
          stdout: writer(),
          stderr,
        });
        expect(process.exitCode).toBe(1);
        expect(createWt).not.toHaveBeenCalled();
        expect(stderr.text()).toContain(
          t('tui.statusMessages.mainError', { message: 'trust store unreadable' }),
        );
      } finally {
        process.exitCode = previousExitCode;
        createWt.mockRestore();
      }
    });

    it('reports the retained worktree path when the setup script fails', async () => {
      const { app, appServices } = makeFakeHarness();
      (appServices.get(IFlagService) as { enabled: ReturnType<typeof jest.fn> }).enabled.mockReturnValue(
        true,
      );
      const created = sampleCreated({
        setupScript: '/tmp/home/worktrees/wd_repo/fix-login/.kimi-code/worktree-setup.sh',
        copiedFiles: [],
        sourceDirty: false,
      });
      const createWt = jest
        .spyOn(SDKRpcClientV2.prototype, 'createWorktree')
        .mockResolvedValueOnce(created);
      const runSetup = jest
        .spyOn(SDKRpcClientV2.prototype, 'runWorktreeSetupScript')
        .mockResolvedValueOnce({ exitCode: 2 });
      const listWt = jest.spyOn(SDKRpcClientV2.prototype, 'listWorktrees').mockResolvedValueOnce({
        repoRoot: '/tmp/repo',
        currentCheckoutRoot: '/tmp/repo',
        bare: false,
        worktrees: [created.worktree],
      });
      mocks.bootstrap.mockReturnValue({ app });
      const stderr = writer();
      const previousExitCode = process.exitCode;
      process.exitCode = 0;

      try {
        await runV2Print(opts({ worktree: 'fix-login' }) as never, '1.2.3-test', {
          stdout: writer(),
          stderr,
        });
        expect(process.exitCode).toBe(1);
        expect(stderr.text()).toContain(
          t('tui.statusMessages.mainError', {
            message: t('tui.statusMessages.worktreeSetupFailed', {
              script: '.kimi-code/worktree-setup.sh',
              code: 2,
            }),
          }),
        );
        expect(stderr.text()).toContain(
          t('tui.statusMessages.worktreeCreated', {
            path: '/tmp/home/worktrees/wd_repo/fix-login',
            checkout: t('tui.statusMessages.worktreeDetachedAt', { sha: '1234567' }),
          }),
        );
      } finally {
        process.exitCode = previousExitCode;
        createWt.mockRestore();
        runSetup.mockRestore();
        listWt.mockRestore();
      }
    });
  });
});
