import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  startBrowserHostBridge: vi.fn(),
  startDesktopBackendProcess: vi.fn(),
  startDesktopSystemMetrics: vi.fn(),
  stopDesktopSystemMetrics: vi.fn(),
  createDesktopFeedbackProxyResolver: vi.fn<() => unknown>(),
}));

vi.mock('electron', () => ({ nativeTheme: { shouldUseDarkColors: false } }));
vi.mock('../../../src/main/home', () => ({ resolveKimiHome: () => '/tmp/kimi-test' }));
vi.mock('../../../src/main/app/identity', () => ({
  resolveDesktopHostIdentity: () => ({ deviceId: 'device-1' }),}));
vi.mock('../../../src/main/app/ui-state', () => ({
  shouldReportFirstLaunch: () => false,
  markFirstLaunchReported: vi.fn(),
}));
vi.mock('../../../src/main/browser/browser-host-bridge', () => ({
  startBrowserHostBridge: mocks.startBrowserHostBridge,
}));
vi.mock('../../../src/main/diagnostics/log', () => ({
  launchId: () => 'launch-id',
  launchChannel: () => 'stable',
}));
vi.mock('../../../src/main/diagnostics/track', () => ({ getRuntimeLocale: () => 'en' }));
vi.mock('../../../src/main/diagnostics/system-metrics', () => ({
  startDesktopSystemMetrics: mocks.startDesktopSystemMetrics,
  stopDesktopSystemMetrics: mocks.stopDesktopSystemMetrics,
}));
vi.mock('../../../src/main/server/backend-process', () => ({
  startDesktopBackendProcess: mocks.startDesktopBackendProcess,
}));
vi.mock('../../../src/main/server/feedback-proxy', () => ({
  createDesktopFeedbackProxyResolver: mocks.createDesktopFeedbackProxyResolver,
}));

import { startDesktopServer } from '../../../src/main/server/embedded-server';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.createDesktopFeedbackProxyResolver.mockReturnValue(undefined);
  mocks.startBrowserHostBridge.mockResolvedValue({
    url: 'http://127.0.0.1:1',
    token: 'host-token',
    close: vi.fn(async () => undefined),  });
});

describe('startDesktopServer', () => {
  it('closes an already started backend when a later startup step fails', async () => {
    const close = vi.fn(async () => undefined);
    mocks.startDesktopBackendProcess.mockResolvedValue({
      origin: 'http://127.0.0.1:54321',
      port: 54321,
      shutdownTelemetry: vi.fn(async () => undefined),
      close,
    });
    mocks.startDesktopSystemMetrics.mockImplementationOnce(() => {
      throw new Error('metrics failed');    });

    await expect(startDesktopServer({})).rejects.toThrow('metrics failed');
    expect(close).toHaveBeenCalledOnce();
  });

  it('leaves no backend to close when the bridge itself fails', async () => {
    mocks.startBrowserHostBridge.mockRejectedValueOnce(new Error('bridge failed'));

    await expect(startDesktopServer({})).rejects.toThrow('bridge failed');
    expect(mocks.startDesktopBackendProcess).not.toHaveBeenCalled();
  });

  it('passes the resolved feedbackProxy resolver to startDesktopBackendProcess', async () => {
    const close = vi.fn<() => Promise<void>>(() => Promise.resolve());
    const feedbackProxy = vi.fn<() => Promise<undefined>>(() => Promise.resolve(undefined));
    mocks.createDesktopFeedbackProxyResolver.mockReturnValue(feedbackProxy);
    mocks.startDesktopBackendProcess.mockResolvedValue({
      origin: 'http://127.0.0.1:54321',
      port: 54321,
      shutdownTelemetry: vi.fn<() => Promise<void>>(() => Promise.resolve()),
      close,
    });

    const handle = await startDesktopServer({});
    try {
      expect(mocks.startDesktopBackendProcess).toHaveBeenCalledWith(
        expect.objectContaining({ feedbackProxy }),
      );
    } finally {
      await handle.close();
    }
  });

  it('omits feedbackProxy when createDesktopFeedbackProxyResolver returns undefined', async () => {
    const close = vi.fn<() => Promise<void>>(() => Promise.resolve());
    mocks.createDesktopFeedbackProxyResolver.mockReturnValue(undefined);
    mocks.startDesktopBackendProcess.mockResolvedValue({
      origin: 'http://127.0.0.1:54321',
      port: 54321,
      shutdownTelemetry: vi.fn<() => Promise<void>>(() => Promise.resolve()),
      close,
    });

    const handle = await startDesktopServer({});
    try {
      const options = mocks.startDesktopBackendProcess.mock.calls[0]![0] as Record<string, unknown>;
      expect('feedbackProxy' in options).toBe(false);
    } finally {
      await handle.close();
    }
  });
});
