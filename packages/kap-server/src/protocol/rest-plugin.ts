import { z } from 'zod';

export const pluginGithubMetadataSchema = z.object({
  owner: z.string(),
  repo: z.string(),
  ref: z.object({
    kind: z.enum(['branch', 'tag', 'sha']),
    value: z.string(),
  }),
  installed_sha: z.string().optional(),
});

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
  diagnostics: z.array(
    z.object({ severity: z.enum(['error', 'warn', 'info']), message: z.string() }),
  ).optional(),
  managed: z.boolean().optional(),
  source: z.enum(['local-path', 'zip-url', 'github', 'git']),
  origin: z.enum(['marketplace', 'custom', 'unknown']),
  catalog_id: z.string().optional(),
  installed_at: z.string(),
  original_source: z.string().optional(),
  github: pluginGithubMetadataSchema.optional(),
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
});
export type ListPluginsResponse = z.infer<typeof listPluginsResponseSchema>;

export const installPluginRequestSchema = z.union([
  z.object({ source: z.string().min(1), overwrite: z.boolean().optional() }).strict(),
  z
    .object({
      marketplace_id: z.string().min(1),
      expected_version: z.string().min(1).optional(),
      expected_sha256: pluginArchiveSha256Schema,
      overwrite: z.boolean().optional(),
    })
    .strict(),
]);
export type InstallPluginRequest = z.infer<typeof installPluginRequestSchema>;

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

export const pluginMarketplaceResponseSchema = z.object({
  entries: z.array(pluginMarketplaceEntrySchema),
});
export type PluginMarketplaceResponse = z.infer<typeof pluginMarketplaceResponseSchema>;

export const pluginIdParamSchema = z.object({
  tail: z.string().min(1),
});
export type PluginIdParam = z.infer<typeof pluginIdParamSchema>;
