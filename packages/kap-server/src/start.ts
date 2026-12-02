import {
  bootstrap,
  drainQueryStoreDisposals,
  drainSessionMetadataWrites,
  drainSessionIndexMirror,
  drainLogCloses,
  ConfigWarning,
  CapabilityChanged,
  IAppendLogStore,
  IConfigService,
  IEventService,
  IFeatureManager,
  IFlagService,
  IMcpOAuthService,
  IProviderDiscoveryService,
  ISessionIndex,
  ISessionIndexMirror,
  ISessionManager,
  ICapabilityService,
  IPluginService,
  IEnvironmentService,
  IOAuthToolkit,
  IProjectService,
  IAgentLifecycleService,
  IAgentEnvironmentBindingService,
  IClientIdentity,
  ISessionContext,
  MAIN_AGENT_ID,
  NOTIFY_USER_UI_CAPABILITY,
  PluginChanged,
  logSeed,
  migrateLegacyHosts,
  resolveConfigPath,
  resolveKimiHome,
  resolveLoggingConfig,
  type ConfigDiagnostic,
  type Scope,
  type ScopeSeed,
} from '@moonshot-ai/agent-core-v2';
import {
  createKimiDefaultHeaders,
  createKimiDeviceId,
  KIMI_CODE_PROVIDER_NAME,
  type KimiHostIdentity,
} from '@moonshot-ai/kimi-code-oauth';
import type { ServiceClassRecipe } from '@moonshot-ai/agent-core-v2/_base/di/fiber';
import { RemoteEnvironmentProviderFactory } from '@moonshot-ai/agent-core-v2/remote';
import { createAsyncApiDocument } from './protocol/asyncapi';
import { encodeClientIdentityHeader } from './protocol/clientIdentity';
import Fastify, { type FastifyInstance } from 'fastify';

import { installErrorHandler } from './error-handler';
import { createInstanceRegistry, type InstanceRegistration } from './instanceRegistry';
import { transformOpenApiDocument } from './openapi/transforms';
import { registerRequestLogging } from './requestLogging';
import { resolveRequestId } from './request-id';
import { registerApiV1Routes } from './routes/registerApiV1Routes';
import { assertWebAssets, registerWebAssetRoutes } from './routes/webAssets';
import {
  createServerLogger,
  type ServerLogger,
  type ServerLogLevel,
} from './services/pinoLoggerService';
import { join } from 'node:path';
import type { Socket } from 'node:net';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

import {
  ConnectionRegistry,
  type IConnectionRegistry,
} from './transport/ws/connectionRegistry';
import { extractWsBearerToken } from './transport/ws/bearerProtocol';
import { SessionEventBroadcaster } from './transport/ws/v1/sessionEventBroadcaster';
import type { ConfigWarningItem } from './transport/ws/v1/events';
import { registerWsV1, WS_PATH as WS_PATH_V1 } from './transport/ws/v1/registerWsV1';
import { registerWsDebug, WS_DEBUG_PATH } from './transport/ws/debug/registerWsDebug';
import { startUnixRpcServer } from './transport/stdioRpc';
import { getServerVersion } from './version';
import { classify } from './security/bindClassify';
import {
  createHostCheck,
  isHostCheckDisabled,
  parseAllowedHosts,
} from './middleware/hostnames';
import { createOriginHook, isOriginAllowed, parseCorsOrigins } from './middleware/origin';
import { createSecurityHeadersHook } from './middleware/securityHeaders';
import { createAuthHook } from './middleware/auth';
import {
  initializeServerTelemetry,
  type ServerTelemetry,
  shutdownServerTelemetry,
} from './services/telemetry';
import { createServerSessionRating } from './services/sessionRating';
import { ConversationService } from './services/conversation/conversationService';
import type { FeedbackProxyResolver } from './services/feedback/feedbackService';
import { ModelCatalogRefreshScheduler } from './services/modelCatalog/modelCatalogRefreshScheduler';
import { DeviceManager, deviceSnapshots } from './services/devices/deviceManager';
import { matchDeviceProxyPath, proxyDeviceWebSocket, registerDeviceProxyRoutes } from './services/devices/deviceProxy';
import { SERVER_UPGRADED_CLOSE_CODE, SystemUpgrade, type HostCommandRunner } from './services/devices/deviceUpgrade';
import { DEFAULT_MANAGED_IDLE_EXIT_MS, ManagedIdleExit } from './services/managedIdleExit';
import { SessionIdleReaper, closeIdleSessions, resolveSessionIdleReclaimMs } from './services/sessionIdleReaper';
import { heldPromptDispatcher } from './routes/heldPromptDispatcher';
import { SessionWorktreeService } from './services/worktrees/sessionWorktreeService';
import { startConfigChangedPublisher } from './services/config/configChangedPublisher';
import { UiPreferencesStore } from './services/uiPreferences/uiPreferencesStore';
import { IAtomicDocumentStore } from '@moonshot-ai/agent-core-v2/persistence/interface/atomicDocumentStore';
import { createAuthFailureLimiter } from './middleware/rateLimit';
import {
  createRemoteControlManager,
  RemoteControlDeviceClient,
} from '@moonshot-ai/remote-control';

import { createAuthTokenService, type IAuthTokenService } from './services/auth/authTokenService';
import { createCredentialValidator } from './services/auth/credentials';
import { resolvePasswordHash } from './services/auth/password';
import { createTokenStore } from './services/auth/tokenStore';

import { drainGlobalSearchDisposals, IGlobalSearchService } from './search/searchService';

export interface ServerHostIdentity extends KimiHostIdentity {
  readonly displayName?: string;
  readonly replyStyleGuide?: string;
}

export interface ServerStartOptions {
  readonly host?: string;
  readonly port?: number;
  readonly homeDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly pluginMarketplaceUrl?: string;
  readonly configPath?: string;
  readonly instancesDir?: string;
  readonly skipInstanceRegistry?: boolean;
  readonly logLevel?: ServerLogLevel;
  readonly logger?: ServerLogger;
  readonly debugEndpoints?: boolean;
  readonly bindClass?: 'lan' | 'public';
  readonly allowedHosts?: readonly string[];
  readonly corsOrigins?: readonly string[];
  readonly disableHostCheck?: boolean;
  readonly insecureNoTls?: boolean;
  readonly allowRemoteShutdown?: boolean;
  readonly authTokenService?: IAuthTokenService;
  readonly disableAuth?: boolean;
  readonly webTitle?: string;
  readonly rpcToken?: string;
  readonly seeds?: ScopeSeed;
  readonly features?: readonly ServiceClassRecipe[];
  readonly hostIdentity: ServerHostIdentity;
  readonly skillDirs?: readonly string[];
  readonly webAssetsDir?: string;
  readonly serverVersion?: string;
  readonly telemetry?: boolean;
  readonly socketPath?: string;
  readonly managedBy?: string;
  readonly managedIdleExitMs?: number;
  readonly runHostCommand?: HostCommandRunner;
  readonly deviceUpgradeTimeoutMs?: number;
  readonly feedbackProxy?: FeedbackProxyResolver;
}

export interface RunningServer {
  readonly app: FastifyInstance;
  readonly core: Scope;
  readonly connectionRegistry: IConnectionRegistry;
  readonly authTokenService: IAuthTokenService;
  readonly deviceManager: DeviceManager;
  readonly host: string;
  readonly port: number;
  close(): Promise<void>;
}

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 58627;

export async function startServer(opts: ServerStartOptions): Promise<RunningServer> {
  const host = opts.host ?? DEFAULT_HOST;
  const port = opts.port ?? DEFAULT_PORT;
  const homeDir = resolveKimiHome(opts.homeDir);
  const serverVersion = opts.serverVersion ?? getServerVersion();
  const idleReclaimMs = resolveSessionIdleReclaimMs(opts.env ?? process.env);
  const disableAuth = opts.disableAuth === true || opts.socketPath !== undefined;
  const exposureClass = classify(host, { bindClass: opts.bindClass });
  if (exposureClass !== 'loopback' && opts.insecureNoTls !== true) {
    throw new Error(
      `Refusing to bind ${host} (${exposureClass}) without TLS; terminate TLS at a reverse proxy or pass --insecure-no-tls.`,
    );
  }
  if (opts.webAssetsDir !== undefined) {
    await assertWebAssets(opts.webAssetsDir);
  }
  const enableShutdown = exposureClass === 'loopback' || opts.allowRemoteShutdown === true;
  const debugEndpoints = exposureClass === 'loopback' && opts.debugEndpoints === true;
  const logger = opts.logger ?? createServerLogger({ level: opts.logLevel ?? 'info' });
  const onUnhandledRejection = (reason: unknown): void => {
    logger.error(
      { err: reason instanceof Error ? reason : new Error(String(reason)) },
      'unhandledRejection',
    );
  };
  const onUncaughtException = (err: unknown): void => {
    logger.error(
      { err: err instanceof Error ? err : new Error(String(err)) },
      'uncaughtException',
    );
  };

  const configPath = resolveConfigPath({ homeDir, configPath: opts.configPath });
  let authTokenService: IAuthTokenService;
  let passwordConfigured = false;
  if (opts.authTokenService !== undefined) {
    authTokenService = opts.authTokenService;
  } else {
    const tokenStore = await createTokenStore(homeDir);
    const passwordHash = await resolvePasswordHash();
    passwordConfigured = passwordHash !== undefined;
    authTokenService = createAuthTokenService({ tokenStore, passwordHash });
  }
  const validateCredential = createCredentialValidator(authTokenService, opts.rpcToken);
  const registration: InstanceRegistration =
    opts.socketPath !== undefined || opts.skipInstanceRegistry === true
      ? { serverId: 'socket', update: async () => {}, release: async () => {} }
      : await createInstanceRegistry({
          instancesDir: opts.instancesDir ?? join(homeDir, 'server', 'instances'),
        }).register({
          pid: process.pid,
          host,
          port,
          startedAt: Date.now(),
          serverVersion,
          product: opts.hostIdentity.productName,
        });
  const authFailureLimiter =
    exposureClass === 'loopback' ? undefined : createAuthFailureLimiter({ logger });
  const logging = resolveLoggingConfig({ homeDir, env: process.env });
  const localDeviceId = createKimiDeviceId(homeDir);
  let boundPort = port;
  const localOriginHost = host.includes(':') ? `[${host}]` : host;
  const baseBootstrapEnv =
    opts.pluginMarketplaceUrl === undefined
      ? opts.env
      : {
          ...(opts.env ?? process.env),
          KIMI_CODE_PLUGIN_MARKETPLACE_URL: opts.pluginMarketplaceUrl,
        };
  const experimentalProfile =
    opts.hostIdentity.platform === 'kimi_code_desktop' ? 'desktop' : 'cli';
  const { app: core } = bootstrap(
    {
      homeDir,
      configPath,
      env: baseBootstrapEnv,
      clientIdentity: opts.hostIdentity,
      args: {
        requestHeaders: createKimiDefaultHeaders({ homeDir, ...opts.hostIdentity }),
        skillDirs: opts.skillDirs,
        displayName: opts.hostIdentity.displayName,
        replyStyleGuide: opts.hostIdentity.replyStyleGuide,
        uiCapabilities: [NOTIFY_USER_UI_CAPABILITY],
        surface: opts.hostIdentity.platform === 'kimi_code_desktop' ? 'desktop' : 'web',
        experimentalProfile,
      },
    },
    [...logSeed(logging), ...(opts.seeds ?? [])],
  );
  const featureManager = core.accessor.get(IFeatureManager);
  for (const feature of opts.features ?? []) featureManager.provideUnit(feature);
  const environments = core.accessor.get(IEnvironmentService);
  const legacyAcpBindingSubscription = core.accessor.get(ISessionManager).onDidCreateSession?.((event) => {
    const main = event.handle.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID);
    if (main === undefined) return;
    const binding = main.accessor.get(IAgentEnvironmentBindingService);
    const current = binding.current;
    if (current.environmentId !== `acp:${event.sessionId}` || environments.current(current.environmentId) !== undefined) return;
    binding.bind('local', current.cwd ?? event.handle.accessor.get(ISessionContext).cwd);
  });

  const readManagedOAuth = (): { key?: string; oauthHost?: string } | undefined =>
    core.accessor
      .get(IConfigService)
      .inspect<Record<string, { oauth?: { key: string; oauthHost?: string } }>>('providers')
      .userValue?.[KIMI_CODE_PROVIDER_NAME]?.oauth;
  const remoteControlManager = createRemoteControlManager({
    homeDir,
    localOrigin: () => `http://${localOriginHost}:${boundPort}`,
    localServerToken: () => authTokenService.getToken(),
    clientVersion: `${opts.hostIdentity.productName}/${opts.hostIdentity.version}`,
    urlSource: opts.hostIdentity.platform,
    configuredOAuthKey: () => readManagedOAuth()?.key,
    configuredOAuthHost: () => readManagedOAuth()?.oauthHost,
    stderr: {
      write: (text) => {
        logger.warn(String(text).trimEnd());
        return true;
      },
    },
  });
  const remoteControlDevices = new RemoteControlDeviceClient({
    homeDir,
    configuredOAuthKey: () => readManagedOAuth()?.key,
    configuredOAuthHost: () => readManagedOAuth()?.oauthHost,
    refreshToken: (oauthRef) => core.accessor.get(IOAuthToolkit).tokenProvider(undefined, oauthRef).getAccessToken(),
  });

  let telemetry: ServerTelemetry = {};
  if (opts.telemetry === true) {
    try {
      telemetry = await initializeServerTelemetry(core, homeDir);
    } catch (error) {
      logger.warn(
        { err: error instanceof Error ? error.message : String(error) },
        'telemetry initialization failed; continuing without telemetry',
      );
    }
  }

  if (exposureClass !== 'loopback') {
    logger.warn(
      { host, exposureClass },
      'binding non-loopback host without TLS — use a reverse proxy or tunnel in production',
    );
    if (!passwordConfigured) {
      logger.warn(
        { host, exposureClass },
        'binding non-loopback host with token-only auth (no KIMI_CODE_PASSWORD) — the bearer token printed in the startup banner is the only credential protecting this server',
      );
    }
  }
  const modelCatalogRefreshScheduler = new ModelCatalogRefreshScheduler(
    core.accessor.get(IProviderDiscoveryService),
    core.accessor.get(IConfigService),
    logger,
  );
  const sessionIdleReaper = new SessionIdleReaper(
    core.accessor.get(ISessionManager),
    logger,
    idleReclaimMs,
  );

  await core.accessor.get(IFlagService).ready;

  try {
    await core.accessor.get(IProjectService).list();
  } catch (error) {
    logger.warn(
      { err: error instanceof Error ? error.message : String(error) },
      'workspace catalog startup sync failed',
    );
  }

  try {
    await core.accessor.get(ISessionIndex).prepare();
  } catch (error) {
    logger.warn(
      { err: error instanceof Error ? error.message : String(error) },
      'session index prepare failed; falling back to on-demand reads',
    );
  }

  const worktrees = new SessionWorktreeService(core, { logger, dispatchHeld: heldPromptDispatcher(core) });
  try {
    await worktrees.recoverInterrupted();
  } catch (error) {
    logger.warn(
      { err: error instanceof Error ? error.message : String(error) },
      'interrupted worktree setups could not be settled',
    );
  }

  const app = Fastify({
    loggerInstance: logger,
    disableRequestLogging: true,
    genReqId: (req) => resolveRequestId(req.headers),
  }) as unknown as FastifyInstance;
  app.server.requestTimeout = 0;
  registerRequestLogging(app);
  app.setValidatorCompiler(() => () => true);
  app.setSerializerCompiler(() => (data) => JSON.stringify(data));
  installErrorHandler(app);
  const hostCheck = createHostCheck({
    boundHost: host,
    extra: [...parseAllowedHosts(process.env), ...(opts.allowedHosts ?? [])],
    disable: opts.disableHostCheck ?? isHostCheckDisabled(),
  });
  const allowedOrigins = opts.corsOrigins ?? parseCorsOrigins();
  app.addHook('onRequest', hostCheck.onRequest);
  app.addHook('onRequest', createOriginHook({ allowedOrigins }));
  if (!disableAuth) {
    app.addHook(
      'onRequest',
      createAuthHook(authTokenService, { limiter: authFailureLimiter, validateCredential }),
    );
  } else if (opts.disableAuth === true) {
    logger.warn(
      { host, exposureClass },
      'DANGEROUS: bearer-token auth is DISABLED (--dangerous-bypass-auth) — every REST and WebSocket route accepts unauthenticated requests',
    );
  }
  if (exposureClass !== 'loopback') {
    app.addHook('onSend', createSecurityHeadersHook({ tls: false }));
  }

  let rpcServer: { close(): Promise<void> } | undefined;
  let remoteEnvironmentProvider: { dispose(): Promise<void> } | undefined;

  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closing ??= closeServer();
    return closing;
  };
  const closeServer = async (): Promise<void> => {
    await rpcServer?.close();
    if (wssDebug !== undefined) {
      for (const client of wssDebug.clients) client.terminate();
    }
    configChangedPublisher.close();
    await remoteControlManager.close();
    await worktrees.close();
    await app.close();
    conversations.dispose();
    sessionRating.dispose();
    configWarningSubscription.dispose();
    pluginChangeSubscription.dispose();
    capabilityInstallSubscription.dispose();
    authFailureLimiter?.dispose();
    modelCatalogRefreshScheduler.dispose();
    if (deviceNotifyTimer !== undefined) {
      clearTimeout(deviceNotifyTimer);
      deviceNotifyTimer = undefined;
    }
    await managedIdleExit?.close();
    deviceManager.close();
    await sessionIdleReaper.close();
    try {
      await shutdownServerTelemetry(telemetry);
    } catch (error) {
      logger.warn(
        { err: error instanceof Error ? error.message : String(error) },
        'telemetry shutdown failed; continuing server cleanup',
      );
    }
    try {
      await drainSessionMetadataWrites();
      await core.accessor.get(ISessionIndexMirror).drain();
      await core.accessor.get(IMcpOAuthService).shutdown();
      const appendLogStore = core.accessor.get(IAppendLogStore);
      legacyAcpBindingSubscription?.dispose();
      await remoteEnvironmentProvider?.dispose();
      core.dispose();
      await core.instantiation.disposeAsync();
      await appendLogStore.drainRetirements();
      await drainSessionIndexMirror();
      await drainGlobalSearchDisposals();
      await drainQueryStoreDisposals();
      await drainSessionMetadataWrites();
      await drainLogCloses();
    } finally {
      try {
        await registration.release();
      } finally {
        process.off('unhandledRejection', onUnhandledRejection);
        process.off('uncaughtException', onUncaughtException);
      }
    }
  };

  const connectionRegistry = new ConnectionRegistry();
  let notifyDevices = (): void => {};
  let deviceNotifyTimer: ReturnType<typeof setTimeout> | undefined;
  const deviceManager = new DeviceManager(core, {
    relay: remoteControlDevices,
    localDeviceId,
    upgradeTimeoutMs: opts.deviceUpgradeTimeoutMs,
    onChange: () => notifyDevices(),
  });
  void migrateLegacyHosts(core.accessor.get(IConfigService)).catch((error: unknown) => {
    logger.warn({ err: error }, 'moving [hosts] into [devices] in the config file failed; SSH devices stay hidden until it succeeds');
  });
  const requestClose = (): void => {
    void close().catch((error: unknown) => logger.error({ err: error }, 'server close failed'));
  };
  const exitAfterUpgrade = (version: string): void => {
    connectionRegistry.closeAll(`Kimi Code ${version} is installed; this server is restarting`, SERVER_UPGRADED_CLOSE_CODE);
    setImmediate(requestClose);
  };
  const sessionManager = core.accessor.get(ISessionManager);
  const drainIdleSessions = async (): Promise<boolean> => {
    if (connectionRegistry.size() > 0) return false;
    await closeIdleSessions(sessionManager, 0);
    return connectionRegistry.size() === 0 && sessionManager.list().length === 0;
  };
  const managedIdleExit =
    opts.managedBy === undefined
      ? undefined
      : new ManagedIdleExit(
          sessionManager,
          connectionRegistry,
          opts.managedIdleExitMs ?? DEFAULT_MANAGED_IDLE_EXIT_MS,
          requestClose,
        );
  const systemUpgrade =
    opts.managedBy === 'ensure-daemon' && opts.runHostCommand !== undefined && managedIdleExit !== undefined
      ? new SystemUpgrade(
          opts.runHostCommand,
          serverVersion,
          (version) => managedIdleExit.exitWhenIdle(() => exitAfterUpgrade(version)),
          logger,
        )
      : undefined;
  const conversations = new ConversationService(core);
  const sessionRating = createServerSessionRating(core, { debugEndpoints, logger });
  core.accessor.get(IGlobalSearchService);
  const broadcaster = new SessionEventBroadcaster({
    core,
    logger,
    conversations,
    worktrees,
  });
  notifyDevices = () => {
    if (deviceNotifyTimer !== undefined) clearTimeout(deviceNotifyTimer);
    deviceNotifyTimer = setTimeout(() => {
      deviceNotifyTimer = undefined;
      broadcaster.publishDeviceChanged(deviceSnapshots(deviceManager));
    }, 10);
    deviceNotifyTimer.unref?.();
  };

  const uiPreferences = new UiPreferencesStore({
    docs: core.accessor.get(IAtomicDocumentStore),
    homeDir,
    publish: (event) => broadcaster.publishUiPreferencesChanged(event),
    onRecovered: (backupPath) =>
      logger.warn({ backupPath }, 'ui preferences file was corrupted; kept it as a backup and started over'),
  });

  const configService = core.accessor.get(IConfigService);
  const publishConfigWarnings = (diagnostics: readonly ConfigDiagnostic[]): void => {
    const warnings: ConfigWarningItem[] = diagnostics.map((diagnostic) =>
      diagnostic.domain === undefined
        ? { message: diagnostic.message }
        : { domain: diagnostic.domain, message: diagnostic.message },
    );
    core.accessor.get(IEventService).publish(new ConfigWarning({ payload: { warnings } }));
  };
  const configWarningSubscription = configService.onDidChangeDiagnostics(publishConfigWarnings);
  const configChangedPublisher = startConfigChangedPublisher(core);

  const pluginService = core.accessor.get(IPluginService);
  const pluginChangeSubscription = pluginService.onDidReload(() => {
    core.accessor.get(IEventService).publish(new PluginChanged({ payload: {} }));
  });
  const capabilityService = core.accessor.get(ICapabilityService);
  const capabilityInstallSubscription = capabilityService.onDidChangeInstall((change) => {
    core.accessor.get(IEventService).publish(
      new CapabilityChanged({
        payload: { capability_id: change.id, install: change.install },
      }),
    );
  });
  void configService.ready
    .then(() => {
      if (configService.diagnostics().length > 0) {
        publishConfigWarnings(configService.diagnostics());
      }
    })
    .catch(() => {
    });

  async function registerOpenApi(): Promise<void> {
    const { default: swagger } = await import('@fastify/swagger');
    await app.register(swagger, {
      openapi: {
        info: {
          title: 'Kimi Code Server API',
          description:
            'REST API for the Kimi Code local server. All JSON responses are wrapped in a uniform envelope `{ code, msg, data, request_id }`.',
          version: serverVersion,
        },
        tags: [
          { name: 'meta', description: 'Server metadata' },
          { name: 'auth', description: 'Auth readiness & login state' },
          { name: 'models', description: 'Configured model aliases' },
          { name: 'providers', description: 'Configured providers' },
          { name: 'sessions', description: 'Session lifecycle' },
          { name: 'workspaces', description: 'Workspace registry + folder picker' },
          { name: 'worktrees', description: 'Git worktrees for sessions' },
          { name: 'messages', description: 'Message history' },
          { name: 'search', description: 'Global message search' },
          { name: 'prompts', description: 'Prompt submission & abort' },
          { name: 'interactions', description: 'Approval and question responses' },
          { name: 'tools', description: 'Tool listing' },
          { name: 'mcp', description: 'MCP server registry & OAuth management' },
          { name: 'tasks', description: 'Task management' },
          { name: 'fs', description: 'Filesystem operations' },
          { name: 'files', description: 'File upload & download' },
          { name: 'remote-control', description: 'Remote Control tunnel' },
        ],
      },
      transformObject: (documentObject) => {
        if (!('openapiObject' in documentObject)) {
          return documentObject.swaggerObject;
        }
        return transformOpenApiDocument(documentObject.openapiObject as Record<string, unknown>);
      },
    });
  }

  const wssV1 = registerWsV1(core, {
    registry: connectionRegistry,
    broadcaster,
  });
  const wssDebug = debugEndpoints ? registerWsDebug() : undefined;

  const handleUpgrade = async (
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): Promise<void> => {
    const url = req.url ?? '';
    const isV1 = url === WS_PATH_V1 || url.startsWith(`${WS_PATH_V1}?`);
    const isDebug = url === WS_DEBUG_PATH || url.startsWith(`${WS_DEBUG_PATH}?`);
    const wss = isV1 ? wssV1 : isDebug ? wssDebug : undefined;
    const deviceProxyTarget = matchDeviceProxyPath(url);
    if (wss === undefined && deviceProxyTarget === undefined) {
      socket.destroy();
      return;
    }

    if (!hostCheck.isAllowed(req.headers.host)) {
      logger.warn(
        { remoteAddress: req.socket.remoteAddress, path: url, reason: 'host_not_allowed' },
        'ws upgrade rejected',
      );
      (socket as Socket).write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      (socket as Socket).destroy();
      return;
    }
    if (!isOriginAllowed(req.headers.origin, req.headers.host, allowedOrigins)) {
      logger.warn(
        { remoteAddress: req.socket.remoteAddress, path: url, reason: 'origin_not_allowed' },
        'ws upgrade rejected',
      );
      (socket as Socket).write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      (socket as Socket).destroy();
      return;
    }

    if (!disableAuth) {
      const authHeader = req.headers.authorization;
      const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice('Bearer '.length) : null;
      const protocolToken = extractWsBearerToken(req.headers['sec-websocket-protocol']);
      const candidate = bearerToken !== null && bearerToken.length > 0 ? bearerToken : protocolToken;
      let ok = false;
      if (candidate !== null) {
        try {
          ok = await validateCredential(candidate);
        } catch (error) {
          logger.warn(
            {
              err: error,
              remoteAddress: req.socket.remoteAddress,
              path: url,
              reason: 'credential_validation_error',
            },
            'ws upgrade rejected',
          );
          ok = false;
        }
      }
      if (!ok) {
        logger.warn(
          {
            remoteAddress: req.socket.remoteAddress,
            path: url,
            reason: candidate === null ? 'missing_credential' : 'invalid_credential',
          },
          'ws upgrade rejected',
        );
        (socket as Socket).write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        (socket as Socket).destroy();
        return;
      }
    }

    (socket as Socket).setNoDelay(true);
    if (wss === undefined) {
      await proxyDeviceWebSocket(deviceManager, deviceProxyTarget!, req, socket, head);
      return;
    }
    if (isV1) deviceManager.activate();
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  };
  app.server.on('upgrade', (req, socket, head) => {
    void handleUpgrade(req, socket, head).catch((error: unknown) =>
      logger.error({ err: error }, 'ws upgrade handler failed'),
    );
  });

  app.addHook('onClose', async () => {
    connectionRegistry.closeAll('server shutting down');
    wssV1.close();
    wssDebug?.close();
    await broadcaster.close();
  });

  try {
    remoteEnvironmentProvider = await environments.addProvider(
      new RemoteEnvironmentProviderFactory({
        clientVersion: serverVersion,
      }),
    );

    await registerOpenApi();

    await registerApiV1Routes(app, core, {
      serverId: registration.serverId,
      serverVersion,
      hostIdentity: opts.hostIdentity,
      deviceId: localDeviceId,
      debugEndpoints,
      enableShutdown,
      remoteControl: {
        service: remoteControlManager,
        devices: remoteControlDevices,
        homeDir,
        staticEnableError:
          opts.socketPath !== undefined
            ? 'Remote Control requires a TCP listener.'
            : exposureClass !== 'loopback'
              ? 'Remote Control requires a loopback host.'
              : opts.disableAuth === true
                ? 'Remote Control cannot be combined with --dangerous-bypass-auth.'
                : undefined,
      },
      onShutdown: requestClose,
      drainIdleSessions,
      deviceManager,
      conversations,
      worktrees,
      sessionRating,
      uiPreferences,
      dangerousBypassAuth: opts.disableAuth === true,
      managedDevice: opts.managedBy === 'ensure-daemon',
      systemUpgrade,
      webTitle: opts.webTitle,
      feedbackProxy: opts.feedbackProxy,
    });

    registerDeviceProxyRoutes(
      app,
      deviceManager,
      encodeClientIdentityHeader(core.accessor.get(IClientIdentity)),
    );

    app.get('/asyncapi.json', async (_req, reply) => {
      return reply
        .type('application/json')
        .send(createAsyncApiDocument({ version: serverVersion, serverHost: host }));
    });

    app.get('/openapi.json', async (_req, reply) => {
      const openApiDocument = (app as unknown as { swagger(): unknown }).swagger();
      return reply.type('application/json').send(openApiDocument);
    });

    if (opts.webAssetsDir !== undefined) {
      registerWebAssetRoutes(app, opts.webAssetsDir);
    }

    if (opts.socketPath !== undefined) {
      await app.ready();
      rpcServer = await startUnixRpcServer(opts.socketPath, { app, wssV1, wssDebug });
      boundPort = 0;
    } else {
      await listenWithPortRetry({
        listen: (h, p) => app.listen({ host: h, port: p }),
        host,
        port,
        logger,
      });
      const address = app.server.address();
      boundPort = typeof address === 'object' && address !== null ? address.port : port;
      await registration.update({ port: boundPort });
    }
  } catch (error) {
    try {
      await close();
    } catch {
    }
    throw error;
  }

  void modelCatalogRefreshScheduler.start().catch((error) => {
    logger.warn(
      { err: error instanceof Error ? error.message : String(error) },
      'provider-model catalog auto-refresh failed to start',
    );
  });
  sessionIdleReaper.start();
  managedIdleExit?.start();

  process.on('unhandledRejection', onUnhandledRejection);
  process.on('uncaughtException', onUncaughtException);

  return { app, core, connectionRegistry, authTokenService, deviceManager, host, port: boundPort, close };
}

export const PORT_RETRY_LIMIT = 100;

export interface ListenWithPortRetryOptions {
  readonly listen: (host: string, port: number) => Promise<string>;
  readonly host: string;
  readonly port: number;
  readonly logger: ServerLogger;
  readonly maxRetries?: number;
}

export async function listenWithPortRetry(
  opts: ListenWithPortRetryOptions,
): Promise<{ address: string; port: number }> {
  if (opts.port === 0) {
    const address = await opts.listen(opts.host, 0);
    return { address, port: 0 };
  }

  const maxRetries = opts.maxRetries ?? PORT_RETRY_LIMIT;
  let port = opts.port;
  for (let attempt = 0; ; attempt++) {
    try {
      const address = await opts.listen(opts.host, port);
      if (port !== opts.port) {
        opts.logger.warn(
          { requestedPort: opts.port, port, host: opts.host },
          'requested port was busy; server bound to a higher port',
        );
      }
      return { address, port };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EADDRINUSE' || attempt >= maxRetries || port >= 65535) {
        throw error;
      }
      const next = port + 1;
      opts.logger.warn(
        { host: opts.host, port, next },
        'port in use by another process, trying next port',
      );
      port = next;
    }
  }
}
