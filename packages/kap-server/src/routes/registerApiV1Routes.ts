import { resolve } from 'node:path';
import { IBootstrapService, IConfigService, ITelemetryService, type Scope } from '@moonshot-ai/agent-core-v2';
import { FiberState } from '@moonshot-ai/agent-core-v2/_base/di/fiber';
import { IFeatureManager } from '@moonshot-ai/agent-core-v2/app/feature/featureManager';
import { IFlagService } from '@moonshot-ai/agent-core-v2/app/flag/flag';
import type { KimiHostIdentity } from '@moonshot-ai/kimi-code-account';
import type { SessionRatingHost } from '@moonshot-ai/kimi-code-product/session-rating/node';
import { ulid } from 'ulid';

import { okEnvelope } from '../envelope';
import type { MetaFeature } from '../protocol/rest-meta';
import type { ConversationService } from '../services/conversation/conversationService';
import type { FeedbackProxyResolver } from '../services/feedback/feedbackService';
import { registerAuthRoute } from './auth';
import { registerCapabilitiesRoutes } from './capabilities';
import { registerClientConfigsRoutes } from './clientConfigs';
import { registerConfigRoutes } from './config';
import { registerContextRoutes } from './context';
import { registerFeedbackRoutes } from './feedback';
import { registerFileHistoryRoutes } from './fileHistory';
import { registerFilesRoutes } from './files';
import { registerFsRoutes } from './fs';
import { registerInteractionsRoutes } from './interactions';
import { registerMetaRoute } from './meta';
import { registerMcpRoutes } from './mcp';
import { registerMcpEntriesRoutes } from './mcpEntries';
import { registerModelCatalogRoutes } from './modelCatalog';
import { registerOAuthRoutes } from './oauth';
import { registerPluginAssetRoutes } from './pluginAssets';
import { registerPluginsRoutes } from './plugins';
import { registerProjectCloneRoutes } from './projectClones';
import { registerProjectWorktreeRoutes } from './projectWorktrees';
import { registerProjectsRoutes } from './projects';
import type { PluginMcpDirectCaller } from '../services/plugins/pluginMcpCaller';
import { registerPromptsRoutes } from './prompts';
import { registerRemoteControlRoutes, type RemoteControlRouteOptions } from './remoteControl';
import { registerResourceConfigsRoutes } from './resourceConfigs';
import { registerSessionMediaRoutes } from './sessionMedia';
import { registerSessionRatingRoutes } from './sessionRating';
import { registerSessionExportRoute } from './sessionExport';
import { registerSessionListAndBatchRoutes } from './sessionList';
import { registerSessionsRoutes } from './sessions';
import type { HostBridgeManager } from '../services/hosts/hostBridgeManager';
import { registerImportProvidersRoute } from '../services/hosts/hostProviders';
import { registerHostsRoutes } from './hosts';
import { registerShutdownRoutes } from './shutdown';
import { registerSkillsRoutes } from './skills';
import { registerToolsRoutes } from './tools';
import { registerUiPreferencesRoutes } from './uiPreferences';
import { registerUrlMetadataRoutes } from './urlMetadata';
import type { UiPreferencesStore } from '../services/uiPreferences/uiPreferencesStore';
import { registerConversationRoutes } from './conversation';
import { registerWorkspaceFsRoutes } from './workspaceFs';
import { registerWorkspacesRoutes } from './workspaces';
import { registerWorktreeRoutes } from './worktrees';
import type { SessionWorktreeService } from '../services/worktrees/sessionWorktreeService';
import { hostSources } from '../services/hosts/hostFanout';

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
  readonly serverId?: string;
  readonly serverVersion: string;
  readonly hostIdentity: KimiHostIdentity;
  readonly enableShutdown?: boolean;
  readonly onShutdown: () => void;
  readonly drainIdleSessions: () => Promise<boolean>;
  readonly hostBridges: HostBridgeManager;
  readonly conversations: ConversationService;
  readonly worktrees: SessionWorktreeService;
  readonly sessionRating: SessionRatingHost;
  readonly remoteControl: RemoteControlRouteOptions;
  readonly uiPreferences: UiPreferencesStore;
  readonly dangerousBypassAuth?: boolean;
  readonly managedHost?: boolean;
  readonly webTitle?: string;
  readonly feedbackProxy?: FeedbackProxyResolver;
  readonly pluginAssetToken?: string;
  readonly pluginMcpCaller?: PluginMcpDirectCaller;
}

export async function registerApiV1Routes(
  app: ApiV1AppHost,
  core: Scope,
  opts: RegisterApiV1RoutesOptions,
): Promise<void> {
  await app.register(
    async (apiV1) => {
      registerHealthRoute(apiV1);

      registerMetaRoute(apiV1, {
        serverVersion: opts.serverVersion,
        product: opts.hostIdentity.productName,
        serverId: opts.serverId ?? ulid(),
        startedAt: new Date().toISOString(),
        homeDir: resolve(core.accessor.get(IBootstrapService).homeDir),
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
            .map((feature) => ({
              id: feature.id,
              title: feature.title,
              description: feature.description,
              stage: feature.stage,
              effect_timing: feature.effectTiming,
              env: feature.env,
              enabled: feature.enabled,
              active: feature.active,
              source: feature.source,
              ...(feature.configValue !== undefined ? { config_value: feature.configValue } : {}),
            }));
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
      );
      registerConfigRoutes(apiV1 as unknown as Parameters<typeof registerConfigRoutes>[0], core);
      registerClientConfigsRoutes(
        apiV1 as unknown as Parameters<typeof registerClientConfigsRoutes>[0],
        core,
      );
      registerResourceConfigsRoutes(
        apiV1 as unknown as Parameters<typeof registerResourceConfigsRoutes>[0],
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
        opts.worktrees,
        hostSources(opts.hostBridges),
      );
      registerSessionListAndBatchRoutes(
        apiV1 as unknown as Parameters<typeof registerSessionListAndBatchRoutes>[0],
        core,
        opts.worktrees,
        hostSources(opts.hostBridges),
      );
      registerWorktreeRoutes(
        apiV1 as unknown as Parameters<typeof registerWorktreeRoutes>[0],
        core,
        opts.worktrees,
      );
      registerContextRoutes(
        apiV1 as unknown as Parameters<typeof registerContextRoutes>[0],
        core,
      );
      registerHostsRoutes(apiV1 as unknown as Parameters<typeof registerHostsRoutes>[0], core, opts.hostBridges);
      if (opts.managedHost === true) {
        registerImportProvidersRoute(apiV1 as unknown as Parameters<typeof registerImportProvidersRoute>[0], core);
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
      registerSkillsRoutes(apiV1 as unknown as Parameters<typeof registerSkillsRoutes>[0], core);
      registerCapabilitiesRoutes(
        apiV1 as unknown as Parameters<typeof registerCapabilitiesRoutes>[0],
        core,
      );
      registerPluginsRoutes(
        apiV1 as unknown as Parameters<typeof registerPluginsRoutes>[0],
        core,
        {
          serverVersion: opts.serverVersion,
          assetToken: opts.pluginAssetToken,
          pluginMcpCaller: opts.pluginMcpCaller,
        },
      );
      if (opts.pluginAssetToken !== undefined) {
        registerPluginAssetRoutes(
          apiV1 as unknown as Parameters<typeof registerPluginAssetRoutes>[0],
          core,
          opts.pluginAssetToken,
          opts.serverVersion,
        );
      }
      registerInteractionsRoutes(
        apiV1 as unknown as Parameters<typeof registerInteractionsRoutes>[0],
        core,
      );
      registerPromptsRoutes(
        apiV1 as unknown as Parameters<typeof registerPromptsRoutes>[0],
        core,
        opts.conversations,
      );
      registerRemoteControlRoutes(
        apiV1 as unknown as Parameters<typeof registerRemoteControlRoutes>[0],
        { ...opts.remoteControl, telemetry: core.accessor.get(ITelemetryService) },
      );
      registerWorkspacesRoutes(
        apiV1 as unknown as Parameters<typeof registerWorkspacesRoutes>[0],
        core,
        hostSources(opts.hostBridges),
      );
      registerWorkspaceFsRoutes(
        apiV1 as unknown as Parameters<typeof registerWorkspaceFsRoutes>[0],
        core,
      );
      registerFilesRoutes(apiV1 as unknown as Parameters<typeof registerFilesRoutes>[0], core);
      registerProjectsRoutes(
        apiV1 as unknown as Parameters<typeof registerProjectsRoutes>[0],
        core,
      );
      registerProjectWorktreeRoutes(
        apiV1 as unknown as Parameters<typeof registerProjectWorktreeRoutes>[0],
        core,
      );
      registerProjectCloneRoutes(apiV1 as unknown as Parameters<typeof registerProjectCloneRoutes>[0], core);
      registerFeedbackRoutes(apiV1 as unknown as Parameters<typeof registerFeedbackRoutes>[0], core, {
        hostIdentity: opts.hostIdentity,
        conversations: opts.conversations,
        hostBridges: opts.hostBridges,
        feedbackProxy: opts.feedbackProxy,
      });
      registerSessionMediaRoutes(
        apiV1 as unknown as Parameters<typeof registerSessionMediaRoutes>[0],
        core,
      );
      registerFsRoutes(apiV1 as unknown as Parameters<typeof registerFsRoutes>[0], core);
      registerUiPreferencesRoutes(
        apiV1 as unknown as Parameters<typeof registerUiPreferencesRoutes>[0],
        opts.uiPreferences,
      );
      registerUrlMetadataRoutes(apiV1 as unknown as Parameters<typeof registerUrlMetadataRoutes>[0]);
      registerToolsRoutes(apiV1 as unknown as Parameters<typeof registerToolsRoutes>[0], core);
      registerMcpRoutes(apiV1 as unknown as Parameters<typeof registerMcpRoutes>[0], core);
      registerMcpEntriesRoutes(apiV1 as unknown as Parameters<typeof registerMcpEntriesRoutes>[0], core);
      registerFileHistoryRoutes(
        apiV1 as unknown as Parameters<typeof registerFileHistoryRoutes>[0],
        core,
      );
      registerConversationRoutes(
        apiV1 as unknown as Parameters<typeof registerConversationRoutes>[0],
        core,
        opts.conversations,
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
