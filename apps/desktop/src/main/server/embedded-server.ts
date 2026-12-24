import { app, session } from 'electron';

import type { EngineHost, EngineHostOptions } from '../../engine/engine-host';
import type { EngineHostInfo } from '../../engine/host';
import type { createEngineServerLogger } from '../../engine/server-log';
import { log } from '../diagnostics/log';
import { createRendererLogWriter } from '../diagnostics/renderer-log';
import { desktopServerSecret } from './server-auth';
import { resolveEngineProcessMode } from './engine-mode';
import { startUtilityEngine } from './engine-process';
import { installMainEnvProxy } from './env-proxy';
import { wireDesktopTelemetry } from '../diagnostics/telemetry';
import { createDesktopBrowserHost } from '../browser/browser-host';
import { startBrowserTestEndpoint, type BrowserTestEndpoint } from '../browser/browser-test-endpoint';
import { browserAgentControl, browserSubagentControl } from '../browser/browser-agent-control';
import { collectBrowserDialogReminder, forgetSessionBrowserDialogs } from '../browser/browser-automation';

export interface DesktopServerHandle {
  readonly origin: string;
  readonly port: number;
  readonly recoverHosts: () => void;
  readonly shutdownTelemetry: () => Promise<void>;
  readonly killChildProcessesSync: () => void;
  readonly close: () => Promise<void>;
}

export interface StartDesktopServerOptions {
  readonly webAssetsDir?: string;
  readonly extraCorsOrigins?: readonly string[];
  readonly logger?: ReturnType<typeof createEngineServerLogger>;
  readonly port?: number;
}

export function desktopEngineHostInfo(): EngineHostInfo {
  return {
    packaged: app.isPackaged,
    version: app.getVersion(),
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
    userDataPath: app.getPath('userData'),
    singleInstance: app.hasSingleInstanceLock(),
  };
}

async function startInlineEngine(options: Omit<EngineHostOptions, 'logger'> & { readonly logger: EngineHostOptions['logger'] | undefined }): Promise<EngineHost> {
  const [{ createEngineHost }, { createEngineServerLogger }] = await Promise.all([
    import('../../engine/engine-host'),
    import('../../engine/server-log'),
  ]);
  return createEngineHost({
    ...options,
    logger: options.logger ?? createEngineServerLogger(options.info.packaged, createRendererLogWriter(undefined, undefined, 'server')),
  });
}

export async function startDesktopServer(
  opts: StartDesktopServerOptions,
): Promise<DesktopServerHandle> {
  const info = desktopEngineHostInfo();
  const browserHost = createDesktopBrowserHost(browserAgentControl, browserSubagentControl, { collect: collectBrowserDialogReminder });
  const browserTestToken = info.packaged ? undefined : process.env['KIMI_BROWSER_TEST_TOKEN'];
  let browserTestEndpoint: BrowserTestEndpoint | undefined;
  const mode = resolveEngineProcessMode();
  const corsOrigins = ['app://renderer', ...(opts.extraCorsOrigins ?? [])];
  const resolveProxy = (url: string): Promise<string> => session.defaultSession.resolveProxy(url);
  const serverLog = createRendererLogWriter(undefined, undefined, 'server');
  let engine: EngineHost;
  try {
    engine = mode === 'utility'
      ? (await Promise.all([startUtilityEngine({
        info,
        authSecret: desktopServerSecret(),
        webAssetsDir: opts.webAssetsDir,
        corsOrigins,
        port: opts.port ?? 0,
        deps: { browser: browserHost, log, resolveProxy, onSessionDeleted: forgetSessionBrowserDialogs, serverLog },
      }), installMainEnvProxy()]))[0]
      : await startInlineEngine({
        info,
        log,
        authSecret: desktopServerSecret(),
        logger: opts.logger,
        webAssetsDir: opts.webAssetsDir,
        corsOrigins,
        port: opts.port,
        browser: browserHost,
        resolveProxy,
        onSessionDeleted: forgetSessionBrowserDialogs,
      });
  } catch (error) {
    browserHost.dispose();
    throw error;
  }

  let telemetry: Awaited<ReturnType<typeof wireDesktopTelemetry>>;
  const close = async (): Promise<void> => {
    const results = await Promise.allSettled([
      Promise.resolve().then(() => browserTestEndpoint?.close()),
      Promise.resolve().then(() => telemetry?.shutdown()),
      Promise.resolve().then(() => engine.close()),
      Promise.resolve().then(() => browserHost.dispose()),
    ]);
    engine.killTrackedProcessesSync();
    const failures = results.filter(result => result.status === 'rejected');
    if (failures.length > 0) throw new AggregateError(failures.map(result => result.reason), 'Server cleanup failed');
  };
  try {
    if (browserTestToken !== undefined) {
      browserTestEndpoint = await startBrowserTestEndpoint(browserHost, browserTestToken, () => engine.imageMaxEdgePx());
      log.info(`[kimi-desktop] Browser test endpoint listening on ${browserTestEndpoint.url}`);
    }
    telemetry = await wireDesktopTelemetry(engine, { deviceId: engine.deviceId });
    log.info(`[kimi-desktop] embedded server listening on http://${engine.host}:${engine.port} (engine ${mode})`);
    return {
      origin: `http://${engine.host}:${engine.port}`,
      port: engine.port,
      recoverHosts: () => {
        engine.recoverHosts();
      },
      shutdownTelemetry: () => telemetry?.shutdown() ?? Promise.resolve(),
      killChildProcessesSync: () => {
        engine.killTrackedProcessesSync();
      },
      close,
    };
  } catch (error) {
    await close().catch((cleanupError: unknown) => log.error('[kimi-desktop] failed to clean up server initialization', cleanupError));
    throw error;
  }
}
