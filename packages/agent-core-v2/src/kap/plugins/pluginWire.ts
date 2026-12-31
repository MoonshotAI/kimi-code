import type { ICapabilityService } from '#/app/capability/capability';
import type {
  PluginMarketplaceDistribution,
  PluginMarketplaceLocale,
} from '#/features/plugin/app/marketplace';
import type {
  PluginBackendInfo,
  PluginCapabilities,
  PluginInfo,
  PluginMcpServerInfo,
  PluginSkillInfo,
  PluginSummary,
} from '#/features/plugin/app/types';
import {
  checkPluginApiVersionCompatibility,
  type PluginUiManifest,
  type PluginUiPermissions,
} from '#/features/plugin/app/uiContract';
import type { PluginUiGovernanceSnapshot } from '#/features/plugin/app/uiGovernance';

import type {
  PluginBackendInfoWire,
  PluginCapabilitiesWire,
  PluginInfoWire,
  PluginMarketplaceEntryWire,
  PluginMarketplaceLocalizedTextWire,
  PluginMcpServerInfoWire,
  PluginSkillInfoWire,
  PluginSummaryWire,
  PluginUiGovernanceWire,
  PluginUiManifestWire,
  PluginUiPermissionsWire,
} from '../protocol/rest-plugin';

export const CAPABILITY_ROW_IDS: Readonly<Record<string, string>> = {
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

export function toUiPermissionsWire(perms: PluginUiPermissions | undefined): PluginUiPermissionsWire {
  if (perms === undefined) return {};
  return {
    network: perms.network === undefined ? undefined : [...perms.network],
    sandbox: perms.sandbox === undefined ? undefined : [...perms.sandbox],
    scopes: perms.scopes === undefined ? undefined : [...perms.scopes],
  };
}

type PluginSettingSource = NonNullable<PluginUiManifest['settings']>[number];

export function toUiSettingWire(setting: PluginSettingSource) {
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

export function toUiManifestWire(ui: PluginUiManifest | undefined): PluginUiManifestWire | undefined {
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

export function toUiGovernanceWire(snapshot: PluginUiGovernanceSnapshot): PluginUiGovernanceWire {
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

/** What only the host knows about itself when plugins are shown to a client. */
export interface PluginHostFacts {
  /** The host's version, checked against the API version a UI plugin asks for. */
  readonly serverVersion: string;
  /** The token a client presents to load one plugin's assets; left out when the host serves none. */
  readonly assetTokenFor?: (pluginId: string) => string | undefined;
}

export interface SummaryWireContext extends PluginHostFacts {
  readonly uiPluginsEnabled: boolean;
}

export function toPluginSummaryWire(
  summary: PluginSummary,
  uiGovernance: PluginUiGovernanceSnapshot | undefined,
  ctx: SummaryWireContext,
): PluginSummaryWire {
  const compat = checkPluginApiVersionCompatibility(summary.ui?.apiVersion, ctx.serverVersion);
  const hasVersionConstraint = summary.ui?.apiVersion !== undefined;
  const perPluginToken = ctx.uiPluginsEnabled ? ctx.assetTokenFor?.(summary.id) : undefined;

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

export function toPluginCapabilitiesWire(capabilities: PluginCapabilities): PluginCapabilitiesWire {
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

export function toPluginInfoWire(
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

export function toMarketplaceLocaleWire(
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

export function toMarketplaceDistributionWire(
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

export function shouldAttachGovernanceSnapshot(summary: PluginSummary): boolean {
  return summary.ui !== undefined || summary.trustLevel === 'local-process';
}
