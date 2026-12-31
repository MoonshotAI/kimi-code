import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { ICapabilityService } from '#/app/capability/capability';
import { IFlagService } from '#/app/flag/flag';
import { ManagedPolicyErrors } from '#/app/managedPolicy/errors';
import { ErrorCodes, isError2 } from '#/errors';
import { PluginErrors } from '#/features/plugin/app/errors';
import { UI_PLUGINS_FLAG_ID } from '#/features/plugin/app/flag';
import {
  computeUpdateStatus,
  isMarketplaceNetworkError,
  marketplaceEntryVisibleOnHost,
  pluginClientForIdentity,
  type PluginMarketplace,
} from '#/features/plugin/app/marketplace';
import { IPluginMarketplaceService } from '#/features/plugin/app/marketplaceService';
import { IPluginService } from '#/features/plugin/app/plugin';
import { IPluginUiGovernanceService } from '#/features/plugin/app/uiGovernance';

import { KapError } from '../errors/kapError';
import {
  CAPABILITY_ROW_IDS,
  isVisibleMarketplaceCapability,
  shouldAttachGovernanceSnapshot,
  toMarketplaceDistributionWire,
  toMarketplaceLocaleWire,
  toPluginCapabilitiesWire,
  toPluginInfoWire,
  toPluginSummaryWire,
  type PluginHostFacts,
  type SummaryWireContext,
} from '../plugins/pluginWire';
import { ErrorCode } from '../protocol/error-codes';
import {
  installPluginRequestSchema,
  listPluginsQuerySchema,
  pluginActionRequestSchema,
  pluginInfoQuerySchema,
  pluginMarketplaceQuerySchema,
  previewPluginRequestSchema,
  type ListPluginsResponse,
  type PluginCapabilitiesWire,
  type PluginCustomMarketplaceWire,
  type PluginInfoWire,
  type PluginMarketplaceEntryWire,
  type PluginMarketplaceResponse,
  type PluginSummaryWire,
} from '../protocol/rest-plugin';
import { parseActionSuffix } from './actionSuffix';
import type { KapOperationContext } from './context';
import { parseOperationInput } from './input';

type PluginContext = Pick<KapOperationContext, 'core'>;
type Core = PluginContext['core'];

/** What the host adds to the marketplace listing. */
export interface PluginMarketplaceHost {
  /**
   * The marketplaces that enabled UI plugins contribute, for a locale. Loading
   * them calls into plugin backends, which only the host runs; left out, the
   * listing has none.
   */
  readonly customMarketplaces?: (locale: string | undefined) => Promise<readonly PluginCustomMarketplaceWire[]>;
}

const PLUGIN_ACTIONS = ['enable', 'disable', 'remove', 'reload'] as const;

/**
 * The marketplace catalog merged with what is installed: each entry visible on
 * this host says whether it is installed and whether an update is available.
 */
export async function listPluginMarketplace(
  { core }: PluginContext,
  input: { readonly locale?: string } = {},
  host: PluginMarketplaceHost = {},
): Promise<PluginMarketplaceResponse> {
  const query = parseOperationInput(pluginMarketplaceQuerySchema, input);
  const customMarketplacesPromise = host.customMarketplaces?.(query.locale) ?? Promise.resolve([]);
  let marketplace: PluginMarketplace;
  try {
    marketplace = await core.accessor.get(IPluginMarketplaceService).listMarketplace();
  } catch (error) {
    void customMarketplacesPromise.catch(() => undefined);
    throw new KapError(
      ErrorCode.INTERNAL_ERROR,
      `Plugin marketplace is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      isMarketplaceNetworkError(error) ? { reason: 'network' } : undefined,
    );
  }
  const marketplaceIsDefault = await core.accessor.get(IPluginMarketplaceService).isDefaultMarketplace();
  const plugins = core.accessor.get(IPluginService);
  await plugins.reconcileAvailability(marketplace);
  const installed = await plugins.listPlugins();
  const byId = new Map(installed.map((p) => [p.id, p]));
  const byCatalogId = new Map(installed.filter((p) => p.catalogId !== undefined).map((p) => [p.catalogId, p]));
  const capabilities = core.accessor.get(ICapabilityService).describeCapabilities();
  const bootstrap = core.accessor.get(IBootstrapService);
  const client = pluginClientForIdentity(bootstrap.clientIdentity.platform, bootstrap.args.surface);
  const entries: PluginMarketplaceEntryWire[] = [];
  for (const entry of marketplace.plugins) {
    if (entry.id === 'kimi-webbridge') continue;
    if (!marketplaceEntryVisibleOnHost(entry, client, bootstrap.platform)) continue;
    const capabilityId = marketplaceIsDefault ? CAPABILITY_ROW_IDS[entry.id] : undefined;
    const capability = capabilities.find((descriptor) => isVisibleMarketplaceCapability(descriptor, capabilityId, entry.id));
    if (capabilityId !== undefined && capability === undefined) continue;

    const byIdRecord = byId.get(entry.id);
    const record =
      capability !== undefined
        ? capability.id === 'kimi-webbridge'
          ? (byIdRecord ?? byId.get('kimi-webbridge'))
          : byIdRecord
        : (byCatalogId.get(entry.id) ?? (byIdRecord?.origin === 'unknown' ? byIdRecord : undefined));
    const installedInfo = record === undefined ? undefined : { enabled: record.enabled, version: record.version };
    const updateAvailable = computeUpdateStatus(entry.version, record?.version, record !== undefined).kind === 'update';
    entries.push({
      id: entry.id,
      classification: entry.classification ?? (entry.tier === 'official' ? 'official' : 'third_party'),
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
  return {
    entries,
    ...(customMarketplaces.length > 0 ? { custom_marketplaces: [...customMarketplaces] } : {}),
  };
}

/** The installed plugins, each with its UI governance when it has a UI or runs a local process. */
export async function listPlugins(
  { core }: PluginContext,
  input: { readonly locale?: string } = {},
  host: PluginHostFacts,
): Promise<ListPluginsResponse> {
  const query = parseOperationInput(listPluginsQuerySchema, input);
  const plugins = await core.accessor
    .get(IPluginService)
    .listPlugins(query.locale !== undefined ? { locale: query.locale } : undefined);
  const governance = core.accessor.get(IPluginUiGovernanceService);
  const ctx = wireContext(core, host);
  const wires = await Promise.all(
    plugins.map(async (plugin) => {
      const snap = shouldAttachGovernanceSnapshot(plugin)
        ? await governance.getSnapshot(plugin.id, plugin.ui, plugin.trustLevel)
        : undefined;
      return toPluginSummaryWire(plugin, snap, ctx);
    }),
  );
  return {
    plugins: wires,
    ...(ctx.uiPluginsEnabled ? { ui_plugins_enabled: true, host_version: host.serverVersion } : {}),
  };
}

/** One installed plugin with what it declares: skills, MCP servers, hooks and backend. */
export function getPluginInfo(
  { core }: PluginContext,
  { tail }: { readonly tail: string },
  input: { readonly locale?: string } = {},
  host: PluginHostFacts,
): Promise<PluginInfoWire> {
  return asPluginOperation(async () => {
    const query = parseOperationInput(pluginInfoQuerySchema, input);
    const info = await core.accessor.get(IPluginService).getPluginInfo({ id: tail, locale: query.locale });
    const snap = shouldAttachGovernanceSnapshot(info)
      ? await core.accessor.get(IPluginUiGovernanceService).getSnapshot(info.id, info.manifest?.ui, info.trustLevel)
      : undefined;
    return toPluginInfoWire(info, snap, wireContext(core, host));
  });
}

/** What a plugin would bring, read from its source or marketplace entry without installing it. */
export function previewPlugin({ core }: PluginContext, input: unknown): Promise<PluginCapabilitiesWire> {
  return asPluginOperation(async () => {
    const body = parseOperationInput(previewPluginRequestSchema, input);
    const capabilities = await core.accessor.get(IPluginService).previewPlugin(
      'source' in body
        ? { source: body.source, locale: body.locale }
        : {
            marketplaceId: body.marketplace_id,
            expectedVersion: body.expected_version,
            expectedSha256: body.expected_sha256,
            locale: body.locale,
          },
    );
    return toPluginCapabilitiesWire(capabilities);
  });
}

/**
 * Installs a plugin from a source or from the marketplace at an expected
 * version. An install that would replace an existing plugin is refused unless
 * `overwrite` is set.
 */
export function installPlugin({ core }: PluginContext, input: unknown, host: PluginHostFacts): Promise<PluginSummaryWire> {
  return asPluginOperation(async () => {
    const body = parseOperationInput(installPluginRequestSchema, input);
    const ctx = wireContext(core, host);
    const request =
      'source' in body
        ? {
            source: body.source,
            rejectIfInstalled: body.overwrite !== true,
            grantPermissions: body.grant_permissions,
            trustLocalProcess: body.trust_local_process,
          }
        : {
            marketplaceId: body.marketplace_id,
            expectedVersion: body.expected_version,
            expectedSha256: body.expected_sha256,
            rejectIfInstalled: body.overwrite !== true,
            grantPermissions: body.grant_permissions,
            trustLocalProcess: body.trust_local_process,
          };
    const plugin = await core.accessor.get(IPluginService).installPlugin(request);
    const governance = core.accessor.get(IPluginUiGovernanceService);
    if (
      ctx.uiPluginsEnabled &&
      plugin.trustLevel === 'local-process' &&
      body.grant_permissions === undefined &&
      body.trust_local_process === undefined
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
    return toPluginSummaryWire(plugin, snap, wireContext(core, host));
  });
}

/** Reads the installed plugins from disk again. */
export function reloadPlugins({ core }: PluginContext): Promise<{ ok: true }> {
  return asPluginOperation(async () => {
    await core.accessor.get(IPluginService).reloadPlugins();
    return { ok: true as const };
  });
}

/**
 * Runs the action named after the colon in `tail` on one installed plugin:
 * `enable`, `disable`, `remove` (with `delete_data` to drop its data too) or
 * `reload`.
 */
export async function runPluginAction(
  { core }: PluginContext,
  { tail }: { readonly tail: string },
  input?: unknown,
): Promise<{ ok: true }> {
  const body = parseOperationInput(pluginActionRequestSchema, input);
  const parsed = parseActionSuffix({ tail, allowedActions: PLUGIN_ACTIONS, resourceLabel: 'plugin' });
  if (parsed.kind !== 'action') {
    throw new KapError(ErrorCode.VALIDATION_FAILED, parsed.kind === 'invalid' ? parsed.reason : `unsupported action: ${tail}`);
  }
  return asPluginOperation(async () => {
    const plugins = core.accessor.get(IPluginService);
    const id = parsed.id;
    if (parsed.action === 'enable' || parsed.action === 'disable') {
      await plugins.setPluginEnabled({ id, enabled: parsed.action === 'enable' });
    } else if (parsed.action === 'remove') {
      const deleteData =
        typeof body === 'object' && body !== null && (body as { delete_data?: unknown }).delete_data === true;
      await plugins.removePlugin({ id, deleteData });
    } else if (plugins.reloadPlugin) {
      await plugins.reloadPlugin({ id });
    } else {
      await plugins.reloadPlugins();
    }
    return { ok: true as const };
  });
}

const PROTOCOL_CODES: Readonly<Record<string, ErrorCode>> = {
  [PluginErrors.codes.PLUGIN_NOT_FOUND]: ErrorCode.PLUGIN_NOT_FOUND,
  [PluginErrors.codes.PLUGIN_LOAD_FAILED]: ErrorCode.VALIDATION_FAILED,
  [PluginErrors.codes.PLUGIN_CATALOG_CHANGED]: ErrorCode.PLUGIN_CATALOG_CHANGED,
  [PluginErrors.codes.PLUGIN_ALREADY_INSTALLED]: ErrorCode.PLUGIN_ALREADY_INSTALLED,
  [ManagedPolicyErrors.codes.MANAGED_POLICY_BLOCKED]: ErrorCode.VALIDATION_FAILED,
  [ErrorCodes.VALIDATION_FAILED]: ErrorCode.VALIDATION_FAILED,
  [ErrorCodes.FS_PATH_NOT_FOUND]: ErrorCode.FS_PATH_NOT_FOUND,
  [ErrorCodes.FS_DIRECTORY_NOT_FOUND]: ErrorCode.FS_DIRECTORY_NOT_FOUND,
  [ErrorCodes.FS_IS_DIRECTORY]: ErrorCode.FS_IS_DIRECTORY,
  [ErrorCodes.FS_IS_BINARY]: ErrorCode.FS_IS_BINARY,
  [ErrorCodes.FS_TOO_LARGE]: ErrorCode.FILE_TOO_LARGE,
  [ErrorCodes.FS_GIT_UNAVAILABLE]: ErrorCode.FS_GIT_UNAVAILABLE,
  [ErrorCodes.MCP_SERVER_NOT_FOUND]: ErrorCode.MCP_SERVER_NOT_FOUND,
};

/**
 * The refusal a plugin failure is reported as, or nothing for a failure that
 * has no code of its own; the host reports those as it sees fit.
 */
export function kapErrorFromPluginError(error: unknown): KapError | undefined {
  if (error instanceof Error && error.message === 'UI_PLUGINS_DISABLED') {
    return new KapError(ErrorCode.VALIDATION_FAILED, 'UI plugins experimental flag "ui_plugins" is disabled');
  }
  if (error instanceof Error && error.message.startsWith('PLUGIN_DISABLED:')) {
    const id = error.message.slice('PLUGIN_DISABLED:'.length);
    return new KapError(ErrorCode.VALIDATION_FAILED, `Plugin "${id}" is not enabled`);
  }
  if (!isError2(error)) return undefined;
  const code = PROTOCOL_CODES[error.code];
  if (code === undefined) return undefined;
  return new KapError(
    code,
    error.message,
    code === ErrorCode.PLUGIN_ALREADY_INSTALLED ? alreadyInstalledDetails(error.details) : undefined,
  );
}

async function asPluginOperation<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof KapError) throw error;
    throw kapErrorFromPluginError(error) ?? error;
  }
}

function wireContext(core: Core, host: PluginHostFacts): SummaryWireContext {
  return { ...host, uiPluginsEnabled: core.accessor.get(IFlagService).enabled(UI_PLUGINS_FLAG_ID) };
}

function alreadyInstalledDetails(details: unknown):
  | {
      plugin_id: string;
      display_name: string;
      incoming_display_name?: string;
      incoming_version?: string;
    }
  | undefined {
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
