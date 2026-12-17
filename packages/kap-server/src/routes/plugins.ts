import {
  computeUpdateStatus,
  ErrorCodes as DomainErrorCodes,
  IBootstrapService,
  ICapabilityService,
  IFlagService,
  IPluginMarketplaceService,
  IPluginService,
  IPluginUiGovernanceService,
  isError2,
  ManagedPolicyErrors,
  marketplaceEntryVisibleOnHost,
  normalizePluginId,
  type PluginCapabilities,
  pluginClientForIdentity,
  PluginErrors,
  type PluginInfo,
  type PluginMarketplace,
  type PluginMarketplaceDistribution,
  type PluginMarketplaceLocale,
  type PluginMcpServerInfo,
  type PluginSkillInfo,
  type PluginSummary,
  type PluginUiGovernanceSnapshot,
  type PluginUiManifest,
  type PluginUiPermissions,
  type Scope,
  UI_PLUGINS_FLAG_ID,
} from '@moonshot-ai/agent-core-v2';
import { z } from 'zod';

import { errEnvelope, okEnvelope } from '../envelope';
import { defineRoute } from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';
import {
  installPluginRequestSchema,
  listPluginsResponseSchema,
  pluginCapabilitiesSchema,
  pluginIdParamSchema,
  pluginInfoQuerySchema,
  pluginInfoSchema,
  pluginKvGetResponseSchema,
  pluginKvKeyParamSchema,
  pluginKvListResponseSchema,
  pluginKvPutRequestSchema,
  pluginMarketplaceResponseSchema,
  pluginMcpToolCallParamSchema,
  pluginMcpToolCallRequestSchema,
  pluginMcpToolCallResponseSchema,
  pluginSummarySchema,
  pluginUiGovernanceWireSchema,
  previewPluginRequestSchema,
  resolvedPluginSettingsResponseSchema,
  scopedPluginIdParamSchema,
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
import type { PluginMcpDirectCaller } from '../services/plugins/pluginMcpCaller';
import {
  generatePluginManifestJsonSchema,
  generatePluginSdkMarkdown,
} from '../services/plugins/pluginSdkDocs';
import { type ActionTable, dispatchAction } from './action-dispatch';
import { parseActionSuffix } from './action-suffix';

interface PluginsReply {
  type?(contentType: string): unknown;
  send(payload: unknown): unknown;
}

interface PluginsRouteHost {
  get(
    path: string,
    options: { preHandler?: unknown[]; schema?: Record<string, unknown> },
    handler: (
      req: { id: string; params: unknown; query?: unknown },
      reply: PluginsReply,
    ) => Promise<void> | void,
  ): unknown;
  post(
    path: string,
    options: { preHandler: unknown[]; schema?: Record<string, unknown> },
    handler: (
      req: { id: string; body: unknown; params: unknown },
      reply: PluginsReply,
    ) => Promise<void> | void,
  ): unknown;
  put(
    path: string,
    options: { preHandler: unknown[]; schema?: Record<string, unknown> },
    handler: (
      req: { id: string; body: unknown; params: unknown },
      reply: PluginsReply,
    ) => Promise<void> | void,
  ): unknown;
  delete(
    path: string,
    options: { preHandler: unknown[]; schema?: Record<string, unknown> },
    handler: (
      req: { id: string; params: unknown },
      reply: PluginsReply,
    ) => Promise<void> | void,
  ): unknown;
}

export interface RegisterPluginsRoutesOptions {
  readonly serverVersion?: string;
  readonly assetToken?: string;
  readonly pluginMcpCaller?: PluginMcpDirectCaller;
}

const pluginActions: ActionTable<'enable' | 'disable' | 'remove', PluginActionExtra> = {
  enable: { handle: enablePluginAction },
  disable: { handle: disablePluginAction },
  remove: { handle: removePluginAction },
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
  await ctx.plugins.removePlugin({ id: ctx.id });
}

const CAPABILITY_ROW_IDS: Readonly<Record<string, string>> = {
  'kimi-cu': 'kimi-cu',
  'kimi-cu-win': 'kimi-cu',
  'kimi-browser-extension': 'kimi-webbridge',
};

function toUiPermissionsWire(perms: PluginUiPermissions | undefined): PluginUiPermissionsWire {
  if (perms === undefined) return {};
  return {
    network: perms.network === undefined ? undefined : [...perms.network],
    clipboard: perms.clipboard,
    downloads: perms.downloads,
    media: perms.media,
    open_external: perms.openExternal,
    kimi: perms.kimi === undefined ? undefined : [...perms.kimi],
  };
}

function fromUiPermissionsWire(
  wire: PluginUiPermissionsWire | undefined,
): PluginUiPermissions | undefined {
  if (wire === undefined) return undefined;
  return {
    network: wire.network,
    clipboard: wire.clipboard,
    downloads: wire.downloads,
    media: wire.media,
    openExternal: wire.open_external,
    kimi: wire.kimi,
  };
}

function toUiManifestWire(ui: PluginUiManifest | undefined): PluginUiManifestWire | undefined {
  if (ui === undefined) return undefined;
  return {
    main: ui.main,
    entry_path: ui.entryPath,
    permissions: ui.permissions === undefined ? undefined : toUiPermissionsWire(ui.permissions),
    settings:
      ui.settings === undefined
        ? undefined
        : ui.settings.map((setting) => ({
            key: setting.key,
            title: setting.title,
            description: setting.description,
            type: setting.type,
            default: setting.default,
            options:
              setting.options === undefined
                ? undefined
                : setting.options.map((o) => ({ label: o.label, value: o.value })),
          })),
  };
}

function toUiGovernanceWire(snapshot: PluginUiGovernanceSnapshot): PluginUiGovernanceWire {
  return {
    plugin_id: snapshot.pluginId,
    declared_permissions: toUiPermissionsWire(snapshot.declaredPermissions),
    granted_permissions: toUiPermissionsWire(snapshot.grantedPermissions),
    pending_permissions: toUiPermissionsWire(snapshot.pendingPermissions),
    has_pending_permissions: snapshot.hasPendingPermissions,
    disabled_capabilities: [...snapshot.disabledCapabilities],
    effective_permissions: toUiPermissionsWire(snapshot.effectivePermissions),
    settings_schema: snapshot.settingsSchema.map((setting) => ({
      key: setting.key,
      title: setting.title,
      description: setting.description,
      type: setting.type,
      default: setting.default,
      options:
        setting.options === undefined
          ? undefined
          : setting.options.map((o) => ({ label: o.label, value: o.value })),
    })),
    settings: { ...snapshot.settings },
    secret_set_keys: [...snapshot.secretSetKeys],
  };
}

function toPluginSummaryWire(
  summary: PluginSummary,
  uiGovernance?: PluginUiGovernanceSnapshot,
): PluginSummaryWire {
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
    has_errors: summary.hasErrors,
    managed: summary.managed,
    source: summary.source,
    origin: summary.origin,
    catalog_id: summary.catalogId,
    installed_at: summary.installedAt,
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
    ui: toUiManifestWire(summary.ui),
    ui_governance: uiGovernance === undefined ? undefined : toUiGovernanceWire(uiGovernance),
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

function toPluginCapabilitiesWire(capabilities: PluginCapabilities): PluginCapabilitiesWire {
  return {
    skills: capabilities.skills.map(toPluginSkillInfoWire),
    mcp_servers: capabilities.mcpServers.map(toPluginMcpServerInfoWire),
    ui: toUiManifestWire(capabilities.ui),
  };
}

function toPluginInfoWire(
  info: PluginInfo,
  uiGovernance?: PluginUiGovernanceSnapshot,
): PluginInfoWire {
  return {
    ...toPluginSummaryWire(info, uiGovernance),
    root: info.root,
    updated_at: info.updatedAt,
    manifest_kind: info.manifestKind,
    manifest_path: info.manifestPath,
    skills: info.skills.map(toPluginSkillInfoWire),
    mcp_servers: info.mcpServers.map(toPluginMcpServerInfoWire),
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

export function registerPluginsRoutes(
  app: PluginsRouteHost,
  core: Scope,
  opts: RegisterPluginsRoutesOptions = {},
): void {
  const sdkMarkdownBytes = Buffer.from(
    generatePluginSdkMarkdown(opts.serverVersion ?? '0.0.0'),
    'utf8',
  );
  const manifestJsonSchema = generatePluginManifestJsonSchema();

  app.get(
    '/plugins/sdk.md',
    {
      schema: {
        description:
          'Get the dynamically generated Kimi Code Extension SDK Markdown guide matching this server version',
        tags: ['plugins'],
        operationId: 'getPluginSdkDoc',
      },
    },
    async (_req, reply) => {
      reply.type?.('text/markdown; charset=utf-8');
      reply.send(sdkMarkdownBytes);
    },
  );

  app.get(
    '/plugins/schema.json',
    {
      schema: {
        description:
          'Get the dynamically generated JSON Schema for kimi.plugin.json matching this server version',
        tags: ['plugins'],
        operationId: 'getPluginManifestSchema',
      },
    },
    async (_req, reply) => {
      reply.type?.('application/json; charset=utf-8');
      reply.send(manifestJsonSchema);
    },
  );

  const marketplaceRoute = defineRoute(
    {
      method: 'GET',
      path: '/plugins/marketplace',
      success: { data: pluginMarketplaceResponseSchema },
      errors: {},
      description: 'List the plugin marketplace catalog merged with live install state',
      tags: ['plugins'],
      operationId: 'listPluginMarketplace',
    },
    async (req, reply) => {
      let marketplace: PluginMarketplace;
      try {
        marketplace = await core.accessor.get(IPluginMarketplaceService).listMarketplace();
      } catch (error) {
        reply.send(
          errEnvelope(
            ErrorCode.INTERNAL_ERROR,
            `Plugin marketplace is unavailable: ${error instanceof Error ? error.message : String(error)}`,
            req.id,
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
      const client = pluginClientForIdentity(bootstrap.clientIdentity.platform);
      const entries: PluginMarketplaceEntryWire[] = [];
      for (const entry of marketplace.plugins) {
        if (entry.id === 'kimi-webbridge') continue;
        if (!marketplaceEntryVisibleOnHost(entry, client, bootstrap.platform)) continue;
        const capabilityId = marketplaceIsDefault ? CAPABILITY_ROW_IDS[entry.id] : undefined;
        const capability = capabilities.find(
          (descriptor) =>
            descriptor.supported &&
            descriptor.id === capabilityId &&
            descriptor.pluginId === entry.id,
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
      reply.send(okEnvelope({ entries }, req.id));
    },
  );
  app.get(
    marketplaceRoute.path,
    marketplaceRoute.options,
    marketplaceRoute.handler as Parameters<PluginsRouteHost['get']>[2],
  );

  const listRoute = defineRoute(
    {
      method: 'GET',
      path: '/plugins',
      success: { data: listPluginsResponseSchema },
      errors: {},
      description: 'List installed plugins',
      tags: ['plugins'],
      operationId: 'listPlugins',
    },
    async (req, reply) => {
      const plugins = await core.accessor.get(IPluginService).listPlugins();
      const governance = core.accessor.get(IPluginUiGovernanceService);
      const uiPluginsEnabled = core.accessor.get(IFlagService).enabled(UI_PLUGINS_FLAG_ID);
      const wires = await Promise.all(
        plugins.map(async (plugin) => {
          const snap =
            plugin.ui === undefined ? undefined : await governance.getSnapshot(plugin.id, plugin.ui);
          return toPluginSummaryWire(plugin, snap);
        }),
      );
      reply.send(
        okEnvelope(
          {
            plugins: wires,
            ...(uiPluginsEnabled
              ? {
                  ui_plugins_enabled: true,
                  ...(opts.assetToken !== undefined ? { asset_token: opts.assetToken } : {}),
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
      params: scopedPluginIdParamSchema,
      success: { data: pluginUiGovernanceWireSchema },
      errors: { [ErrorCode.PLUGIN_NOT_FOUND]: {} },
      description:
        'Get UI permissions, pending permission diff, capability toggles, and masked settings for an installed plugin',
      tags: ['plugins'],
      operationId: 'getPluginUiGovernance',
    },
    async (req, reply) => {
      try {
        const info = await core.accessor
          .get(IPluginService)
          .getPluginInfo({ id: req.params.plugin_id });
        const snap = await core.accessor
          .get(IPluginUiGovernanceService)
          .getSnapshot(info.id, info.manifest?.ui);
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
      params: scopedPluginIdParamSchema,
      body: updatePluginGovernanceRequestSchema,
      success: { data: pluginUiGovernanceWireSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
      },
      description:
        'Approve pending UI permissions, update granted permissions, or toggle disabled capabilities for a plugin',
      tags: ['plugins'],
      operationId: 'updatePluginUiGovernance',
    },
    async (req, reply) => {
      try {
        const info = await core.accessor
          .get(IPluginService)
          .getPluginInfo({ id: req.params.plugin_id });
        const snap = await core.accessor
          .get(IPluginUiGovernanceService)
          .updateGovernance(info.id, info.manifest?.ui, {
            approvePermissions: req.body.approve_permissions,
            grantedPermissions: fromUiPermissionsWire(req.body.granted_permissions),
            disabledCapabilities: req.body.disabled_capabilities,
          });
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
          .getPluginInfo({ id: req.params.plugin_id });
        const snap = await core.accessor
          .get(IPluginUiGovernanceService)
          .updateSettings(info.id, info.manifest?.ui, req.body.values);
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
          .getPluginInfo({ id: req.params.plugin_id });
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
      success: { data: pluginKvListResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
      },
      description: 'List keys in the isolated ext:<pluginId> KV store',
      tags: ['plugins'],
      operationId: 'listPluginKvKeys',
    },
    async (req, reply) => {
      try {
        const pluginId = await assertUiPluginInstalledForStorage(core, req.params.plugin_id);
        const keys = await core.accessor.get(IPluginUiGovernanceService).kv.listKeys(pluginId);
        reply.send(okEnvelope({ namespace: `ext:${pluginId}`, keys: [...keys] }, req.id));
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
      success: { data: pluginKvGetResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
      },
      description: 'Get one key from the isolated ext:<pluginId> KV store (returns null if absent)',
      tags: ['plugins'],
      operationId: 'getPluginKvValue',
    },
    async (req, reply) => {
      try {
        const pluginId = await assertUiPluginInstalledForStorage(core, req.params.plugin_id);
        const value = await core.accessor
          .get(IPluginUiGovernanceService)
          .kv.get(pluginId, req.params.key);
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
      body: pluginKvPutRequestSchema,
      success: { data: z.object({ ok: z.literal(true) }) },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
      },
      description: 'Set one key in the isolated ext:<pluginId> KV store (5 MB per-plugin quota)',
      tags: ['plugins'],
      operationId: 'setPluginKvValue',
    },
    async (req, reply) => {
      try {
        const pluginId = await assertUiPluginInstalledForStorage(core, req.params.plugin_id);
        await core.accessor
          .get(IPluginUiGovernanceService)
          .kv.set(pluginId, req.params.key, req.body.value);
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
      success: { data: z.object({ ok: z.literal(true) }) },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PLUGIN_NOT_FOUND]: {},
      },
      description: 'Delete one key from the isolated ext:<pluginId> KV store',
      tags: ['plugins'],
      operationId: 'deletePluginKvValue',
    },
    async (req, reply) => {
      try {
        const pluginId = await assertUiPluginInstalledForStorage(core, req.params.plugin_id);
        await core.accessor
          .get(IPluginUiGovernanceService)
          .kv.delete(pluginId, req.params.key);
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
        'Call a tool on an MCP server owned strictly by the specified enabled plugin (kimi.mcp.callTool)',
      tags: ['plugins'],
      operationId: 'callPluginMcpTool',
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
        const snap =
          info.manifest?.ui === undefined
            ? undefined
            : await core.accessor
                .get(IPluginUiGovernanceService)
                .getSnapshot(info.id, info.manifest.ui);
        reply.send(okEnvelope(toPluginInfoWire(info, snap), req.id));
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
        const capabilities = await core.accessor.get(IPluginService).previewPlugin({
          marketplaceId: req.body.marketplace_id,
          expectedVersion: req.body.expected_version,
          expectedSha256: req.body.expected_sha256,
          locale: req.body.locale,
        });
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
      },
      description: 'Install a custom plugin or a marketplace entry at an expected version',
      tags: ['plugins'],
      operationId: 'installPlugin',
    },
    async (req, reply) => {
      try {
        const input =
          'source' in req.body
            ? {
                source: req.body.source,
                grantPermissions: req.body.grant_permissions,
              }
            : {
                marketplaceId: req.body.marketplace_id,
                expectedVersion: req.body.expected_version,
                expectedSha256: req.body.expected_sha256,
                grantPermissions: req.body.grant_permissions,
              };
        const plugin = await core.accessor.get(IPluginService).installPlugin(input);
        const snap =
          plugin.ui === undefined
            ? undefined
            : await core.accessor
                .get(IPluginUiGovernanceService)
                .getSnapshot(plugin.id, plugin.ui);
        reply.send(okEnvelope(toPluginSummaryWire(plugin, snap), req.id));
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

  const actionRoute = defineRoute(
    {
      method: 'POST',
      path: '/plugins/{tail}',
      params: pluginIdParamSchema,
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

async function assertUiPluginInstalledForStorage(core: Scope, rawPluginId: string): Promise<string> {
  if (!core.accessor.get(IFlagService).enabled(UI_PLUGINS_FLAG_ID)) {
    throw new Error(
      'UI_PLUGINS_DISABLED',
    );
  }
  const normalized = normalizePluginId(rawPluginId);
  const info = await core.accessor.get(IPluginService).getPluginInfo({ id: normalized });
  return info.id;
}

const PLUGIN_ERROR_MAP: Readonly<Record<string, ErrorCode>> = {
  [PluginErrors.codes.PLUGIN_NOT_FOUND]: ErrorCode.PLUGIN_NOT_FOUND,
  [PluginErrors.codes.PLUGIN_LOAD_FAILED]: ErrorCode.VALIDATION_FAILED,
  [PluginErrors.codes.PLUGIN_CATALOG_CHANGED]: ErrorCode.PLUGIN_CATALOG_CHANGED,
  [ManagedPolicyErrors.codes.MANAGED_POLICY_BLOCKED]: ErrorCode.VALIDATION_FAILED,
  [DomainErrorCodes.VALIDATION_FAILED]: ErrorCode.VALIDATION_FAILED,
  [DomainErrorCodes.FS_PATH_NOT_FOUND]: ErrorCode.FS_PATH_NOT_FOUND,
  [DomainErrorCodes.MCP_SERVER_NOT_FOUND]: ErrorCode.MCP_SERVER_NOT_FOUND,
};

function mapPluginError(error: unknown, requestId: string) {
  if (error instanceof Error && error.message === 'UI_PLUGINS_DISABLED') {
    return errEnvelope(
      ErrorCode.VALIDATION_FAILED,
      'UI plugins experimental flag "ui_plugins" is disabled',
      requestId,
    );
  }
  const mapped = isError2(error) ? PLUGIN_ERROR_MAP[error.code] : undefined;
  if (mapped !== undefined && isError2(error)) {
    return errEnvelope(mapped, error.message, requestId);
  }
  return errEnvelope(
    ErrorCode.INTERNAL_ERROR,
    error instanceof Error ? error.message : String(error),
    requestId,
  );
}
