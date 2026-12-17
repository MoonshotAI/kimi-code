import {
  applyPrintModeConfigDefaults,
  bootstrap,
  CapabilityChanged,
  ConfigWarning,
  drainLogCloses,
  drainQueryStoreDisposals,
  drainSessionIndexMirror,
  drainSessionMetadataWrites,
  IAgentLifecycleService,
  IAppendLogStore,
  ICapabilityService,
  IConfigService,
  IEventDispatcher,
  IEventService,
  IFlagService,
  IMcpOAuthService,
  IPluginService,
  IProjectService,
  ISessionIndex,
  ISessionIndexMirror,
  ISessionManager,
  logSeed,
  NOTIFY_USER_UI_CAPABILITY,
  PluginChanged,
  resolveConfigPath,
  resolveKimiHome,
  resolveLoggingConfig,
  type ClientKind,
  type HostUiCapability,
} from '@moonshot-ai/agent-core-v2';
import { IAtomicDocumentStore } from '@moonshot-ai/agent-core-v2/persistence/interface/atomicDocumentStore';
import { createKimiDefaultHeaders } from '@moonshot-ai/kimi-code-account';
import Fastify, { type FastifyInstance } from 'fastify';

import type { Envelope } from './envelope';
import { installErrorHandler } from './error-handler';
import { withOpenApiSchemasDisabled } from './middleware/defineRoute';
import { resolveRequestId } from './request-id';
import { heldPromptDispatcher } from './routes/heldPromptDispatcher';
import { registerApiV1Routes } from './routes/registerApiV1Routes';
import { startConfigChangedPublisher } from './services/config/configChangedPublisher';
import { ConversationService } from './services/conversation/conversationService';
import { HostBridgeManager } from './services/hosts/hostBridgeManager';
import { createServerLogger } from './services/pinoLoggerService';
import { createServerSessionRating } from './services/sessionRating';
import { UiPreferencesStore } from './services/uiPreferences/uiPreferencesStore';
import { SessionWorktreeService } from './services/worktrees/sessionWorktreeService';
import type { ServerHostIdentity } from './start';
import { connectInMemoryWs, type InMemoryKapClientSocket } from './transport/inMemoryWs';
import { ConnectionRegistry } from './transport/ws/connectionRegistry';
import { registerWsV1 } from './transport/ws/v1/registerWsV1';
import {
  SessionEventBroadcaster,
  toConfigWarningItems,
} from './transport/ws/v1/sessionEventBroadcaster';
import { getServerVersion } from './version';

export type InProcessHttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface InProcessServerOptions {
  readonly homeDir?: string;
  readonly configPath?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly hostIdentity: ServerHostIdentity;
  readonly clientKind?: ClientKind;
  readonly surface?: 'tui' | 'web' | 'desktop';
  readonly nonInteractive?: boolean;
  readonly uiCapabilities?: readonly HostUiCapability[];
  readonly skillDirs?: readonly string[];
  readonly agentFiles?: readonly string[];
  readonly serverVersion?: string;
  readonly onStage?: (label: string) => void;
}

export interface InProcessKapServer {
  readonly homeDir: string;
  request<T = unknown>(
    method: InProcessHttpMethod,
    path: string,
    body?: unknown,
    headers?: Readonly<Record<string, string>>,
  ): Promise<Envelope<T>>;
  connectWs(): InMemoryKapClientSocket;
  close(): Promise<void>;
}

export async function startInProcessServer(
  opts: InProcessServerOptions,
): Promise<InProcessKapServer> {
  const stage = opts.onStage ?? (() => {});
  stage('kap:init:begin');

  const homeDir = resolveKimiHome(opts.homeDir);
  const configPath = resolveConfigPath({ homeDir, configPath: opts.configPath });
  const serverVersion = opts.serverVersion ?? getServerVersion();
  const logger = createServerLogger({ level: 'silent' });
  const logging = resolveLoggingConfig({ homeDir, env: opts.env ?? process.env });
  const surface = opts.surface ?? 'tui';
  const experimentalProfile = surface === 'desktop' ? 'desktop' : 'cli';

  stage('kap:bootstrap:begin');
  const { app: core } = bootstrap(
    {
      homeDir,
      configPath,
      env: opts.env,
      clientIdentity: opts.hostIdentity,
      args: {
        requestHeaders: createKimiDefaultHeaders({ homeDir, ...opts.hostIdentity }),
        skillDirs: opts.skillDirs,
        agentFiles: opts.agentFiles,
        nonInteractive: opts.nonInteractive,
        displayName: opts.hostIdentity.displayName,
        replyStyleGuide: opts.hostIdentity.replyStyleGuide,
        uiCapabilities: opts.uiCapabilities ?? [NOTIFY_USER_UI_CAPABILITY],
        surface,
        experimentalProfile,
        clientKind: opts.clientKind,
      },
    },
    logSeed(logging),
  );
  stage('kap:bootstrap:end');

  const configService = core.accessor.get(IConfigService);
  await Promise.all([
    core.accessor.get(IFlagService).ready,
    opts.nonInteractive === true ? configService.ready : Promise.resolve(),
  ]);
  if (opts.nonInteractive === true) {
    await applyPrintModeConfigDefaults(configService);
  }
  stage('kap:flags:ready');

  const eagerStartup = (opts.env ?? process.env)['KIMI_CLI_KAP_EAGER_PREPARE'] === '1';
  if (eagerStartup) {
    stage('kap:eager:projects:begin');
    await core.accessor.get(IProjectService).list().catch(() => {});
    stage('kap:eager:projects:end');
    stage('kap:eager:session-index:begin');
    await core.accessor.get(ISessionIndex).prepare({ deadlineMs: 3000 }).catch(() => {});
    stage('kap:eager:session-index:end');
  }

  const connectionRegistry = new ConnectionRegistry();
  const hostBridges = new HostBridgeManager(core, () => {});
  const conversations = new ConversationService(core);
  const sessionRating = createServerSessionRating(core, logger);
  const worktrees = new SessionWorktreeService(core, {
    logger,
    dispatchHeld: heldPromptDispatcher(core),
  });
  if (eagerStartup) {
    stage('kap:eager:worktrees:begin');
    await worktrees.recoverInterrupted().catch(() => {});
    stage('kap:eager:worktrees:end');
  }
  const broadcaster = new SessionEventBroadcaster({
    core,
    logger,
    conversations,
    worktrees,
  });
  const uiPreferences = new UiPreferencesStore({
    docs: core.accessor.get(IAtomicDocumentStore),
    homeDir,
    publish: (event) => broadcaster.publishUiPreferencesChanged(event),
  });

  const configWarningSubscription = configService.onDidChangeDiagnostics((diagnostics) => {
    core.accessor
      .get(IEventService)
      .publish(new ConfigWarning({ payload: { warnings: toConfigWarningItems(diagnostics) } }));
  });
  const configChangedPublisher = startConfigChangedPublisher(core);
  const pluginChangeSubscription = core.accessor.get(IPluginService).onDidReload(() => {
    core.accessor.get(IEventService).publish(new PluginChanged({ payload: {} }));
  });
  const capabilityInstallSubscription = core.accessor
    .get(ICapabilityService)
    .onDidChangeInstall((change) => {
      core.accessor.get(IEventService).publish(
        new CapabilityChanged({
          payload: { capability_id: change.id, install: change.install },
        }),
      );
    });

  stage('kap:fastify:create');
  const app = Fastify({
    loggerInstance: logger,
    disableRequestLogging: true,
    routerOptions: { maxParamLength: 256 },
    genReqId: (req) => resolveRequestId(req.headers),
  }) as unknown as FastifyInstance;
  app.setValidatorCompiler(() => () => true);
  app.setSerializerCompiler(() => (data) => JSON.stringify(data));
  installErrorHandler(app);
  if (eagerStartup) {
    stage('kap:eager:swagger:begin');
    const { default: swagger } = await import('@fastify/swagger');
    await app.register(swagger, {
      openapi: { info: { title: 'Kimi Code Server API', version: serverVersion } },
    });
    stage('kap:eager:swagger:end');
  }

  const wssV1 = registerWsV1(core, {
    registry: connectionRegistry,
    broadcaster,
    flushIntervalMs: 4,
    heartbeatIntervalMs: 60_000,
  });

  const sessionIndexMirror = core.accessor.get(ISessionIndexMirror);
  const mcpOAuth = core.accessor.get(IMcpOAuthService);
  const appendLogStore = core.accessor.get(IAppendLogStore);
  const sessionManager = core.accessor.get(ISessionManager);

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    const liveSessions = sessionManager.list();
    await Promise.allSettled(
      liveSessions.flatMap((session) => {
        const agents = session.accessor.get(IAgentLifecycleService);
        return agents.list().flatMap((agentInfo) => {
          const handle = agents.handleOf(agentInfo.agentId);
          if (handle === undefined) return [];
          try {
            return [handle.accessor.get(IEventDispatcher).flush()];
          } catch {
            return [];
          }
        });
      }),
    );
    connectionRegistry.closeAll('in-process server shutting down');
    wssV1.close();
    configChangedPublisher.close();
    await worktrees.close();
    await app.close();
    await broadcaster.close();
    conversations.dispose();
    sessionRating.dispose();
    configWarningSubscription.dispose();
    pluginChangeSubscription.dispose();
    capabilityInstallSubscription.dispose();
    hostBridges.close();
    await drainSessionMetadataWrites();
    await sessionIndexMirror.drain();
    await mcpOAuth.shutdown();
    core.dispose();
    await core.instantiation.disposeAsync();
    await appendLogStore.drainRetirements();
    await drainSessionIndexMirror();
    await drainQueryStoreDisposals();
    await drainSessionMetadataWrites();
    await drainLogCloses();
  };

  stage('kap:routes:register:begin');
  const registerRoutes = () =>
    registerApiV1Routes(app, core, {
      serverId: 'in-process',
      serverVersion,
      hostIdentity: opts.hostIdentity,
      enableShutdown: false,
      onShutdown: () => {
        void close();
      },
      drainIdleSessions: async () => true,
      hostBridges,
      conversations,
      worktrees,
      sessionRating,
      uiPreferences,
      dangerousBypassAuth: true,
      managedHost: false,
    });
  if (eagerStartup) {
    await registerRoutes();
  } else {
    await withOpenApiSchemasDisabled(registerRoutes);
  }
  stage('kap:routes:register:end');

  await app.ready();
  stage('kap:fastify:ready');

  return {
    homeDir,
    async request<T = unknown>(
      method: InProcessHttpMethod,
      path: string,
      body?: unknown,
      headers?: Readonly<Record<string, string>>,
    ): Promise<Envelope<T>> {
      const requestHeaders: Record<string, string> = {
        host: '127.0.0.1',
        ...(opts.clientKind !== undefined ? { 'x-kimi-client-kind': opts.clientKind } : {}),
        ...headers,
      };
      const hasBody = body !== undefined;
      if (hasBody && requestHeaders['content-type'] === undefined) {
        requestHeaders['content-type'] = 'application/json';
      }
      const res = await app.inject({
        method,
        url: path,
        headers: requestHeaders,
        ...(hasBody ? { payload: JSON.stringify(body) } : {}),
      });
      const text = res.body;
      try {
        return JSON.parse(text) as Envelope<T>;
      } catch {
        return {
          code: res.statusCode >= 400 ? res.statusCode * 100 : 50000,
          msg: text || `HTTP ${res.statusCode}`,
          data: null as unknown as T,
          request_id: String(res.headers['x-request-id'] ?? ''),
        };
      }
    },
    connectWs(): InMemoryKapClientSocket {
      return connectInMemoryWs(wssV1);
    },
    close,
  };
}
