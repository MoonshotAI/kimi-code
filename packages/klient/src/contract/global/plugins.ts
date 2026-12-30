import { z } from 'zod';

import { noResult } from '../helpers.js';
import { mcpServerConfigSchema } from '../mcp.js';
import type { ServiceContract } from '../types.js';

export const pluginDiagnosticSchema = z.object({
  severity: z.enum(['error', 'warn', 'info']),
  message: z.string(),
});

const pluginAuthorSchema = z.object({
  name: z.string().optional(),
  email: z.string().optional(),
});

const pluginSessionStartSchema = z.object({
  skill: z.string(),
});

const pluginInterfaceOverrideSchema = z.object({
  displayName: z.string().optional(),
  description: z.string().optional(),
  iconUrl: z.string().optional(),
});

const pluginInterfaceSchema = z.object({
  displayName: z.string().optional(),
  shortDescription: z.string().optional(),
  longDescription: z.string().optional(),
  developerName: z.string().optional(),
  websiteURL: z.string().optional(),
  iconUrl: z.string().optional(),
  defaultLocale: z.string().optional(),
  locales: z.string().optional(),
  mcpOverrides: z.record(z.string(), pluginInterfaceOverrideSchema).optional(),
  skillOverrides: z.record(z.string(), pluginInterfaceOverrideSchema).optional(),
});

const pluginTrustLevelSchema = z.enum(['sandbox', 'local-process']);

const pluginSandboxPermissionSchema = z.enum([
  'clipboardRead',
  'clipboardWrite',
  'downloads',
  'media',
  'openExternal',
]);

const pluginPermissionScopeSchema = z.enum([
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
]);

const pluginUiPermissionsSchema = z.object({
  network: z.array(z.string()).optional(),
  sandbox: z.array(pluginSandboxPermissionSchema).optional(),
  scopes: z.array(pluginPermissionScopeSchema).optional(),
});

const pluginUiSettingSchema = z.object({
  key: z.string(),
  title: z.string(),
  description: z.string().optional(),
  type: z.enum(['string', 'number', 'boolean', 'select', 'secret']),
  default: z.union([z.string(), z.number(), z.boolean()]).optional(),
  options: z.array(z.object({ label: z.string(), value: z.string() })).optional(),
});

const pluginSlotBaseSchema = z.object({
  id: z.string(),
  title: z.string(),
  url: z.string().optional(),
});

const pluginPageSchema = pluginSlotBaseSchema.extend({
  icon: z.string().optional(),
});

const pluginPanelSchema = pluginSlotBaseSchema.extend({
  icon: z.string().optional(),
  expandable: z.boolean().optional(),
  keepAlive: z.boolean().optional(),
});

const pluginSessionCardSchema = pluginSlotBaseSchema.extend({
  order: z.number().optional(),
  collapsed: z.boolean().optional(),
});

const pluginSelectionActionSchema = z.object({
  id: z.string(),
  title: z.string(),
  icon: z.string().optional(),
});

const pluginMarketplaceContributionSchema = z.object({
  id: z.string(),
  title: z.string(),
  url: z.string(),
  page: z.string().optional(),
});

const pluginUiManifestSchema = z.object({
  apiVersion: z.number().int().optional(),
  main: z.string().optional(),
  entryPath: z.string().optional(),
  displayName: z.string().optional(),
  icon: z.string().optional(),
  activationEvents: z.array(z.string()).optional(),
  pages: z.array(pluginPageSchema).optional(),
  panels: z.array(pluginPanelSchema).optional(),
  sessionCards: z.array(pluginSessionCardSchema).optional(),
  selectionActions: z.array(pluginSelectionActionSchema).optional(),
  marketplaces: z.array(pluginMarketplaceContributionSchema).optional(),
  permissions: pluginUiPermissionsSchema.optional(),
  settings: z.array(pluginUiSettingSchema).optional(),
  trustLevel: pluginTrustLevelSchema.optional(),
});

const hookDefSchema = z.object({
  event: z.enum([
    'PreToolUse',
    'PostToolUse',
    'PostToolUseFailure',
    'PermissionRequest',
    'PermissionResult',
    'UserPromptSubmit',
    'UserPromptQueued',
    'TurnStarted',
    'Stop',
    'StopFailure',
    'Interrupt',
    'SessionStart',
    'SessionEnd',
    'SessionHeartbeat',
    'SubagentStart',
    'SubagentStop',
    'TaskStarted',
    'PreCompact',
    'PostCompact',
    'Notification',
    'PostToolBatch',
    'CwdChanged',
  ]),
  matcher: z.string().optional(),
  command: z.string().min(1),
  timeout: z.number().int().min(1).max(600).optional(),
});

const pluginCommandEntrySchema = z.object({
  path: z.string(),
  name: z.string(),
});

const pluginStaticAgentInfoSchema = z.object({
  name: z.string(),
  description: z.string(),
});

const pluginManifestKindSchema = z.enum(['kimi-plugin-root', 'kimi-plugin-dir']);

const pluginSourceSchema = z.enum(['local-path', 'zip-url', 'github', 'git']);

const pluginStateSchema = z.enum(['ok', 'error']);

const pluginGithubRefSchema = z.object({
  kind: z.enum(['branch', 'tag', 'sha']),
  value: z.string(),
});

const pluginBackendConfigSchema = z.object({
  entry: z.string(),
  resolvedEntry: z.string(),
  env: z.record(z.string(), z.string()).optional(),
});

export const pluginBackendInfoSchema = z.object({
  entry: z.string(),
  enabled: z.boolean(),
  envKeys: z.array(z.string()).optional(),
});

export const pluginManifestSchema = z.object({
  id: z.string().optional(),
  name: z.string(),
  displayName: z.string().optional(),
  icon: z.string().optional(),
  apiVersion: z.number().int().optional(),
  version: z.string().optional(),
  description: z.string().optional(),
  keywords: z.array(z.string()).optional(),
  author: pluginAuthorSchema.optional(),
  homepage: z.string().optional(),
  license: z.string().optional(),
  skills: z.array(z.string()).optional(),
  rootSkillFallback: z.boolean().optional(),
  agents: z.array(z.string()).optional(),
  sessionStart: pluginSessionStartSchema.optional(),
  mcpServers: z.record(z.string(), mcpServerConfigSchema).optional(),
  backend: pluginBackendConfigSchema.optional(),
  hooks: z.array(hookDefSchema).optional(),
  commands: z.array(pluginCommandEntrySchema).optional(),
  interface: pluginInterfaceSchema.optional(),
  skillInstructions: z.string().optional(),
  systemPrompt: z.string().optional(),
  main: z.string().optional(),
  activationEvents: z.array(z.string()).optional(),
  pages: z.array(pluginPageSchema).optional(),
  panels: z.array(pluginPanelSchema).optional(),
  sessionCards: z.array(pluginSessionCardSchema).optional(),
  selectionActions: z.array(pluginSelectionActionSchema).optional(),
  settings: z.array(pluginUiSettingSchema).optional(),
  permissions: pluginUiPermissionsSchema.optional(),
  trustLevel: pluginTrustLevelSchema.optional(),
  ui: pluginUiManifestSchema.optional(),
});

export const pluginMcpServerInfoSchema = z.object({
  name: z.string(),
  displayName: z.string().optional(),
  description: z.string().optional(),
  iconUrl: z.string().optional(),
  runtimeName: z.string(),
  enabled: z.boolean(),
  transport: z.enum(['stdio', 'http', 'sse']),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  cwd: z.string().optional(),
  url: z.string().optional(),
  envKeys: z.array(z.string()).optional(),
  headerKeys: z.array(z.string()).optional(),
});

export const pluginGithubMetadataSchema = z.object({
  owner: z.string(),
  repo: z.string(),
  ref: pluginGithubRefSchema,
  installedSha: z.string().optional(),
});

export const pluginSummarySchema = z.object({
  id: z.string(),
  managed: z.boolean().optional(),
  displayName: z.string(),
  description: z.string().optional(),
  shortDescription: z.string().optional(),
  longDescription: z.string().optional(),
  version: z.string().optional(),
  enabled: z.boolean(),
  state: pluginStateSchema,
  skillCount: z.number(),
  mcpServerCount: z.number(),
  enabledMcpServerCount: z.number(),
  hookCount: z.number(),
  commandCount: z.number(),
  hasBackend: z.boolean().optional(),
  hasErrors: z.boolean(),
  diagnostics: z.array(pluginDiagnosticSchema).optional(),
  source: pluginSourceSchema,
  origin: z.enum(['marketplace', 'custom', 'unknown']),
  catalogId: z.string().optional(),
  installedAt: z.string(),
  updatedAt: z.string().optional(),
  locallyModified: z.boolean().optional(),
  originalSource: z.string().optional(),
  github: pluginGithubMetadataSchema.optional(),
  staticAgents: z.array(pluginStaticAgentInfoSchema).optional(),
  icon: z.string().optional(),
  trustLevel: pluginTrustLevelSchema.optional(),
  ui: pluginUiManifestSchema.optional(),
  interfaceLocales: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
});

export const pluginSkillInfoSchema = z.object({
  name: z.string(),
  displayName: z.string().optional(),
  description: z.string().optional(),
});

export const pluginPreviewTargetSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  version: z.string().optional(),
  description: z.string().optional(),
  icon: z.string().optional(),
  hookCount: z.number(),
  hasBackend: z.boolean().optional(),
});

export const pluginCapabilitiesSchema = z.object({
  target: pluginPreviewTargetSchema.optional(),
  skills: z.array(pluginSkillInfoSchema),
  mcpServers: z.array(pluginMcpServerInfoSchema),
  hooks: z.array(hookDefSchema).optional(),
  backend: pluginBackendInfoSchema.optional(),
  staticAgents: z.array(pluginStaticAgentInfoSchema).optional(),
  trustLevel: pluginTrustLevelSchema.optional(),
  ui: pluginUiManifestSchema.optional(),
});

export const pluginInfoSchema = pluginSummarySchema.extend({
  root: z.string(),
  updatedAt: z.string().optional(),
  manifestKind: pluginManifestKindSchema.optional(),
  manifestPath: z.string().optional(),
  manifest: pluginManifestSchema.optional(),
  skills: z.array(pluginSkillInfoSchema),
  mcpServers: z.array(pluginMcpServerInfoSchema),
  hooks: z.array(hookDefSchema).optional(),
  backend: pluginBackendInfoSchema.optional(),
  shadowedManifestPath: z.string().optional(),
  diagnostics: z.array(pluginDiagnosticSchema),
});

export const reloadSummarySchema = z.object({
  added: z.array(z.string()),
  removed: z.array(z.string()),
  errors: z.array(z.object({ id: z.string(), message: z.string() })),
});

export const pluginUpdateStatusSchema = z.object({
  id: z.string(),
  source: pluginSourceSchema,
  current: pluginGithubRefSchema.optional(),
  latest: pluginGithubRefSchema,
  displayVersion: z.string(),
  updateAvailable: z.boolean(),
});

export const pluginCommandDefSchema = z.object({
  pluginId: z.string(),
  name: z.string(),
  description: z.string(),
  body: z.string(),
  path: z.string(),
});

export const installPluginInputSchema = z.union([
  z
    .object({
      source: z.string(),
      grantPermissions: z.boolean().optional(),
      trustLocalProcess: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      marketplaceId: z.string(),
      expectedVersion: z.string().optional(),
      expectedSha256: z.string().optional(),
      marketplaceSource: z.string().optional(),
      migrateFrom: z.string().optional(),
      grantPermissions: z.boolean().optional(),
      trustLocalProcess: z.boolean().optional(),
    })
    .strict(),
]);

export const setPluginEnabledInputSchema = z.object({
  id: z.string(),
  enabled: z.boolean(),
});

export const setPluginMcpServerEnabledInputSchema = z.object({
  id: z.string(),
  server: z.string(),
  enabled: z.boolean(),
});

export const removePluginInputSchema = z.object({
  id: z.string(),
  deleteData: z.boolean().optional(),
});

export const getPluginInfoInputSchema = z.object({
  id: z.string(),
  locale: z.string().optional(),
});

export const pluginsContract = {
  listPlugins: { input: z.tuple([]), output: z.array(pluginSummarySchema) },
  installPlugin: { input: z.tuple([installPluginInputSchema]), output: pluginSummarySchema },
  setPluginEnabled: { input: z.tuple([setPluginEnabledInputSchema]), output: noResult },
  setPluginMcpServerEnabled: {
    input: z.tuple([setPluginMcpServerEnabledInputSchema]),
    output: noResult,
  },
  removePlugin: { input: z.tuple([removePluginInputSchema]), output: noResult },
  reloadPlugins: { input: z.tuple([]), output: reloadSummarySchema },
  getPluginInfo: { input: z.tuple([getPluginInfoInputSchema]), output: pluginInfoSchema },
  listPluginCommands: { input: z.tuple([]), output: z.array(pluginCommandDefSchema) },
  checkUpdates: { input: z.tuple([]), output: z.array(pluginUpdateStatusSchema) },
} satisfies ServiceContract;
