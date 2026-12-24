import type {
  SessionListQuery,
  SessionSummary,
} from '@moonshot-ai/agent-core-v2/app/sessionIndex/sessionIndex';
import type { SessionMeta } from '@moonshot-ai/agent-core-v2/session/sessionMetadata/sessionMetadata';
import type { ClientKind } from '@moonshot-ai/agent-core-v2/app/clientKind/clientKind';
import type { Page } from '@moonshot-ai/agent-core-v2/persistence/interface/queryStore';
import type {
  Project,
  ProjectUpdate,
} from '@moonshot-ai/agent-core-v2/app/project/project';
import type {
  ConfigDiagnostic,
  ConfigInspectValue,
  ConfigTarget,
} from '@moonshot-ai/agent-core-v2/app/config/config';
import type { ProviderConfig } from '@moonshot-ai/agent-core-v2/features/providerCatalog/catalog/provider/provider';
import type {
  AuthStatus,
  IOAuthService,
  OAuthLoginOptions,
} from '@moonshot-ai/agent-core-v2/features/auth/auth';
import type {
  BetaMasterSwitchState,
  ExperimentalFeatureState,
} from '@moonshot-ai/agent-core-v2/app/flag/flag';
import type {
  FsBrowseResponse,
  FsHomeResponse,
} from '@moonshot-ai/agent-core-v2/app/hostFolderBrowser/hostFolderBrowser';
import type { FileMeta } from '@moonshot-ai/agent-core-v2/app/file/fileService';
import type { ModelRecord } from '@moonshot-ai/agent-core-v2/features/providerCatalog/catalog/model/model';
import type { IProviderDiscoveryService } from '@moonshot-ai/agent-core-v2/features/providerCatalog/config/discovery';
import type { IModelsDevImportService } from '@moonshot-ai/agent-core-v2/features/providerCatalog/config/modelsDevImport';

import type { McpServerConfig } from '../../contract/mcp.js';
import type { CallOptions } from '../channel.js';
import type {
  GlobalMcpServerConfig,
  McpManagedServer,
  McpServerAuthBeginResult,
  McpServerAuthStatus,
  McpServerInspection,
  McpServerLocator,
  McpServerTestResult,
  McpServerTestTarget,
} from '@moonshot-ai/agent-core-v2/features/mcp/app/mcpManagement/mcpManagement';
import type { AnonymousProviderInput, GenerateEvent, GenerateInput, GenerateParams, ProviderInput } from './kosong-types.js';
import type {
  PluginCommandDef,
  PluginInfo,
  PluginSummary,
  PluginUpdateStatus,
  ReloadSummary,
} from '@moonshot-ai/agent-core-v2/features/plugin/app/types';
import type { CapabilityInstallOptions, CapabilityStatus } from '@moonshot-ai/agent-core-v2/app/capability/types';
import type { InstallPluginInput } from '@moonshot-ai/agent-core-v2/features/plugin/app/plugin';
import { IProviderCatalogService } from '@moonshot-ai/agent-core-v2/features/providerCatalog/catalog/providerCatalogService';

export type Caller = (
  service: string,
  method: string,
  args: unknown[],
  options?: CallOptions,
) => Promise<unknown>;

export type ScopedCaller = (
  scope: { readonly workspaceId?: string; readonly sessionId?: string; readonly agentId?: string },
  service: string,
  method: string,
  args: unknown[],
  options?: CallOptions,
) => Promise<unknown>;

export type ScopedStreamCaller = (
  scope: { readonly workspaceId?: string; readonly sessionId?: string; readonly agentId?: string },
  service: string,
  method: string,
  args: unknown[],
) => AsyncIterable<unknown>;

export type RefreshProviderModelsResponse = Awaited<
  ReturnType<IProviderDiscoveryService['refreshProviderModels']>
>;
export type OAuthFlowStart = Awaited<ReturnType<IOAuthService['startLogin']>>;
export type OAuthFlowSnapshot = NonNullable<Awaited<ReturnType<IOAuthService['getFlow']>>>;
export type OAuthLoginCancelResponse = Awaited<ReturnType<IOAuthService['cancelLogin']>>;
export type OAuthLogoutResponse = Awaited<ReturnType<IOAuthService['logout']>>;

export type ModelCatalogItem = Awaited<ReturnType<IProviderCatalogService['listModels']>>[number];
export type ProviderCatalogItem = Awaited<
  ReturnType<IProviderCatalogService['listProviders']>
>[number];
export type SetDefaultModelResponse = Awaited<
  ReturnType<IProviderCatalogService['setDefaultModel']>
>;
export type RefreshProviderModelsOptions = NonNullable<
  Parameters<IProviderDiscoveryService['refreshProviderModels']>[0]
>;

export type ConfigTargetLiteral = `${ConfigTarget}`;

export type ImportCustomRegistryOptions = Parameters<
  IModelsDevImportService['importCustomRegistry']
>[0];
export type ImportCustomRegistryResult = Awaited<
  ReturnType<IModelsDevImportService['importCustomRegistry']>
>;

export interface GlobalSessionsFacade {
  list(query: SessionListQuery): Promise<Page<SessionSummary>>;
  get(id: string): Promise<SessionSummary | undefined>;
  countActive(projectIds: readonly string[]): Promise<number>;
  create(input: {
    workDir: string;
    additionalDirs?: readonly string[];
    sessionAdditionalDirs?: readonly string[];
    title?: string;
    mcpServers?: Readonly<Record<string, McpServerConfig>>;
    environmentId?: string;
    agentProfile?: string;
  }): Promise<SessionMeta>;
}

export interface GlobalWorkspacesFacade {
  list(): Promise<readonly Project[]>;
  get(id: string): Promise<Project | undefined>;
  resolveImplicit(dir: string, clientKind?: ClientKind): Promise<Project>;
  update(input: { id: string; patch: ProjectUpdate }): Promise<Project | undefined>;
  delete(id: string): Promise<void>;
}

export interface GlobalConfigFacade {
  get<T = unknown>(domain: string): Promise<T>;
  getAll(): Promise<Record<string, unknown>>;
  inspect<T = unknown>(domain: string): Promise<ConfigInspectValue<T>>;
  set(input: { domain: string; patch: unknown; target?: ConfigTargetLiteral }): Promise<void>;
  replace(input: {
    domain: string;
    value: unknown;
    target?: ConfigTargetLiteral;
  }): Promise<void>;
  replaceSections(input: {
    sections: Record<string, unknown>;
    target?: ConfigTargetLiteral;
  }): Promise<void>;
  reload(): Promise<void>;
  diagnostics(): Promise<readonly ConfigDiagnostic[]>;
}

export interface GlobalKosongFacade {
  listProviders(): Promise<readonly ProviderCatalogItem[]>;
  getProvider(id: string): Promise<ProviderCatalogItem>;
  addProvider(id: string, config: ProviderInput): Promise<void>;
  addProvider(config: AnonymousProviderInput): Promise<void>;
  removeProvider(id: string): Promise<void>;
  refreshProviders(opts?: RefreshProviderModelsOptions): Promise<RefreshProviderModelsResponse>;
  importCustomRegistry(options: ImportCustomRegistryOptions): Promise<ImportCustomRegistryResult>;

  listModels(): Promise<readonly ModelCatalogItem[]>;
  setDefaultModel(id: string): Promise<SetDefaultModelResponse>;

  generate(
    modelId: string,
    input: GenerateInput,
    params?: GenerateParams,
  ): AsyncIterable<GenerateEvent>;
}

export interface GlobalAuthFacade {
  status(provider?: string): Promise<AuthStatus>;
  summarize(): Promise<readonly AuthStatus[]>;
  ensureReady(modelOverride?: string): Promise<void>;
  startLogin(provider?: string, options?: OAuthLoginOptions): Promise<OAuthFlowStart>;
  flow(provider?: string): Promise<OAuthFlowSnapshot | undefined>;
  cancelLogin(provider?: string): Promise<OAuthLoginCancelResponse>;
  logout(provider?: string): Promise<OAuthLogoutResponse>;
  refreshProviderModels(): Promise<RefreshProviderModelsResponse>;
}

export interface GlobalFlagsFacade {
  betaState(): Promise<BetaMasterSwitchState>;
  list(): Promise<readonly ExperimentalFeatureState[]>;
  enabled(id: string): Promise<boolean>;
  enabledIds(): Promise<readonly string[]>;
  explain(id: string): Promise<ExperimentalFeatureState | undefined>;
  snapshot(): Promise<Record<string, boolean>>;
}

export interface GlobalCapabilitiesFacade {
  list(): Promise<readonly CapabilityStatus[]>;
  get(id: string): Promise<CapabilityStatus>;
  install(id: string, options?: CapabilityInstallOptions): Promise<CapabilityStatus>;
}

export interface GlobalPluginsFacade {
  list(): Promise<readonly PluginSummary[]>;
  info(id: string, locale?: string): Promise<PluginInfo>;
  install(input: string | InstallPluginInput): Promise<PluginSummary>;
  setEnabled(input: { id: string; enabled: boolean }): Promise<void>;
  setMcpServerEnabled(input: { id: string; server: string; enabled: boolean }): Promise<void>;
  remove(id: string): Promise<void>;
  reload(): Promise<ReloadSummary>;
  checkUpdates(): Promise<readonly PluginUpdateStatus[]>;
  listCommands(): Promise<readonly PluginCommandDef[]>;
}

export interface GlobalHostFsFacade {
  browse(absPath?: string): Promise<FsBrowseResponse>;
  home(): Promise<FsHomeResponse>;
}

export interface GlobalMcpFacade {
  list(input?: { cwd?: string }): Promise<readonly McpManagedServer[]>;
  get(input: { name: string; cwd?: string }): Promise<McpManagedServer>;
  add(input: {
    server: GlobalMcpServerConfig;
    cwd?: string;
  }): Promise<readonly McpManagedServer[]>;
  update(input: {
    server: GlobalMcpServerConfig;
    cwd?: string;
  }): Promise<readonly McpManagedServer[]>;
  remove(input: { name: string; cwd?: string }): Promise<readonly McpManagedServer[]>;
  test(input: McpServerTestTarget): Promise<McpServerTestResult>;
  inspect(input?: {
    targets?: readonly McpServerLocator[];
    cwd?: string;
  }): Promise<readonly McpServerInspection[]>;
  authStatuses(input?: {
    cwd?: string;
    verify?: boolean;
  }): Promise<readonly McpServerAuthStatus[]>;
  resolveByName(input: { name: string; cwd?: string }): Promise<McpServerLocator>;
  beginAuth(input: {
    locator: McpServerLocator;
    cwd?: string;
  }): Promise<McpServerAuthBeginResult>;
  completeAuth(input: { flowId: string; timeoutMs?: number }): Promise<void>;
  cancelAuth(input: { flowId: string }): Promise<void>;
  resetAuth(input: { locator: McpServerLocator; cwd?: string }): Promise<void>;
}

export interface FileDownload {
  readonly meta: FileMeta;
  readonly data: Uint8Array;
}

export interface GlobalFilesFacade {
  save(input: {
    data: Uint8Array;
    filename: string;
    name?: string;
    mimeType?: string;
    expiresInSec?: number;
  }): Promise<FileMeta>;
  get(fileId: string): Promise<FileDownload>;
  delete(fileId: string): Promise<void>;
}

export interface KlientEnvInfo {
  readonly platform: string;
  readonly arch: string;
  readonly cwd: string;
  readonly osHomeDir: string;
  readonly homeDir: string;
  readonly configPath: string;
  readonly clientVersion: string;
  readonly sessionsDir: string;
  readonly blobsDir: string;
  readonly storeDir: string;
  readonly cacheDir: string;
  readonly logsDir: string;
}

export interface GlobalFacade {
  readonly sessions: GlobalSessionsFacade;
  readonly workspaces: GlobalWorkspacesFacade;
  readonly config: GlobalConfigFacade;
  readonly kosong: GlobalKosongFacade;
  readonly auth: GlobalAuthFacade;
  readonly flags: GlobalFlagsFacade;
  readonly plugins: GlobalPluginsFacade;
  readonly capabilities: GlobalCapabilitiesFacade;
  readonly hostFs: GlobalHostFsFacade;
  readonly files: GlobalFilesFacade;
  readonly mcp: GlobalMcpFacade;
  env(): Promise<KlientEnvInfo>;
}

const ENV_SCALAR_PROPERTIES = [
  'platform',
  'arch',
  'cwd',
  'osHomeDir',
  'homeDir',
  'configPath',
  'sessionsDir',
  'blobsDir',
  'storeDir',
  'cacheDir',
  'logsDir',
] as const;

const DEFAULT_AUTH_TIMEOUT_MS = 15 * 60_000;
const AUTH_COMPLETION_MARGIN_MS = 30_000;

export function createGlobalFacade(scoped: ScopedCaller, scopedStream: ScopedStreamCaller): GlobalFacade {
  const call: Caller = (service, method, args, options) => scoped({}, service, method, args, options);
  const streamCall = (service: string, method: string, args: unknown[]) =>
    scopedStream({}, service, method, args);
  let envPromise: Promise<KlientEnvInfo> | undefined;
  const env = (): Promise<KlientEnvInfo> => {
    envPromise ??= Promise.all([
      ...ENV_SCALAR_PROPERTIES.map((prop) => call('bootstrapService', prop, []) as Promise<string>),
      call('bootstrapService', 'clientIdentity', []) as Promise<{ version: string }>,
    ]).then((values) => {
      const scalars = Object.fromEntries(
        ENV_SCALAR_PROPERTIES.map((prop, index) => [prop, values[index]]),
      );
      const identity = values.at(-1) as { version: string };
      return { ...scalars, clientVersion: identity.version } as unknown as KlientEnvInfo;
    });
    return envPromise;
  };

  return {
    sessions: {
      list: (query) =>
        call('sessionIndex', 'listRecent', [query]) as Promise<Page<SessionSummary>>,
      get: (id) => call('sessionIndex', 'get', [id]) as Promise<SessionSummary | undefined>,
      countActive: (projectIds) =>
        call('sessionIndex', 'count', [{ projectIds }]) as Promise<number>,
      create: async ({ workDir, additionalDirs, sessionAdditionalDirs, title, mcpServers, environmentId, agentProfile }) => {
        const handle = (await scoped({}, 'sessionManager', 'create', [
          {
            workDir,
            additionalDirs,
            sessionAdditionalDirs,
            mcpServers,
            environmentId,
            mainAgentBinding: agentProfile === undefined ? undefined : { profile: agentProfile },
          },
        ])) as { id: string };
        const scope = { sessionId: handle.id };
        const meta = (await scoped(scope, 'sessionMetadata', 'read', [])) as SessionMeta;
        if (title === undefined) return meta;
        await scoped(scope, 'sessionMetadata', 'update', [
          { title, titleKind: 'custom', updatedAt: meta.updatedAt },
        ]);
        return { ...meta, title, titleKind: 'custom' };
      },
    },

    workspaces: {
      list: () => call('workspaceService', 'list', []) as Promise<readonly Project[]>,
      get: (id) => call('workspaceService', 'get', [id]) as Promise<Project | undefined>,
      resolveImplicit: (dir, clientKind) =>
        call('workspaceService', 'resolveImplicit', [dir, clientKind]) as Promise<Project>,
      update: ({ id, patch }) =>
        call('workspaceService', 'update', [id, patch]) as Promise<Project | undefined>,
      delete: (id) => call('workspaceService', 'delete', [id]) as Promise<void>,
    },

    config: {
      get: <T>(domain: string) => call('configService', 'get', [domain]) as Promise<T>,
      getAll: () => call('configService', 'getAll', []) as Promise<Record<string, unknown>>,
      inspect: <T>(domain: string) =>
        call('configService', 'inspect', [domain]) as Promise<ConfigInspectValue<T>>,
      set: ({ domain, patch, target }) =>
        call('configService', 'set', [domain, patch, target]) as Promise<void>,
      replace: ({ domain, value, target }) =>
        call('configService', 'replace', [domain, value === undefined ? null : value, target]) as Promise<void>,
      replaceSections: ({ sections, target }) =>
        call('configService', 'replaceSections', [
          Object.fromEntries(
            Object.entries(sections).map(([domain, value]) => [
              domain,
              value === undefined ? null : value,
            ]),
          ),
          target,
        ]) as Promise<void>,
      reload: () => call('configService', 'reload', []) as Promise<void>,
      diagnostics: () =>
        call('configService', 'diagnostics', []) as Promise<readonly ConfigDiagnostic[]>,
    },

    kosong: {
      importCustomRegistry: (options) =>
        call('modelsDevImport', 'importCustomRegistry', [options]) as Promise<ImportCustomRegistryResult>,
      listProviders: () =>
        call('modelResolver', 'listProviders', []) as Promise<
          readonly ProviderCatalogItem[]
        >,
      getProvider: (id) =>
        call('modelResolver', 'getProvider', [id]) as Promise<ProviderCatalogItem>,
      addProvider: ((
        idOrConfig: string | AnonymousProviderInput,
        maybeConfig?: ProviderInput,
      ): Promise<void> => {
        if (typeof idOrConfig === 'string') {
          const config = maybeConfig!;
          const wire: ProviderConfig = {
            type: config.type,
            baseUrl: config.baseUrl,
            defaultModel: config.defaultModel,
            apiKey: config.auth.method === 'api-key' ? config.auth.apiKey : '',
          };
          return call('providerService', 'set', [idOrConfig, wire]) as Promise<void>;
        }
        const anon = idOrConfig;
        const capabilities = anon.capabilities
          ? Object.entries(anon.capabilities)
              .filter(([, v]) => v)
              .map(([k]) => k)
          : undefined;
        const wire: ModelRecord = {
          model: anon.model,
          protocol: anon.protocol as ModelRecord['protocol'],
          baseUrl: anon.baseUrl,
          apiKey: anon.auth.method === 'api-key' ? anon.auth.apiKey : '',
          displayName: anon.displayName,
          maxContextSize: anon.maxContextSize,
          capabilities,
        };
        return call('modelService', 'set', [anon.id, wire]) as Promise<void>;
      }) as GlobalKosongFacade['addProvider'],
      removeProvider: async (id) => {
        const existing = await call('providerService', 'get', [id]);
        if (existing !== undefined) {
          return call('providerService', 'delete', [id]) as Promise<void>;
        }
        return call('modelService', 'delete', [id]) as Promise<void>;
      },
      refreshProviders: (opts) =>
        call('providerDiscovery', 'refreshProviderModels', [
          opts,
        ]) as Promise<RefreshProviderModelsResponse>,

      listModels: () =>
        call('modelResolver', 'listModels', []) as Promise<readonly ModelCatalogItem[]>,
      setDefaultModel: (id) =>
        call('modelResolver', 'setDefaultModel', [id]) as Promise<SetDefaultModelResponse>,

      generate: (modelId, input, params) =>
        streamCall('modelResolver', 'generate', [
          modelId,
          input,
          params,
        ]) as AsyncIterable<GenerateEvent>,
    },

    auth: {
      status: (provider) => call('oauthService', 'status', [provider]) as Promise<AuthStatus>,
      summarize: () => call('authSummaryService', 'summarize', []) as Promise<readonly AuthStatus[]>,
      ensureReady: (modelOverride) =>
        call('authSummaryService', 'ensureReady', [modelOverride]) as Promise<void>,
      startLogin: (provider, options) =>
        call('oauthService', 'startLogin', [provider, options]) as Promise<OAuthFlowStart>,
      flow: (provider) =>
        call('oauthService', 'getFlow', [provider]) as Promise<OAuthFlowSnapshot | undefined>,
      cancelLogin: (provider) =>
        call('oauthService', 'cancelLogin', [provider]) as Promise<OAuthLoginCancelResponse>,
      logout: (provider) =>
        call('oauthService', 'logout', [provider]) as Promise<OAuthLogoutResponse>,
      refreshProviderModels: () =>
        call('oauthService', 'refreshOAuthProviderModels', []) as Promise<RefreshProviderModelsResponse>,
    },

    flags: {
      betaState: () => call('flagService', 'betaState', []) as Promise<BetaMasterSwitchState>,
      list: () => call('flagService', 'explainAll', []) as Promise<readonly ExperimentalFeatureState[]>,
      enabled: (id) => call('flagService', 'enabled', [id]) as Promise<boolean>,
      enabledIds: () => call('flagService', 'enabledIds', []) as Promise<readonly string[]>,
      explain: (id) =>
        call('flagService', 'explain', [id]) as Promise<ExperimentalFeatureState | undefined>,
      snapshot: () => call('flagService', 'snapshot', []) as Promise<Record<string, boolean>>,
    },

    plugins: {
      list: () => call('pluginService', 'listPlugins', []) as Promise<readonly PluginSummary[]>,
      info: (id, locale) => call('pluginService', 'getPluginInfo', [{ id, locale }]) as Promise<PluginInfo>,
      install: (input) =>
        call('pluginService', 'installPlugin', [
          typeof input === 'string' ? { source: input } : input,
        ]) as Promise<PluginSummary>,
      setEnabled: (input) => call('pluginService', 'setPluginEnabled', [input]) as Promise<void>,
      setMcpServerEnabled: (input) =>
        call('pluginService', 'setPluginMcpServerEnabled', [input]) as Promise<void>,
      remove: (id) => call('pluginService', 'removePlugin', [{ id }]) as Promise<void>,
      reload: () => call('pluginService', 'reloadPlugins', []) as Promise<ReloadSummary>,
      checkUpdates: () =>
        call('pluginService', 'checkUpdates', []) as Promise<readonly PluginUpdateStatus[]>,
      listCommands: () =>
        call('pluginService', 'listPluginCommands', []) as Promise<readonly PluginCommandDef[]>,
    },

    capabilities: {
      list: () => call('capabilityService', 'listCapabilities', []) as Promise<readonly CapabilityStatus[]>,
      get: (id) => call('capabilityService', 'getCapability', [id]) as Promise<CapabilityStatus>,
      install: (id, options) =>
        call('capabilityService', 'installCapability', [id, options]) as Promise<CapabilityStatus>,
    },

    hostFs: {
      browse: (absPath) =>
        call('hostFolderBrowser', 'browse', [absPath]) as Promise<FsBrowseResponse>,
      home: () => call('hostFolderBrowser', 'home', []) as Promise<FsHomeResponse>,
    },

    files: {
      save: ({ data, filename, name, mimeType, expiresInSec }) =>
        call('fileService', 'save', [
          Buffer.from(data).toString('base64'),
          filename,
          { name, mimeType, expiresInSec },
        ]) as Promise<FileMeta>,
      get: async (fileId) => {
        const wire = (await call('fileService', 'get', [fileId])) as {
          meta: FileMeta;
          data: string;
        };
        return { meta: wire.meta, data: Buffer.from(wire.data, 'base64') };
      },
      delete: (fileId) => call('fileService', 'delete', [fileId]) as Promise<void>,
    },

    mcp: {
      list: (input) =>
        call('mcpManagementService', 'listServers', [
          input === undefined ? undefined : { cwd: input.cwd },
        ]) as Promise<readonly McpManagedServer[]>,
      get: ({ name, cwd }) =>
        call('mcpManagementService', 'getServer', [
          name,
          cwd === undefined ? undefined : { cwd },
        ]) as Promise<McpManagedServer>,
      add: ({ server, cwd }) =>
        call('mcpManagementService', 'addServer', [
          server,
          cwd === undefined ? undefined : { cwd },
        ]) as Promise<
          readonly McpManagedServer[]
        >,
      update: ({ server, cwd }) =>
        call('mcpManagementService', 'updateServer', [
          server,
          cwd === undefined ? undefined : { cwd },
        ]) as Promise<
          readonly McpManagedServer[]
        >,
      remove: ({ name, cwd }) =>
        call('mcpManagementService', 'removeServer', [
          name,
          cwd === undefined ? undefined : { cwd },
        ]) as Promise<
          readonly McpManagedServer[]
        >,
      test: (target) =>
        call('mcpManagementService', 'testServer', [target]) as Promise<McpServerTestResult>,
      inspect: (input) =>
        call('mcpManagementService', 'inspectServers', [
          input?.targets,
          input === undefined ? undefined : { cwd: input.cwd },
        ]) as Promise<
          readonly McpServerInspection[]
        >,
      authStatuses: (input) =>
        call('mcpManagementService', 'listAuthStatuses', [
          input === undefined ? undefined : { cwd: input.cwd, verify: input.verify },
        ]) as Promise<readonly McpServerAuthStatus[]>,
      resolveByName: ({ name, cwd }) =>
        call('mcpManagementService', 'resolveServerByName', [name, { cwd }]) as Promise<
          McpServerLocator
        >,
      beginAuth: ({ locator, cwd }) =>
        call('mcpManagementService', 'beginServerAuth', [
          locator,
          { cwd },
        ]) as Promise<McpServerAuthBeginResult>,
      completeAuth: ({ flowId, timeoutMs }) =>
        call('mcpManagementService', 'completeServerAuth', [{ flowId, timeoutMs }], {
          timeoutMs: Math.min(
            (timeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS) + AUTH_COMPLETION_MARGIN_MS,
            2 ** 31 - 1,
          ),
        }) as Promise<void>,
      cancelAuth: ({ flowId }) =>
        call('mcpManagementService', 'cancelServerAuth', [{ flowId }]) as Promise<void>,
      resetAuth: ({ locator, cwd }) =>
        call('mcpManagementService', 'resetServerAuth', [locator, { cwd }]) as Promise<void>,
    },

    env,
  };
}
