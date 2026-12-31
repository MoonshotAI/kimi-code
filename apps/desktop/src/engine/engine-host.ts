import type { IDisposable } from '@moonshot-ai/agent-core-v2';
import { IEnvironmentService } from '@moonshot-ai/agent-core-v2/app/environment/environment';
import { IImageLimitsService } from '@moonshot-ai/agent-core-v2/agent/media/imageLimits';
import { IHostEnvironment } from '@moonshot-ai/agent-core-v2/os/interface/hostEnvironment';
import type { ProcessTree } from '@moonshot-ai/agent-core-v2/os/interface/processTree';
import { windowsBashRuntimeSeed } from '@moonshot-ai/agent-core-v2/os/backends/node-local/hostServices';
import { startServer, type ServerStartOptions } from '@moonshot-ai/kap-server';
import { installGlobalProxyDispatcher, resolveKimiHome } from '@moonshot-ai/kimi-code-sdk';

import {
  DESKTOP_CLIENT_KIND,
  DESKTOP_DISPLAY_NAME,
  DESKTOP_REPLY_RENDERING,
} from '../shared/identity';
import type { NodeReplBrowserChannelFactory } from '../shared/node-repl-browser';
import { HostBrowserFeature } from './browser/browser-feature';
import { IHostBrowser } from './browser/browser-host-contract';
import { registerBrowserDialogCleanup } from './browser/browser-dialog-cleanup';
import { createDesktopFeedbackProxyResolver } from './feedback-proxy';
import type { EngineHostInfo, EngineLog } from './host';
import { resolveDesktopHostIdentity } from './identity';
import { NodeReplProcess, NodeReplSessions } from './node-repl/node-repl';
import { registerDesktopNodeRepl } from './node-repl/node-repl-registration';
import { createDesktopAuthTokenService } from './server-auth';
import { countSessions, wireEngineTelemetry, type EngineTelemetry, type EngineTelemetryOptions } from './telemetry';
import { logWindowsBashSelection, pruneUnusedWindowsBashRuntimes, resolveWindowsBashEnv } from './windows-bash-runtime';

export interface EngineHostOptions {
  readonly info: EngineHostInfo;
  readonly log: EngineLog;
  readonly authSecret: string;
  readonly logger: NonNullable<ServerStartOptions['logger']>;
  readonly webAssetsDir?: string;
  readonly corsOrigins: readonly string[];
  readonly port?: number;
  readonly browser: IHostBrowser;
  readonly nodeReplBrowser?: NodeReplBrowserChannelFactory;
  readonly resolveProxy: (url: string) => Promise<string>;
  readonly onSessionDeleted: (sessionId: string) => void;
}

export interface EngineHost {
  readonly host: string;
  readonly port: number;
  readonly deviceId: string;
  recoverHosts(): void;
  imageMaxEdgePx(): Promise<number>;
  sessionCount(): Promise<number>;
  wireTelemetry(options: EngineTelemetryOptions): Promise<EngineTelemetry | null>;
  trackedProcesses(): readonly ProcessTree[];
  onDidChangeTrackedProcesses(listener: () => void): IDisposable;
  killTrackedProcessesSync(): void;
  close(): Promise<void>;
}

export async function createEngineHost(options: EngineHostOptions): Promise<EngineHost> {
  const { info, log } = options;
  const bashEnv = await resolveWindowsBashEnv(info);
  const envProxyInstalled = installGlobalProxyDispatcher();
  const feedbackProxy = envProxyInstalled ? undefined : createDesktopFeedbackProxyResolver(options.resolveProxy);
  const homeDir = resolveKimiHome();
  const host = resolveDesktopHostIdentity(homeDir, info.version);

  process.env['KIMI_CODE_REGION_MARKER'] = 'off';

  const server = await startServer({
    host: '127.0.0.1',
    port: options.port ?? 0,
    logger: options.logger,
    webAssetsDir: options.webAssetsDir,
    env: { ...process.env },
    serverVersion: __KIMI_CORE_VERSION__,
    clientKind: DESKTOP_CLIENT_KIND,
    hostIdentity: {
      ...host.identity,
      displayName: DESKTOP_DISPLAY_NAME,
      replyRendering: DESKTOP_REPLY_RENDERING,
    },
    corsOrigins: [...options.corsOrigins],
    authTokenService: createDesktopAuthTokenService(homeDir, options.authSecret),
    ...(feedbackProxy === undefined ? {} : { feedbackProxy }),
    seeds: [[IHostBrowser, options.browser], ...(bashEnv === undefined ? [] : windowsBashRuntimeSeed(bashEnv))],
    features: [HostBrowserFeature],
  });

  const environments = server.core.accessor.get(IEnvironmentService);
  const killTrackedProcessesSync = (): void => {
    server.core.dispose();
    environments.killTrackedProcessesSync();
  };
  let sessionCleanup: IDisposable | undefined;
  let nodeRepl: IDisposable | undefined;
  try {
    if (process.platform === 'win32') {
      const environment = server.core.accessor.get(IHostEnvironment);
      void environment.ready.then(() => Promise.all([
        logWindowsBashSelection(info, log, environment.shellPath),
        pruneUnusedWindowsBashRuntimes(info, environment.shellPath),
      ]))
        .catch((error: unknown) => log.warn(`[kimi-desktop] Could not determine Windows Bash selection: ${error instanceof Error ? error.message : String(error)}`));
    }
    sessionCleanup = registerBrowserDialogCleanup(server.core, options.onSessionDeleted);
    const nodeReplBrowser = options.nodeReplBrowser;
    nodeRepl = registerDesktopNodeRepl(server.core, new NodeReplSessions((sessionId, cwd) => new NodeReplProcess({
      cwd,
      ...(nodeReplBrowser === undefined ? {} : { browser: (post) => nodeReplBrowser(sessionId, post) }),
    })));
  } catch (error) {
    nodeRepl?.dispose();
    await server.close().catch((cleanupError: unknown) => log.error('[kimi-desktop] failed to clean up server initialization', cleanupError));
    killTrackedProcessesSync();
    throw error;
  }

  return {
    host: server.host,
    port: server.port,
    deviceId: host.deviceId,
    recoverHosts: () => {
      server.hostBridges.recover();
    },
    imageMaxEdgePx: () => Promise.resolve(server.core.accessor.get(IImageLimitsService).maxEdgePx()),
    sessionCount: () => countSessions(server.core),
    wireTelemetry: (telemetryOptions) => wireEngineTelemetry(server.core, log, telemetryOptions),
    trackedProcesses: () => environments.trackedProcesses(),
    onDidChangeTrackedProcesses: (listener) => environments.onDidChangeTrackedProcesses(listener),
    killTrackedProcessesSync,
    close: async () => {
      try {
        nodeRepl?.dispose();
        sessionCleanup?.dispose();
      } finally {
        await server.close();
      }
    },
  };
}
