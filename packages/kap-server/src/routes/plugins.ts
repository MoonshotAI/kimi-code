import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { promisify } from 'node:util';

import {
  checkPluginApiVersionCompatibility,
  computeUpdateStatus,
  ErrorCodes as DomainErrorCodes,
  executePluginWorkspaceGitStatus,
  executePluginWorkspaceListFiles,
  executePluginWorkspaceReadText,
  IBootstrapService,
  ICapabilityService,
  IFlagService,
  IPluginMarketplaceService,
  IPluginService,
  IPluginUiGovernanceService,
  isBlockedLoopbackTargetUrl,
  isError2,
  isMarketplaceNetworkError,
  isPluginLoopbackHostname,
  isPluginNetworkFetchUrlAllowed,
  ManagedPolicyErrors,
  marketplaceEntryVisibleOnHost,
  normalizePluginId,
  packPluginDirectoryToZip,
  type PluginBackendInfo,
  type PluginCapabilities,
  pluginClientForIdentity,
  PluginErrors,
  type PluginFsEntry,
  type PluginInfo,
  type PluginMarketplace,
  type PluginMarketplaceDistribution,
  type PluginMarketplaceLocale,
  type PluginMcpServerInfo,
  type PluginPermissionScope,
  type PluginSkillInfo,
  type PluginSummary,
  type PluginUiGovernanceSnapshot,
  type PluginUiManifest,
  type PluginUiPermissions,
  PluginWorkspaceSecurityError,
  type Scope,
  UI_PLUGINS_FLAG_ID,
} from '@moonshot-ai/agent-core-v2';
import { z } from 'zod';

import { errEnvelope, okEnvelope } from '../envelope';
import { withClientDisconnectSignal } from '../lib/clientDisconnect';
import { defineRoute, httpErrorSchema } from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';
import {
  installPluginRequestSchema,
  listPluginsQuerySchema,
  listPluginsResponseSchema,
  pluginActionRequestSchema,
  pluginAlreadyInstalledDetailsSchema,
  pluginBackendCallRequestSchema,
  pluginBackendCallResponseSchema,
  type PluginBackendInfoWire,
  pluginCapabilitiesSchema,
  pluginDiagnosticReportRequestSchema,
  pluginDiagnosticReportResponseSchema,
  pluginFsDeleteRequestSchema,
  type PluginFsEntryWire,
  pluginFsListRequestSchema,
  pluginFsListResponseSchema,
  pluginFsMutationResponseSchema,
  pluginFsReadRequestSchema,
  pluginFsReadResponseSchema,
  pluginFsWriteRequestSchema,
  pluginIdParamSchema,
  pluginInfoQuerySchema,
  pluginInfoSchema,
  pluginKvGetResponseSchema,
  pluginKvKeyParamSchema,
  pluginKvListResponseSchema,
  pluginKvPutRequestSchema,
  pluginKvQuerySchema,
  pluginCustomMarketplacesResponseSchema,
  pluginMarketplaceQuerySchema,
  pluginMarketplaceResponseSchema,
  pluginMcpToolCallParamSchema,
  pluginMcpToolCallRequestSchema,
  pluginMcpToolCallResponseSchema,
  pluginNetFetchRequestSchema,
  pluginNetFetchResponseSchema,
  pluginPackageExportResponseSchema,
  pluginProviderIdParamSchema,
  pluginSummarySchema,
  pluginUiGovernanceWireSchema,
  pluginWorkspaceGitStatusRequestSchema,
  pluginWorkspaceGitStatusResponseSchema,
  pluginWorkspaceListFilesRequestSchema,
  pluginWorkspaceListFilesResponseSchema,
  pluginWorkspaceReadTextRequestSchema,
  pluginWorkspaceReadTextResponseSchema,
  pluginWorktreeCheckMergedRequestSchema,
  pluginWorktreeCheckMergedResponseSchema,
  previewPluginRequestSchema,
  registerPluginProviderRequestSchema,
  registerPluginProviderResponseSchema,
  resolvedPluginSettingsResponseSchema,
  scopedPluginIdParamSchema,
  unregisterPluginProviderResponseSchema,
  updatePluginGovernanceRequestSchema,
  updatePluginSettingsRequestSchema,
  type PluginCapabilitiesWire,
  type PluginInfoWire,
  type PluginMarketplaceEntryWire,
  type PluginMarketplaceLocalizedTextWire,
  type PluginMcpServerInfoWire,
  type PluginSkillInfoWire,
  type PluginSummaryWire,
  type PluginUiGovernanceWire,
  type PluginUiManifestWire,
  type PluginUiPermissionsWire,
} from '../protocol/rest-plugin';
import {
  type CustomMarketplaceSource,
  invokePluginBackend,
  loadCustomMarketplaces,
  readCappedBodyBuffer,
} from '../services/plugins/customMarketplaces';
import type { PluginMcpDirectCaller } from '../services/plugins/pluginMcpCaller';
import {
  registerPluginRuntimeProvider,
  unregisterPluginRuntimeProvider,
} from '../services/plugins/pluginProviderOps';
import {
  listEnabledPluginModesWire,
  readSessionPluginModes,
  writeSessionPluginModes,
} from '../services/plugins/pluginModesOps';
import { type ActionTable, dispatchAction } from './action-dispatch';
import { parseActionSuffix } from './action-suffix';
import { derivePluginAssetToken } from './pluginAssets';

const execFileAsync = promisify(execFile);

interface PluginsReply {
  code?(statusCode: number): PluginsReply;
  type?(contentType: string): unknown;
  send(payload: unknown): unknown;
}

type PluginsBodyRouteMethod = (
  path: string,
  options: { preHandler: unknown[]; schema?: Record<string, unknown>; bodyLimit?: number },
  handler: (
    req: { id: string; body: unknown; params: unknown; query?: unknown },
    reply: PluginsReply,
  ) => Promise<void> | void,
) => unknown;

type PluginsNoBodyRouteMethod = (
  path: string,
  options: { preHandler?: unknown[]; schema?: Record<string, unknown> },
  handler: (
    req: { id: string; params: unknown; query?: unknown },
    reply: PluginsReply,
  ) => Promise<void> | void,
) => unknown;

interface PluginsRouteHost {
  get: PluginsNoBodyRouteMethod;
  post: PluginsBodyRouteMethod;
  put: PluginsBodyRouteMethod;
  delete: PluginsNoBodyRouteMethod;
  addHook?(name: 'onClose', hook: () => Promise<void> | void): unknown;
}

export interface RegisterPluginsRoutesOptions {
  readonly serverVersion?: string;
  readonly assetToken?: string;
  readonly pluginMcpCaller?: PluginMcpDirectCaller;
  readonly getProtectedLoopbackPorts?: () => ReadonlySet<number>;
}

const pluginActions: ActionTable<'enable' | 'disable' | 'remove' | 'reload', PluginActionExtra> = {
  enable: { handle: enablePluginAction },
  disable: { handle: disablePluginAction },
  remove: { handle: removePluginAction },
  reload: { handle: reloadPluginAction },
};

type PluginActionExtra = {
  readonly plugins: IPluginService;
};

type PluginActionCtx = PluginActionExtra & { readonly id: string; readonly body: unknown };

async function enablePluginAction(ctx: PluginActionCtx): Promise<void> {
  await ctx.plugins.setPluginEnabled({ id: ctx.id, enabled: true });
}

async function disablePluginAction(ctx: PluginActionCtx): Promise<void> {
  await ctx.plugins.setPluginEnabled({ id: ctx.id, enabled: false });
}

async function removePluginAction(ctx: PluginActionCtx): Promise<void> {
  const deleteData =
    typeof ctx.body === 'object' &&
    ctx.body !== null &&
    (ctx.body as { delete_data?: unknown }).delete_data === true;
  await ctx.plugins.removePlugin({ id: ctx.id, deleteData });
}

async function reloadPluginAction(ctx: PluginActionCtx): Promise<void> {
  if (ctx.plugins.reloadPlugin) {
    await ctx.plugins.reloadPlugin({ id: ctx.id });
  } else {
    await ctx.plugins.reloadPlugins();
  }
}

const CAPABILITY_ROW_IDS: Readonly<Record<string, string>> = {
  'kimi-cu': 'kimi-cu',
  'kimi-cu-win': 'kimi-cu',
  'kimi-browser-extension': 'kimi-webbridge',
};

type MarketplaceCapabilityDescriptor = ReturnType<ICapabilityService['describeCapabilities']>[number];

export function isVisibleMarketplaceCapability(
  descriptor: MarketplaceCapabilityDescriptor,
  capabilityId: string | undefined,
  pluginId: string,
): boolean {
  return (
    descriptor.id === capabilityId &&
    descriptor.pluginId === pluginId &&
    (descriptor.supported || descriptor.unsupportedReason?.code === 'macos-version')
  );
}

function toUiPermissionsWire(perms: PluginUiPermissions | undefined): PluginUiPermissionsWire {
  if (perms === undefined) return {};
  return {
    network: perms.network === undefined ? undefined : [...perms.network],
    sandbox: perms.sandbox === undefined ? undefined : [...perms.sandbox],
    scopes: perms.scopes === undefined ? undefined : [...perms.scopes],
  };
}

function fromUiPermissionsWire(
  wire: PluginUiPermissionsWire | undefined,
): PluginUiPermissions | undefined {
  if (wire === undefined) return undefined;
  return {
    network: wire.network,
    sandbox: wire.sandbox,
    scopes: wire.scopes,
  };
}

type PluginSettingSource = NonNullable<PluginUiManifest['settings']>[number];

function toUiSettingWire(setting: PluginSettingSource) {
  return {
    key: setting.key,
    title: setting.title,
    description: setting.description,
    type: setting.type,
    default: setting.default,
    options:
      setting.options === undefined
        ? undefined
        : setting.options.map((o) => ({ label: o.label, value: o.value })),
  };
}

function toUiManifestWire(ui: PluginUiManifest | undefined): PluginUiManifestWire | undefined {
  if (ui === undefined) return undefined;
  return {
    api_version: ui.apiVersion,
    main: ui.main,
    entry_path: ui.entryPath,
    display_name: ui.displayName,
    icon: ui.icon,
    ...(ui.activationEvents !== undefined
      ? { activation_events: [...ui.activationEvents] }
      : {}),
    pages: ui.pages?.map((p) => ({
      id: p.id,
      title: p.title,
      icon: p.icon,
      url: p.url,
    })),
    panels: ui.panels?.map((p) => ({
      id: p.id,
      title: p.title,
      icon: p.icon,
      url: p.url,
      expandable: p.expandable,
      keep_alive: p.keepAlive,
    })),
    session_cards: ui.sessionCards?.map((c) => ({
      id: c.id,
      title: c.title,
      url: c.url,
      order: c.order,
      collapsed: c.collapsed,
    })),
    selection_actions: ui.selectionActions?.map((a) => ({
      id: a.id,
      title: a.title,
      icon: a.icon,
    })),
    marketplaces: ui.marketplaces?.map((m) => ({
      id: m.id,
      title: m.title,
      url: m.url,
      ...(m.page !== undefined ? { page: m.page } : {}),
    })),
    permissions: ui.permissions === undefined ? undefined : toUiPermissionsWire(ui.permissions),
    settings: ui.settings?.map(toUiSettingWire),
    trust_level: ui.trustLevel,
  };
}

function toUiGovernanceWire(snapshot: PluginUiGovernanceSnapshot): PluginUiGovernanceWire {
  return {
    plugin_id: snapshot.pluginId,
    trust_level: snapshot.trustLevel,
    local_process_trusted: snapshot.localProcessTrusted,
    declared_permissions: toUiPermissionsWire(snapshot.declaredPermissions),
    granted_permissions: toUiPermissionsWire(snapshot.grantedPermissions),
    pending_permissions: toUiPermissionsWire(snapshot.pendingPermissions),
    has_pending_permissions: snapshot.hasPendingPermissions,
    disabled_capabilities: [...snapshot.disabledCapabilities],
    effective_permissions: toUiPermissionsWire(snapshot.effectivePermissions),
    scope_mode: snapshot.scopeMode,
    enabled_workspace_ids: [...snapshot.enabledWorkspaceIds],
    settings_schema: snapshot.settingsSchema.map(toUiSettingWire),
    settings: { ...snapshot.settings },
    secret_set_keys: [...snapshot.secretSetKeys],
    data_dir_bytes: snapshot.dataDirBytes,
  };
}

function toFsEntryWire(entry: PluginFsEntry): PluginFsEntryWire {
  return {
    name: entry.name,
    path: entry.path,
    is_directory: entry.isDirectory,
    size: entry.size,
    updated_at: entry.updatedAt,
  };
}

interface SummaryWireContext {
  readonly serverVersion: string;
  readonly serverSecret?: string;
  readonly uiPluginsEnabled: boolean;
}

function toPluginSummaryWire(
  summary: PluginSummary,
  uiGovernance: PluginUiGovernanceSnapshot | undefined,
  ctx: SummaryWireContext,
): PluginSummaryWire {
  const compat = checkPluginApiVersionCompatibility(summary.ui?.apiVersion, ctx.serverVersion);
  const hasVersionConstraint = summary.ui?.apiVersion !== undefined;
  const perPluginToken =
    ctx.uiPluginsEnabled && ctx.serverSecret !== undefined
      ? derivePluginAssetToken(ctx.serverSecret, summary.id)
      : undefined;

  return {
    id: summary.id,
    display_name: summary.displayName,
    description: summary.description,
    short_description: summary.shortDescription,
    long_description: summary.longDescription,
    version: summary.version,
    enabled: summary.enabled,
    state: summary.state,
    skill_count: summary.skillCount,
    mcp_server_count: summary.mcpServerCount,
    enabled_mcp_server_count: summary.enabledMcpServerCount,
    hook_count: summary.hookCount,
    command_count: summary.commandCount,
    ...(summary.hasBackend === true ? { has_backend: true } : {}),
    has_errors: summary.hasErrors,
    diagnostics: summary.diagnostics?.map((diagnostic) => ({
      severity: diagnostic.severity,
      message: diagnostic.message,
    })),
    managed: summary.managed,
    source: summary.source,
    origin: summary.origin,
    catalog_id: summary.catalogId,
    installed_at: summary.installedAt,
    updated_at: summary.updatedAt,
    locally_modified: summary.locallyModified === true ? true : undefined,
    original_source: summary.originalSource,
    github:
      summary.github === undefined
        ? undefined
        : {
            owner: summary.github.owner,
            repo: summary.github.repo,
            ref: { kind: summary.github.ref.kind, value: summary.github.ref.value },
            installed_sha: summary.github.installedSha,
          },
    static_agents:
      summary.staticAgents === undefined
        ? undefined
        : summary.staticAgents.map((a) => ({ name: a.name, description: a.description })),
    icon: summary.icon ?? summary.ui?.icon,
    trust_level: summary.trustLevel,
    engine_compatible: hasVersionConstraint ? compat.compatible : undefined,
    engine_required: compat.required,
    host_version: ctx.uiPluginsEnabled ? ctx.serverVersion : undefined,
    asset_token: perPluginToken,
    ui: toUiManifestWire(summary.ui),
    ui_governance: uiGovernance === undefined ? undefined : toUiGovernanceWire(uiGovernance),
    ...(summary.interfaceLocales !== undefined
      ? { interface_locales: summary.interfaceLocales }
      : {}),
  };
}

function toPluginSkillInfoWire(skill: PluginSkillInfo): PluginSkillInfoWire {
  return {
    name: skill.name,
    display_name: skill.displayName,
    description: skill.description,
  };
}

function toPluginMcpServerInfoWire(server: PluginMcpServerInfo): PluginMcpServerInfoWire {
  return {
    name: server.name,
    display_name: server.displayName,
    description: server.description,
    icon_url: server.iconUrl,
    runtime_name: server.runtimeName,
    enabled: server.enabled,
    transport: server.transport,
    command: server.command,
    args: server.args === undefined ? undefined : [...server.args],
    cwd: server.cwd,
    url: server.url,
    env_keys: server.envKeys === undefined ? undefined : [...server.envKeys],
    header_keys: server.headerKeys === undefined ? undefined : [...server.headerKeys],
  };
}

function toPluginBackendInfoWire(backend: PluginBackendInfo): PluginBackendInfoWire {
  return {
    entry: backend.entry,
    enabled: backend.enabled,
    ...(backend.envKeys !== undefined ? { env_keys: [...backend.envKeys] } : {}),
  };
}

function toPluginCapabilitiesWire(capabilities: PluginCapabilities): PluginCapabilitiesWire {
  return {
    ...(capabilities.target !== undefined
      ? {
          target: {
            id: capabilities.target.id,
            display_name: capabilities.target.displayName,
            version: capabilities.target.version,
            description: capabilities.target.description,
            icon: capabilities.target.icon,
            hook_count: capabilities.target.hookCount,
            ...(capabilities.target.hasBackend === true ? { has_backend: true } : {}),
          },
        }
      : {}),
    skills: capabilities.skills.map(toPluginSkillInfoWire),
    mcp_servers: capabilities.mcpServers.map(toPluginMcpServerInfoWire),
    ...(capabilities.hooks !== undefined
      ? {
          hooks: capabilities.hooks.map((h) => ({
            event: h.event,
            matcher: h.matcher,
            command: h.command,
            timeout: h.timeout,
          })),
        }
      : {}),
    ...(capabilities.backend !== undefined
      ? { backend: toPluginBackendInfoWire(capabilities.backend) }
      : {}),
    ...(capabilities.staticAgents !== undefined
      ? {
          static_agents: capabilities.staticAgents.map((a) => ({
            name: a.name,
            description: a.description,
          })),
        }
      : {}),
    trust_level: capabilities.trustLevel,
    ui: toUiManifestWire(capabilities.ui),
  };
}

function toPluginInfoWire(
  info: PluginInfo,
  uiGovernance: PluginUiGovernanceSnapshot | undefined,
  ctx: SummaryWireContext,
): PluginInfoWire {
  return {
    ...toPluginSummaryWire(info, uiGovernance, ctx),
    root: info.root,
    updated_at: info.updatedAt,
    manifest_kind: info.manifestKind,
    manifest_path: info.manifestPath,
    skills: info.skills.map(toPluginSkillInfoWire),
    mcp_servers: info.mcpServers.map(toPluginMcpServerInfoWire),
    ...(info.hooks !== undefined
      ? {
          hooks: info.hooks.map((h) => ({
            event: h.event,
            matcher: h.matcher,
            command: h.command,
            timeout: h.timeout,
          })),
        }
      : {}),
    ...(info.backend !== undefined ? { backend: toPluginBackendInfoWire(info.backend) } : {}),
    shadowed_manifest_path: info.shadowedManifestPath,
    diagnostics: info.diagnostics.map((d) => ({ severity: d.severity, message: d.message })),
  };
}

function toMarketplaceLocaleWire(
  locale: PluginMarketplaceLocale | undefined,
): Record<string, string | PluginMarketplaceLocalizedTextWire | undefined> | undefined {
  if (locale === undefined) return undefined;
  const out: Record<string, string | PluginMarketplaceLocalizedTextWire | undefined> = {};
  for (const [key, value] of Object.entries(locale)) {
    if (key === 'defaultLocale') {
      if (typeof value === 'string') out['default_locale'] = value;
      continue;
    }
    if (typeof value === 'string' || value === undefined) {
      out[key] = value;
      continue;
    }
    out[key] = {
      display_name: value.displayName,
      cli_description: value.cliDescription,
      long_description: value.longDescription,
      short_description: value.shortDescription,
    };
  }
  return out;
}

function toMarketplaceDistributionWire(
  dist: PluginMarketplaceDistribution | undefined,
): PluginMarketplaceEntryWire['distribution'] {
  if (dist === undefined) return undefined;
  return {
    category: dist.category,
    region: dist.region,
    default_install: dist.defaultInstall,
    weight: dist.weight,
    user_level: dist.userLevel,
  };
}

function shouldAttachGovernanceSnapshot(summary: PluginSummary): boolean {
  return summary.ui !== undefined || summary.trustLevel === 'local-process';
}

async function collectCustomMarketplaceSources(
  core: Scope,
  locale: string | undefined,
): Promise<CustomMarketplaceSource[]> {
  if (!core.accessor.get(IFlagService).enabled(UI_PLUGINS_FLAG_ID)) return [];
  const installed = await core.accessor
    .get(IPluginService)
    .listPlugins(locale !== undefined ? { locale } : undefined);
  const governance = core.accessor.get(IPluginUiGovernanceService);
  const sources: CustomMarketplaceSource[] = [];
  for (const plugin of installed) {
    const declared = plugin.ui?.marketplaces;
    if (!plugin.enabled || declared === undefined || declared.length === 0) continue;
    const snap = await governance.getSnapshot(plugin.id, plugin.ui, plugin.trustLevel);
    if (
      !(snap.effectivePermissions.scopes ?? []).includes('plugins:manage') ||
      snap.disabledCapabilities.includes('marketplaces')
    ) {
      continue;
    }
    for (const marketplace of declared) {
      sources.push({
        id: marketplace.id,
        pluginId: plugin.id,
        title: marketplace.title,
        url: marketplace.url,
      });
    }
  }
  return sources;
}

function fetchApprovedCustomMarketplaces(core: Scope, locale: string | undefined) {
  return collectCustomMarketplaceSources(core, locale)
    .then((sources) => loadCustomMarketplaces(sources, locale))
    .catch(() => []);
}

export function registerPluginsRoutes(
  app: PluginsRouteHost,
  core: Scope,
  opts: RegisterPluginsRoutesOptions = {},
): void {
  const serverVersion = opts.serverVersion ?? '0.0.0';
  const getPluginService = (): IPluginService => core.accessor.get(IPluginService);

  const wireCtx = (): SummaryWireContext => ({
    serverVersion,
    serverSecret: opts.assetToken,
    uiPluginsEnabled: core.accessor.get(IFlagService).enabled(UI_PLUGINS_FLAG_ID),
  });

  const marketplaceRoute = defineRoute(
    {
      method: 'GET',
      path: '/plugins/marketplace',
      querystring: pluginMarketplaceQuerySchema,
      success: { data: pluginMarketplaceResponseSchema },
      errors: {},
      description: 'List the plugin marketplace catalog merged with live install state',
      tags: ['plugins'],
      operationId: 'listPluginMarketplace',
    },
    async (req, reply) => {
      const customMarketplacesPromise = fetchApprovedCustomMarketplaces(core, req.query.locale);
      let marketplace: PluginMarketplace;
      try {
        marketplace = await core.accessor.get(IPluginMarketplaceService).listMarketplace();
      } catch (error) {
        reply.send(
          errEnvelope(
            ErrorCode.INTERNAL_ERROR,
            `Plugin marketplace is unavailable: ${error instanceof Error ? error.message : String(error)}`,
            req.id,
            isMarketplaceNetworkError(error) ? { reason: 'network' } : undefined,
          ),
        );
        return;
      }
      const marketplaceIsDefault = await core
        .accessor.get(IPluginMarketplaceService)
        .isDefaultMarketplace();
      const plugins = core.accessor.get(IPluginService);
      await plugins.reconcileAvailability(marketplace);
      const installed = await plugins.listPlugins();
      const byId = new Map(installed.map((p) => [p.id, p]));
      const byCatalogId = new Map(
        installed.filter((p) => p.catalogId !== undefined).map((p) => [p.catalogId, p]),
      );
      const capabilities = core.accessor.get(ICapabilityService).describeCapabilities();
      const bootstrap = core.accessor.get(IBootstrapService);
      const client = pluginClientForIdentity(
        bootstrap.clientIdentity.platform,
        bootstrap.args.surface,
      );
      const entries: PluginMarketplaceEntryWire[] = [];
      for (const entry of marketplace.plugins) {
        if (entry.id === 'kimi-webbridge') continue;
        if (!marketplaceEntryVisibleOnHost(entry, client, bootstrap.platform)) continue;
        const capabilityId = marketplaceIsDefault ? CAPABILITY_ROW_IDS[entry.id] : undefined;
        const capability = capabilities.find((descriptor) =>
          isVisibleMarketplaceCapability(descriptor, capabilityId, entry.id),
        );
        if (capabilityId !== undefined && capability === undefined) continue;

        const byIdRecord = byId.get(entry.id);
        const record =
          capability !== undefined
            ? capability.id === 'kimi-webbridge'
              ? (byIdRecord ?? byId.get('kimi-webbridge'))
              : byIdRecord
            : (byCatalogId.get(entry.id) ??
              (byIdRecord?.origin === 'unknown' ? byIdRecord : undefined));
        const installedInfo =
          record === undefined ? undefined : { enabled: record.enabled, version: record.version };
        const updateAvailable =
          computeUpdateStatus(entry.version, record?.version, record !== undefined).kind ===
          'update';
        entries.push({
          id: entry.id,
          classification:
            entry.classification ?? (entry.tier === 'official' ? 'official' : 'third_party'),
          tier: entry.tier ?? 'third-party',
          display_name: entry.displayName,
          description: entry.description,
          short_description: entry.shortDescription,
          long_description: entry.longDescription,
          homepage: entry.homepage,
          keywords: entry.keywords === undefined ? undefined : [...entry.keywords],
          version: entry.version,
          source: entry.source,
          icon_url: entry.iconUrl,
          sha256sum: entry.sha256sum,
          filename: entry.filename,
          cli_description: entry.cliDescription,
          locale: toMarketplaceLocaleWire(entry.locale),
          default_locale: entry.locale?.defaultLocale,
          platforms: entry.platforms === undefined ? undefined : [...entry.platforms],
          distribution: toMarketplaceDistributionWire(entry.distribution),
          billing: entry.billing,
          installed: installedInfo,
          update_available: updateAvailable ? true : undefined,
          capability_id: capability?.id,
        });
      }
      const customMarketplaces = await customMarketplacesPromise;
      reply.send(
        okEnvelope(
          {
            entries,
            ...(customMarketplaces.length > 0 ? { custom_marketplaces: customMarketplaces } : {}),
          },
          req.id,
        ),
      );
    },
  );
  app.get(
    marketplaceRoute.path,
    marketplaceRoute.options,
    marketplaceRoute.handler as Parameters<PluginsRouteHost['get']>[2],
  );

  const customMarketplacesRoute = defineRoute(
    {
      method: 'GET',
      path: '/plugins/custom-marketplaces',
      querystring: pluginMarketplaceQuerySchema,
      success: { data: pluginCustomMarketplacesResponseSchema },
      errors: {},
      description: 'List custom plugin marketplaces contributed by enabled UI plugins',
      tags: ['plugins'],
      operationId: 'listCustomPluginMarketplaces',
      hide: true,
    },
    async (req, reply) => {
      const customMarketplaces = await fetchApprovedCustomMarketplaces(core, req.query.locale);
      reply.send(okEnvelope({ custom_marketplaces: customMarketplaces }, req.id));
    },
  );
  app.get(
    customMarketplacesRoute.path,
    customMarketplacesRoute.options,
    customMarketplacesRoute.handler as Parameters<PluginsRouteHost['get']>[2],
  );

  const pluginModeItemWireSchema = z.object({
    key: z.string(),
    plugin_id: z.string(),
    id: z.string(),
    title: z.string(),
    description: z.string().optional(),
    icon: z.string().optional(),
    slash_command: z.string().optional(),
    tools: z.array(z.string()).optional(),
  });
  const listPluginModesRoute = defineRoute(
    {
      method: 'GET',
      path: '/plugins/modes',
      querystring: z.object({
        locale: z.string().optional(),
        workspace_id: z.string().optional(),
      }),
      success: { data: z.object({ modes: z.array(pluginModeItemWireSchema) }) },
      errors: {},
      description: 'List declarative session modes contributed by enabled plugins',
      tags: ['plugins'],
      hide: true,
    },
    async (req, reply) => {
      const modes = await listEnabledPluginModesWire(core, {
        locale: req.query.locale,
        workspaceId: req.query.workspace_id,
      });
      reply.send(okEnvelope({ modes }, req.id));
    },
  );
  app.get(
    listPluginModesRoute.path,
    listPluginModesRoute.options,
    listPluginModesRoute.handler as Parameters<PluginsRouteHost['get']>[2],
  );

  const sessionPluginModesParamSchema = z.object({ session_id: z.string().min(1) });
  const sessionPluginModesDataSchema = z.object({
    session_id: z.string(),
    plugin_modes: z.array(z.string()),
  });
  const getSessionPluginModesRoute = defineRoute(
    {
      method: 'GET',
      path: '/sessions/{session_id}/plugin-modes',
      params: sessionPluginModesParamSchema,
      success: { data: sessionPluginModesDataSchema },
      errors: { [ErrorCode.SESSION_NOT_FOUND]: {} },
      description: 'Read active plugin modes for a session',
      tags: ['plugins'],
      hide: true,
    },
    async (req, reply) => {
      const modes = await readSessionPluginModes(core, req.params.session_id);
      if (modes === undefined) {
        reply.send(
          errEnvelope(ErrorCode.SESSION_NOT_FOUND, `Session "${req.params.session_id}" not found`, req.id),
        );
        return;
      }
      reply.send(okEnvelope({ session_id: req.params.session_id, plugin_modes: modes }, req.id));
    },
  );
  app.get(
    getSessionPluginModesRoute.path,
    getSessionPluginModesRoute.options,
    getSessionPluginModesRoute.handler as Parameters<PluginsRouteHost['get']>[2],
  );

  const putSessionPluginModesRoute = defineRoute(
    {
      method: 'PUT',
      path: '/sessions/{session_id}/plugin-modes',
      params: sessionPluginModesParamSchema,
      body: z.object({ plugin_modes: z.array(z.string()) }),
      success: { data: sessionPluginModesDataSchema },
      errors: { [ErrorCode.SESSION_NOT_FOUND]: {}, [ErrorCode.VALIDATION_FAILED]: {} },
      description: 'Replace active plugin modes for a session',
      tags: ['plugins'],
      hide: true,
    },
    async (req, reply) => {
      const next = await writeSessionPluginModes(core, req.params.session_id, req.body.plugin_modes);
      if (next === undefined) {
        reply.send(
          errEnvelope(ErrorCode.SESSION_NOT_FOUND, `Session "${req.params.session_id}" not found`, req.id),
        );
        return;
      }
      reply.send(okEnvelope({ session_id: req.params.session_id, plugin_modes: next }, req.id));
    },
  );
  app.put(
    putSessionPluginModesRoute.path,
    putSessionPluginModesRoute.options,
    putSessionPluginModesRoute.handler as Parameters<PluginsRouteHost['put']>[2],
  );

  const listRoute = defineRoute(
    {
      method: 'GET',
      path: '/plugins',
      querystring: listPluginsQuerySchema,
      success: { data: listPluginsResponseSchema },
      errors: {},
      description: 'List installed plugins',
      tags: ['plugins'],
      operationId: 'listPlugins',
    },
    async (req, reply) => {
      const plugins = await core.accessor
        .get(IPluginService)
        .listPlugins(req.query.locale !== undefined ? { locale: req.query.locale } : undefined);
      const governance = core.accessor.get(IPluginUiGovernanceService);
      const ctx = wireCtx();
      const wires = await Promise.all(
        plugins.map(async (plugin) => {
          const snap = shouldAttachGovernanceSnapshot(plugin)
            ? await governance.getSnapshot(plugin.id, plugin.ui, plugin.trustLevel)
            : undefined;
          return toPluginSummaryWire(plugin, snap, ctx);
        }),
      );
      reply.send(
        okEnvelope(
          {
            plugins: wires,
            ...(ctx.uiPluginsEnabled
              ? {
                  ui_plugins_enabled: true,
                  host_version: serverVersion,
                }
              : {}),
          },
          req.id,
        ),
      );
    },
  );
  app.get(
    listRoute.path,
    listRoute.options,
    listRoute.handler as Parameters<PluginsRouteHost['get']>[2],
  );

  const getGovernanceRoute = defineRoute(
    {
      method: 'GET',
      path: '/plugins/{plugin_id}/governance',
      hide: true,
      params: scopedPluginIdParamSchema,
      success: { data: pluginUiGovernanceWireSchema },
      errors: { [ErrorCode.PLUGIN_NOT_FOUND]: {} },
      description:
        'Get UI permissions, trust status, workspace scope, local data usage, and masked settings for an installed plugin',
      tags: ['plugins'],
      operationId: 'getPluginUiGovernance',
    },
    async (req, reply) => {
      try {
        const info = await core.accessor
          .get(IPluginService)
          .getPluginInfo({ id: req.params.plugin_id, refreshLocalModifications: false });
        const snap = await core.accessor
          .get(IPluginUiGovernanceService)
          .getSnapshot(info.id, info.manifest?.ui, info.trustLevel);
        reply.send(okEnvelope(toUiGovernanceWire(snap), req.id));
      } catch (error) {
        reply.send(mapPluginError(error, req.id));
      }
    },
  );
  app.get(
    getGovernanceRoute.path,
    getGovernanceRoute.options,
    getGovernanceRoute.handler as Parameters<PluginsRouteHost['get']>[2],
  );

  const updateGovernanceRoute = defineRoute(
    {
      method: 'PUT',
      path: '/plugins/{plugin_id}/governance',
      hide: true,
      params: scopedPluginIdParamSchema,
      body: updatePluginGovernanceRequestSchema,
      success: { data: pluginUiGovernanceWireSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
      },
      description:
        'Approve pending permissions, update local-process trust, toggle workspace scope, or disable capabilities',
      tags: ['plugins'],
      operationId: 'updatePluginUiGovernance',
    },
    async (req, reply) => {
      try {
        const info = await core.accessor
          .get(IPluginService)
          .getPluginInfo({ id: req.params.plugin_id, refreshLocalModifications: false });
        const snap = await core.accessor
          .get(IPluginUiGovernanceService)
          .updateGovernance(
            info.id,
            info.manifest?.ui,
            {
              approvePermissions: req.body.approve_permissions,
              grantedPermissions: fromUiPermissionsWire(req.body.granted_permissions),
              localProcessTrusted: req.body.local_process_trusted,
              disabledCapabilities: req.body.disabled_capabilities,
              scopeMode: req.body.scope_mode,
              enabledWorkspaceIds: req.body.enabled_workspace_ids,
            },
            info.trustLevel,
          );
        reply.send(okEnvelope(toUiGovernanceWire(snap), req.id));
      } catch (error) {
        reply.send(mapPluginError(error, req.id));
      }
    },
  );
  app.put(
    updateGovernanceRoute.path,
    updateGovernanceRoute.options,
    updateGovernanceRoute.handler as Parameters<PluginsRouteHost['put']>[2],
  );

  const updateSettingsRoute = defineRoute(
    {
      method: 'PUT',
      path: '/plugins/{plugin_id}/settings',
      hide: true,
      params: scopedPluginIdParamSchema,
      body: updatePluginSettingsRequestSchema,
      success: { data: pluginUiGovernanceWireSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
      },
      description:
        'Update plugin UI settings (secret values are encrypted in ui-secrets.json and masked in the response)',
      tags: ['plugins'],
      operationId: 'updatePluginUiSettings',
    },
    async (req, reply) => {
      try {
        const info = await core.accessor
          .get(IPluginService)
          .getPluginInfo({ id: req.params.plugin_id, refreshLocalModifications: false });
        const snap = await core.accessor
          .get(IPluginUiGovernanceService)
          .updateSettings(info.id, info.manifest?.ui, req.body.values, info.trustLevel);
        reply.send(okEnvelope(toUiGovernanceWire(snap), req.id));
      } catch (error) {
        reply.send(mapPluginError(error, req.id));
      }
    },
  );
  app.put(
    updateSettingsRoute.path,
    updateSettingsRoute.options,
    updateSettingsRoute.handler as Parameters<PluginsRouteHost['put']>[2],
  );

  const resolveSettingsRoute = defineRoute(
    {
      method: 'POST',
      path: '/plugins/{plugin_id}/settings::resolve',
      params: scopedPluginIdParamSchema,
      success: { data: resolvedPluginSettingsResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
      },
      description:
        'Resolve decrypted settings for an enabled UI plugin on behalf of the host bridge (requires ui_plugins enabled)',
      tags: ['plugins'],
      operationId: 'resolvePluginUiSettings',
      hide: true,
    },
    async (req, reply) => {
      try {
        if (!core.accessor.get(IFlagService).enabled(UI_PLUGINS_FLAG_ID)) {
          reply.send(
            errEnvelope(
              ErrorCode.VALIDATION_FAILED,
              'UI plugins experimental flag "ui_plugins" is disabled',
              req.id,
            ),
          );
          return;
        }
        const info = await core.accessor
          .get(IPluginService)
          .getPluginInfo({ id: req.params.plugin_id, refreshLocalModifications: false });
        if (!info.enabled || info.state !== 'ok') {
          reply.send(
            errEnvelope(
              ErrorCode.VALIDATION_FAILED,
              `Plugin "${info.id}" is not enabled`,
              req.id,
            ),
          );
          return;
        }
        const settings = await core.accessor
          .get(IPluginUiGovernanceService)
          .getResolvedSettings(info.id, info.manifest?.ui);
        reply.send(okEnvelope({ plugin_id: info.id, settings: { ...settings } }, req.id));
      } catch (error) {
        reply.send(mapPluginError(error, req.id));
      }
    },
  );
  app.post(
    resolveSettingsRoute.path,
    resolveSettingsRoute.options,
    resolveSettingsRoute.handler as Parameters<PluginsRouteHost['post']>[2],
  );

  const listKvRoute = defineRoute(
    {
      method: 'GET',
      path: '/plugins/{plugin_id}/kv',
      params: scopedPluginIdParamSchema,
      querystring: pluginKvQuerySchema,
      success: { data: pluginKvListResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
      },
      description: 'List keys in the isolated global or workspace-scoped ext:<pluginId> KV store',
      tags: ['plugins'],
      operationId: 'listPluginKvKeys',
      hide: true,
    },
    async (req, reply) => {
      try {
        const pluginId = await assertUiPluginInstalledForStorage(core, req.params.plugin_id);
        const wsId = req.query.workspace_id;
        const keys = await core.accessor
          .get(IPluginUiGovernanceService)
          .kv.listKeys(pluginId, wsId);
        const namespace = wsId ? `ext:${pluginId}:ws:${wsId}` : `ext:${pluginId}`;
        reply.send(okEnvelope({ namespace, keys: [...keys] }, req.id));
      } catch (error) {
        reply.send(mapPluginError(error, req.id));
      }
    },
  );
  app.get(
    listKvRoute.path,
    listKvRoute.options,
    listKvRoute.handler as Parameters<PluginsRouteHost['get']>[2],
  );

  const getKvRoute = defineRoute(
    {
      method: 'GET',
      path: '/plugins/{plugin_id}/kv/{key}',
      params: pluginKvKeyParamSchema,
      querystring: pluginKvQuerySchema,
      success: { data: pluginKvGetResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
      },
      description: 'Get one key from the isolated ext:<pluginId> KV store (returns null if absent)',
      tags: ['plugins'],
      operationId: 'getPluginKvValue',
      hide: true,
    },
    async (req, reply) => {
      try {
        const pluginId = await assertUiPluginInstalledForStorage(core, req.params.plugin_id);
        const value = await core.accessor
          .get(IPluginUiGovernanceService)
          .kv.get(pluginId, req.params.key, req.query.workspace_id);
        reply.send(okEnvelope({ key: req.params.key, value }, req.id));
      } catch (error) {
        reply.send(mapPluginError(error, req.id));
      }
    },
  );
  app.get(
    getKvRoute.path,
    getKvRoute.options,
    getKvRoute.handler as Parameters<PluginsRouteHost['get']>[2],
  );

  const putKvRoute = defineRoute(
    {
      method: 'PUT',
      path: '/plugins/{plugin_id}/kv/{key}',
      params: pluginKvKeyParamSchema,
      querystring: pluginKvQuerySchema,
      body: pluginKvPutRequestSchema,
      success: { data: z.object({ ok: z.literal(true) }) },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
      },
      description: 'Set one key in the isolated ext:<pluginId> KV store (5 MB per-plugin quota)',
      tags: ['plugins'],
      operationId: 'setPluginKvValue',
      hide: true,
    },
    async (req, reply) => {
      try {
        const pluginId = await assertUiPluginInstalledForStorage(core, req.params.plugin_id);
        await core.accessor
          .get(IPluginUiGovernanceService)
          .kv.set(pluginId, req.params.key, req.body.value, req.query.workspace_id);
        reply.send(okEnvelope({ ok: true as const }, req.id));
      } catch (error) {
        reply.send(mapPluginError(error, req.id));
      }
    },
  );
  app.put(
    putKvRoute.path,
    putKvRoute.options,
    putKvRoute.handler as Parameters<PluginsRouteHost['put']>[2],
  );

  const deleteKvRoute = defineRoute(
    {
      method: 'DELETE',
      path: '/plugins/{plugin_id}/kv/{key}',
      params: pluginKvKeyParamSchema,
      querystring: pluginKvQuerySchema,
      success: { data: z.object({ ok: z.literal(true) }) },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
      },
      description: 'Delete one key from the isolated ext:<pluginId> KV store',
      tags: ['plugins'],
      operationId: 'deletePluginKvValue',
      hide: true,
    },
    async (req, reply) => {
      try {
        const pluginId = await assertUiPluginInstalledForStorage(core, req.params.plugin_id);
        await core.accessor
          .get(IPluginUiGovernanceService)
          .kv.delete(pluginId, req.params.key, req.query.workspace_id);
        reply.send(okEnvelope({ ok: true as const }, req.id));
      } catch (error) {
        reply.send(mapPluginError(error, req.id));
      }
    },
  );
  app.delete(
    deleteKvRoute.path,
    deleteKvRoute.options,
    deleteKvRoute.handler as Parameters<PluginsRouteHost['delete']>[2],
  );

  const fsReadRoute = defineRoute(
    {
      method: 'POST',
      path: '/plugins/{plugin_id}/fs::read',
      params: scopedPluginIdParamSchema,
      body: pluginFsReadRequestSchema,
      success: { data: pluginFsReadResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.FS_PATH_NOT_FOUND]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
      },
      description: 'Read a file from the locked ~/.kimi-code/plugin-data/<pluginId>/ directory',
      tags: ['plugins'],
      operationId: 'pluginFsRead',
      hide: true,
    },
    async (req, reply) => {
      try {
        const pluginId = await assertEnabledUiPluginId(core, req.params.plugin_id);
        const fsStore = core.accessor.get(IPluginUiGovernanceService).fs;
        const encoding = req.body.encoding ?? 'utf8';
        if (encoding === 'base64') {
          const bytes = await fsStore.readBytes(pluginId, req.body.path, req.body.workspace_id);
          reply.send(
            okEnvelope({ content: bytes.toString('base64'), encoding: 'base64' as const }, req.id),
          );
          return;
        }
        const text = await fsStore.readText(pluginId, req.body.path, req.body.workspace_id);
        reply.send(okEnvelope({ content: text, encoding: 'utf8' as const }, req.id));
      } catch (error) {
        reply.send(mapPluginError(error, req.id));
      }
    },
  );
  app.post(
    fsReadRoute.path,
    fsReadRoute.options,
    fsReadRoute.handler as Parameters<PluginsRouteHost['post']>[2],
  );

  const fsWriteRoute = defineRoute(
    {
      method: 'POST',
      path: '/plugins/{plugin_id}/fs::write',
      params: scopedPluginIdParamSchema,
      body: pluginFsWriteRequestSchema,
      success: { data: pluginFsMutationResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
      },
      description:
        'Write a file inside the locked ~/.kimi-code/plugin-data/<pluginId>/ directory (200 MB soft cap)',
      tags: ['plugins'],
      operationId: 'pluginFsWrite',
      hide: true,
    },
    async (req, reply) => {
      try {
        const pluginId = await assertEnabledUiPluginId(core, req.params.plugin_id);
        const fsStore = core.accessor.get(IPluginUiGovernanceService).fs;
        if (req.body.encoding === 'base64') {
          await fsStore.writeBytes(
            pluginId,
            req.body.path,
            Buffer.from(req.body.content, 'base64'),
            req.body.workspace_id,
          );
        } else {
          await fsStore.writeText(pluginId, req.body.path, req.body.content, req.body.workspace_id);
        }
        await sendFsMutationOk(fsStore, pluginId, req.id, reply);
      } catch (error) {
        reply.send(mapPluginError(error, req.id));
      }
    },
  );
  app.post(
    fsWriteRoute.path,
    fsWriteRoute.options,
    fsWriteRoute.handler as Parameters<PluginsRouteHost['post']>[2],
  );

  const sendFsMutationOk = async (
    fsStore: { getPluginDataUsageBytes(id: string): Promise<number> },
    pluginId: string,
    reqId: string,
    reply: PluginsReply,
  ): Promise<void> => {
    const bytes = await fsStore.getPluginDataUsageBytes(pluginId);
    reply.send(okEnvelope({ ok: true as const, data_dir_bytes: bytes }, reqId));
  };

  const fsListRoute = defineRoute(
    {
      method: 'POST',
      path: '/plugins/{plugin_id}/fs::list',
      params: scopedPluginIdParamSchema,
      body: pluginFsListRequestSchema,
      success: { data: pluginFsListResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.FS_PATH_NOT_FOUND]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
      },
      description: 'List entries inside the locked ~/.kimi-code/plugin-data/<pluginId>/ directory',
      tags: ['plugins'],
      operationId: 'pluginFsList',
      hide: true,
    },
    async (req, reply) => {
      try {
        const pluginId = await assertEnabledUiPluginId(core, req.params.plugin_id);
        const entries = await core.accessor
          .get(IPluginUiGovernanceService)
          .fs.list(pluginId, req.body.path ?? '', req.body.workspace_id);
        reply.send(okEnvelope({ entries: entries.map(toFsEntryWire) }, req.id));
      } catch (error) {
        reply.send(mapPluginError(error, req.id));
      }
    },
  );
  app.post(
    fsListRoute.path,
    fsListRoute.options,
    fsListRoute.handler as Parameters<PluginsRouteHost['post']>[2],
  );

  const fsDeleteRoute = defineRoute(
    {
      method: 'POST',
      path: '/plugins/{plugin_id}/fs::delete',
      params: scopedPluginIdParamSchema,
      body: pluginFsDeleteRequestSchema,
      success: { data: pluginFsMutationResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
      },
      description: 'Delete a file or directory inside ~/.kimi-code/plugin-data/<pluginId>/',
      tags: ['plugins'],
      operationId: 'pluginFsDelete',
      hide: true,
    },
    async (req, reply) => {
      try {
        const pluginId = await assertEnabledUiPluginId(core, req.params.plugin_id);
        const fsStore = core.accessor.get(IPluginUiGovernanceService).fs;
        await fsStore.delete(pluginId, req.body.path, {
          recursive: req.body.recursive,
          workspaceId: req.body.workspace_id,
        });
        await sendFsMutationOk(fsStore, pluginId, req.id, reply);
      } catch (error) {
        reply.send(mapPluginError(error, req.id));
      }
    },
  );
  app.post(
    fsDeleteRoute.path,
    fsDeleteRoute.options,
    fsDeleteRoute.handler as Parameters<PluginsRouteHost['post']>[2],
  );

  const worktreeCheckMergedRoute = defineRoute(
    {
      method: 'POST',
      path: '/plugins/{plugin_id}/worktrees::check-merged',
      params: scopedPluginIdParamSchema,
      body: pluginWorktreeCheckMergedRequestSchema,
      success: { data: pluginWorktreeCheckMergedResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.HOST_NOT_ALLOWED]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
      },
      description:
        'Check whether a worktree path is clean and its HEAD commit is merged into its base branch',
      tags: ['plugins'],
      operationId: 'pluginWorktreeCheckMerged',
      hide: true,
    },
    async (req, reply) => {
      await handlePluginWorktreeCheckMerged(core, req, reply);
    },
  );
  app.post(
    worktreeCheckMergedRoute.path,
    worktreeCheckMergedRoute.options,
    worktreeCheckMergedRoute.handler as Parameters<PluginsRouteHost['post']>[2],
  );

  const workspaceGitStatusRoute = defineRoute(
    {
      method: 'POST',
      path: '/plugins/{plugin_id}/workspace::git-status',
      params: scopedPluginIdParamSchema,
      body: pluginWorkspaceGitStatusRequestSchema,
      success: { data: pluginWorkspaceGitStatusResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.HOST_NOT_ALLOWED]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
        [ErrorCode.FS_DIRECTORY_NOT_FOUND]: {},
        [ErrorCode.FS_GIT_UNAVAILABLE]: {},
      },
      description:
        'Read structured Git branch, HEAD SHA, and changed file entries inside the authorized workspace or session worktree (requires workspace:git)',
      tags: ['plugins'],
      operationId: 'pluginWorkspaceGitStatus',
      hide: true,
    },
    async (req, reply) => {
      await handlePluginWorkspaceGitStatus(core, req, reply);
    },
  );
  app.post(
    workspaceGitStatusRoute.path,
    workspaceGitStatusRoute.options,
    workspaceGitStatusRoute.handler as Parameters<PluginsRouteHost['post']>[2],
  );

  const workspaceListFilesRoute = defineRoute(
    {
      method: 'POST',
      path: '/plugins/{plugin_id}/workspace::list-files',
      params: scopedPluginIdParamSchema,
      body: pluginWorkspaceListFilesRequestSchema,
      success: { data: pluginWorkspaceListFilesResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.HOST_NOT_ALLOWED]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
        [ErrorCode.FS_PATH_NOT_FOUND]: {},
      },
      description:
        'List relative file paths inside the authorized workspace or session worktree while skipping .git, node_modules, sensitive files, and denied paths (requires workspace:files)',
      tags: ['plugins'],
      operationId: 'pluginWorkspaceListFiles',
      hide: true,
    },
    async (req, reply) => {
      await handlePluginWorkspaceListFiles(core, req, reply);
    },
  );
  app.post(
    workspaceListFilesRoute.path,
    workspaceListFilesRoute.options,
    workspaceListFilesRoute.handler as Parameters<PluginsRouteHost['post']>[2],
  );

  const workspaceReadTextRoute = defineRoute(
    {
      method: 'POST',
      path: '/plugins/{plugin_id}/workspace::read-text',
      params: scopedPluginIdParamSchema,
      body: pluginWorkspaceReadTextRequestSchema,
      success: { data: pluginWorkspaceReadTextResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.HOST_NOT_ALLOWED]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
        [ErrorCode.FS_PATH_NOT_FOUND]: {},
        [ErrorCode.FS_IS_DIRECTORY]: {},
        [ErrorCode.FS_IS_BINARY]: {},
        [ErrorCode.FILE_TOO_LARGE]: {},
      },
      description:
        'Read a UTF-8 text file inside the authorized workspace or session worktree with realpath boundary and sensitive-file / deny-rule enforcement (requires workspace:files)',
      tags: ['plugins'],
      operationId: 'pluginWorkspaceReadText',
      hide: true,
    },
    async (req, reply) => {
      await handlePluginWorkspaceReadText(core, req, reply);
    },
  );
  app.post(
    workspaceReadTextRoute.path,
    workspaceReadTextRoute.options,
    workspaceReadTextRoute.handler as Parameters<PluginsRouteHost['post']>[2],
  );

  const reportDiagnosticRoute = defineRoute(
    {
      method: 'POST',
      path: '/plugins/{plugin_id}/diagnostics',
      params: scopedPluginIdParamSchema,
      body: pluginDiagnosticReportRequestSchema,
      success: { data: pluginDiagnosticReportResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
      },
      description:
        'Append a sandbox runtime error or permission block event to ~/.kimi-code/plugin-data/<pluginId>/diagnostics.log',
      tags: ['plugins'],
      operationId: 'reportPluginDiagnostic',
      hide: true,
    },
    async (req, reply) => {
      try {
        const pluginId = await assertUiPluginInstalledForStorage(core, req.params.plugin_id);
        await core.accessor
          .get(IPluginUiGovernanceService)
          .appendDiagnostic(pluginId, {
            kind: req.body.kind,
            message: req.body.message,
            timestamp: req.body.timestamp,
          });
        reply.send(okEnvelope({ ok: true as const }, req.id));
      } catch (error) {
        reply.send(mapPluginError(error, req.id));
      }
    },
  );
  app.post(
    reportDiagnosticRoute.path,
    reportDiagnosticRoute.options,
    reportDiagnosticRoute.handler as Parameters<PluginsRouteHost['post']>[2],
  );

  const callPluginMcpToolRoute = defineRoute(
    {
      method: 'POST',
      path: '/plugins/{plugin_id}/mcp/{server_name}/tools/{tail}',
      params: pluginMcpToolCallParamSchema,
      body: pluginMcpToolCallRequestSchema,
      success: { data: pluginMcpToolCallResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
        [ErrorCode.MCP_SERVER_NOT_FOUND]: {},
      },
      description:
        'Call a tool on an MCP server owned strictly by the specified enabled plugin (ctx.mcp.callTool)',
      tags: ['plugins'],
      operationId: 'callPluginMcpTool',
      hide: true,
    },
    async (req, reply) => {
      const parsed = parseActionSuffix({
        tail: req.params.tail,
        allowedActions: ['call'] as const,
        resourceLabel: 'tool',
      });
      if (parsed.kind !== 'action') {
        const reason =
          parsed.kind === 'invalid' ? parsed.reason : `unsupported action: ${req.params.tail}`;
        reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, reason, req.id));
        return;
      }
      if (opts.pluginMcpCaller === undefined) {
        reply.send(
          errEnvelope(ErrorCode.INTERNAL_ERROR, 'Plugin MCP caller is not configured', req.id),
        );
        return;
      }
      try {
        const args = req.body?.arguments ?? req.body?.args ?? {};
        const result = await opts.pluginMcpCaller.callTool({
          pluginId: req.params.plugin_id,
          serverName: req.params.server_name,
          toolName: parsed.id,
          args,
        });
        reply.send(
          okEnvelope(
            {
              content: result.content as Array<Record<string, unknown>>,
              is_error: result.isError,
              ...(result.structuredContent !== undefined
                ? { structured_content: result.structuredContent }
                : {}),
            },
            req.id,
          ),
        );
      } catch (error) {
        reply.send(mapPluginError(error, req.id));
      }
    },
  );
  app.post(
    callPluginMcpToolRoute.path,
    callPluginMcpToolRoute.options,
    callPluginMcpToolRoute.handler as Parameters<PluginsRouteHost['post']>[2],
  );

  const callPluginBackendRoute = defineRoute(
    {
      method: 'POST',
      path: '/plugins/{plugin_id}/backend::call',
      params: scopedPluginIdParamSchema,
      body: pluginBackendCallRequestSchema,
      success: { data: pluginBackendCallResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
      },
      description:
        'Call an exported async method on the specified enabled plugin private Node.js backend (ctx.backend.call)',
      tags: ['plugins'],
      operationId: 'callPluginBackend',
      hide: true,
    },
    async (req, reply) => {
      let disconnected = false;
      try {
        const hasArgs = Object.hasOwn(req.body, 'args') && req.body.args !== undefined;
        const result = await runWithOptionalClientDisconnect(reply, (signal) => {
          signal?.addEventListener(
            'abort',
            () => {
              disconnected = true;
            },
            { once: true },
          );
          return invokePluginBackend(core, {
            pluginId: req.params.plugin_id,
            method: req.body.method,
            ...(hasArgs ? { args: req.body.args, hasArgs: true } : {}),
            ...(req.body.session_id !== undefined ? { sessionId: req.body.session_id } : {}),
            ...(req.body.timeout_ms !== undefined ? { timeoutMs: req.body.timeout_ms } : {}),
            ...(signal !== undefined ? { signal } : {}),
          });
        });
        if (!disconnected) {
          reply.send(okEnvelope({ result: result === undefined ? null : result }, req.id));
        }
      } catch (error) {
        if (disconnected) return;
        reply.send(mapPluginError(error, req.id));
      }
    },
  );
  app.post(
    callPluginBackendRoute.path,
    callPluginBackendRoute.options,
    callPluginBackendRoute.handler as Parameters<PluginsRouteHost['post']>[2],
  );

  const registerPluginProviderRoute = defineRoute(
    {
      method: 'POST',
      path: '/plugins/{plugin_id}/providers',
      params: scopedPluginIdParamSchema,
      body: registerPluginProviderRequestSchema,
      success: { data: registerPluginProviderResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
      },
      description:
        'Register or update an in-memory dynamic model provider owned by an enabled plugin (ctx.providers.register)',
      tags: ['plugins'],
      operationId: 'registerPluginProvider',
      hide: true,
    },
    async (req, reply) => {
      try {
        const data = await registerPluginRuntimeProvider(core, req.params.plugin_id, req.body);
        reply.send(okEnvelope(data, req.id));
      } catch (error) {
        reply.send(mapPluginError(error, req.id));
      }
    },
  );
  app.post(
    registerPluginProviderRoute.path,
    registerPluginProviderRoute.options,
    registerPluginProviderRoute.handler as Parameters<PluginsRouteHost['post']>[2],
  );

  const unregisterPluginProviderRoute = defineRoute(
    {
      method: 'DELETE',
      path: '/plugins/{plugin_id}/providers/{provider_id}',
      params: pluginProviderIdParamSchema,
      success: { data: unregisterPluginProviderResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
      },
      description:
        'Unregister an in-memory dynamic model provider owned by an enabled plugin (ctx.providers.unregister)',
      tags: ['plugins'],
      operationId: 'unregisterPluginProvider',
      hide: true,
    },
    async (req, reply) => {
      try {
        const data = await unregisterPluginRuntimeProvider(
          core,
          req.params.plugin_id,
          req.params.provider_id,
        );
        reply.send(okEnvelope(data, req.id));
      } catch (error) {
        reply.send(mapPluginError(error, req.id));
      }
    },
  );
  app.delete(
    unregisterPluginProviderRoute.path,
    unregisterPluginProviderRoute.options,
    unregisterPluginProviderRoute.handler as Parameters<PluginsRouteHost['delete']>[2],
  );

  const netFetchRoute = defineRoute(
    {
      method: 'POST',
      path: '/plugins/{plugin_id}/net::fetch',
      params: scopedPluginIdParamSchema,
      body: pluginNetFetchRequestSchema,
      success: { data: pluginNetFetchResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.HOST_NOT_ALLOWED]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
        [ErrorCode.FILE_TOO_LARGE]: {},
        [ErrorCode.INTERNAL_ERROR]: {},
      },
      rawResponse: {
        400: httpErrorSchema(ErrorCode.VALIDATION_FAILED),
        403: httpErrorSchema(ErrorCode.HOST_NOT_ALLOWED),
        404: httpErrorSchema(ErrorCode.PLUGIN_NOT_FOUND),
        413: httpErrorSchema(ErrorCode.FILE_TOO_LARGE),
        502: httpErrorSchema(ErrorCode.INTERNAL_ERROR),
      },
      description:
        'Proxy an outbound HTTP/HTTPS fetch on behalf of an enabled UI plugin strictly limited to its granted permissions.network origins',
      tags: ['plugins'],
      operationId: 'pluginNetFetch',
      hide: true,
    },
    async (req, reply) => {
      await handlePluginNetFetch(core, req, reply, opts.getProtectedLoopbackPorts);
    },
  );
  app.post(
    netFetchRoute.path,
    { ...netFetchRoute.options, bodyLimit: PLUGIN_NET_FETCH_ROUTE_BODY_LIMIT },
    netFetchRoute.handler as Parameters<PluginsRouteHost['post']>[2],
  );

  const exportPackageRoute = defineRoute(
    {
      method: 'GET',
      path: '/plugins/{plugin_id}/package',
      params: scopedPluginIdParamSchema,
      success: { data: pluginPackageExportResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
        [ErrorCode.FILE_TOO_LARGE]: {},
      },
      description:
        'Export an installed plugin code directory as a sanitized .zip archive (20 MB cap, excludes secrets and plugin-data)',
      tags: ['plugins'],
      operationId: 'exportPluginPackage',
      hide: true,
    },
    async (req, reply) => {
      try {
        const pluginService = getPluginService();
        const exported =
          typeof pluginService.exportPluginPackage === 'function'
            ? await pluginService.exportPluginPackage({ id: req.params.plugin_id })
            : await (async () => {
                const info = await pluginService.getPluginInfo({ id: req.params.plugin_id });
                const zipBuffer = await packPluginDirectoryToZip(info.root);
                const version = info.version ?? '0.0.0';
                const safeVersion = version.replace(/[^A-Za-z0-9._+-]/g, '_') || '0.0.0';
                return {
                  pluginId: info.id,
                  version,
                  fileName: `${info.id}-${safeVersion}.zip`,
                  zipBase64: zipBuffer.toString('base64'),
                  sizeBytes: zipBuffer.byteLength,
                };
              })();
        reply.send(
          okEnvelope(
            {
              plugin_id: exported.pluginId,
              version: exported.version,
              file_name: exported.fileName,
              zip_base64: exported.zipBase64,
              size_bytes: exported.sizeBytes,
            },
            req.id,
          ),
        );
      } catch (error) {
        reply.send(mapPluginError(error, req.id));
      }
    },
  );
  app.get(
    exportPackageRoute.path,
    exportPackageRoute.options,
    exportPackageRoute.handler as Parameters<PluginsRouteHost['get']>[2],
  );

  const infoRoute = defineRoute(
    {
      method: 'GET',
      path: '/plugins/{tail}',
      params: pluginIdParamSchema,
      querystring: pluginInfoQuerySchema,
      success: { data: pluginInfoSchema },
      errors: { [ErrorCode.PLUGIN_NOT_FOUND]: {} },
      description: 'Get an installed plugin and its declared capabilities',
      tags: ['plugins'],
      operationId: 'getPluginInfo',
    },
    async (req, reply) => {
      try {
        const info = await core.accessor.get(IPluginService).getPluginInfo({
          id: req.params.tail,
          locale: req.query.locale,
        });
        const snap = shouldAttachGovernanceSnapshot(info)
          ? await core.accessor
              .get(IPluginUiGovernanceService)
              .getSnapshot(info.id, info.manifest?.ui, info.trustLevel)
          : undefined;
        reply.send(okEnvelope(toPluginInfoWire(info, snap, wireCtx()), req.id));
      } catch (error) {
        reply.send(mapPluginError(error, req.id));
      }
    },
  );
  app.get(
    infoRoute.path,
    infoRoute.options,
    infoRoute.handler as Parameters<PluginsRouteHost['get']>[2],
  );

  const previewRoute = defineRoute(
    {
      method: 'POST',
      path: '/plugins/preview',
      body: previewPluginRequestSchema,
      success: { data: pluginCapabilitiesSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
        [ErrorCode.PLUGIN_CATALOG_CHANGED]: {},
      },
      description: 'Inspect marketplace capabilities without installing the plugin',
      tags: ['plugins'],
      operationId: 'previewPlugin',
    },
    async (req, reply) => {
      try {
        const capabilities = await core.accessor.get(IPluginService).previewPlugin(
          'source' in req.body
            ? {
                source: req.body.source,
                locale: req.body.locale,
              }
            : {
                marketplaceId: req.body.marketplace_id,
                expectedVersion: req.body.expected_version,
                expectedSha256: req.body.expected_sha256,
                locale: req.body.locale,
              },
        );
        reply.send(okEnvelope(toPluginCapabilitiesWire(capabilities), req.id));
      } catch (error) {
        reply.send(mapPluginError(error, req.id));
      }
    },
  );
  app.post(
    previewRoute.path,
    previewRoute.options,
    previewRoute.handler as Parameters<PluginsRouteHost['post']>[2],
  );

  const installRoute = defineRoute(
    {
      method: 'POST',
      path: '/plugins',
      body: installPluginRequestSchema,
      success: { data: pluginSummarySchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.FS_PATH_NOT_FOUND]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
        [ErrorCode.PLUGIN_CATALOG_CHANGED]: {},
        [ErrorCode.PLUGIN_ALREADY_INSTALLED]: { detailsSchema: pluginAlreadyInstalledDetailsSchema },
      },
      description:
        'Install a custom plugin or a marketplace entry at an expected version. Installs fail with `40947` (details name the installed and incoming plugins) when they would replace an existing plugin — any same-ID plugin for custom `source` installs, or a same-ID custom plugin for marketplace installs — unless `overwrite` is true. Updating or reinstalling a marketplace plugin from the marketplace never conflicts.',
      tags: ['plugins'],
      operationId: 'installPlugin',
    },
    async (req, reply) => {
      try {
        const uiEnabled = wireCtx().uiPluginsEnabled;
        const input =
          'source' in req.body
            ? {
                source: req.body.source,
                rejectIfInstalled: req.body.overwrite !== true,
                grantPermissions: req.body.grant_permissions,
                trustLocalProcess: req.body.trust_local_process,
              }
            : {
                marketplaceId: req.body.marketplace_id,
                expectedVersion: req.body.expected_version,
                expectedSha256: req.body.expected_sha256,
                rejectIfInstalled: req.body.overwrite !== true,
                grantPermissions: req.body.grant_permissions,
                trustLocalProcess: req.body.trust_local_process,
              };
        const plugin = await core.accessor.get(IPluginService).installPlugin(input);
        const governance = core.accessor.get(IPluginUiGovernanceService);
        if (
          uiEnabled &&
          plugin.trustLevel === 'local-process' &&
          req.body.grant_permissions === undefined &&
          req.body.trust_local_process === undefined
        ) {
          await governance.recordInstall(plugin.id, plugin.ui, {
            trustLevel: plugin.trustLevel,
            enforceExplicitRecord: true,
          });
          await governance.warmCache();
        }
        const snap = shouldAttachGovernanceSnapshot(plugin)
          ? await governance.getSnapshot(plugin.id, plugin.ui, plugin.trustLevel)
          : undefined;
        reply.send(okEnvelope(toPluginSummaryWire(plugin, snap, wireCtx()), req.id));
      } catch (error) {
        reply.send(mapPluginError(error, req.id));
      }
    },
  );
  app.post(
    installRoute.path,
    installRoute.options,
    installRoute.handler as Parameters<PluginsRouteHost['post']>[2],
  );

  const reloadRoute = defineRoute(
    {
      method: 'POST',
      path: '/plugins:reload',
      success: { data: z.object({ ok: z.literal(true) }) },
      errors: { [ErrorCode.VALIDATION_FAILED]: {} },
      description: 'Reload installed plugins from disk',
      tags: ['plugins'],
      operationId: 'reloadPlugins',
    },
    async (req, reply) => {
      try {
        await getPluginService().reloadPlugins();
        reply.send(okEnvelope({ ok: true as const }, req.id));
      } catch (error) {
        reply.send(mapPluginError(error, req.id));
      }
    },
  );
  app.post(
    reloadRoute.path,
    reloadRoute.options,
    reloadRoute.handler as Parameters<PluginsRouteHost['post']>[2],
  );

  const actionRoute = defineRoute(
    {
      method: 'POST',
      path: '/plugins/{tail}',
      params: pluginIdParamSchema,
      body: pluginActionRequestSchema,
      success: { data: z.object({ ok: z.literal(true) }) },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
      },
      description: 'Enable, disable, or remove an installed plugin',
      tags: ['plugins'],
      operationId: 'pluginAction',
    },
    async (req, reply) => {
      const plugins = core.accessor.get(IPluginService);
      try {
        const handled = await dispatchAction({
          tail: req.params.tail,
          actions: pluginActions,
          resourceLabel: 'plugin',
          body: req.body,
          extra: { plugins },
          onUnsupported: (message) => {
            reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, message, req.id));
          },
        });
        if (handled) {
          reply.send(okEnvelope({ ok: true as const }, req.id));
        }
      } catch (error) {
        reply.send(mapPluginError(error, req.id));
      }
    },
  );
  app.post(
    actionRoute.path,
    actionRoute.options,
    actionRoute.handler as Parameters<PluginsRouteHost['post']>[2],
  );
}

async function resolveAuthorizedActivePlugin(
  core: Scope,
  reqId: string,
  rawPluginId: string,
  requiredScope: 'workspace:sessions' | 'workspace:files' | 'workspace:git',
  reply: PluginsReply,
  workspaceId?: string,
): Promise<{ info: PluginInfo; governance: IPluginUiGovernanceService } | null> {
  if (!core.accessor.get(IFlagService).enabled(UI_PLUGINS_FLAG_ID)) {
    reply.send(
      errEnvelope(
        ErrorCode.VALIDATION_FAILED,
        'UI plugins experimental flag "ui_plugins" is disabled',
        reqId,
      ),
    );
    return null;
  }
  let info: PluginInfo;
  try {
    info = await core.accessor
      .get(IPluginService)
      .getPluginInfo({ id: normalizePluginId(rawPluginId), refreshLocalModifications: false });
  } catch (error) {
    reply.send(mapPluginError(error, reqId));
    return null;
  }
  if (!info.enabled || info.state !== 'ok') {
    reply.send(
      errEnvelope(ErrorCode.HOST_NOT_ALLOWED, `Plugin "${info.id}" is not enabled`, reqId),
    );
    return null;
  }
  const governance = core.accessor.get(IPluginUiGovernanceService);
  if (workspaceId !== undefined && workspaceId.trim().length > 0) {
    const snap = await governance.getSnapshot(info.id, info.manifest?.ui, info.trustLevel);
    if (snap.scopeMode === 'workspace' && !snap.enabledWorkspaceIds.includes(workspaceId.trim())) {
      const msg = `Plugin "${info.id}" is not enabled in workspace "${workspaceId}"`;
      await governance
        .appendDiagnostic(info.id, { kind: 'permission-denied', message: msg })
        .catch(() => undefined);
      reply.send(errEnvelope(ErrorCode.HOST_NOT_ALLOWED, msg, reqId));
      return null;
    }
  }
  const granted = await governance.hasActiveScope(
    info.id,
    info.manifest?.ui,
    requiredScope as PluginPermissionScope,
  );
  const grantedAll =
    granted || requiredScope !== 'workspace:sessions'
      ? granted
      : await governance.hasActiveScope(info.id, info.manifest?.ui, 'workspace:all');
  if (!grantedAll) {
    const msg = `Plugin "${info.id}" lacks "${requiredScope}" permission`;
    await governance
      .appendDiagnostic(info.id, { kind: 'permission-denied', message: msg })
      .catch(() => undefined);
    reply.send(errEnvelope(ErrorCode.HOST_NOT_ALLOWED, msg, reqId));
    return null;
  }
  return { info, governance };
}

async function sendPluginWorkspaceRouteError(
  authorized: { info: PluginInfo; governance: IPluginUiGovernanceService },
  error: unknown,
  reqId: string,
  reply: PluginsReply,
): Promise<void> {
  if (error instanceof PluginWorkspaceSecurityError) {
    await authorized.governance
      .appendDiagnostic(authorized.info.id, {
        kind: 'permission-denied',
        message: error.message,
      })
      .catch(() => undefined);
    reply.send(errEnvelope(ErrorCode.HOST_NOT_ALLOWED, error.message, reqId));
    return;
  }
  reply.send(mapPluginError(error, reqId));
}

async function handlePluginWorkspaceGitStatus(
  core: Scope,
  req: {
    id: string;
    params: { plugin_id: string };
    body: { workspace_id?: string; session_id?: string; cwd?: string };
  },
  reply: PluginsReply,
): Promise<void> {
  const authorized = await resolveAuthorizedActivePlugin(
    core,
    req.id,
    req.params.plugin_id,
    'workspace:git',
    reply,
    req.body.workspace_id,
  );
  if (!authorized) return;

  try {
    const status = await executePluginWorkspaceGitStatus(core, {
      ...(req.body.workspace_id !== undefined ? { workspaceId: req.body.workspace_id } : {}),
      ...(req.body.session_id !== undefined ? { sessionId: req.body.session_id } : {}),
      ...(req.body.cwd !== undefined ? { cwd: req.body.cwd } : {}),
    });
    reply.send(
      okEnvelope(
        {
          cwd: status.cwd,
          branch: status.branch,
          head_sha: status.headSha,
          ahead: status.ahead,
          behind: status.behind,
          detached: status.detached,
          clean: status.clean,
          ...(status.upstream !== undefined ? { upstream: status.upstream } : {}),
          entries: status.entries.map((entry) => ({
            path: entry.path,
            status: entry.status,
            staged: entry.staged,
            ...(entry.indexStatus !== undefined ? { index_status: entry.indexStatus } : {}),
            ...(entry.worktreeStatus !== undefined ? { worktree_status: entry.worktreeStatus } : {}),
            ...(entry.renamedFrom !== undefined ? { renamed_from: entry.renamedFrom } : {}),
          })),
        },
        req.id,
      ),
    );
  } catch (error) {
    await sendPluginWorkspaceRouteError(authorized, error, req.id, reply);
  }
}

async function handlePluginWorkspaceListFiles(
  core: Scope,
  req: {
    id: string;
    params: { plugin_id: string };
    body: {
      workspace_id?: string;
      session_id?: string;
      sub_path?: string;
      glob?: string;
      max_entries?: number;
      include_hidden?: boolean;
    };
  },
  reply: PluginsReply,
): Promise<void> {
  const authorized = await resolveAuthorizedActivePlugin(
    core,
    req.id,
    req.params.plugin_id,
    'workspace:files',
    reply,
    req.body.workspace_id,
  );
  if (!authorized) return;

  try {
    const listed = await executePluginWorkspaceListFiles(core, {
      ...(req.body.workspace_id !== undefined ? { workspaceId: req.body.workspace_id } : {}),
      ...(req.body.session_id !== undefined ? { sessionId: req.body.session_id } : {}),
      ...(req.body.sub_path !== undefined ? { subPath: req.body.sub_path } : {}),
      ...(req.body.glob !== undefined ? { glob: req.body.glob } : {}),
      ...(req.body.max_entries !== undefined ? { maxEntries: req.body.max_entries } : {}),
      ...(req.body.include_hidden !== undefined ? { includeHidden: req.body.include_hidden } : {}),
    });
    reply.send(okEnvelope({ files: [...listed.files], truncated: listed.truncated }, req.id));
  } catch (error) {
    await sendPluginWorkspaceRouteError(authorized, error, req.id, reply);
  }
}

async function handlePluginWorkspaceReadText(
  core: Scope,
  req: {
    id: string;
    params: { plugin_id: string };
    body: {
      workspace_id?: string;
      session_id?: string;
      path: string;
      max_bytes?: number;
    };
  },
  reply: PluginsReply,
): Promise<void> {
  const authorized = await resolveAuthorizedActivePlugin(
    core,
    req.id,
    req.params.plugin_id,
    'workspace:files',
    reply,
    req.body.workspace_id,
  );
  if (!authorized) return;

  try {
    const result = await executePluginWorkspaceReadText(core, {
      ...(req.body.workspace_id !== undefined ? { workspaceId: req.body.workspace_id } : {}),
      ...(req.body.session_id !== undefined ? { sessionId: req.body.session_id } : {}),
      path: req.body.path,
      ...(req.body.max_bytes !== undefined ? { maxBytes: req.body.max_bytes } : {}),
    });
    reply.send(
      okEnvelope(
        {
          path: result.path,
          content: result.content,
          size_bytes: result.sizeBytes,
        },
        req.id,
      ),
    );
  } catch (error) {
    await sendPluginWorkspaceRouteError(authorized, error, req.id, reply);
  }
}

async function handlePluginWorktreeCheckMerged(
  core: Scope,
  req: {
    id: string;
    params: { plugin_id: string };
    body: { path: string; base_ref?: string };
  },
  reply: PluginsReply,
): Promise<void> {
  const authorized = await resolveAuthorizedActivePlugin(
    core,
    req.id,
    req.params.plugin_id,
    'workspace:sessions',
    reply,
  );
  if (!authorized) return;

  try {
    const wtPath = await realpath(req.body.path);
    const statusOut = await execFileAsync('git', ['-C', wtPath, 'status', '--porcelain'], {
      timeout: 5000,
    });
    const dirty = statusOut.stdout.trim().length > 0;
    const currentBranchOut = await execFileAsync(
      'git',
      ['-C', wtPath, 'rev-parse', '--abbrev-ref', 'HEAD'],
      { timeout: 5000 },
    ).catch(() => ({ stdout: '' }));
    const currentBranch = currentBranchOut.stdout.trim();

    const candidateRefs = [
      req.body.base_ref,
      'origin/HEAD',
      'origin/main',
      'origin/master',
      'main',
      'master',
    ].filter((r): r is string => typeof r === 'string' && r.trim().length > 0 && r.trim() !== currentBranch);

    let merged = false;
    for (const refName of candidateRefs) {
      const refExists = await execFileAsync(
        'git',
        ['-C', wtPath, 'rev-parse', '--verify', '--quiet', refName],
        { timeout: 5000 },
      )
        .then(() => true)
        .catch(() => false);
      if (!refExists) continue;
      const isAncestor = await execFileAsync(
        'git',
        ['-C', wtPath, 'merge-base', '--is-ancestor', 'HEAD', refName],
        { timeout: 5000 },
      )
        .then(() => true)
        .catch(() => false);
      if (isAncestor) {
        merged = true;
        break;
      }
    }
    reply.send(okEnvelope({ merged, dirty }, req.id));
  } catch {
    reply.send(okEnvelope({ merged: false, dirty: true }, req.id));
  }
}

const PLUGIN_NET_FETCH_DEFAULT_TIMEOUT_MS = 30_000;
const PLUGIN_NET_FETCH_MAX_TIMEOUT_MS = 60_000;
const PLUGIN_NET_FETCH_MAX_BYTES = 25 * 1024 * 1024;
const PLUGIN_NET_FETCH_ROUTE_BODY_LIMIT = 36 * 1024 * 1024;
const PLUGIN_NET_FETCH_MAX_REDIRECTS = 5;

const HOP_BY_HOP_REQUEST_HEADERS = new Set([
  'connection',
  'content-length',
  'host',
  'keep-alive',
  'origin',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

const HOP_BY_HOP_RESPONSE_HEADERS = new Set([
  'connection',
  'content-encoding',
  'content-length',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function stripHopByHopHeaders(
  rawHeaders: Readonly<Record<string, string>> | undefined,
  blocked: ReadonlySet<string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!rawHeaders) return out;
  const dynamicBlocked = new Set<string>();
  for (const [name, val] of Object.entries(rawHeaders)) {
    if (name.toLowerCase() === 'connection' && typeof val === 'string') {
      for (const token of val.split(',')) {
        const trimmed = token.trim().toLowerCase();
        if (trimmed) dynamicBlocked.add(trimmed);
      }
    }
  }
  for (const [name, val] of Object.entries(rawHeaders)) {
    const lower = name.toLowerCase();
    if (blocked.has(lower) || dynamicBlocked.has(lower)) continue;
    if (typeof val === 'string') out[name] = val;
  }
  return out;
}

function runWithOptionalClientDisconnect<T>(
  reply: PluginsReply,
  run: (disconnectSignal?: AbortSignal) => Promise<T>,
): Promise<T> {
  const raw = (reply as { raw?: { once?: unknown; off?: unknown; writableFinished?: boolean } }).raw;
  if (raw && typeof raw.once === 'function' && typeof raw.off === 'function') {
    return withClientDisconnectSignal(reply, (signal) => run(signal));
  }
  return run(undefined);
}

async function resolveEnabledUiPluginForHostRoute(
  core: Scope,
  reqId: string,
  rawPluginId: string,
  reply: PluginsReply,
): Promise<{ info: PluginInfo; governance: IPluginUiGovernanceService } | null> {
  if (!core.accessor.get(IFlagService).enabled(UI_PLUGINS_FLAG_ID)) {
    reply.code?.(404);
    reply.send(
      errEnvelope(
        ErrorCode.PLUGIN_NOT_FOUND,
        'UI plugins experimental flag "ui_plugins" is disabled',
        reqId,
      ),
    );
    return null;
  }

  let info: PluginInfo;
  try {
    info = await core.accessor
      .get(IPluginService)
      .getPluginInfo({ id: normalizePluginId(rawPluginId), refreshLocalModifications: false });
  } catch (error) {
    if (isError2(error) && error.code === PluginErrors.codes.PLUGIN_NOT_FOUND) {
      reply.code?.(404);
    }
    reply.send(mapPluginError(error, reqId));
    return null;
  }

  if (!info.enabled || info.state !== 'ok') {
    reply.code?.(403);
    reply.send(
      errEnvelope(ErrorCode.HOST_NOT_ALLOWED, `Plugin "${info.id}" is not enabled`, reqId),
    );
    return null;
  }

  return { info, governance: core.accessor.get(IPluginUiGovernanceService) };
}

function collectRequestBlockedLoopbackPorts(
  req: {
    headers?: Record<string, unknown>;
    raw?: { socket?: { localPort?: number } };
  },
  getProtectedLoopbackPorts?: () => ReadonlySet<number>,
): Set<number> {
  const blocked = new Set<number>(getProtectedLoopbackPorts?.() ?? []);
  const socketPort = req.raw?.socket?.localPort;
  if (typeof socketPort === 'number' && Number.isInteger(socketPort) && socketPort > 0 && socketPort <= 65535) {
    blocked.add(socketPort);
  }
  const hostHeader = req.headers?.['host'];
  if (typeof hostHeader === 'string' && hostHeader.trim()) {
    try {
      const parsedHost = new URL(`http://${hostHeader.trim()}`);
      if (isPluginLoopbackHostname(parsedHost.hostname)) {
        const headerPort = Number(parsedHost.port || '80');
        if (Number.isInteger(headerPort) && headerPort > 0 && headerPort <= 65535) {
          blocked.add(headerPort);
        }
      }
    } catch {}
  }
  return blocked;
}

async function handlePluginNetFetch(
  core: Scope,
  req: {
    id: string;
    headers?: Record<string, unknown>;
    raw?: { socket?: { localPort?: number } };
    params: { plugin_id: string };
    body: {
      url: string;
      method?: string;
      headers?: Record<string, string>;
      body?: string;
      body_base64?: string;
      timeout_ms?: number;
      redirect?: 'follow' | 'manual' | 'error';
    };
  },
  reply: PluginsReply,
  getProtectedLoopbackPorts?: () => ReadonlySet<number>,
): Promise<void> {
  const resolved = await resolveEnabledUiPluginForHostRoute(
    core,
    req.id,
    req.params.plugin_id,
    reply,
  );
  if (!resolved) return;
  const { info, governance } = resolved;

  let currentUrl: URL;
  try {
    currentUrl = new URL(req.body.url);
  } catch {
    reply.code?.(400);
    reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, 'Invalid http(s) URL', req.id));
    return;
  }
  if (currentUrl.protocol !== 'https:' && currentUrl.protocol !== 'http:') {
    reply.code?.(400);
    reply.send(
      errEnvelope(
        ErrorCode.VALIDATION_FAILED,
        'Plugin net:fetch only permits http(s) URLs',
        req.id,
      ),
    );
    return;
  }

  const rejectBlockedUrl = async (msg: string): Promise<void> => {
    await governance
      .appendDiagnostic(info.id, { kind: 'network-blocked', message: msg })
      .catch(() => undefined);
    reply.code?.(403);
    reply.send(errEnvelope(ErrorCode.HOST_NOT_ALLOWED, msg, req.id));
  };
  const blockedLoopbackPorts = collectRequestBlockedLoopbackPorts(req, getProtectedLoopbackPorts);
  if (isBlockedLoopbackTargetUrl(currentUrl.href, blockedLoopbackPorts)) {
    await rejectBlockedUrl(
      `URL "${currentUrl.href}" targets a protected host loopback port and is blocked for plugin "${info.id}"`,
    );
    return;
  }
  const effectivePermissions = await governance.getEffectivePermissions(
    info.id,
    info.manifest?.ui,
  );
  if (!isPluginNetworkFetchUrlAllowed(currentUrl.href, effectivePermissions, { blockedLoopbackPorts })) {
    await rejectBlockedUrl(
      `URL "${currentUrl.href}" is not permitted by plugin "${info.id}" network permissions`,
    );
    return;
  }

  const redirectMode = req.body.redirect ?? 'follow';
  const timeoutMs = Math.min(
    PLUGIN_NET_FETCH_MAX_TIMEOUT_MS,
    Math.max(1, req.body.timeout_ms ?? PLUGIN_NET_FETCH_DEFAULT_TIMEOUT_MS),
  );
  let currentMethod = (req.body.method ?? 'GET').toUpperCase();
  let currentBody: string | Uint8Array<ArrayBuffer> | undefined;
  if (currentMethod !== 'GET' && currentMethod !== 'HEAD') {
    if (req.body.body_base64 !== undefined) {
      const decoded = Buffer.from(req.body.body_base64, 'base64');
      if (decoded.byteLength > PLUGIN_NET_FETCH_MAX_BYTES) {
        reply.code?.(413);
        reply.send(
          errEnvelope(
            ErrorCode.FILE_TOO_LARGE,
            'Plugin net:fetch request body exceeded 25 MB limit',
            req.id,
          ),
        );
        return;
      }
      const exactBytes = new Uint8Array(decoded.byteLength);
      exactBytes.set(decoded);
      currentBody = exactBytes;
    } else {
      currentBody = req.body.body;
    }
  }
  const outgoingHeaders = stripHopByHopHeaders(req.body.headers, HOP_BY_HOP_REQUEST_HEADERS);

  await runWithOptionalClientDisconnect(reply, async (disconnectSignal) => {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal =
      disconnectSignal !== undefined
        ? AbortSignal.any([timeoutSignal, disconnectSignal])
        : timeoutSignal;

    try {
      let upstream: Response | undefined;
      let redirected = false;
      for (let hop = 0; hop <= PLUGIN_NET_FETCH_MAX_REDIRECTS; hop += 1) {
        upstream = await fetch(currentUrl.href, {
          method: currentMethod,
          headers: outgoingHeaders,
          body: currentBody,
          redirect: 'manual',
          signal,
        });
        if (upstream.status >= 300 && upstream.status < 400) {
          if (redirectMode === 'manual') {
            break;
          }
          if (redirectMode === 'error' && upstream.status !== 304) {
            await upstream.body?.cancel().catch(() => {});
            reply.code?.(502);
            reply.send(
              errEnvelope(
                ErrorCode.INTERNAL_ERROR,
                'Redirect encountered while redirect mode is set to error',
                req.id,
              ),
            );
            return;
          }
          if (hop < PLUGIN_NET_FETCH_MAX_REDIRECTS) {
            const location = upstream.headers.get('location');
            if (location) {
              await upstream.body?.cancel().catch(() => {});
              let nextUrl: URL;
              try {
                nextUrl = new URL(location, currentUrl.href);
              } catch {
                reply.code?.(400);
                reply.send(
                  errEnvelope(ErrorCode.VALIDATION_FAILED, 'Invalid redirect target URL', req.id),
                );
                return;
              }
              if (isBlockedLoopbackTargetUrl(nextUrl.href, blockedLoopbackPorts)) {
                await rejectBlockedUrl(
                  `Redirect target "${nextUrl.href}" targets a protected host loopback port and is blocked for plugin "${info.id}"`,
                );
                return;
              }
              if (!isPluginNetworkFetchUrlAllowed(nextUrl.href, effectivePermissions, { blockedLoopbackPorts })) {
                await rejectBlockedUrl(
                  `Redirect target "${nextUrl.href}" is not permitted by plugin "${info.id}" network permissions`,
                );
                return;
              }
              if (
                upstream.status === 303 ||
                ((upstream.status === 301 || upstream.status === 302) && currentMethod === 'POST')
              ) {
                currentMethod = 'GET';
                currentBody = undefined;
                delete outgoingHeaders['content-type'];
                delete outgoingHeaders['Content-Type'];
              }
              currentUrl = nextUrl;
              redirected = true;
              continue;
            }
          }
        }
        break;
      }

      if (!upstream) {
        reply.send(
          errEnvelope(ErrorCode.INTERNAL_ERROR, 'Upstream fetch produced no response', req.id),
        );
        return;
      }

      const bodyRead = await readCappedBodyBuffer(upstream, PLUGIN_NET_FETCH_MAX_BYTES);
      if (bodyRead.kind === 'too_large') {
        reply.code?.(413);
        reply.send(
          errEnvelope(
            ErrorCode.FILE_TOO_LARGE,
            'Plugin net:fetch response exceeded 25 MB limit',
            req.id,
          ),
        );
        return;
      }

      const rawResHeaders: Record<string, string> = {};
      upstream.headers.forEach((val, key) => {
        if (key.toLowerCase() === 'set-cookie') return;
        rawResHeaders[key] = val;
      });
      const setCookies =
        typeof upstream.headers.getSetCookie === 'function' ? upstream.headers.getSetCookie() : [];
      if (setCookies.length > 0) {
        rawResHeaders['set-cookie'] = setCookies.join(', ');
      } else {
        const fallbackSetCookie = upstream.headers.get('set-cookie');
        if (fallbackSetCookie) {
          rawResHeaders['set-cookie'] = fallbackSetCookie;
        }
      }
      const responseHeaders = stripHopByHopHeaders(rawResHeaders, HOP_BY_HOP_RESPONSE_HEADERS);

      reply.send(
        okEnvelope(
          {
            status: upstream.status,
            status_text: upstream.statusText,
            headers: responseHeaders,
            body_text: bodyRead.buffer.toString('utf8'),
            body_base64: bodyRead.buffer.toString('base64'),
            redirected,
          },
          req.id,
        ),
      );
    } catch (error) {
      if (disconnectSignal?.aborted) {
        return;
      }
      reply.send(
        errEnvelope(
          ErrorCode.INTERNAL_ERROR,
          error instanceof Error ? error.message : String(error),
          req.id,
        ),
      );
    }
  });
}

async function loadInstalledUiPluginInfo(core: Scope, rawPluginId: string): Promise<PluginInfo> {
  if (!core.accessor.get(IFlagService).enabled(UI_PLUGINS_FLAG_ID)) {
    throw new Error('UI_PLUGINS_DISABLED');
  }
  return core.accessor.get(IPluginService).getPluginInfo({ id: normalizePluginId(rawPluginId), refreshLocalModifications: false });
}

async function assertUiPluginInstalledForStorage(core: Scope, rawPluginId: string): Promise<string> {
  const info = await loadInstalledUiPluginInfo(core, rawPluginId);
  return info.id;
}

async function assertEnabledUiPluginId(core: Scope, rawPluginId: string): Promise<string> {
  const info = await loadInstalledUiPluginInfo(core, rawPluginId);
  if (!info.enabled || info.state !== 'ok') {
    throw new Error(`PLUGIN_DISABLED:${info.id}`);
  }
  return info.id;
}

const PLUGIN_ERROR_MAP: Readonly<Record<string, ErrorCode>> = {
  [PluginErrors.codes.PLUGIN_NOT_FOUND]: ErrorCode.PLUGIN_NOT_FOUND,
  [PluginErrors.codes.PLUGIN_LOAD_FAILED]: ErrorCode.VALIDATION_FAILED,
  [PluginErrors.codes.PLUGIN_CATALOG_CHANGED]: ErrorCode.PLUGIN_CATALOG_CHANGED,
  [PluginErrors.codes.PLUGIN_ALREADY_INSTALLED]: ErrorCode.PLUGIN_ALREADY_INSTALLED,
  [ManagedPolicyErrors.codes.MANAGED_POLICY_BLOCKED]: ErrorCode.VALIDATION_FAILED,
  [DomainErrorCodes.VALIDATION_FAILED]: ErrorCode.VALIDATION_FAILED,
  [DomainErrorCodes.FS_PATH_NOT_FOUND]: ErrorCode.FS_PATH_NOT_FOUND,
  [DomainErrorCodes.FS_DIRECTORY_NOT_FOUND]: ErrorCode.FS_DIRECTORY_NOT_FOUND,
  [DomainErrorCodes.FS_IS_DIRECTORY]: ErrorCode.FS_IS_DIRECTORY,
  [DomainErrorCodes.FS_IS_BINARY]: ErrorCode.FS_IS_BINARY,
  [DomainErrorCodes.FS_TOO_LARGE]: ErrorCode.FILE_TOO_LARGE,
  [DomainErrorCodes.FS_GIT_UNAVAILABLE]: ErrorCode.FS_GIT_UNAVAILABLE,
  [DomainErrorCodes.MCP_SERVER_NOT_FOUND]: ErrorCode.MCP_SERVER_NOT_FOUND,
};

function alreadyInstalledDetails(details: unknown): {
  plugin_id: string;
  display_name: string;
  incoming_display_name?: string;
  incoming_version?: string;
} | undefined {
  if (typeof details !== 'object' || details === null) return undefined;
  const { pluginId, displayName, incomingDisplayName, incomingVersion } = details as {
    pluginId?: unknown;
    displayName?: unknown;
    incomingDisplayName?: unknown;
    incomingVersion?: unknown;
  };
  if (typeof pluginId !== 'string') return undefined;
  return {
    plugin_id: pluginId,
    display_name: typeof displayName === 'string' ? displayName : pluginId,
    ...(typeof incomingDisplayName === 'string' ? { incoming_display_name: incomingDisplayName } : {}),
    ...(typeof incomingVersion === 'string' ? { incoming_version: incomingVersion } : {}),
  };
}

function mapPluginError(error: unknown, requestId: string) {
  if (error instanceof Error && error.message === 'UI_PLUGINS_DISABLED') {
    return errEnvelope(
      ErrorCode.VALIDATION_FAILED,
      'UI plugins experimental flag "ui_plugins" is disabled',
      requestId,
    );
  }
  if (error instanceof Error && error.message.startsWith('PLUGIN_DISABLED:')) {
    const id = error.message.slice('PLUGIN_DISABLED:'.length);
    return errEnvelope(ErrorCode.VALIDATION_FAILED, `Plugin "${id}" is not enabled`, requestId);
  }
  const mapped = isError2(error) ? PLUGIN_ERROR_MAP[error.code] : undefined;
  if (mapped !== undefined && isError2(error)) {
    if (mapped === ErrorCode.PLUGIN_ALREADY_INSTALLED) {
      return errEnvelope(mapped, error.message, requestId, alreadyInstalledDetails(error.details));
    }
    return errEnvelope(mapped, error.message, requestId);
  }
  return errEnvelope(
    ErrorCode.INTERNAL_ERROR,
    error instanceof Error ? error.message : String(error),
    requestId,
  );
}
