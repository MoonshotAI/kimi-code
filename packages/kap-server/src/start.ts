import type { IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';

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
  IMcpOAuthService,
  IAgentEnvironmentBindingService,
  IAgentLifecycleService,
  ISessionContext,
  type ISuperAgentService,
  MAIN_AGENT_ID,
  IProviderDiscoveryService,
  ISessionIndex,
  ISessionIndexMirror,
  ISessionManager,
  ICapabilityService,
  IPluginService,
  IEnvironmentService,
  IProjectService,
  NOTIFY_USER_UI_CAPABILITY,
  PluginChanged,
  logSeed,
  resolveConfigPath,
  resolveKimiHome,
  resolveLoggingConfig,
  type ServiceClassRecipe,
  type Scope,
  type ScopeSeed,
} from '@moonshot-ai/agent-core-v2';
import { RemoteEnvironmentProviderFactory } from '@moonshot-ai/agent-core-v2/remote';
import {
  createKimiDefaultHeaders,
  KIMI_CODE_PROVIDER_NAME,
  type KimiHostIdentity,
} from '@moonshot-ai/kimi-code-oauth';
import { createRemoteControlManager, RemoteControlDeviceClient } from '@moonshot-ai/remote-control';
import Fastify, { LogController, type FastifyInstance } from 'fastify';

import { installErrorHandler } from './error-handler';
import { createInstanceRegistry, type InstanceRegistration } from './instanceRegistry';
import { createAuthHook, defaultIsBypassed } from './middleware/auth';
import { createHostCheck, isHostCheckDisabled, parseAllowedHosts } from './middleware/hostnames';
import { createOriginHook, isOriginAllowed, parseCorsOrigins } from './middleware/origin';
import { createAuthFailureLimiter } from './middleware/rateLimit';
import { createSecurityHeadersHook } from './middleware/securityHeaders';
import { transformOpenApiDocument } from './openapi/transforms';
import { createAsyncApiDocument } from './protocol/asyncapi';
import { resolveRequestId } from './request-id';
import { registerRequestLogging } from './requestLogging';
import { FEISHU_EVENTS_PATH } from './routes/feishu';
import { registerApiV1Routes } from './routes/registerApiV1Routes';
import type { RemoteControlTimings } from './routes/remoteControl';
import {
  resolveSuperAgentService,
  startSuperAgentInBackground,
} from './routes/superagent';
import { assertWebAssets, registerWebAssetRoutes } from './routes/webAssets';
import { drainGlobalSearchDisposals } from './search/searchService';
import { classify } from './security/bindClassify';
import { createAuthTokenService, type IAuthTokenService } from './services/auth/authTokenService';
import { createCredentialValidator } from './services/auth/credentials';
import { resolvePasswordHash } from './services/auth/password';
import { createTokenStore } from './services/auth/tokenStore';
import { startConfigChangedPublisher } from './services/config/configChangedPublisher';
import { ConversationService } from './services/conversation/conversationService';
import { GuiStoreService } from './services/guiStore/guiStoreService';
import { ModelCatalogRefreshScheduler } from './services/modelCatalog/modelCatalogRefreshScheduler';
import { DEFAULT_MANAGED_IDLE_EXIT_MS, ManagedIdleExit } from './services/managedIdleExit';
import {
  createServerLogger,
  type ServerLogger,
  type ServerLogLevel,
} from './services/pinoLoggerService';

import {
  ConnectionRegistry,
  type IConnectionRegistry,
} from './transport/ws/connectionRegistry';
import { extractWsBearerToken } from './transport/ws/bearerProtocol';
import { SessionEventBroadcaster, toConfigWarningItems } from './transport/ws/v1/sessionEventBroadcaster';
import { registerWsV1, WS_PATH as WS_PATH_V1 } from './transport/ws/v1/registerWsV1';
import { registerWsDebug, WS_DEBUG_PATH } from './transport/ws/debug/registerWsDebug';
import { startUnixRpcServer } from './transport/stdioRpc';
import { getServerVersion } from './version';
import {
  SessionIdleReaper,
  closeIdleSessions,
  resolveSessionIdleReclaimMs,
} from './services/sessionIdleReaper';
import { createServerSessionRating } from './services/sessionRating';
import {
  initializeServerTelemetry,
  type ServerTelemetry,
  shutdownServerTelemetry,
} from './services/telemetry';
import { TranscriptService } from './services/transcript/transcriptService';
import type { FeedbackProxyResolver } from './services/feedback/feedbackService';import { HostBridgeManager, hostSnapshots } from './services/hosts/hostBridgeManager';
import { UiPreferencesStore } from './services/uiPreferences/uiPreferencesStore';
import { IAtomicDocumentStore } from '@moonshot-ai/agent-core-v2/persistence/interface/atomicDocumentStore';
import {
  matchHostProxyPath,
  proxyHostWebSocket,
  registerHostProxyRoutes,
} from './services/hosts/hostProxy';
import {
  registerWsSuperagent,
  WS_SUPERAGENT_PATH,
} from './transport/ws/superagent/registerWsSuperagent';
import type { PluginNodeRunner } from '@moonshot-ai/agent-core-v2/app/bootstrap/bootstrap';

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
  readonly logLevel?: ServerLogLevel;
  readonly logger?: ServerLogger;
  readonly debugEndpoints?: boolean;
  readonly bindClass?: 'lan' | 'public';
  readonly allowedHosts?: readonly string[];
  readonly corsOrigins?: readonly string[];
  readonly disableHostCheck?: boolean;
  readonly insecureNoTls?: boolean;
  readonly allowRemoteShutdown?: boolean;
  readonly socketPath?: string;
  readonly managedBy?: string;
  readonly authTokenService?: IAuthTokenService;
  readonly skipInstanceRegistry?: boolean;
  readonly disableAuth?: boolean;
  readonly webTitle?: string;
  readonly rpcToken?: string;
  readonly seeds?: ScopeSeed;
  readonly features?: readonly ServiceClassRecipe[];
  readonly hostIdentity: ServerHostIdentity;
  readonly pluginNodeRunner?: PluginNodeRunner;
  readonly skillDirs?: readonly string[];
  readonly webAssetsDir?: string;
  readonly serverVersion?: string;
  readonly telemetry?: boolean;
  readonly managedIdleExitMs?: number;
  readonly superagentWs?: { readonly intervalMs?: number };
  readonly remoteControlTimings?: RemoteControlTimings;
  readonly feedbackProxy?: FeedbackProxyResolver;}

export interface RunningServer {
  readonly app: FastifyInstance;
  readonly core: Scope;
  readonly hostBridges: HostBridgeManager;
  readonly connectionRegistry: IConnectionRegistry;
  readonly authTokenService: IAuthTokenService;
  readonly host: string;
  readonly port: number;
  close(): Promise<void>;
}

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 58627;
const FEISHU_EVENTS_URL = `/api/v1${FEISHU_EVENTS_PATH}`;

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
  if (debugEndpoints && opts.disableAuth === true) {
    throw new Error(
      'Refusing to enable debug endpoints together with --dangerous-bypass-auth: the debug service dispatcher can invoke any scoped service method and must stay behind bearer auth.',
    );
  }
  const logger = opts.logger ?? createServerLogger({ level: opts.logLevel ?? 'info' });
  const onUnhandledRejection = (reason: unknown): void => {
    logger.error(
      { err: reason instanceof Error ? reason : new Error(String(reason)) },
      'unhandledRejection',
    );
  };
  const onUncaughtException = (err: unknown): void => {
    logger.error({ err: err instanceof Error ? err : new Error(String(err)) }, 'uncaughtException');
  };
  const authFailureLimiter =
    exposureClass === 'loopback' ? undefined : createAuthFailureLimiter({ logger });

  const configPath = resolveConfigPath({ homeDir, configPath: opts.configPath });
  const guiStore = new GuiStoreService(homeDir, logger);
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
    opts.socketPath !== undefined
      ? { serverId: 'socket', update: async () => {}, release: async () => {} }
      : opts.skipInstanceRegistry === true
        ? { serverId: 'skipped', update: async () => {}, release: async () => {} }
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
  const logging = resolveLoggingConfig({ homeDir, env: process.env });
  let boundPort = port;
  const localOriginHost = host.includes(':') ? `[${host}]` : host;
  const { app: core } = bootstrap(
    {
      homeDir,
      configPath,
      env:
        opts.pluginMarketplaceUrl === undefined
          ? opts.env
          : {
              ...(opts.env ?? process.env),
              KIMI_CODE_PLUGIN_MARKETPLACE_URL: opts.pluginMarketplaceUrl,
            },
      clientIdentity: opts.hostIdentity,
      args: {
        requestHeaders: createKimiDefaultHeaders({ homeDir, ...opts.hostIdentity }),
        skillDirs: opts.skillDirs,
        displayName: opts.hostIdentity.displayName,
        replyStyleGuide: opts.hostIdentity.replyStyleGuide,
        uiCapabilities: [NOTIFY_USER_UI_CAPABILITY],
        pluginNodeRunner: opts.pluginNodeRunner,
      },
    },
    [...logSeed(logging), ...(opts.seeds ?? [])],
  );
  const featureManager = core.accessor.get(IFeatureManager);
  for (const feature of opts.features ?? []) featureManager.provideUnit(feature);
  const environments = core.accessor.get(IEnvironmentService);
  const legacyAcpBindingSubscription = core.accessor
    .get(ISessionManager)
    .onDidCreateSession?.((event) => {
      const main = event.handle.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID);
      if (main === undefined) return;
      const binding = main.accessor.get(IAgentEnvironmentBindingService);
      const current = binding.current;
      if (
        current.environmentId !== `acp:${event.sessionId}` ||
        environments.current(current.environmentId) !== undefined
      ) {
        return;
      }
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
      write: (text: unknown) => {
        logger.warn(String(text).trimEnd());
        return true;
      },
    },
  });
  const remoteControlDevices = new RemoteControlDeviceClient({
    homeDir,
    configuredOAuthKey: () => readManagedOAuth()?.key,
    configuredOAuthHost: () => readManagedOAuth()?.oauthHost,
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

  const app = Fastify({
    loggerInstance: logger,
    logController: new LogController({ disableRequestLogging: true }),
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
      createAuthHook(authTokenService, {
        limiter: authFailureLimiter,
        validateCredential,
        isBypassed: (req) =>
          (req.method === 'POST' && req.url.split('?', 1)[0] === FEISHU_EVENTS_URL) ||
          defaultIsBypassed(req),
      }),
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

  let remoteEnvironmentProvider: { dispose(): Promise<void> } | undefined;
  let rpcServer: { close(): Promise<void> } | undefined;
  let superAgentService: ISuperAgentService | undefined;
  let superAgentStart: Promise<void> | undefined;
  const close = async (): Promise<void> => {
    await rpcServer?.close();
    if (wssDebug !== undefined) {
      for (const client of wssDebug.clients) client.terminate();
    }
    configChangedPublisher.close();
    await remoteControlManager.close();
    await app.close();
    if (superAgentService !== undefined) {
      try {
        await superAgentStart;
        await superAgentService.stop();
      } catch (error) {
        logger.warn(
          { err: error instanceof Error ? error.message : String(error) },
          'superagent shutdown failed; continuing server cleanup',
        );
      }
    }
    sessionRating.dispose();
    configWarningSubscription.dispose();
    pluginChangeSubscription.dispose();
    capabilityInstallSubscription.dispose();
    authFailureLimiter?.dispose();
    modelCatalogRefreshScheduler.dispose();
    if (hostNotifyTimer !== undefined) {
      clearTimeout(hostNotifyTimer);
      hostNotifyTimer = undefined;
    }
    await managedIdleExit?.close();
    hostBridges.close();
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
  let notifyHosts = (): void => {};
  let hostNotifyTimer: ReturnType<typeof setTimeout> | undefined;
  const hostBridges = new HostBridgeManager(core, () => notifyHosts());
  const requestClose = (): void => {
    void close().catch((error: unknown) => logger.error({ err: error }, 'server close failed'));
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
  const transcriptService = new TranscriptService({ homeDir, core, logger });
  const conversations = new ConversationService(core);
  const sessionRating = createServerSessionRating(core, { debugEndpoints, logger });
  const broadcaster = new SessionEventBroadcaster({
    core,
    logger,
    transcriptService,
    conversations,
  });
  notifyHosts = () => {
    if (hostNotifyTimer !== undefined) clearTimeout(hostNotifyTimer);
    hostNotifyTimer = setTimeout(() => {
      hostNotifyTimer = undefined;
      broadcaster.publishHostChanged(hostSnapshots(hostBridges));
    }, 10);
    hostNotifyTimer.unref?.();
  };

  const uiPreferences = new UiPreferencesStore({
    docs: core.accessor.get(IAtomicDocumentStore),
    homeDir,
    publish: (event) => {
      broadcaster.publishUiPreferencesChanged(event);
    },
    onRecovered: (backupPath) => {
      logger.warn({ backupPath }, 'ui preferences file was corrupted; kept it as a backup and started over');
    },
  });

  const configService = core.accessor.get(IConfigService);
  const configWarningSubscription = configService.onDidChangeDiagnostics((diagnostics) => {
    core.accessor
      .get(IEventService)
      .publish(new ConfigWarning({ payload: { warnings: toConfigWarningItems(diagnostics) } }));
  });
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
          { name: 'messages', description: 'Message history' },
          { name: 'search', description: 'Global message search' },
          { name: 'transcript', description: 'Turn-granular session transcript' },
          { name: 'prompts', description: 'Prompt submission & abort' },
          { name: 'interactions', description: 'Approval and question responses' },
          { name: 'tools', description: 'Tool listing' },
          { name: 'mcp', description: 'MCP server registry & OAuth management' },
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

  try {
    remoteEnvironmentProvider = await environments.addProvider(
      new RemoteEnvironmentProviderFactory({
        clientVersion: serverVersion,
      }),
    );

    await registerOpenApi();

    await registerApiV1Routes(app, core, {
    serverVersion,
    hostIdentity: opts.hostIdentity,
    debugEndpoints,
    enableShutdown,
    guiStore,
    remoteControl: {
      service: remoteControlManager,
      devices: remoteControlDevices,
      homeDir,
      timings: opts.remoteControlTimings,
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
    connectionRegistry,
    broadcaster,
    conversations,
    transcriptService,
    hosts: hostBridges,
    sessionRating,
    uiPreferences,
    feedbackProxy: opts.feedbackProxy,
    dangerousBypassAuth: opts.disableAuth === true,
    managedHost: opts.managedBy === 'ensure-daemon',
    webTitle: opts.webTitle,
    });
  } catch (error) {
    await registration.release();
    core.dispose();
    await core.instantiation.disposeAsync();
    throw error;
  }

  const wssV1 = registerWsV1(core, {
    registry: connectionRegistry,
    broadcaster,
    logger,
  });
  const wssSuperagent = registerWsSuperagent(core, {
    logger,
    registry: connectionRegistry,
    intervalMs: opts.superagentWs?.intervalMs,
  });
  const wssDebug = debugEndpoints ? registerWsDebug() : undefined;

  const handleUpgrade = async (
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): Promise<void> => {
    const url = req.url ?? '';
    const isV1 = url === WS_PATH_V1 || url.startsWith(`${WS_PATH_V1}?`);
    const isSuperagent =
      url === WS_SUPERAGENT_PATH || url.startsWith(`${WS_SUPERAGENT_PATH}?`);
    const isDebug = url === WS_DEBUG_PATH || url.startsWith(`${WS_DEBUG_PATH}?`);
    const wss = isV1
      ? wssV1
      : isSuperagent
        ? wssSuperagent
        : isDebug
          ? wssDebug
          : undefined;
    const hostProxyTarget = matchHostProxyPath(url);
    if (wss === undefined && hostProxyTarget === undefined) {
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

    if (opts.disableAuth !== true) {
      const remoteAddress = req.socket.remoteAddress ?? '';
      if (authFailureLimiter?.isBanned(remoteAddress) === true) {
        logger.warn(
          { remoteAddress, path: url, reason: 'rate_limited' },
          'ws upgrade rejected',
        );
        (socket as Socket).write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
        (socket as Socket).destroy();
        return;
      }
      const authHeader = req.headers.authorization;
      const bearerToken = authHeader?.startsWith('Bearer ')
        ? authHeader.slice('Bearer '.length)
        : null;
      const protocolToken = extractWsBearerToken(req.headers['sec-websocket-protocol']);
      const candidate =
        bearerToken !== null && bearerToken.length > 0 ? bearerToken : protocolToken;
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
        authFailureLimiter?.recordFailure(remoteAddress);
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
      await proxyHostWebSocket(hostBridges, hostProxyTarget!, req, socket, head);
      return;
    }
    if (isV1) hostBridges.activate();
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
    for (const client of wssSuperagent.clients) client.terminate();
    wssSuperagent.close();
    await broadcaster.close();
  });

  registerHostProxyRoutes(app, hostBridges);
  app.get('/asyncapi.json', async (_req, reply) => {
    return reply
      .type('application/json')
      .send(createAsyncApiDocument({ version: serverVersion, serverHost: host }));
  });

  app.get('/openapi.json', async (_req, reply) => {
    const openApiDocument = (app as unknown as { swagger(): unknown }).swagger();
    return reply.type('application/json').send(openApiDocument);
  });

  try {
    if (opts.webAssetsDir !== undefined) {
      registerWebAssetRoutes(app, opts.webAssetsDir);
    }
    if (opts.socketPath !== undefined) {
      await app.ready();
      rpcServer = await startUnixRpcServer(opts.socketPath, {
        app,
        wssV1,
        wssSuperagent,
        wssDebug,
      });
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
    } catch {}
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

  try {
    superAgentService = resolveSuperAgentService(core);
  } catch (error) {
    logger.warn(
      { err: error instanceof Error ? error.message : String(error) },
      'superagent service resolution failed; continuing without superagent',
    );
  }
  if (superAgentService !== undefined) {
    superAgentStart = startSuperAgentInBackground(superAgentService, logger);
  }

  process.on('unhandledRejection', onUnhandledRejection);
  process.on('uncaughtException', onUncaughtException);

  return {
    app,
    core,
    hostBridges,
    connectionRegistry,
    authTokenService,
    host,
    port: boundPort,
    close,
  };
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
