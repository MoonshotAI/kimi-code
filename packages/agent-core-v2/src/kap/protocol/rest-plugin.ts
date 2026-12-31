import { z } from 'zod';

import { allowMissing } from './primitives';

const PLUGIN_SANDBOX_PERMISSIONS_WIRE = [
  'clipboardRead',
  'clipboardWrite',
  'downloads',
  'media',
  'openExternal',
] as const;

const PLUGIN_PERMISSION_SCOPES_WIRE = [
  'session:read',
  'session:write',
  'session:interactions',
  'workspace:read',
  'workspace:files',
  'workspace:git',
  'workspace:sessions',
  'workspace:all',
  'tools:register',
  'hooks:register',
  'commands:register',
  'mentions:register',
  'providers:register',
  'plugins:manage',
] as const;

const PLUGIN_TRUST_LEVELS_WIRE = [
  'sandbox',
  'local-process',
] as const;

const PLUGIN_UI_SETTING_TYPES_WIRE = [
  'string',
  'number',
  'boolean',
  'select',
  'secret',
] as const;

export const pluginGithubMetadataSchema = z.object({
  owner: z.string(),
  repo: z.string(),
  ref: z.object({
    kind: z.enum(['branch', 'tag', 'sha']),
    value: z.string(),
  }),
  installed_sha: z.string().optional(),
});

export const pluginStaticAgentInfoSchema = z.object({
  name: z.string(),
  description: z.string(),
});
export type PluginStaticAgentInfoWire = z.infer<typeof pluginStaticAgentInfoSchema>;

export const pluginSandboxPermissionWireSchema = z.enum(PLUGIN_SANDBOX_PERMISSIONS_WIRE);
export const pluginPermissionScopeWireSchema = z.enum(PLUGIN_PERMISSION_SCOPES_WIRE);
export const pluginUiKimiPermissionWireSchema = pluginPermissionScopeWireSchema;
export const pluginTrustLevelWireSchema = z.enum(PLUGIN_TRUST_LEVELS_WIRE);

export const pluginUiPermissionsWireSchema = z.object({
  network: z.array(z.string()).optional(),
  sandbox: z.array(pluginSandboxPermissionWireSchema).optional(),
  scopes: z.array(pluginPermissionScopeWireSchema).optional(),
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
  default: z.union([z.string(), z.number(), z.boolean()]).optional(),
  options: z.array(pluginUiSettingOptionWireSchema).optional(),
});
export type PluginUiSettingWire = z.infer<typeof pluginUiSettingWireSchema>;

export const pluginContributedPageWireSchema = z.object({
  id: z.string(),
  title: z.string(),
  icon: z.string().optional(),
  url: z.string().optional(),
});

export const pluginContributedPanelWireSchema = z.object({
  id: z.string(),
  title: z.string(),
  icon: z.string().optional(),
  url: z.string().optional(),
  expandable: z.boolean().optional(),
  keep_alive: z.boolean().optional(),
});

export const pluginContributedSessionCardWireSchema = z.object({
  id: z.string(),
  title: z.string(),
  url: z.string().optional(),
  order: z.number().optional(),
  collapsed: z.boolean().optional(),
});

export const pluginContributedSelectionActionWireSchema = z.object({
  id: z.string(),
  title: z.string(),
  icon: z.string().optional(),
});

export const pluginContributedMarketplaceWireSchema = z.object({
  id: z.string(),
  title: z.string(),
  url: z.string(),
  page: z.string().optional(),
});

export const pluginUiManifestWireSchema = z.object({
  api_version: z.number().int().optional(),
  main: z.string().optional(),
  entry_path: z.string().optional(),
  display_name: z.string().optional(),
  icon: z.string().optional(),
  activation_events: z.array(z.string()).optional(),
  pages: z.array(pluginContributedPageWireSchema).optional(),
  panels: z.array(pluginContributedPanelWireSchema).optional(),
  session_cards: z.array(pluginContributedSessionCardWireSchema).optional(),
  selection_actions: z.array(pluginContributedSelectionActionWireSchema).optional(),
  marketplaces: z.array(pluginContributedMarketplaceWireSchema).optional(),
  permissions: pluginUiPermissionsWireSchema.optional(),
  settings: z.array(pluginUiSettingWireSchema).optional(),
  trust_level: pluginTrustLevelWireSchema.optional(),
});
export type PluginUiManifestWire = z.infer<typeof pluginUiManifestWireSchema>;

export const pluginUiGovernanceWireSchema = z.object({
  plugin_id: z.string(),
  trust_level: pluginTrustLevelWireSchema,
  local_process_trusted: z.boolean(),
  declared_permissions: pluginUiPermissionsWireSchema,
  granted_permissions: pluginUiPermissionsWireSchema,
  pending_permissions: pluginUiPermissionsWireSchema,
  has_pending_permissions: z.boolean(),
  disabled_capabilities: z.array(z.string()),
  effective_permissions: pluginUiPermissionsWireSchema,
  scope_mode: z.enum(['all', 'workspace']),
  enabled_workspace_ids: z.array(z.string()),
  settings_schema: z.array(pluginUiSettingWireSchema),
  settings: z.record(z.string(), z.unknown()),
  secret_set_keys: z.array(z.string()),
  data_dir_bytes: z.number().int().nonnegative(),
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
  has_backend: z.boolean().optional(),
  has_errors: z.boolean(),
  diagnostics: z.array(
    z.object({ severity: z.enum(['error', 'warn', 'info']), message: z.string() }),
  ).optional(),
  managed: z.boolean().optional(),
  source: z.enum(['local-path', 'zip-url', 'github', 'git']),
  origin: z.enum(['marketplace', 'custom', 'unknown']),
  catalog_id: z.string().optional(),
  installed_at: z.string(),
  updated_at: z.string().optional(),
  locally_modified: z.boolean().optional(),
  original_source: z.string().optional(),
  github: pluginGithubMetadataSchema.optional(),
  static_agents: z.array(pluginStaticAgentInfoSchema).optional(),
  icon: z.string().optional(),
  trust_level: pluginTrustLevelWireSchema.optional(),
  engine_compatible: z.boolean().optional(),
  engine_required: z.string().optional(),
  host_version: z.string().optional(),
  asset_token: z.string().optional(),
  ui: pluginUiManifestWireSchema.optional(),
  ui_governance: pluginUiGovernanceWireSchema.optional(),
  interface_locales: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
});
export type PluginSummaryWire = z.infer<typeof pluginSummarySchema>;

export const pluginMcpServerInfoSchema = z.object({
  name: z.string(),
  transport: z.enum(['stdio', 'http', 'sse']),
  display_name: z.string().optional(),
  description: z.string().optional(),
  icon_url: z.string().optional(),
  runtime_name: z.string(),
  enabled: z.boolean(),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  cwd: z.string().optional(),
  url: z.string().optional(),
  env_keys: z.array(z.string()).optional(),
  header_keys: z.array(z.string()).optional(),
});
export type PluginMcpServerInfoWire = z.infer<typeof pluginMcpServerInfoSchema>;

export const pluginBackendInfoSchema = z.object({
  entry: z.string(),
  enabled: z.boolean(),
  env_keys: z.array(z.string()).optional(),
});
export type PluginBackendInfoWire = z.infer<typeof pluginBackendInfoSchema>;

export const pluginSkillInfoSchema = z.object({
  name: z.string(),
  display_name: z.string().optional(),
  description: z.string().optional(),
});
export type PluginSkillInfoWire = z.infer<typeof pluginSkillInfoSchema>;

export const pluginHookInfoSchema = z.object({
  event: z.string(),
  matcher: z.string().optional(),
  command: z.string(),
  timeout: z.number().int().min(1).max(600).optional(),
});
export type PluginHookInfoWire = z.infer<typeof pluginHookInfoSchema>;

export const pluginPreviewTargetWireSchema = z.object({
  id: z.string(),
  display_name: z.string(),
  version: z.string().optional(),
  description: z.string().optional(),
  icon: z.string().optional(),
  hook_count: z.number(),
  has_backend: z.boolean().optional(),
});
export type PluginPreviewTargetWire = z.infer<typeof pluginPreviewTargetWireSchema>;

export const pluginCapabilitiesSchema = z.object({
  target: pluginPreviewTargetWireSchema.optional(),
  skills: z.array(pluginSkillInfoSchema),
  mcp_servers: z.array(pluginMcpServerInfoSchema),
  hooks: z.array(pluginHookInfoSchema).optional(),
  backend: pluginBackendInfoSchema.optional(),
  static_agents: z.array(pluginStaticAgentInfoSchema).optional(),
  trust_level: pluginTrustLevelWireSchema.optional(),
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
  hooks: z.array(pluginHookInfoSchema).optional(),
  backend: pluginBackendInfoSchema.optional(),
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

export const previewPluginRequestSchema = z.union([
  z
    .object({
      marketplace_id: z.string().min(1),
      expected_version: z.string().min(1).optional(),
      expected_sha256: pluginArchiveSha256Schema,
      locale: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      source: z.string().min(1),
      locale: z.string().min(1).optional(),
    })
    .strict(),
]);

export const listPluginsQuerySchema = z.object({
  installed_only: z.enum(['true', 'false']).optional(),
  locale: z.string().min(1).optional(),
});
export type ListPluginsQuery = z.infer<typeof listPluginsQuerySchema>;

export const listPluginsResponseSchema = z.object({
  plugins: z.array(pluginSummarySchema),
  ui_plugins_enabled: z.boolean().optional(),
  host_version: z.string().optional(),
});
export type ListPluginsResponse = z.infer<typeof listPluginsResponseSchema>;

export const installPluginRequestSchema = z.union([
  z
    .object({
      source: z.string().min(1),
      overwrite: z.boolean().optional(),
      grant_permissions: z.boolean().optional(),
      trust_local_process: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      marketplace_id: z.string().min(1),
      expected_version: z.string().min(1).optional(),
      expected_sha256: pluginArchiveSha256Schema,
      overwrite: z.boolean().optional(),
      grant_permissions: z.boolean().optional(),
      trust_local_process: z.boolean().optional(),
    })
    .strict(),
]);
export type InstallPluginRequest = z.infer<typeof installPluginRequestSchema>;

export const pluginActionRequestSchema = z.preprocess(
  (val) => (val === undefined ? {} : val),
  z
    .object({
      delete_data: z.boolean().optional(),
    })
    .strict(),
);

export const pluginAlreadyInstalledDetailsSchema = z.object({
  plugin_id: z.string(),
  display_name: z.string(),
  incoming_display_name: z.string().optional(),
  incoming_version: z.string().optional(),
});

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

export const pluginMarketplaceQuerySchema = z.object({
  locale: z.string().min(1).optional(),
});

export const pluginCustomMarketplaceEntrySchema = z.object({
  id: z.string(),
  display_name: z.string(),
  short_description: z.string().optional(),
  long_description: z.string().optional(),
  version: z.string().optional(),
  icon_url: z.string().optional(),
  homepage: z.string().optional(),
  share_url: z.string().optional(),
  sha256sum: z.string().optional(),
  install_source: z.string(),
});
export type PluginCustomMarketplaceEntryWire = z.infer<typeof pluginCustomMarketplaceEntrySchema>;

export const pluginCustomMarketplaceSchema = z.object({
  id: z.string(),
  plugin_id: z.string(),
  title: z.string(),
  url: z.string(),
  entries: z.array(pluginCustomMarketplaceEntrySchema),
  error: z.string().optional(),
});
export type PluginCustomMarketplaceWire = z.infer<typeof pluginCustomMarketplaceSchema>;

export const pluginCustomMarketplacesResponseSchema = z.object({
  custom_marketplaces: z.array(pluginCustomMarketplaceSchema),
});
export type PluginCustomMarketplacesResponse = z.infer<
  typeof pluginCustomMarketplacesResponseSchema
>;

export const pluginMarketplaceResponseSchema = z.object({
  entries: z.array(pluginMarketplaceEntrySchema),
  custom_marketplaces: z.array(pluginCustomMarketplaceSchema).optional(),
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
    local_process_trusted: z.boolean().optional(),
    disabled_capabilities: z.array(z.string()).optional(),
    scope_mode: z.enum(['all', 'workspace']).optional(),
    enabled_workspace_ids: z.array(z.string()).optional(),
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

export const pluginKvQuerySchema = z.object({
  workspace_id: z.string().min(1).optional(),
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
  value: allowMissing(z.unknown()),
});

export const pluginKvPutRequestSchema = z
  .object({
    value: allowMissing(z.unknown()),
  })
  .strict();

export const pluginFsEntryWireSchema = z.object({
  name: z.string(),
  path: z.string(),
  is_directory: z.boolean(),
  size: z.number().int().nonnegative(),
  updated_at: z.string(),
});
export type PluginFsEntryWire = z.infer<typeof pluginFsEntryWireSchema>;

export const pluginFsReadRequestSchema = z
  .object({
    path: z.string().min(1),
    encoding: z.enum(['utf8', 'base64']).optional(),
    workspace_id: z.string().min(1).optional(),
  })
  .strict();

export const pluginFsReadResponseSchema = z.object({
  content: z.string(),
  encoding: z.enum(['utf8', 'base64']),
});

export const pluginFsWriteRequestSchema = z
  .object({
    path: z.string().min(1),
    content: z.string(),
    encoding: z.enum(['utf8', 'base64']).optional(),
    workspace_id: z.string().min(1).optional(),
  })
  .strict();

export const pluginFsMutationResponseSchema = z.object({
  ok: z.literal(true),
  data_dir_bytes: z.number().int().nonnegative(),
});

export const pluginFsListRequestSchema = z
  .object({
    path: z.string().optional(),
    workspace_id: z.string().min(1).optional(),
  })
  .strict();

export const pluginFsListResponseSchema = z.object({
  entries: z.array(pluginFsEntryWireSchema),
});

export const pluginFsDeleteRequestSchema = z
  .object({
    path: z.string().min(1),
    recursive: z.boolean().optional(),
    workspace_id: z.string().min(1).optional(),
  })
  .strict();

export const pluginWorktreeCheckMergedRequestSchema = z
  .object({
    path: z.string().min(1),
    base_ref: z.string().min(1).optional(),
  })
  .strict();

export const pluginWorktreeCheckMergedResponseSchema = z.object({
  merged: z.boolean(),
  dirty: z.boolean(),
});

export const pluginDiagnosticReportRequestSchema = z
  .object({
    kind: z.enum([
      'runtime-error',
      'permission-denied',
      'permission-unapproved',
      'permission-undeclared',
      'network-blocked',
      'crash',
      'timeout',
    ]),
    message: z.string().min(1).max(8192),
    timestamp: z.string().optional(),
  })
  .strict();
export type PluginDiagnosticReportRequest = z.infer<typeof pluginDiagnosticReportRequestSchema>;

export const pluginDiagnosticReportResponseSchema = z.object({
  ok: z.literal(true),
});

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

export const pluginBackendCallRequestSchema = z
  .object({
    method: z.string().trim().min(1),
    args: z.unknown().optional(),
    session_id: z.string().min(1).optional(),
    timeout_ms: z.number().int().min(1).max(600_000).optional(),
  })
  .strict();
export type PluginBackendCallRequest = z.infer<typeof pluginBackendCallRequestSchema>;

export const pluginBackendCallResponseSchema = z.object({
  result: allowMissing(z.unknown()),
});
export type PluginBackendCallResponse = z.infer<typeof pluginBackendCallResponseSchema>;

export const pluginNetFetchRequestSchema = z
  .object({
    url: z.string().min(1),
    method: z.string().min(1).optional(),
    headers: z.record(z.string(), z.string()).optional(),
    body: z.string().optional(),
    body_base64: z.string().optional(),
    timeout_ms: z.number().int().min(1).max(120_000).optional(),
    redirect: z.enum(['follow', 'manual', 'error']).optional(),
  })
  .strict();
export type PluginNetFetchRequest = z.infer<typeof pluginNetFetchRequestSchema>;

export const pluginNetFetchResponseSchema = z.object({
  status: z.number().int(),
  status_text: z.string(),
  headers: z.record(z.string(), z.string()),
  body_text: z.string(),
  body_base64: z.string().optional(),
  redirected: z.boolean().optional(),
});
export type PluginNetFetchResponse = z.infer<typeof pluginNetFetchResponseSchema>;

export const pluginPackageExportResponseSchema = z.object({
  plugin_id: z.string(),
  version: z.string(),
  file_name: z.string(),
  zip_base64: z.string(),
  size_bytes: z.number().int().nonnegative(),
});
export type PluginPackageExportResponseWire = z.infer<typeof pluginPackageExportResponseSchema>;

export const pluginWorkspaceGitStatusRequestSchema = z
  .object({
    workspace_id: z.string().min(1).optional(),
    session_id: z.string().min(1).optional(),
    cwd: z.string().min(1).optional(),
  })
  .strict();
export type PluginWorkspaceGitStatusRequestWire = z.infer<
  typeof pluginWorkspaceGitStatusRequestSchema
>;

export const pluginWorkspaceGitEntryWireSchema = z.object({
  path: z.string(),
  status: z.string(),
  staged: z.boolean(),
  index_status: z.string().optional(),
  worktree_status: z.string().optional(),
  renamed_from: z.string().optional(),
});
export type PluginWorkspaceGitEntryWire = z.infer<typeof pluginWorkspaceGitEntryWireSchema>;

export const pluginWorkspaceGitStatusResponseSchema = z.object({
  cwd: z.string(),
  branch: z.string(),
  head_sha: z.string().nullable(),
  ahead: z.number().int().nonnegative(),
  behind: z.number().int().nonnegative(),
  detached: z.boolean(),
  clean: z.boolean(),
  upstream: z.string().optional(),
  entries: z.array(pluginWorkspaceGitEntryWireSchema),
});
export type PluginWorkspaceGitStatusResponseWire = z.infer<
  typeof pluginWorkspaceGitStatusResponseSchema
>;

export const pluginWorkspaceListFilesRequestSchema = z
  .object({
    workspace_id: z.string().min(1).optional(),
    session_id: z.string().min(1).optional(),
    sub_path: z.string().optional(),
    glob: z.string().min(1).optional(),
    max_entries: z.number().int().min(1).max(10_000).optional(),
    include_hidden: z.boolean().optional(),
  })
  .strict();
export type PluginWorkspaceListFilesRequestWire = z.infer<
  typeof pluginWorkspaceListFilesRequestSchema
>;

export const pluginWorkspaceListFilesResponseSchema = z.object({
  files: z.array(z.string()),
  truncated: z.boolean(),
});
export type PluginWorkspaceListFilesResponseWire = z.infer<
  typeof pluginWorkspaceListFilesResponseSchema
>;

export const pluginWorkspaceReadTextRequestSchema = z
  .object({
    workspace_id: z.string().min(1).optional(),
    session_id: z.string().min(1).optional(),
    path: z.string().min(1),
    max_bytes: z.number().int().min(1).max(1_048_576).optional(),
  })
  .strict();
export type PluginWorkspaceReadTextRequestWire = z.infer<
  typeof pluginWorkspaceReadTextRequestSchema
>;

export const pluginWorkspaceReadTextResponseSchema = z.object({
  path: z.string(),
  content: z.string(),
  size_bytes: z.number().int().nonnegative(),
});
export type PluginWorkspaceReadTextResponseWire = z.infer<
  typeof pluginWorkspaceReadTextResponseSchema
>;

const pluginProviderEffortWireSchema = z.enum([
  'off',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]);

const pluginProviderCapabilityWireSchema = z.enum([
  'thinking',
  'always_thinking',
  'image_in',
  'video_in',
]);

export const pluginProviderAcpTransportWireSchema = z.object({
  kind: z.literal('acp'),
  command: z.string().min(1),
  args: z.array(z.string()).optional(),
  cwd: z.string().min(1).optional(),
  env: z.record(z.string(), z.string()).optional(),
  scrub_env: z.array(z.string().min(1)).optional(),
});

export const pluginProviderBackendTransportWireSchema = z.object({
  kind: z.literal('backend'),
  method: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional(),
});

export const pluginProviderHttpTransportWireSchema = z.object({
  kind: z.literal('http'),
  protocol: z.enum(['openai', 'openai_responses', 'anthropic', 'google-genai']),
  base_url: z.string().min(1),
  api_key: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
});

export const pluginProviderModelWireSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).optional(),
  wire_model: z.string().min(1).optional(),
  max_context_size: z.number().int().positive().optional(),
  capabilities: z.array(pluginProviderCapabilityWireSchema).optional(),
  support_efforts: z.array(pluginProviderEffortWireSchema).optional(),
  default_effort: pluginProviderEffortWireSchema.optional(),
  effort_wire_models: z
    .partialRecord(pluginProviderEffortWireSchema, z.string().min(1))
    .optional(),
});

export const registerPluginProviderRequestSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  transport: z.discriminatedUnion('kind', [
    pluginProviderAcpTransportWireSchema,
    pluginProviderBackendTransportWireSchema,
    pluginProviderHttpTransportWireSchema,
  ]),
  models: z.array(pluginProviderModelWireSchema).min(1),
});
export type RegisterPluginProviderRequestWire = z.infer<
  typeof registerPluginProviderRequestSchema
>;

export const registerPluginProviderResponseSchema = z.object({
  provider_id: z.string(),
  model_ids: z.array(z.string()),
});
export type RegisterPluginProviderResponseWire = z.infer<
  typeof registerPluginProviderResponseSchema
>;

export const pluginProviderIdParamSchema = z.object({
  plugin_id: z.string().min(1),
  provider_id: z.string().min(1),
});
export type PluginProviderIdParamWire = z.infer<typeof pluginProviderIdParamSchema>;

export const unregisterPluginProviderResponseSchema = z.object({
  ok: z.literal(true),
  removed: z.boolean(),
});
export type UnregisterPluginProviderResponseWire = z.infer<
  typeof unregisterPluginProviderResponseSchema
>;

export const pluginModeItemWireSchema = z.object({
  key: z.string(),
  plugin_id: z.string(),
  id: z.string(),
  title: z.string(),
  description: z.string().optional(),
  icon: z.string().optional(),
  slash_command: z.string().optional(),
  tools: z.array(z.string()).optional(),
});
export type PluginModeItemWire = z.infer<typeof pluginModeItemWireSchema>;

export const listPluginModesQuerySchema = z.object({
  locale: z.string().optional(),
  workspace_id: z.string().optional(),
});
export type ListPluginModesQuery = z.infer<typeof listPluginModesQuerySchema>;

export const listPluginModesResponseSchema = z.object({
  modes: z.array(pluginModeItemWireSchema),
});
export type ListPluginModesResponse = z.infer<typeof listPluginModesResponseSchema>;

export const sessionPluginModesParamSchema = z.object({
  session_id: z.string().min(1),
});
export type SessionPluginModesParam = z.infer<typeof sessionPluginModesParamSchema>;

export const updateSessionPluginModesRequestSchema = z.object({
  plugin_modes: z.array(z.string()),
});
export type UpdateSessionPluginModesRequest = z.infer<
  typeof updateSessionPluginModesRequestSchema
>;

export const sessionPluginModesResponseSchema = z.object({
  session_id: z.string(),
  plugin_modes: z.array(z.string()),
});
export type SessionPluginModesResponse = z.infer<typeof sessionPluginModesResponseSchema>;
