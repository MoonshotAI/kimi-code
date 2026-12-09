import { resolve } from 'node:path';

import {
  IConfigService,
  ITelemetryService,
  SUPERAGENT_SECTION,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import { FiberState } from '@moonshot-ai/agent-core-v2/_base/di/fiber';
import { IFeatureManager } from '@moonshot-ai/agent-core-v2/app/feature/featureManager';
import { IFlagService } from '@moonshot-ai/agent-core-v2/app/flag/flag';
import type { KimiHostIdentity } from '@moonshot-ai/kimi-code-oauth';
import type { SessionRatingHost } from '@moonshot-ai/kimi-code-product/session-rating/node';
import { ulid } from 'ulid';

import { okEnvelope } from '../envelope';
import type { MetaExperimentalFeature, MetaFeature } from '../protocol/rest-meta';
import type { ConversationService } from '../services/conversation/conversationService';
import type { FeedbackProxyResolver } from '../services/feedback/feedbackService';
import type { IGuiStoreService } from '../services/guiStore/guiStore';
import type { TranscriptService } from '../services/transcript/transcriptService';
import { registerDebugRoutes } from '../transport/registerDebugRoutes';
import { type IConnectionRegistry } from '../transport/ws/connectionRegistry';
import { type SessionEventBroadcaster } from '../transport/ws/v1/sessionEventBroadcaster';import { registerAuthRoute } from './auth';
import { registerCapabilitiesRoutes } from './capabilities';
import { registerClientConfigsRoutes } from './clientConfigs';
import { registerConfigRoutes } from './config';
import { registerContextRoutes } from './context';
import { registerConnectionsRoutes } from './connections';
import { registerCronRoutes } from './cron';
import { registerFileHistoryRoutes } from './fileHistory';
import { registerFilesRoutes } from './files';
import { registerFsRoutes } from './fs';
import { registerFeedbackRoutes } from './feedback';
import { registerFeishuRoutes } from './feishu';
import { registerGoalQueueRoutes } from './goalQueue';
import { registerGuiStoreRoutes } from './guiStore';
import { registerInteractionsRoutes } from './interactions';
import { registerMcpRoutes } from './mcp';
import { registerMcpManagementRoutes } from './mcpManagement';
import { registerHostsRoutes } from './hosts';
import type { HostBridgeManager } from '../services/hosts/hostBridgeManager';
import { hostSources } from '../services/hosts/hostFanout';
import { registerLocaleRoutes } from './locale';
import { registerMessagesRoutes } from './messages';
import { registerMetaRoute } from './meta';
import { registerModelCatalogRoutes } from './modelCatalog';
import { registerOAuthRoutes } from './oauth';
import { registerOperationsRoutes } from './operations';
import { registerPluginsRoutes } from './plugins';
import { registerPromptsRoutes } from './prompts';
import { registerRemoteControlRoutes, type RemoteControlRouteOptions } from './remoteControl';
import { registerEnvironmentRoutes } from './environment';
import { registerSearchRoutes } from './search';
import { registerSessionExportRoute } from './sessionExport';
import { registerSessionImportRoutes } from './sessionImport';
import { registerSessionMediaRoutes } from './sessionMedia';
import { registerSessionRatingRoutes } from './sessionRating';
import { registerSessionsRoutes } from './sessions';
import { registerSessionListAndBatchRoutes } from './sessionList';
import { registerImportProvidersRoute } from '../services/hosts/hostProviders';
import { registerShutdownRoutes } from './shutdown';
import { registerSkillsRoutes } from './skills';
import { registerSuperAgentRoutes, resolveSuperAgentService } from './superagent';
import { registerToolsRoutes } from './tools';
import { registerTranscriptRoutes } from './transcript';
import { registerUiPreferencesRoutes } from './uiPreferences';
import type { UiPreferencesStore } from '../services/uiPreferences/uiPreferencesStore';
import { registerConversationRoutes } from './conversation';
import { registerWorkspaceFsRoutes } from './workspaceFs';
import { registerWorkspacesRoutes } from './workspaces';
import { registerWorktreeRoutes } from './worktrees';

interface ApiV1AppHost {
  register(
    plugin: (apiV1: ApiV1RouteHost) => Promise<void> | void,
    opts: { prefix: string },
  ): unknown;
}

interface ApiV1RouteHost {
  get(
    path: string,
    options: { schema?: Record<string, unknown> },
    handler: (req: { id: string }, reply: { send(payload: unknown): unknown }) => unknown,
  ): unknown;
}

export interface RegisterApiV1RoutesOptions {
  readonly serverVersion: string;
  readonly hostIdentity: KimiHostIdentity;
  readonly debugEndpoints?: boolean;
  readonly enableShutdown?: boolean;
  readonly guiStore: IGuiStoreService;
  readonly onShutdown: () => void;
  readonly drainIdleSessions: () => Promise<boolean>;
  readonly connectionRegistry: IConnectionRegistry;
  readonly broadcaster: SessionEventBroadcaster;
  readonly conversations: ConversationService;
  readonly transcriptService: TranscriptService;
  readonly hosts: HostBridgeManager;
  readonly sessionRating: SessionRatingHost;
  readonly remoteControl: RemoteControlRouteOptions;
  readonly uiPreferences: UiPreferencesStore;
  readonly dangerousBypassAuth?: boolean;
  readonly managedHost?: boolean;
  readonly webTitle?: string;
  readonly feedbackProxy?: FeedbackProxyResolver;
}

export async function registerApiV1Routes(
  app: ApiV1AppHost,
  core: Scope,
  opts: RegisterApiV1RoutesOptions,
): Promise<void> {
  await app.register(
    async (apiV1) => {
      registerHealthRoute(apiV1);

      if (opts.debugEndpoints === true) {
        registerDebugRoutes(apiV1 as unknown as Parameters<typeof registerDebugRoutes>[0], core);
      }

      registerMetaRoute(apiV1, {
        serverVersion: opts.serverVersion,
        product: opts.hostIdentity.productName,
        serverId: ulid(),
        startedAt: new Date().toISOString(),
        homeDir: resolve(opts.remoteControl.homeDir),
        dangerousBypassAuth: opts.dangerousBypassAuth === true,
        webTitle: opts.webTitle,
        getExperimentalFlags: async () => {
          await core.accessor.get(IConfigService).ready;
          return core.accessor.get(IFlagService).snapshot();
        },
        getExperimentalBeta: async () => {
          await core.accessor.get(IConfigService).ready;
          const beta = core.accessor.get(IFlagService).betaState();
          return {
            profile: beta.profile,
            enabled: beta.enabled,
            source: beta.source,
            env: beta.env,
            ...(beta.configValue !== undefined ? { config_value: beta.configValue } : {}),
          };
        },
        getExperimentalFeatures: async () => {
          await core.accessor.get(IConfigService).ready;
          return core.accessor
            .get(IFlagService)
            .explainAll()
            .map((feature) => {
              const wire: MetaExperimentalFeature = {
                id: feature.id,
                title: feature.title,
                description: feature.description,
                stage: feature.stage,
                effect_timing: feature.effectTiming,
                env: feature.env,
                enabled: feature.enabled,
                active: feature.active,
                source: feature.source,
              };
              if (feature.configValue !== undefined) {
                wire.config_value = feature.configValue;
              }
              return wire;
            });
        },
        getFeatures: () =>
          core.accessor
            .get(IFeatureManager)
            .units()
            .map((unit) => ({
              name: unit.name,
              state: FiberState[unit.state] as MetaFeature['state'],
              meta: unit.meta,
            })),
      });

      registerAuthRoute(apiV1 as unknown as Parameters<typeof registerAuthRoute>[0], core);
      registerOAuthRoutes(
        apiV1 as unknown as Parameters<typeof registerOAuthRoutes>[0],
        core,
        opts.remoteControl.service,
        opts.remoteControl.devices,
        opts.remoteControl.homeDir,
        opts.remoteControl.timings,
      );
      registerCronRoutes(apiV1 as unknown as Parameters<typeof registerCronRoutes>[0], core);
      registerConfigRoutes(apiV1 as unknown as Parameters<typeof registerConfigRoutes>[0], core);
      registerLocaleRoutes(apiV1 as unknown as Parameters<typeof registerLocaleRoutes>[0]);
      registerClientConfigsRoutes(
        apiV1 as unknown as Parameters<typeof registerClientConfigsRoutes>[0],
        core,
      );
      registerModelCatalogRoutes(
        apiV1 as unknown as Parameters<typeof registerModelCatalogRoutes>[0],
        core,
      );
      registerSessionsRoutes(
        apiV1 as unknown as Parameters<typeof registerSessionsRoutes>[0],
        core,
        opts.conversations,
        hostSources(opts.hosts),
      );
      registerGoalQueueRoutes(
        apiV1 as unknown as Parameters<typeof registerGoalQueueRoutes>[0],
        core,
      );
      registerSessionListAndBatchRoutes(
        apiV1 as unknown as Parameters<typeof registerSessionListAndBatchRoutes>[0],
        core,
        hostSources(opts.hosts),
      );
      registerEnvironmentRoutes(apiV1 as unknown as Parameters<typeof registerEnvironmentRoutes>[0], core);
      if (opts.managedHost === true) {
        registerImportProvidersRoute(
          apiV1 as unknown as Parameters<typeof registerImportProvidersRoute>[0],
          core,
        );
      }
      registerSessionRatingRoutes(
        apiV1 as unknown as Parameters<typeof registerSessionRatingRoutes>[0],
        opts.sessionRating,
        opts.conversations,
      );
      registerSessionExportRoute(
        apiV1 as unknown as Parameters<typeof registerSessionExportRoute>[0],
        core,
        { hostIdentity: opts.hostIdentity },
      );
      registerSessionImportRoutes(
        apiV1 as unknown as Parameters<typeof registerSessionImportRoutes>[0],
        core,
      );
      registerOperationsRoutes(
        apiV1 as unknown as Parameters<typeof registerOperationsRoutes>[0],
        core,
      );
      registerSkillsRoutes(apiV1 as unknown as Parameters<typeof registerSkillsRoutes>[0], core);
      registerCapabilitiesRoutes(
        apiV1 as unknown as Parameters<typeof registerCapabilitiesRoutes>[0],
        core,
      );
      registerPluginsRoutes(apiV1 as unknown as Parameters<typeof registerPluginsRoutes>[0], core);
      registerMessagesRoutes(
        apiV1 as unknown as Parameters<typeof registerMessagesRoutes>[0],
        core,
        opts.transcriptService.projections,
      );
      registerSearchRoutes(apiV1 as unknown as Parameters<typeof registerSearchRoutes>[0], core);
      registerInteractionsRoutes(
        apiV1 as unknown as Parameters<typeof registerInteractionsRoutes>[0],
        core,
      );
      registerPromptsRoutes(
        apiV1 as unknown as Parameters<typeof registerPromptsRoutes>[0],
        core,
        opts.transcriptService,
      );
      registerRemoteControlRoutes(
        apiV1 as unknown as Parameters<typeof registerRemoteControlRoutes>[0],
        { ...opts.remoteControl, telemetry: core.accessor.get(ITelemetryService) },
      );
      registerWorkspacesRoutes(
        apiV1 as unknown as Parameters<typeof registerWorkspacesRoutes>[0],
        core,
        hostSources(opts.hosts),
      );
      registerWorktreeRoutes(
        apiV1 as unknown as Parameters<typeof registerWorktreeRoutes>[0],
        core,
      );
      registerWorkspaceFsRoutes(
        apiV1 as unknown as Parameters<typeof registerWorkspaceFsRoutes>[0],
        core,
      );
      registerFilesRoutes(apiV1 as unknown as Parameters<typeof registerFilesRoutes>[0], core);
      registerFeedbackRoutes(
        apiV1 as unknown as Parameters<typeof registerFeedbackRoutes>[0],
        core,
        {
          hostIdentity: opts.hostIdentity,
          conversations: opts.conversations,
          hostBridges: opts.hosts,
          feedbackProxy: opts.feedbackProxy,
        },
      );      registerSessionMediaRoutes(
        apiV1 as unknown as Parameters<typeof registerSessionMediaRoutes>[0],
        core,
      );
      registerFsRoutes(apiV1 as unknown as Parameters<typeof registerFsRoutes>[0], core);
      registerGuiStoreRoutes(
        apiV1 as unknown as Parameters<typeof registerGuiStoreRoutes>[0],
        opts.guiStore,
      );
      registerUiPreferencesRoutes(
        apiV1 as unknown as Parameters<typeof registerUiPreferencesRoutes>[0],
        opts.uiPreferences,
      );
      registerToolsRoutes(apiV1 as unknown as Parameters<typeof registerToolsRoutes>[0], core);
      registerSuperAgentRoutes(
        apiV1 as unknown as Parameters<typeof registerSuperAgentRoutes>[0],
        { resolveService: () => resolveSuperAgentService(core) },
      );
      await app.register(
        (feishu) => {
          registerFeishuRoutes(
            feishu as unknown as Parameters<typeof registerFeishuRoutes>[0],
            {
              resolveService: () => resolveSuperAgentService(core),
              resolveConfig: async () => {
                const config = core.accessor.get(IConfigService);
                await config.ready;
                return config.get<{ feishu?: unknown } | undefined>(SUPERAGENT_SECTION)?.feishu;
              },
            },
          );
        },
        { prefix: '/api/v1' },
      );
      registerFileHistoryRoutes(
        apiV1 as unknown as Parameters<typeof registerFileHistoryRoutes>[0],
        core,
      );
      registerConnectionsRoutes(
        apiV1 as unknown as Parameters<typeof registerConnectionsRoutes>[0],
        opts.connectionRegistry,
      );
      registerMcpRoutes(apiV1 as unknown as Parameters<typeof registerMcpRoutes>[0], core);
      registerMcpManagementRoutes(
        apiV1 as unknown as Parameters<typeof registerMcpManagementRoutes>[0],
        core,
      );
      registerHostsRoutes(
        apiV1 as unknown as Parameters<typeof registerHostsRoutes>[0],
        core,
        opts.hosts,
      );
      registerTranscriptRoutes(apiV1 as unknown as Parameters<typeof registerTranscriptRoutes>[0], {
        core,
        transcriptService: opts.transcriptService,
      });
      registerConversationRoutes(
        apiV1 as unknown as Parameters<typeof registerConversationRoutes>[0],
        core,
        opts.conversations,
      );
      registerContextRoutes(
        apiV1 as unknown as Parameters<typeof registerContextRoutes>[0],
        core,
      );
      if (opts.enableShutdown !== false) {
        registerShutdownRoutes(apiV1 as unknown as Parameters<typeof registerShutdownRoutes>[0], {
          onShutdown: opts.onShutdown,
          drainIdleSessions: opts.drainIdleSessions,
        });
      }
    },
    { prefix: '/api/v1' },
  );
}

function registerHealthRoute(apiV1: ApiV1RouteHost): void {
  apiV1.get(
    '/healthz',
    {
      schema: {
        description: 'Health check',
        response: {
          200: {
            type: 'object',
            properties: {
              code: { type: 'number' },
              msg: { type: 'string' },
              data: {
                type: 'object',
                properties: { ok: { type: 'boolean' } },
              },
              request_id: { type: 'string' },
            },
          },
        },
      },
    },
    async (req, reply) => {
      return reply.send(okEnvelope({ ok: true }, req.id));
    },
  );
}

