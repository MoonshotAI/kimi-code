import type {
  PluginUiKimiPermission,
  PluginUiSettingType,
} from '@moonshot-ai/agent-core-v2';
import { z } from 'zod';

const PLUGIN_UI_KIMI_PERMISSIONS_WIRE = [
  'ui:page',
  'ui:panel',
  'ui:session-card',
  'session:read',
  'session:write',
  'session:source',
  'workspace:read',
  'workspace:write',
  'workspace:all',
  'tools:register',
  'hooks:register',
  'commands:register',
  'mention:register',
  'process:node',
] as const satisfies readonly PluginUiKimiPermission[];

const PLUGIN_UI_SETTING_TYPES_WIRE = [
  'string',
  'boolean',
  'select',
  'secret',
] as const satisfies readonly PluginUiSettingType[];

export const pluginGithubMetadataSchema = z.object({
  owner: z.string(),
  repo: z.string(),
  ref: z.object({
    kind: z.enum(['branch', 'tag', 'sha']),
    value: z.string(),
  }),
  installed_sha: z.string().optional(),
});

export const pluginUiKimiPermissionWireSchema = z.enum(PLUGIN_UI_KIMI_PERMISSIONS_WIRE);

export const pluginUiPermissionsWireSchema = z.object({
  network: z.array(z.string()).optional(),
  clipboard: z.boolean().optional(),
  downloads: z.boolean().optional(),
  media: z.boolean().optional(),
  open_external: z.boolean().optional(),
  kimi: z.array(pluginUiKimiPermissionWireSchema).optional(),
});
export type PluginUiPermissionsWire = z.infer<typeof pluginUiPermissionsWireSchema>;

export const pluginUiSettingOptionWireSchema = z.object({
  label: z.string(),
  value: z.string(),
});

export const pluginUiSettingWireSchema = z.object({
  key: z.string(),
  title: z.string(),
  description: z.string().optional(),
  type: z.enum(PLUGIN_UI_SETTING_TYPES_WIRE),
  default: z.union([z.string(), z.boolean()]).optional(),
  options: z.array(pluginUiSettingOptionWireSchema).optional(),
});
export type PluginUiSettingWire = z.infer<typeof pluginUiSettingWireSchema>;

export const pluginUiManifestWireSchema = z.object({
  main: z.string(),
  entry_path: z.string(),
  permissions: pluginUiPermissionsWireSchema.optional(),
  settings: z.array(pluginUiSettingWireSchema).optional(),
});
export type PluginUiManifestWire = z.infer<typeof pluginUiManifestWireSchema>;

export const pluginUiGovernanceWireSchema = z.object({
  plugin_id: z.string(),
  declared_permissions: pluginUiPermissionsWireSchema,
  granted_permissions: pluginUiPermissionsWireSchema,
  pending_permissions: pluginUiPermissionsWireSchema,
  has_pending_permissions: z.boolean(),
  disabled_capabilities: z.array(z.string()),
  effective_permissions: pluginUiPermissionsWireSchema,
  settings_schema: z.array(pluginUiSettingWireSchema),
  settings: z.record(z.string(), z.unknown()),
  secret_set_keys: z.array(z.string()),
});
export type PluginUiGovernanceWire = z.infer<typeof pluginUiGovernanceWireSchema>;

export const pluginSummarySchema = z.object({
  id: z.string(),
  display_name: z.string(),
  description: z.string().optional(),
  short_description: z.string().optional(),
  long_description: z.string().optional(),
  version: z.string().optional(),
  enabled: z.boolean(),
  state: z.enum(['ok', 'error']),
  skill_count: z.number(),
  mcp_server_count: z.number(),
  enabled_mcp_server_count: z.number(),
  hook_count: z.number(),
  command_count: z.number(),
  has_errors: z.boolean(),
  managed: z.boolean().optional(),
  source: z.enum(['local-path', 'zip-url', 'github']),
  origin: z.enum(['marketplace', 'custom', 'unknown']),
  catalog_id: z.string().optional(),
  installed_at: z.string(),
  original_source: z.string().optional(),
  github: pluginGithubMetadataSchema.optional(),
  ui: pluginUiManifestWireSchema.optional(),
  ui_governance: pluginUiGovernanceWireSchema.optional(),
});
export type PluginSummaryWire = z.infer<typeof pluginSummarySchema>;

export const pluginMcpServerInfoSchema = z.object({
  name: z.string(),
  display_name: z.string().optional(),
  description: z.string().optional(),
  icon_url: z.string().optional(),
  runtime_name: z.string(),
  enabled: z.boolean(),
  transport: z.enum(['stdio', 'http', 'sse']),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  cwd: z.string().optional(),
  url: z.string().optional(),
  env_keys: z.array(z.string()).optional(),
  header_keys: z.array(z.string()).optional(),
});
export type PluginMcpServerInfoWire = z.infer<typeof pluginMcpServerInfoSchema>;

export const pluginSkillInfoSchema = z.object({
  name: z.string(),
  display_name: z.string().optional(),
  description: z.string().optional(),
});
export type PluginSkillInfoWire = z.infer<typeof pluginSkillInfoSchema>;

export const pluginCapabilitiesSchema = z.object({
  skills: z.array(pluginSkillInfoSchema),
  mcp_servers: z.array(pluginMcpServerInfoSchema),
  ui: pluginUiManifestWireSchema.optional(),
});
export type PluginCapabilitiesWire = z.infer<typeof pluginCapabilitiesSchema>;

export const pluginInfoSchema = pluginSummarySchema.extend({
  root: z.string(),
  updated_at: z.string().optional(),
  manifest_kind: z.enum(['kimi-plugin-root', 'kimi-plugin-dir']).optional(),
  manifest_path: z.string().optional(),
  skills: z.array(pluginSkillInfoSchema),
  mcp_servers: z.array(pluginMcpServerInfoSchema),
  shadowed_manifest_path: z.string().optional(),
  diagnostics: z.array(
    z.object({ severity: z.enum(['error', 'warn', 'info']), message: z.string() }),
  ),
});
export type PluginInfoWire = z.infer<typeof pluginInfoSchema>;

export const pluginInfoQuerySchema = z.object({
  locale: z.string().min(1).optional(),
});

const pluginArchiveSha256Schema = z.string().regex(/^[A-Fa-f0-9]{64}$/).optional();

export const previewPluginRequestSchema = z
  .object({
    marketplace_id: z.string().min(1),
    expected_version: z.string().min(1).optional(),
    expected_sha256: pluginArchiveSha256Schema,
    locale: z.string().min(1).optional(),
  })
  .strict();

export const listPluginsResponseSchema = z.object({
  plugins: z.array(pluginSummarySchema),
  ui_plugins_enabled: z.boolean().optional(),
  asset_token: z.string().optional(),
});
export type ListPluginsResponse = z.infer<typeof listPluginsResponseSchema>;

export const installPluginRequestSchema = z.union([
  z
    .object({
      source: z.string().min(1),
      grant_permissions: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      marketplace_id: z.string().min(1),
      expected_version: z.string().min(1).optional(),
      expected_sha256: pluginArchiveSha256Schema,
      grant_permissions: z.boolean().optional(),
    })
    .strict(),
]);
export type InstallPluginRequest = z.infer<typeof installPluginRequestSchema>;

export const pluginMarketplaceLocalizedTextSchema = z.object({
  display_name: z.string().optional(),
  cli_description: z.string().optional(),
  long_description: z.string().optional(),
  short_description: z.string().optional(),
});
export type PluginMarketplaceLocalizedTextWire = z.infer<
  typeof pluginMarketplaceLocalizedTextSchema
>;

export const pluginMarketplaceLocaleSchema = z.record(
  z.string(),
  z.union([z.string(), pluginMarketplaceLocalizedTextSchema]).optional(),
);

export const pluginMarketplaceDistributionSchema = z.object({
  category: z.enum(['official', 'third_party']),
  region: z.string().optional(),
  default_install: z.boolean().optional(),
  weight: z.number().optional(),
  user_level: z.unknown().optional(),
});

export const pluginMarketplaceEntrySchema = z.object({
  id: z.string(),
  classification: z.enum(['official', 'third_party']),
  tier: z.enum(['official', 'curated', 'third-party']),
  display_name: z.string(),
  description: z.string().optional(),
  short_description: z.string().optional(),
  long_description: z.string().optional(),
  homepage: z.string().optional(),
  keywords: z.array(z.string()).optional(),
  version: z.string().optional(),
  source: z.string(),
  icon_url: z.string().optional(),
  sha256sum: z.string().optional(),
  filename: z.string().optional(),
  cli_description: z.string().optional(),
  locale: pluginMarketplaceLocaleSchema.optional(),
  default_locale: z.string().optional(),
  platforms: z.array(z.enum(['darwin', 'win32', 'linux', 'cloud'])).optional(),
  distribution: pluginMarketplaceDistributionSchema.optional(),
  billing: z.unknown().optional(),
  installed: z
    .object({
      version: z.string().optional(),
      enabled: z.boolean(),
    })
    .optional(),
  update_available: z.boolean().optional(),
  capability_id: z.string().optional(),
});
export type PluginMarketplaceEntryWire = z.infer<typeof pluginMarketplaceEntrySchema>;

export const pluginMarketplaceResponseSchema = z.object({
  entries: z.array(pluginMarketplaceEntrySchema),
});
export type PluginMarketplaceResponse = z.infer<typeof pluginMarketplaceResponseSchema>;

export const pluginIdParamSchema = z.object({
  tail: z.string().min(1),
});
export type PluginIdParam = z.infer<typeof pluginIdParamSchema>;

export const scopedPluginIdParamSchema = z.object({
  plugin_id: z.string().min(1),
});

export const updatePluginGovernanceRequestSchema = z
  .object({
    approve_permissions: z.boolean().optional(),
    granted_permissions: pluginUiPermissionsWireSchema.optional(),
    disabled_capabilities: z.array(z.string()).optional(),
  })
  .strict();

export const updatePluginSettingsRequestSchema = z
  .object({
    values: z.record(z.string(), z.unknown()),
  })
  .strict();

export const resolvedPluginSettingsResponseSchema = z.object({
  plugin_id: z.string(),
  settings: z.record(z.string(), z.unknown()),
});

export const pluginKvKeyParamSchema = z.object({
  plugin_id: z.string().min(1),
  key: z.string().min(1).max(512),
});

export const pluginKvListResponseSchema = z.object({
  namespace: z.string(),
  keys: z.array(z.string()),
});

export const pluginKvGetResponseSchema = z.object({
  key: z.string(),
  value: z.unknown(),
});

export const pluginKvPutRequestSchema = z
  .object({
    value: z.unknown(),
  })
  .strict();

export const pluginMcpToolCallParamSchema = z.object({
  plugin_id: z.string().min(1),
  server_name: z.string().min(1),
  tail: z.string().min(1),
});

export const pluginMcpToolCallRequestSchema = z
  .object({
    arguments: z.record(z.string(), z.unknown()).optional(),
    args: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()
  .optional();

export const pluginMcpToolCallResponseSchema = z.object({
  content: z.array(z.record(z.string(), z.unknown())),
  is_error: z.boolean(),
  structured_content: z.unknown().optional(),
});

export const pluginNetFetchRequestSchema = z
  .object({
    url: z.string().min(1),
    method: z.string().min(1).optional(),
    headers: z.record(z.string(), z.string()).optional(),
    body: z.string().optional(),
    timeout_ms: z.number().int().min(1).max(120_000).optional(),
  })
  .strict();
export type PluginNetFetchRequest = z.infer<typeof pluginNetFetchRequestSchema>;

export const pluginNetFetchResponseSchema = z.object({
  status: z.number().int(),
  status_text: z.string(),
  headers: z.record(z.string(), z.string()),
  body_text: z.string(),
});
export type PluginNetFetchResponse = z.infer<typeof pluginNetFetchResponseSchema>;
