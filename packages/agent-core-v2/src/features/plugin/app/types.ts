import type { IWaitUntil } from '#/_base/event';
import type { HookDefConfig } from '#/features/externalHooks/hookConfig';
import type { McpServerConfig } from '#/mcpCore/config-schema';

import type {
  PluginContributedMode,
  PluginContributedPage,
  PluginContributedPanel,
  PluginContributedSelectionAction,
  PluginContributedSessionCard,
  PluginTrustLevel,
  PluginUiManifest,
  PluginUiPermissions,
  PluginUiSetting,
} from './uiContract';

export type PluginDiagnosticSeverity = 'error' | 'warn' | 'info';

export interface PluginDiagnostic {
  readonly severity: PluginDiagnosticSeverity;
  readonly message: string;
}

export interface PluginAuthor {
  readonly name?: string;
  readonly email?: string;
}

export interface PluginSessionStart {
  readonly skill: string;
}

export interface PluginAgentRoot {
  readonly path: string;
  readonly source: 'plugin';
}

export interface PluginStaticAgentInfo {
  readonly name: string;
  readonly description: string;
}

export interface PluginInterfaceOverride {
  readonly displayName?: string;
  readonly description?: string;
  readonly iconUrl?: string;
}

export interface PluginInterface {
  readonly displayName?: string;
  readonly shortDescription?: string;
  readonly longDescription?: string;
  readonly developerName?: string;
  readonly websiteURL?: string;
  readonly iconUrl?: string;
  readonly defaultLocale?: string;
  readonly locales?: string;
  readonly mcpOverrides?: Readonly<Record<string, PluginInterfaceOverride>>;
  readonly skillOverrides?: Readonly<Record<string, PluginInterfaceOverride>>;
}

export interface PluginUiSettingLocaleOverride {
  readonly title?: string;
  readonly description?: string;
}

export interface PluginUiLocaleOverrides {
  readonly pages?: Readonly<Record<string, string>>;
  readonly panels?: Readonly<Record<string, string>>;
  readonly sessionCards?: Readonly<Record<string, string>>;
  readonly selectionActions?: Readonly<Record<string, string>>;
  readonly marketplaces?: Readonly<Record<string, string>>;
  readonly modes?: Readonly<Record<string, PluginUiSettingLocaleOverride>>;
  readonly settings?: Readonly<Record<string, PluginUiSettingLocaleOverride>>;
}

export interface PluginLocaleEntry extends PluginInterface {
  readonly description?: string;
  readonly ui?: PluginUiLocaleOverrides;
  readonly messages?: Readonly<Record<string, unknown>>;
}

export interface PluginManifest {
  readonly id?: string;
  readonly name: string;
  readonly displayName?: string;
  readonly icon?: string;
  readonly apiVersion?: number;
  readonly version?: string;
  readonly description?: string;
  readonly keywords?: readonly string[];
  readonly author?: PluginAuthor;
  readonly homepage?: string;
  readonly license?: string;
  readonly skills?: readonly string[];
  readonly rootSkillFallback?: boolean;
  readonly agents?: readonly string[];
  readonly sessionStart?: PluginSessionStart;
  readonly mcpServers?: Readonly<Record<string, McpServerConfig>>;
  readonly backend?: PluginBackendConfig;
  readonly hooks?: readonly HookDefConfig[];
  readonly commands?: readonly PluginCommandEntry[];
  readonly interface?: PluginInterface;
  readonly skillInstructions?: string;
  readonly systemPrompt?: string;
  readonly main?: string;
  readonly activationEvents?: readonly string[];
  readonly pages?: readonly PluginContributedPage[];
  readonly panels?: readonly PluginContributedPanel[];
  readonly sessionCards?: readonly PluginContributedSessionCard[];
  readonly selectionActions?: readonly PluginContributedSelectionAction[];
  readonly modes?: readonly PluginContributedMode[];
  readonly settings?: readonly PluginUiSetting[];
  readonly permissions?: PluginUiPermissions;
  readonly trustLevel?: PluginTrustLevel;
  readonly ui?: PluginUiManifest;
}

export interface PluginBackendConfig {
  readonly entry: string;
  readonly resolvedEntry: string;
  readonly env?: Readonly<Record<string, string>>;
}

export interface PluginBackendInfo {
  readonly entry: string;
  readonly enabled: boolean;
  readonly envKeys?: readonly string[];
}

export interface PluginBackendRuntimeEntry {
  readonly pluginId: string;
  readonly pluginRoot: string;
  readonly entry: string;
  readonly resolvedEntry: string;
  readonly enabled: boolean;
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly managed?: boolean;
}

export interface PluginMcpServerState {
  readonly enabled: boolean;
}

export interface PluginCapabilityState {
  readonly mcpServers?: Readonly<Record<string, PluginMcpServerState>>;
}

export interface PluginSkillInfo {
  readonly name: string;
  readonly displayName?: string;
  readonly description?: string;
}

export interface PluginSkillRecord extends PluginSkillInfo {
  readonly overrideKey: string;
}

export interface PluginPreviewTarget {
  readonly id: string;
  readonly displayName: string;
  readonly version?: string;
  readonly description?: string;
  readonly icon?: string;
  readonly hookCount: number;
  readonly hasBackend?: boolean;
}

export interface PluginCapabilities {
  readonly target?: PluginPreviewTarget;
  readonly skills: readonly PluginSkillInfo[];
  readonly mcpServers: readonly PluginMcpServerInfo[];
  readonly hooks?: readonly HookDefConfig[];
  readonly backend?: PluginBackendInfo;
  readonly staticAgents?: readonly PluginStaticAgentInfo[];
  readonly trustLevel?: PluginTrustLevel;
  readonly ui?: PluginUiManifest;
}

export interface PluginMcpServerInfo {
  readonly name: string;
  readonly displayName?: string;
  readonly description?: string;
  readonly iconUrl?: string;
  readonly runtimeName: string;
  readonly enabled: boolean;
  readonly transport: 'stdio' | 'http' | 'sse';
  readonly command?: string;
  readonly args?: readonly string[];
  readonly cwd?: string;
  readonly url?: string;
  readonly envKeys?: readonly string[];
  readonly headerKeys?: readonly string[];
}

export interface PluginMcpServerEntry {
  readonly name: string;
  readonly config: McpServerConfig;
  readonly pluginId: string;
  readonly serverName: string;
  readonly description?: string;
  readonly managed?: boolean;
}

export interface PluginCommandDef {
  readonly pluginId: string;
  readonly name: string;
  readonly description: string;
  readonly body: string;
  readonly path: string;
}

export interface PluginCommandEntry {
  readonly path: string;
  readonly name: string;
}

export type PluginManifestKind = 'kimi-plugin-root' | 'kimi-plugin-dir';
export type PluginSource = 'local-path' | 'zip-url' | 'github' | 'git';
export type PluginOrigin = 'marketplace' | 'custom' | 'unknown';
export type PluginState = 'ok' | 'error';

export interface PluginGithubRef {
  readonly kind: 'branch' | 'tag' | 'sha';
  readonly value: string;
}

export interface PluginGithubMetadata {
  readonly owner: string;
  readonly repo: string;
  readonly ref: PluginGithubRef;
  readonly installedSha?: string;
}

export interface PluginGitMetadata {
  readonly repoUrl: string;
  readonly ref: PluginGithubRef;
  readonly subpath?: string;
  readonly installedSha?: string;
}

export interface PluginRecord {
  readonly id: string;
  readonly root: string;
  readonly source: PluginSource;
  readonly origin: PluginOrigin;
  readonly catalogId?: string;
  readonly marketplaceSource?: string;
  readonly enabled: boolean;
  readonly state: PluginState;
  readonly installedAt: string;
  readonly updatedAt?: string;
  readonly installedContentHash?: string;
  readonly locallyModified?: boolean;
  readonly originalSource?: string;
  readonly capabilities?: PluginCapabilityState;
  readonly github?: PluginGithubMetadata;
  readonly git?: PluginGitMetadata;
  readonly skillInstructions?: string;
  readonly skills?: readonly PluginSkillRecord[];
  readonly staticAgents?: readonly PluginStaticAgentInfo[];
  readonly skillCount: number;
  readonly manifest?: PluginManifest;
  readonly interfaceLocales?: Readonly<Record<string, PluginLocaleEntry>>;
  readonly manifestKind?: PluginManifestKind;
  readonly manifestPath?: string;
  readonly shadowedManifestPath?: string;
  readonly diagnostics: readonly PluginDiagnostic[];
  readonly managed?: boolean;
}

export interface PluginSummary {
  readonly id: string;
  readonly managed?: boolean;
  readonly displayName: string;
  readonly description?: string;
  readonly shortDescription?: string;
  readonly longDescription?: string;
  readonly version?: string;
  readonly enabled: boolean;
  readonly state: PluginState;
  readonly skillCount: number;
  readonly mcpServerCount: number;
  readonly enabledMcpServerCount: number;
  readonly hookCount: number;
  readonly commandCount: number;
  readonly hasBackend?: boolean;
  readonly hasErrors: boolean;
  readonly diagnostics?: readonly PluginDiagnostic[];
  readonly source: PluginSource;
  readonly origin: PluginOrigin;
  readonly catalogId?: string;
  readonly installedAt: string;
  readonly updatedAt?: string;
  readonly locallyModified?: boolean;
  readonly originalSource?: string;
  readonly github?: PluginGithubMetadata;
  readonly staticAgents?: readonly PluginStaticAgentInfo[];
  readonly icon?: string;
  readonly trustLevel?: PluginTrustLevel;
  readonly ui?: PluginUiManifest;
  readonly interfaceLocales?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

export interface PluginInfo extends PluginSummary, PluginCapabilities {
  readonly root: string;
  readonly updatedAt?: string;
  readonly manifestKind?: PluginManifestKind;
  readonly manifestPath?: string;
  readonly manifest?: PluginManifest;
  readonly shadowedManifestPath?: string;
  readonly diagnostics: readonly PluginDiagnostic[];
}

export interface EnabledPluginSessionStart {
  readonly pluginId: string;
  readonly skillName: string;
}

export interface EnabledPluginSystemPrompt {
  readonly pluginId: string;
  readonly content: string;
}

export interface EnabledPluginMode {
  readonly key: string;
  readonly pluginId: string;
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly icon?: string;
  readonly slashCommand?: string;
  readonly tools: readonly string[];
  readonly systemReminder?: string;
  readonly mcpServerMap: Readonly<Record<string, string>>;
  readonly mcpRuntimeServerNames: readonly string[];
  readonly managed?: boolean;
}

export interface ReloadSummary {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly errors: ReadonlyArray<{ readonly id: string; readonly message: string }>;
}

export type PluginReloadEvent = ReloadSummary & IWaitUntil;

export interface PluginMutation {
  readonly kind: 'install' | 'update' | 'enable' | 'disable' | 'remove' | 'mcp-server';
  readonly id: string;
}

export interface PluginMutationSummary extends ReloadSummary {
  readonly mutation: PluginMutation;
}

export interface PluginUpdateStatus {
  readonly id: string;
  readonly source: PluginSource;
  readonly current?: PluginGithubRef;
  readonly latest: PluginGithubRef;
  readonly displayVersion: string;
  readonly updateAvailable: boolean;
}

export interface ExportedPluginPackage {
  readonly pluginId: string;
  readonly version: string;
  readonly fileName: string;
  readonly zipBase64: string;
  readonly sizeBytes: number;
}

export const PLUGIN_NAME_REGEX = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*(?:@[A-Za-z0-9_-]+)?$/;

export function normalizePluginId(name: string): string {
  return name.toLowerCase();
}

export function sanitizePluginToolPrefix(pluginId: string): string {
  return normalizePluginId(pluginId).replace(/[^A-Za-z0-9_-]/g, '_');
}

export function disambiguatedPluginToolName(pluginId: string, rawName: string): string {
  return `${sanitizePluginToolPrefix(pluginId)}__${rawName}`;
}
