import { describe, it, expect, vi, afterEach, beforeEach, onTestFinished } from 'vitest';
import { createServer } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { fileURLToPath } from 'node:url';
import { text } from 'node:stream/consumers';
import { InstantiationService } from '@moonshot-ai/agent-core-v2/_base/di/instantiationService';
import { ServiceCollection } from '@moonshot-ai/agent-core-v2/_base/di/serviceCollection';
import { IHostEnvironment } from '@moonshot-ai/agent-core-v2/os/interface/hostEnvironment';
import { IHostProcessService } from '@moonshot-ai/agent-core-v2/os/interface/hostProcess';

const {
  startServerMock,
  installProxyMock,
  resolveProxyMock,
  createKimiDeviceIdMock,
  wireDesktopTelemetryMock,
  createDesktopBrowserHostMock,
  configureSearchWorkerRuntimeMock,
  resolveWindowsBashEnvMock,
  hostDisposeMock,
  registerDialogCleanupMock,
  registrationDisposeMock,
  startBrowserTestEndpointMock,
  testEndpointCloseMock,
  browserHost,
  forgetSessionBrowserDialogsMock,
  collectBrowserDialogReminderMock,
} = vi.hoisted(() => ({
  startServerMock: vi.fn(),
  installProxyMock: vi.fn(),
  resolveProxyMock: vi.fn(async () => 'PROXY 127.0.0.1:7890; DIRECT'),
  createKimiDeviceIdMock: vi.fn(() => 'device-1'),
  wireDesktopTelemetryMock: vi.fn(),
  createDesktopBrowserHostMock: vi.fn(),
  configureSearchWorkerRuntimeMock: vi.fn(),
  resolveWindowsBashEnvMock: vi.fn<typeof import('../../../src/main/server/windows-bash-runtime').resolveWindowsBashEnv>(),
  hostDisposeMock: vi.fn(),
  registerDialogCleanupMock: vi.fn(),
  registrationDisposeMock: vi.fn(),
  startBrowserTestEndpointMock: vi.fn(),
  testEndpointCloseMock: vi.fn().mockResolvedValue(undefined),
  browserHost: { dispose: vi.fn() },
  forgetSessionBrowserDialogsMock: vi.fn(),
  collectBrowserDialogReminderMock: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { getVersion: vi.fn(() => '1.2.3') },
  session: { defaultSession: { resolveProxy: resolveProxyMock } },
}));
vi.mock('@moonshot-ai/kap-server/search-worker-runtime', () => ({
  configureSearchWorkerRuntime: configureSearchWorkerRuntimeMock,
}));
vi.mock('@moonshot-ai/kap-server', () => ({
  startServer: startServerMock,
  createServerLogger: vi.fn(),
  serverTokenPath: () => '/tmp/kimi-test/server.token',
  loadOrCreateServerToken: async () => 'test-token',
}));
vi.mock('@moonshot-ai/kimi-code-oauth', () => ({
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
vi.mock('../../../src/main/browser/browser-dialog-reminder', () => ({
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
vi.mock('../../../src/main/server/windows-bash-runtime', () => ({
  logWindowsBashSelection: vi.fn(),
  pruneUnusedWindowsBashRuntimes: vi.fn(),
  resolveWindowsBashEnv: resolveWindowsBashEnvMock,
}));

import { logWindowsBashSelection } from '../../../src/main/server/windows-bash-runtime';
import { startDesktopServer } from '../../../src/main/server/embedded-server';
import { HostBrowserFeature } from '../../../src/main/browser/browser-feature';
import { IHostBrowser } from '../../../src/main/browser/browser-host-contract';
import { browserAgentControl, browserSubagentControl } from '../../../src/main/browser/browser-agent-control';
import { desktopServerSecret } from '../../../src/main/server/server-auth';

describe('startDesktopServer', () => {
  function core(killTrackedProcessesSync = vi.fn()) {
    return { accessor: { get: () => ({ ready: Promise.resolve(), shellPath: 'C:\\Git\\bin\\bash.exe', killTrackedProcessesSync }) } };
  }

  let exitListenersBefore: NodeJS.ExitListener[] = [];

  function addedExitListeners(): NodeJS.ExitListener[] {
    return process.listeners('exit').filter(listener => !exitListenersBefore.includes(listener));
  }

  afterEach(() => {
    for (const listener of addedExitListeners()) process.off('exit', listener);
  });

  beforeEach(() => {
    exitListenersBefore = process.listeners('exit');
    vi.mocked(logWindowsBashSelection).mockClear();
    registerDialogCleanupMock.mockReset().mockReturnValue({ dispose: registrationDisposeMock });
    registrationDisposeMock.mockReset();
    hostDisposeMock.mockReset();
    browserHost.dispose = hostDisposeMock;
    createDesktopBrowserHostMock.mockReset().mockReturnValue(browserHost);
    testEndpointCloseMock.mockReset().mockResolvedValue(undefined);
    startBrowserTestEndpointMock.mockReset().mockResolvedValue({ url: 'http://127.0.0.1:60001/run', close: testEndpointCloseMock });
    vi.unstubAllEnvs();
    startServerMock.mockReset();
    resolveWindowsBashEnvMock.mockReset().mockResolvedValue(undefined);
    installProxyMock.mockReset();
    resolveProxyMock.mockReset().mockResolvedValue('PROXY 127.0.0.1:7890; DIRECT');
    createKimiDeviceIdMock.mockReset().mockReturnValue('device-1');
    wireDesktopTelemetryMock.mockReset().mockResolvedValue(null);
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
    expect(configureSearchWorkerRuntimeMock).toHaveBeenCalledWith(fileURLToPath(new URL('../../../src/main/server/search-worker.cjs', import.meta.url)));
    const args = startServerMock.mock.calls[0]![0];
    expect(args.host).toBe('127.0.0.1');
    expect(args.port).toBe(0);
    expect(args.webAssetsDir).toBe('/app/web-dist');
    expect(args.corsOrigins).toEqual(['app://renderer']);
    expect(args.disableAuth).toBeUndefined();
    expect(args.debugEndpoints).toBe(false);
    expect(typeof args.serverVersion).toBe('string');
    expect(args.serverVersion.length).toBeGreaterThan(0);

    expect(args.hostIdentity).toEqual({
      productName: 'kimi-code-desktop',
      version: '1.2.3',
      platform: 'kimi_code_desktop',
      displayName: 'Kimi Code',
      replyStyleGuide: expect.stringContaining('desktop app'),
    });
    const bashSelections = process.platform === 'win32' ? [['C:\\Git\\bin\\bash.exe']] : [];
    expect(vi.mocked(logWindowsBashSelection).mock.calls).toEqual(bashSelections);
    expect(args.seeds).toEqual([[IHostBrowser, browserHost]]);
    expect(args.features).toEqual([HostBrowserFeature]);
    expect(registerDialogCleanupMock).toHaveBeenCalledWith(appCore, forgetSessionBrowserDialogsMock);
    expect(startBrowserTestEndpointMock).not.toHaveBeenCalled();

    expect(wireDesktopTelemetryMock).toHaveBeenCalledWith(appCore, {
      deviceId: 'device-1',
    });

    expect(handle.origin).toBe('http://127.0.0.1:54321');
    expect(handle.port).toBe(54321);
    await handle.close();
    expect(close).toHaveBeenCalledOnce();
    expect(registrationDisposeMock).toHaveBeenCalledOnce();
    expect(hostDisposeMock).toHaveBeenCalledOnce();
  });

  it('uses the Electron system proxy resolver for feedback only when no env proxy is installed', async () => {
    const sockets = new Set<Socket>();
    const track = (socket: Socket) => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
    };
    onTestFinished(() => {
      for (const socket of sockets) socket.destroy();
    });
    const target = createServer((req, res) => {
      res.setHeader('connection', 'close');
      res.end(`proxied:${req.url ?? ''}`);
    });
    target.on('connection', track);
    await new Promise<void>((resolve) => { target.listen(0, '127.0.0.1', () => resolve()); });
    onTestFinished(async () => { await new Promise<void>((resolve) => { target.close(() => resolve()); }); });
    const targetPort = (target.address() as AddressInfo).port;

    const authorities: string[] = [];
    const proxy = createServer();
    proxy.on('connection', track);
    proxy.on('connect', (req, clientSocket, head) => {
      const authority = req.url ?? '';
      authorities.push(authority);
      const split = authority.lastIndexOf(':');
      const upstream = connect(Number(authority.slice(split + 1)), '127.0.0.1', () => {
        track(upstream);
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length > 0) upstream.write(head);
        clientSocket.pipe(upstream);
        upstream.pipe(clientSocket);
      });
      upstream.on('error', () => clientSocket.destroy());
      clientSocket.on('error', () => upstream.destroy());
    });
    await new Promise<void>((resolve) => { proxy.listen(0, '127.0.0.1', () => resolve()); });
    onTestFinished(async () => { await new Promise<void>((resolve) => { proxy.close(() => resolve()); }); });
    const proxyPort = (proxy.address() as AddressInfo).port;

    installProxyMock.mockReturnValue(false);
    resolveProxyMock.mockResolvedValue(`PROXY 127.0.0.1:${proxyPort}; DIRECT`);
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
    expect(authorities).toEqual([`api.example.test:${targetPort}`]);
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
    expect(wireDesktopTelemetryMock).toHaveBeenCalledWith(appCore, {
      deviceId: 'device-new',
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

  it('passes debugEndpoints through when requested', async () => {
    startServerMock.mockResolvedValue({
      host: '127.0.0.1',
      port: 54321,
      core: core(),
      close: vi.fn().mockResolvedValue(undefined),
    });

    await startDesktopServer({ debugEndpoints: true });

    expect(startServerMock.mock.calls[0]![0].debugEndpoints).toBe(true);
    expect(startBrowserTestEndpointMock).not.toHaveBeenCalled();
  });

  it('opens the browser test endpoint only with debug endpoints and a test token', async () => {
    startServerMock.mockResolvedValue({
      host: '127.0.0.1',
      port: 54321,
      core: core(),
      close: vi.fn().mockResolvedValue(undefined),
    });
    vi.stubEnv('KIMI_BROWSER_TEST_TOKEN', 'browser-test-token');

    await startDesktopServer({});
    expect(startBrowserTestEndpointMock).not.toHaveBeenCalled();

    const handle = await startDesktopServer({ debugEndpoints: true });
    expect(startBrowserTestEndpointMock).toHaveBeenCalledExactlyOnceWith(browserHost, 'browser-test-token');
    await handle.close();
    expect(testEndpointCloseMock).toHaveBeenCalledOnce();
  });

  it('close shuts telemetry down before closing the server', async () => {
    const telemetryShutdown = vi.fn().mockResolvedValue(undefined);
    wireDesktopTelemetryMock.mockResolvedValue({ shutdown: telemetryShutdown });
    const close = vi.fn().mockResolvedValue(undefined);
    startServerMock.mockResolvedValue({
      host: '127.0.0.1',
      port: 54321,
      core: core(),
      close,
    });

    const handle = await startDesktopServer({});
    await handle.close();

    expect(telemetryShutdown).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(registrationDisposeMock).toHaveBeenCalledOnce();
    expect(telemetryShutdown.mock.invocationCallOrder[0]).toBeLessThan(
      close.mock.invocationCallOrder[0]!,
    );
  });

  it('kills the tracked child processes on process exit while the server is open', async () => {
    const killTrackedProcessesSync = vi.fn();
    startServerMock.mockResolvedValue({
      host: '127.0.0.1',
      port: 54321,
      core: core(killTrackedProcessesSync),
      close: vi.fn().mockResolvedValue(undefined),
    });

    const handle = await startDesktopServer({});
    const [onExit] = addedExitListeners();
    expect(addedExitListeners()).toHaveLength(1);
    expect(killTrackedProcessesSync).not.toHaveBeenCalled();

    onExit?.(0);
    expect(killTrackedProcessesSync).toHaveBeenCalledOnce();
    handle.killChildProcessesSync();
    expect(killTrackedProcessesSync).toHaveBeenCalledTimes(2);
  });

  it('sweeps the tracked child processes and drops the exit hook once close settles, even when the server close fails', async () => {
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
    expect(addedExitListeners()).toHaveLength(0);
  });

  it('keeps the exit hook while the server close is still running', async () => {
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
    expect(addedExitListeners()).toHaveLength(1);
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
