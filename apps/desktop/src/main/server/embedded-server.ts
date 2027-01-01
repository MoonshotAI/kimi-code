import { app, session } from 'electron';
import { Disposable } from '@moonshot-ai/agent-core-v2/_base/di/lifecycle';
import { Event } from '@moonshot-ai/agent-core-v2/_base/event';

import type { EngineHost, EngineHostOptions } from '../../engine/engine-host';
import type { EventLoopDelay } from '../../engine/event-loop';
import type { EngineHostInfo } from '../../engine/host';
import type { createEngineServerLogger } from '../../engine/server-log';
import { log } from '../diagnostics/log';
import { createRendererLogWriter } from '../diagnostics/renderer-log';
import { desktopServerSecret } from './server-auth';
import { resolveEngineProcessMode } from './engine-mode';
import { startUtilityEngine } from './engine-process';
import { startSupervisedEngine, type SupervisedEngine } from './engine-supervisor';
import { installMainEnvProxy } from './env-proxy';
import type { EngineProcessMode } from './engine-mode';
import { reportEngineExit, reportHeldEngineExit } from '../diagnostics/engine-exit-report';
import { wireDesktopTelemetry } from '../diagnostics/telemetry';
import { createDesktopBrowserHost } from '../browser/browser-host';
import { startBrowserTestEndpoint, type BrowserTestEndpoint } from '../browser/browser-test-endpoint';
import { browserAgentControl, browserSubagentControl } from '../browser/browser-agent-control';
import { collectBrowserDialogReminder, forgetSessionBrowserDialogs } from '../browser/browser-automation';
import { applyCoreBrowserPolicy } from '../browser/browser-policy';
import { wireBrowserPolicyEnforcement } from '../browser/browser-policy-enforcement';

export interface DesktopServerHandle {
  readonly origin: string;
  readonly port: number;
  readonly engineProcess: EngineProcessMode;
  readonly onDidRestart: Event<string>;
  readonly onDidFail: Event<Error>;
  readonly recoverHosts: () => void;
  readonly shutdownTelemetry: () => Promise<void>;
  readonly killChildProcessesSync: () => void;
  readonly close: () => Promise<void>;
}

const NEVER = <T>(): Event<T> => () => Disposable.None;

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
    onBrowserPolicyInputs: applyCoreBrowserPolicy,
  });
}

function engineEventLoopDelay(engine: SupervisedEngine): () => Promise<EventLoopDelay | undefined> {
  return () => engine.eventLoopDelay();
}

async function settle(run: () => unknown): Promise<PromiseSettledResult<void>> {
  try {
    await run();
    return { status: 'fulfilled', value: undefined };
  } catch (reason) {
    return { status: 'rejected', reason };
  }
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
  let supervised: SupervisedEngine | undefined;
  try {
    if (mode === 'utility') {
      [supervised] = await Promise.all([startSupervisedEngine({
        start: ({ port, keptBrowserSessions }) => startUtilityEngine({
          info,
          authSecret: desktopServerSecret(),
          webAssetsDir: opts.webAssetsDir,
          corsOrigins,
          port,
          keptBrowserSessions,
          deps: { browser: browserHost, log, resolveProxy, onSessionDeleted: forgetSessionBrowserDialogs, serverLog },
        }),
        port: opts.port ?? 0,
        keptBrowserSessions: () => [...browserHost.kept],
        reportExit: reportEngineExit,
        workingSetBytes: (pid) => {
          const workingSetKb = app.getAppMetrics().find((metric) => metric.pid === pid)?.memory.workingSetSize;
          return workingSetKb === undefined ? undefined : workingSetKb * 1024;
        },
        log,
      }), installMainEnvProxy()]);
      engine = supervised;
    } else {
      engine = await startInlineEngine({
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
    }
  } catch (error) {
    browserHost.dispose();
    throw error;
  }

  const browserPolicyEnforcement = wireBrowserPolicyEnforcement();
  let telemetry: Awaited<ReturnType<typeof wireDesktopTelemetry>>;
  const close = async (): Promise<void> => {
    browserPolicyEnforcement.dispose();
    const telemetryThenEngine = (async () => {
      const flushed = await settle(() => telemetry?.shutdown());
      const closed = await settle(() => engine.close());
      return [flushed, closed];
    })();
    const [endpointResult, browserResult, engineResults] = await Promise.all([
      settle(() => browserTestEndpoint?.close()),
      settle(() => browserHost.dispose()),
      telemetryThenEngine,
    ]);
    engine.killTrackedProcessesSync();
    const results = [endpointResult, browserResult, ...engineResults];
    const failures = results.filter(result => result.status === 'rejected');
    if (failures.length > 0) throw new AggregateError(failures.map(result => result.reason), 'Server cleanup failed');
  };
  try {
    if (browserTestToken !== undefined) {
      browserTestEndpoint = await startBrowserTestEndpoint(browserHost, browserTestToken, () => engine.imageMaxEdgePx());
      log.info(`[kimi-desktop] Browser test endpoint listening on ${browserTestEndpoint.url}`);
    }
    telemetry = await wireDesktopTelemetry(engine, {
      deviceId: engine.deviceId,
      engineProcess: mode,
      ...(supervised === undefined ? {} : { engineEventLoopDelay: engineEventLoopDelay(supervised) }),
    });
    if (telemetry !== null) reportHeldEngineExit();
    log.info(`[kimi-desktop] embedded server listening on http://${engine.host}:${engine.port} (engine ${mode})`);
    return {
      get origin() {
        return `http://${engine.host}:${engine.port}`;
      },
      get port() {
        return engine.port;
      },
      engineProcess: mode,
      onDidRestart: supervised === undefined ? NEVER<string>() : Event.map(supervised.onDidRestart, (address) => `http://${address.host}:${address.port}`),
      onDidFail: supervised?.onDidFail ?? NEVER<Error>(),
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
