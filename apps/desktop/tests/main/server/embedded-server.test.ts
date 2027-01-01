import { describe, it, expect, vi, afterEach, beforeAll, beforeEach, onTestFinished } from 'vitest';
import { text } from 'node:stream/consumers';
import { InstantiationService } from '@moonshot-ai/agent-core-v2/_base/di/instantiationService';
import { ServiceCollection } from '@moonshot-ai/agent-core-v2/_base/di/serviceCollection';
import { IHostEnvironment } from '@moonshot-ai/agent-core-v2/os/interface/hostEnvironment';
import { IHostProcessService } from '@moonshot-ai/agent-core-v2/os/interface/hostProcess';
import { startHttpFixture } from '@moonshot-ai/testkit/fixtures';
import { startHttpProxy } from '@moonshot-ai/testkit/services';

const {
  startServerMock,
  installProxyMock,
  resolveProxyMock,
  createKimiDeviceIdMock,
  wireDesktopTelemetryMock,
  createDesktopBrowserHostMock,
  resolveWindowsBashEnvMock,
  hostDisposeMock,
  registerDialogCleanupMock,
  registrationDisposeMock,
  startBrowserTestEndpointMock,
  testEndpointCloseMock,
  isPackagedMock,
  browserHost,
  forgetSessionBrowserDialogsMock,
  collectBrowserDialogReminderMock,
  startUtilityEngineMock,
  installMainEnvProxyMock,
  reportHeldEngineExitMock,
} = vi.hoisted(() => ({
  startServerMock: vi.fn(),
  installProxyMock: vi.fn(),
  resolveProxyMock: vi.fn(async () => 'PROXY 127.0.0.1:7890; DIRECT'),
  createKimiDeviceIdMock: vi.fn(() => 'device-1'),
  wireDesktopTelemetryMock: vi.fn(),
  createDesktopBrowserHostMock: vi.fn(),
  resolveWindowsBashEnvMock: vi.fn<typeof import('../../../src/engine/windows-bash-runtime').resolveWindowsBashEnv>(),
  hostDisposeMock: vi.fn(),
  registerDialogCleanupMock: vi.fn(),
  registrationDisposeMock: vi.fn(),
  startBrowserTestEndpointMock: vi.fn(),
  testEndpointCloseMock: vi.fn().mockResolvedValue(undefined),
  isPackagedMock: vi.fn(() => true),
  browserHost: { dispose: vi.fn(), kept: new Set<string>() },
  forgetSessionBrowserDialogsMock: vi.fn(),
  collectBrowserDialogReminderMock: vi.fn(),
  startUtilityEngineMock: vi.fn(),
  installMainEnvProxyMock: vi.fn(async () => {}),
  reportHeldEngineExitMock: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { getVersion: vi.fn(() => '1.2.3'), get isPackaged() { return isPackagedMock(); }, getAppPath: () => '/app', getPath: () => '/user-data', hasSingleInstanceLock: () => true },
  session: { defaultSession: { resolveProxy: resolveProxyMock } },
}));
vi.mock('@moonshot-ai/kap-server', () => ({
  startServer: startServerMock,
  createServerLogger: vi.fn(),
  serverTokenPath: () => '/tmp/kimi-test/server.token',
  loadOrCreateServerToken: async () => 'test-token',
}));
vi.mock('@moonshot-ai/kimi-code-account', async (importOriginal) => ({
  ...await importOriginal<typeof import('@moonshot-ai/kimi-code-account')>(),
  createKimiDeviceId: createKimiDeviceIdMock,
}));
vi.mock('@moonshot-ai/kimi-code-sdk', () => ({
  installGlobalProxyDispatcher: installProxyMock,
  resolveKimiHome: () => '/tmp/kimi-test',
}));
vi.mock('../../../src/main/browser/browser-host', () => ({
  createDesktopBrowserHost: createDesktopBrowserHostMock,
}));
vi.mock('../../../src/main/browser/browser-test-endpoint', () => ({
  startBrowserTestEndpoint: startBrowserTestEndpointMock,
}));
vi.mock('../../../src/engine/browser/browser-dialog-cleanup', () => ({
  registerBrowserDialogCleanup: registerDialogCleanupMock,
}));
vi.mock('../../../src/main/browser/browser-automation', () => ({
  collectBrowserDialogReminder: collectBrowserDialogReminderMock,
  forgetSessionBrowserDialogs: forgetSessionBrowserDialogsMock,
}));
vi.mock('../../../src/main/diagnostics/telemetry', () => ({
  wireDesktopTelemetry: wireDesktopTelemetryMock,
}));
vi.mock('../../../src/main/browser/browser-agent-control', () => ({
  browserAgentControl: { enabled: () => true, onDidChange: () => () => undefined },
  browserSubagentControl: { enabled: () => false, onDidChange: () => () => undefined },
}));
vi.mock('../../../src/main/diagnostics/engine-exit-report', () => ({
  reportEngineExit: vi.fn(),
  reportHeldEngineExit: reportHeldEngineExitMock,
}));
vi.mock('../../../src/main/server/env-proxy', () => ({
  installMainEnvProxy: installMainEnvProxyMock,
}));
vi.mock('../../../src/main/server/engine-process', () => ({
  startUtilityEngine: startUtilityEngineMock,
}));
vi.mock('../../../src/main/browser/browser-policy', () => ({
  applyCoreBrowserPolicy: vi.fn(),
  wireBrowserPolicy: vi.fn(() => ({ dispose: vi.fn() })),
}));
vi.mock('../../../src/main/browser/browser-policy-enforcement', () => ({
  wireBrowserPolicyEnforcement: vi.fn(() => ({ dispose: vi.fn() })),
}));
vi.mock('../../../src/engine/windows-bash-runtime', () => ({
  logWindowsBashSelection: vi.fn(),
  pruneUnusedWindowsBashRuntimes: vi.fn(),
  resolveWindowsBashEnv: resolveWindowsBashEnvMock,
}));

import { logWindowsBashSelection } from '../../../src/engine/windows-bash-runtime';
import { startDesktopServer } from '../../../src/main/server/embedded-server';
import { HostBrowserFeature } from '../../../src/engine/browser/browser-feature';
import { IHostBrowser } from '../../../src/engine/browser/browser-host-contract';
import { browserAgentControl, browserSubagentControl } from '../../../src/main/browser/browser-agent-control';
import { desktopServerSecret } from '../../../src/main/server/server-auth';

describe('startDesktopServer', () => {
  function core(killTrackedProcessesSync = vi.fn()) {
    return { dispose: vi.fn(), accessor: { get: () => ({ ready: Promise.resolve(), shellPath: 'C:\\Git\\bin\\bash.exe', killTrackedProcessesSync, get: () => undefined, inspect: () => ({}), onDidSectionChange: () => ({ dispose: () => {} }), browserPolicy: () => undefined, onDidChange: () => ({ dispose: () => {} }) }) } };
  }

  let exitListenersBefore: NodeJS.ExitListener[] = [];

  beforeAll(async () => {
    await import('../../../src/engine/engine-host');
  }, 60_000);

  function addedExitListeners(): NodeJS.ExitListener[] {
    return process.listeners('exit').filter(listener => !exitListenersBefore.includes(listener));
  }

  afterEach(() => {
    for (const listener of addedExitListeners()) process.off('exit', listener);
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    vi.stubEnv('KIMI_DESKTOP_ENGINE_PROCESS', 'inline');
    exitListenersBefore = process.listeners('exit');
    vi.mocked(logWindowsBashSelection).mockClear();
    registerDialogCleanupMock.mockReset().mockReturnValue({ dispose: registrationDisposeMock });
    registrationDisposeMock.mockReset();
    hostDisposeMock.mockReset();
    browserHost.dispose = hostDisposeMock;
    createDesktopBrowserHostMock.mockReset().mockReturnValue(browserHost);
    testEndpointCloseMock.mockReset().mockResolvedValue(undefined);
    startBrowserTestEndpointMock.mockReset().mockResolvedValue({ url: 'http://127.0.0.1:60001/run', close: testEndpointCloseMock });
    startServerMock.mockReset();
    resolveWindowsBashEnvMock.mockReset().mockResolvedValue(undefined);
    installProxyMock.mockReset();
    installMainEnvProxyMock.mockClear();
    reportHeldEngineExitMock.mockClear();
    resolveProxyMock.mockReset().mockResolvedValue('PROXY 127.0.0.1:7890; DIRECT');
    createKimiDeviceIdMock.mockReset().mockReturnValue('device-1');
    wireDesktopTelemetryMock.mockReset().mockResolvedValue(null);
    isPackagedMock.mockReset().mockReturnValue(true);
  });

  it.each(['registration', 'telemetry'])('closes the server and the browser host when %s initialization fails', async (step) => {
    const close = vi.fn().mockRejectedValue(new Error('close failure'));
    startServerMock.mockResolvedValue({ host: '127.0.0.1', port: 1234, core: core(), close });
    const failure = new Error('initialization failed');
    if (step === 'registration') registerDialogCleanupMock.mockImplementationOnce(() => { throw failure; });
    else wireDesktopTelemetryMock.mockRejectedValueOnce(failure);
    await expect(startDesktopServer({})).rejects.toBe(failure);
    expect(close).toHaveBeenCalledOnce();
    expect(hostDisposeMock).toHaveBeenCalledOnce();
    if (step === 'telemetry') expect(registrationDisposeMock).toHaveBeenCalledOnce();
  });

  it('starts the server on the port the caller reserved', async () => {
    startServerMock.mockResolvedValue({ host: '127.0.0.1', port: 61234, core: core(), close: vi.fn().mockResolvedValue(undefined) });

    const handle = await startDesktopServer({ port: 61234 });

    expect(startServerMock.mock.calls[0]![0].port).toBe(61234);
    expect(handle.origin).toBe('http://127.0.0.1:61234');
  });

  it('wires startServer with loopback, ephemeral port, hostIdentity, serverVersion, corsOrigins, webAssetsDir; calls installGlobalProxyDispatcher; returns origin/port/close', async () => {
    const close = vi.fn().mockResolvedValue(undefined);
    const appCore = core();
    startServerMock.mockResolvedValue({
      host: '127.0.0.1',
      port: 54321,
      core: appCore,
      close,
    });

    const handle = await startDesktopServer({
      webAssetsDir: '/app/web-dist',
    });

    expect(installProxyMock).toHaveBeenCalledOnce();
    expect(createDesktopBrowserHostMock).toHaveBeenCalledWith(browserAgentControl, browserSubagentControl, { collect: collectBrowserDialogReminderMock });
    expect(startServerMock).toHaveBeenCalledOnce();
    expect(resolveWindowsBashEnvMock).toHaveBeenCalledOnce();
    expect(resolveWindowsBashEnvMock.mock.invocationCallOrder[0]).toBeLessThan(startServerMock.mock.invocationCallOrder[0]!);
    const args = startServerMock.mock.calls[0]![0];
    expect(args.host).toBe('127.0.0.1');
    expect(args.port).toBe(0);
    expect(args.webAssetsDir).toBe('/app/web-dist');
    expect(args.corsOrigins).toEqual(['app://renderer']);
    expect(args.disableAuth).toBeUndefined();
    expect(args).not.toHaveProperty('debugEndpoints');
    expect(typeof args.serverVersion).toBe('string');
    expect(args.serverVersion.length).toBeGreaterThan(0);

    expect(args.hostIdentity).toEqual({
      productName: 'kimi-code-desktop',
      version: '1.2.3',
      platform: 'kimi_code_desktop',
      displayName: 'Kimi Code',
      replyRendering: expect.stringContaining('desktop app'),
    });
    const bashSelections = process.platform === 'win32' ? ['C:\\Git\\bin\\bash.exe'] : [];
    expect(vi.mocked(logWindowsBashSelection).mock.calls.map(([, , shellPath]) => shellPath)).toEqual(bashSelections);
    expect(args.seeds).toEqual([[IHostBrowser, browserHost]]);
    expect(args.features).toEqual([HostBrowserFeature]);
    expect(registerDialogCleanupMock).toHaveBeenCalledWith(appCore, forgetSessionBrowserDialogsMock);
    expect(startBrowserTestEndpointMock).not.toHaveBeenCalled();

    expect(wireDesktopTelemetryMock).toHaveBeenCalledWith(expect.objectContaining({ wireTelemetry: expect.any(Function), sessionCount: expect.any(Function) }), {
      deviceId: 'device-1',
      engineProcess: 'inline',
    });

    expect(handle.origin).toBe('http://127.0.0.1:54321');
    expect(handle.port).toBe(54321);
    await handle.close();
    expect(close).toHaveBeenCalledOnce();
    expect(registrationDisposeMock).toHaveBeenCalledOnce();
    expect(hostDisposeMock).toHaveBeenCalledOnce();
  });

  it('uses the Electron system proxy resolver for feedback only when no env proxy is installed', async () => {
    const target = await startHttpFixture((req, res) => {
      res.setHeader('connection', 'close');
      res.end(`proxied:${req.url ?? ''}`);
    });
    onTestFinished(() => target.close());
    const targetPort = Number(new URL(target.origin).port);

    const proxy = await startHttpProxy();
    onTestFinished(() => proxy.close());

    installProxyMock.mockReturnValue(false);
    resolveProxyMock.mockResolvedValue(`PROXY 127.0.0.1:${proxy.port}; DIRECT`);
    startServerMock.mockResolvedValue({
      host: '127.0.0.1',
      port: 54321,
      core: core(),
      close: vi.fn().mockResolvedValue(undefined),
    });

    await startDesktopServer({});

    const feedbackProxy = startServerMock.mock.calls[0]![0].feedbackProxy;
    expect(typeof feedbackProxy).toBe('function');
    const dispatcher = await feedbackProxy('https://api.example.test/feedback');
    expect(resolveProxyMock).toHaveBeenCalledWith('https://api.example.test/feedback');
    expect(dispatcher).toBeDefined();
    expect(typeof dispatcher?.dispatch).toBe('function');
    onTestFinished(async () => { await dispatcher?.close(); });

    const res = await fetch(`http://api.example.test:${targetPort}/feedback`, { dispatcher } as RequestInit);
    await expect(res.text()).resolves.toBe('proxied:/feedback');
    expect(proxy.targets()).toEqual([`api.example.test:${targetPort}`]);
    proxy.verify();
  });

  it('does not pass a feedback proxy resolver when an env proxy dispatcher is installed', async () => {
    installProxyMock.mockReturnValue(true);
    startServerMock.mockResolvedValue({
      host: '127.0.0.1',
      port: 54321,
      core: core(),
      close: vi.fn().mockResolvedValue(undefined),
    });

    await startDesktopServer({});

    expect(startServerMock.mock.calls[0]![0].feedbackProxy).toBeUndefined();
  });

  it('gives only the selected local executable the bundled shell environment', async () => {
    const pathKey = Object.keys(process.env).find(key => key.toUpperCase() === 'PATH') ?? 'PATH';
    const originalPath = process.env[pathKey];
    const originalShell = process.env['KIMI_SHELL_PATH'];
    const runtime = { KIMI_SHELL_PATH: process.execPath, [pathKey]: 'D:\\Desktop Tools\\usr\\bin' };
    resolveWindowsBashEnvMock.mockResolvedValue(runtime);
    startServerMock.mockResolvedValue({ host: '127.0.0.1', port: 54321, core: core(), close: vi.fn() });

    const handle = await startDesktopServer({});
    const { seeds, env } = startServerMock.mock.calls[0]![0] as Parameters<typeof import('@moonshot-ai/kap-server').startServer>[0];
    expect(seeds).toBeDefined();
    const services = new InstantiationService(new ServiceCollection(...(seeds ?? [])), true);
    try {
      expect(services.invokeFunction(a => a.get(IHostBrowser))).toBe(browserHost);
      expect(env?.[pathKey]).toBe(originalPath);
      expect(env?.['KIMI_SHELL_PATH']).toBe(originalShell);
      const host = services.invokeFunction(a => a.get(IHostEnvironment));
      await host.ready;
      expect(host.shellPath === runtime.KIMI_SHELL_PATH).toBe(process.platform === 'win32');
      const processes = services.invokeFunction(a => a.get(IHostProcessService));
      const childEnv = async (command: string) => {
        const child = await processes.spawn(command, ['-p', 'JSON.stringify([process.env.PATH, process.env.KIMI_SHELL_PATH, process.env.KIMI_CODE_SESSION_ID])'], { env: { KIMI_CODE_SESSION_ID: 'test-session' } });
        try {
          const [output, code] = await Promise.all([text(child.stdout), child.wait()]);
          expect(code).toBe(0);
          return JSON.parse(output) as unknown;
        } finally {
          await child.dispose();
        }
      };
      await expect(childEnv(process.execPath)).resolves.toEqual([runtime[pathKey], originalShell ?? null, 'test-session']);
      await expect(childEnv('node')).resolves.toEqual([originalPath, originalShell ?? null, 'test-session']);
      expect(process.env[pathKey]).toBe(originalPath);
      expect(process.env['KIMI_SHELL_PATH']).toBe(originalShell);
    } finally {
      services.dispose();
      await handle.close();
    }
  });

  it('reports the engine exit held from an earlier failure once telemetry is ready', async () => {
    startServerMock.mockResolvedValue({ host: '127.0.0.1', port: 54321, core: core(), close: vi.fn().mockResolvedValue(undefined) });
    wireDesktopTelemetryMock.mockImplementation(async () => {
      expect(reportHeldEngineExitMock).toHaveBeenCalledTimes(0);
      return { shutdown: vi.fn().mockResolvedValue(undefined) };
    });

    await startDesktopServer({});

    expect(reportHeldEngineExitMock).toHaveBeenCalledOnce();
  });

  it('keeps a held engine exit for a later start while telemetry is off', async () => {
    startServerMock.mockResolvedValue({ host: '127.0.0.1', port: 54321, core: core(), close: vi.fn().mockResolvedValue(undefined) });
    wireDesktopTelemetryMock.mockResolvedValue(null);

    await startDesktopServer({});

    expect(reportHeldEngineExitMock).toHaveBeenCalledTimes(0);
  });

  it('passes the minted device id to telemetry', async () => {
    createKimiDeviceIdMock.mockReturnValue('device-new');
    const appCore = core();
    startServerMock.mockResolvedValue({
      host: '127.0.0.1',
      port: 54321,
      core: appCore,
      close: vi.fn().mockResolvedValue(undefined),
    });

    await startDesktopServer({});

    expect(createKimiDeviceIdMock).toHaveBeenCalledWith('/tmp/kimi-test');
    expect(wireDesktopTelemetryMock).toHaveBeenCalledWith(expect.objectContaining({ wireTelemetry: expect.any(Function), sessionCount: expect.any(Function) }), {
      deviceId: 'device-new',
      engineProcess: 'inline',
    });
  });

  it('passes an auth token service that accepts the per-launch secret and keeps it out of the server env', async () => {
    startServerMock.mockResolvedValue({
      host: '127.0.0.1',
      port: 54321,
      core: core(),
      close: vi.fn().mockResolvedValue(undefined),
    });

    await startDesktopServer({});

    const service = startServerMock.mock.calls[0]![0].authTokenService;
    expect(service).toBeDefined();
    const secret = desktopServerSecret();
    await expect(service.isValid(secret)).resolves.toBe(true);
    await expect(service.isValid('not-the-secret')).resolves.toBe(false);
    const env = startServerMock.mock.calls[0]![0].env as Record<string, string>;
    expect(Object.values(env)).not.toContain(secret);
  });

  it('opens the browser test endpoint only in unpackaged builds with a test token', async () => {
    startServerMock.mockResolvedValue({
      host: '127.0.0.1',
      port: 54321,
      core: core(),
      close: vi.fn().mockResolvedValue(undefined),
    });
    vi.stubEnv('KIMI_BROWSER_TEST_TOKEN', 'browser-test-token');
    vi.stubEnv('KIMI_DESKTOP_ENGINE_PROCESS', 'inline');

    const packaged = await startDesktopServer({});
    expect(startBrowserTestEndpointMock).not.toHaveBeenCalled();
    await packaged.close();

    isPackagedMock.mockReturnValue(false);
    const unpackaged = await startDesktopServer({});
    expect(startBrowserTestEndpointMock).toHaveBeenCalledExactlyOnceWith(browserHost, 'browser-test-token', expect.anything());
    await unpackaged.close();
    expect(testEndpointCloseMock).toHaveBeenCalledOnce();
  });

  it('closes the server only after telemetry shutdown settles', async () => {
    let release = (): void => {};
    const telemetryShutdown = vi.fn(() => new Promise<void>((resolve) => { release = resolve; }));
    wireDesktopTelemetryMock.mockResolvedValue({ shutdown: telemetryShutdown });
    const close = vi.fn().mockResolvedValue(undefined);
    startServerMock.mockResolvedValue({
      host: '127.0.0.1',
      port: 54321,
      core: core(),
      close,
    });

    const handle = await startDesktopServer({});
    const closing = handle.close();
    await vi.waitFor(() => expect(telemetryShutdown).toHaveBeenCalledOnce());
    expect(close).not.toHaveBeenCalled();

    release();
    await closing;

    expect(close).toHaveBeenCalledOnce();
    expect(registrationDisposeMock).toHaveBeenCalledOnce();
  });

  it('closes the utility engine only after telemetry shutdown settles', async () => {
    vi.stubEnv('KIMI_DESKTOP_ENGINE_PROCESS', 'utility');
    let release = (): void => {};
    const telemetryShutdown = vi.fn(() => new Promise<void>((resolve) => { release = resolve; }));
    wireDesktopTelemetryMock.mockResolvedValue({ shutdown: telemetryShutdown });
    const engineClose = vi.fn().mockResolvedValue(undefined);
    const killTrackedProcessesSync = vi.fn();
    startUtilityEngineMock.mockResolvedValue({
      host: '127.0.0.1',
      port: 61234,
      deviceId: 'device-utility',
      recoverHosts: vi.fn(),
      imageMaxEdgePx: vi.fn(),
      sessionCount: vi.fn(),
      wireTelemetry: vi.fn(),
      trackedProcesses: () => [],
      onDidChangeTrackedProcesses: () => ({ dispose: () => {} }),
      killTrackedProcessesSync,
      close: engineClose,
      pid: 4242,
      eventLoopDelay: vi.fn(),
      onDidExit: () => ({ dispose: () => {} }),
    });

    const handle = await startDesktopServer({});
    const closing = handle.close();
    await vi.waitFor(() => expect(telemetryShutdown).toHaveBeenCalledOnce());
    expect(engineClose).not.toHaveBeenCalled();
    expect(killTrackedProcessesSync).not.toHaveBeenCalled();

    release();
    await closing;

    expect(engineClose).toHaveBeenCalledOnce();
    expect(killTrackedProcessesSync).toHaveBeenCalledOnce();
  });

  it('closes the server even when telemetry shutdown fails', async () => {
    const close = vi.fn().mockResolvedValue(undefined);
    wireDesktopTelemetryMock.mockResolvedValue({ shutdown: vi.fn().mockRejectedValue(new Error('flush failed')) });
    startServerMock.mockResolvedValue({
      host: '127.0.0.1',
      port: 54321,
      core: core(),
      close,
    });

    const handle = await startDesktopServer({});

    await expect(handle.close()).rejects.toThrow('Server cleanup failed');
    expect(close).toHaveBeenCalledOnce();
  });

  it('closes the server only after a telemetry flush already started on quit settles', async () => {
    let release = (): void => {};
    let shutdownOnce: Promise<void> | undefined;
    const telemetryShutdown = vi.fn(() => (shutdownOnce ??= new Promise<void>((resolve) => { release = resolve; })));
    wireDesktopTelemetryMock.mockResolvedValue({ shutdown: telemetryShutdown });
    const close = vi.fn().mockResolvedValue(undefined);
    startServerMock.mockResolvedValue({
      host: '127.0.0.1',
      port: 54321,
      core: core(),
      close,
    });

    const handle = await startDesktopServer({});
    const flushing = handle.shutdownTelemetry();
    const closing = handle.close();
    await vi.waitFor(() => expect(telemetryShutdown).toHaveBeenCalled());
    expect(close).not.toHaveBeenCalled();

    release();
    await Promise.all([flushing, closing]);

    expect(telemetryShutdown).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });

  it('kills the tracked child processes on demand and leaves the process exit sweep to the engine', async () => {
    const killTrackedProcessesSync = vi.fn();
    startServerMock.mockResolvedValue({
      host: '127.0.0.1',
      port: 54321,
      core: core(killTrackedProcessesSync),
      close: vi.fn().mockResolvedValue(undefined),
    });

    const handle = await startDesktopServer({});
    expect(addedExitListeners()).toHaveLength(0);
    expect(killTrackedProcessesSync).not.toHaveBeenCalled();

    handle.killChildProcessesSync();
    expect(killTrackedProcessesSync).toHaveBeenCalledOnce();
  });

  it('sweeps the tracked child processes once close settles, even when the server close fails', async () => {
    const killTrackedProcessesSync = vi.fn();
    const close = vi.fn().mockRejectedValue(new Error('close failure'));
    startServerMock.mockResolvedValue({
      host: '127.0.0.1',
      port: 54321,
      core: core(killTrackedProcessesSync),
      close,
    });

    const handle = await startDesktopServer({});
    await expect(handle.close()).rejects.toThrow('Server cleanup failed');

    expect(killTrackedProcessesSync).toHaveBeenCalledOnce();
    expect(killTrackedProcessesSync.mock.invocationCallOrder[0]).toBeGreaterThan(close.mock.invocationCallOrder[0]!);
  });

  it('does not sweep the tracked child processes while the server close is still running', async () => {
    const killTrackedProcessesSync = vi.fn();
    const close = vi.fn(() => new Promise<void>(() => {}));
    startServerMock.mockResolvedValue({
      host: '127.0.0.1',
      port: 54321,
      core: core(killTrackedProcessesSync),
      close,
    });

    const handle = await startDesktopServer({});
    void handle.close();
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());

    expect(killTrackedProcessesSync).not.toHaveBeenCalled();
  });

  it('starts the engine in a utility process when KIMI_DESKTOP_ENGINE_PROCESS=utility', async () => {
    vi.stubEnv('KIMI_DESKTOP_ENGINE_PROCESS', 'utility');
    const engineClose = vi.fn().mockResolvedValue(undefined);
    startUtilityEngineMock.mockResolvedValue({
      host: '127.0.0.1',
      port: 61234,
      deviceId: 'device-utility',
      recoverHosts: vi.fn(),
      imageMaxEdgePx: vi.fn(),
      sessionCount: vi.fn(),
      wireTelemetry: vi.fn(),
      trackedProcesses: () => [],
      onDidChangeTrackedProcesses: () => ({ dispose: () => {} }),
      killTrackedProcessesSync: vi.fn(),
      close: engineClose,
      pid: 4242,
      eventLoopDelay: vi.fn(),
      onDidExit: () => ({ dispose: () => {} }),
    });

    const handle = await startDesktopServer({ webAssetsDir: '/app/web-dist', extraCorsOrigins: ['http://localhost:5173'], port: 61234 });

    expect(handle.origin).toBe('http://127.0.0.1:61234');
    expect(startUtilityEngineMock).toHaveBeenCalledWith({
      info: { packaged: true, version: '1.2.3', appPath: '/app', resourcesPath: process.resourcesPath, userDataPath: '/user-data', singleInstance: true },
      authSecret: desktopServerSecret(),
      webAssetsDir: '/app/web-dist',
      corsOrigins: ['app://renderer', 'http://localhost:5173'],
      port: 61234,
      keptBrowserSessions: [],
      deps: expect.objectContaining({ browser: browserHost, onSessionDeleted: forgetSessionBrowserDialogsMock }),
    });
    expect(wireDesktopTelemetryMock).toHaveBeenCalledWith(expect.anything(), { deviceId: 'device-utility', engineProcess: 'utility', engineEventLoopDelay: expect.any(Function) });
    expect(handle.engineProcess).toBe('utility');
    expect(installMainEnvProxyMock).toHaveBeenCalledOnce();
    await handle.close();
    expect(engineClose).toHaveBeenCalledOnce();
  });

  it('starts the engine in a utility process by default in a stable build', async () => {
    vi.stubEnv('KIMI_DESKTOP_ENGINE_PROCESS', '');
    startUtilityEngineMock.mockResolvedValue({
      host: '127.0.0.1',
      port: 61234,
      deviceId: 'device-utility',
      recoverHosts: vi.fn(),
      imageMaxEdgePx: vi.fn(),
      sessionCount: vi.fn(),
      wireTelemetry: vi.fn(),
      trackedProcesses: () => [],
      onDidChangeTrackedProcesses: () => ({ dispose: () => {} }),
      killTrackedProcessesSync: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
      pid: 4242,
      eventLoopDelay: vi.fn(),
      onDidExit: () => ({ dispose: () => {} }),
    });

    const handle = await startDesktopServer({});

    expect(handle.engineProcess).toBe('utility');
    expect(startServerMock).not.toHaveBeenCalled();
    await handle.close();
  });

  it('forwards recoverHosts to the embedded server hostBridges', async () => {
    const recover = vi.fn();
    startServerMock.mockResolvedValue({
      host: '127.0.0.1',
      port: 54321,
      core: core(),
      hostBridges: { recover },
      close: vi.fn().mockResolvedValue(undefined),
    });

    const handle = await startDesktopServer({});
    handle.recoverHosts();
    expect(recover).toHaveBeenCalledOnce();
  });

});
