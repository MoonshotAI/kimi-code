import { nativeTheme } from 'electron';

import { resolveKimiHome } from '../home';

import { resolveDesktopHostIdentity } from '../app/identity';
import { markFirstLaunchReported, shouldReportFirstLaunch } from '../app/ui-state';
import { startBrowserHostBridge, type BrowserHostBridgeHandle } from '../browser/browser-host-bridge';
import { launchChannel, launchId } from '../diagnostics/log';
import { getRuntimeLocale } from '../diagnostics/track';
import { startDesktopSystemMetrics, stopDesktopSystemMetrics } from '../diagnostics/system-metrics';
import { createDesktopFeedbackProxyResolver } from './feedback-proxy';
import { startDesktopBackendProcess, type DesktopBackendProcessHandle } from './backend-process';
export interface DesktopServerHandle {
  readonly origin: string;
  readonly port: number;
  readonly shutdownTelemetry: () => Promise<void>;
  readonly close: () => Promise<void>;
}

export interface StartDesktopServerOptions {
  readonly webAssetsDir?: string;
  readonly extraCorsOrigins?: readonly string[];
  readonly debugEndpoints?: boolean;
}

export async function startDesktopServer(opts: StartDesktopServerOptions): Promise<DesktopServerHandle> {
  const feedbackProxy = createDesktopFeedbackProxyResolver();
  let bridge: BrowserHostBridgeHandle | undefined;
  let backend: DesktopBackendProcessHandle | undefined;  try {
    bridge = await startBrowserHostBridge();
    const identity = resolveDesktopHostIdentity(resolveKimiHome());
    const firstLaunch = shouldReportFirstLaunch();
    if (firstLaunch) markFirstLaunchReported();
    backend = await startDesktopBackendProcess({
      webAssetsDir: opts.webAssetsDir,
      extraCorsOrigins: opts.extraCorsOrigins,
      debugEndpoints: opts.debugEndpoints,
      browserHost: bridge,
      telemetry: {
        deviceId: identity.deviceId,
        theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
        launchId: launchId(),
        releaseChannel: launchChannel(),
        locale: getRuntimeLocale(),
        firstLaunch,
      },
      ...(feedbackProxy === undefined ? {} : { feedbackProxy }),    });
    startDesktopSystemMetrics();
    const started = backend;
    return {
      origin: started.origin,
      port: started.port,
      shutdownTelemetry: started.shutdownTelemetry,
      async close() {
        try {
          stopDesktopSystemMetrics();
          await started.close();
        } finally {
          await bridge?.close();
        }
      },
    };
  } catch (error) {
    await backend?.close().catch(() => {});
    await bridge?.close().catch(() => {});
    throw error;
  }
}
