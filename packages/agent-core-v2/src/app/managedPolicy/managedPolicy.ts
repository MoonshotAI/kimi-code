import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { Event } from '#/_base/event';
import type { PermissionMode } from '#/agent/permissionPolicy/types';
import type { PermissionRule } from '#/agent/permissionRules/permissionRules';
import type { ResolvedConfig } from '#/app/config/config';
import type { HookDefConfig } from '#/features/externalHooks/configSection';
import type { McpServerConfigEntry } from '#/mcpCore/config-override';

export const MANAGED_INSTRUCTIONS_HEADER = '# Organization-Managed Policy Instructions';
export const MANAGED_INSTRUCTIONS_MAX_BYTES = 64 * 1024;
export const MANAGED_MCP_SOURCE_ID = 'managed';
export const MANAGED_PLUGIN_MCP_SOURCE_ID = 'managed-plugin';

export interface IManagedPolicyOptions {
  readonly _serviceBrand: undefined;
  readonly rootDir?: string;
}

export const IManagedPolicyOptions: ServiceIdentifier<IManagedPolicyOptions> =
  createDecorator<IManagedPolicyOptions>('managedPolicyOptions');

export interface ManagedModelsPolicy {
  readonly allowedProviders?: readonly string[];
  readonly allowedModels?: readonly string[];
  readonly deniedModels?: readonly string[];
}

export interface ManagedPermissionPolicy {
  readonly allowedModes?: readonly PermissionMode[];
  readonly allowManagedRulesOnly?: boolean;
}

export interface ManagedHooksPolicy {
  readonly allowManagedOnly?: boolean;
  readonly disabled?: readonly string[];
}

export interface ManagedToolsPolicy {
  readonly disabled?: readonly string[];
}

export interface ManagedMcpPolicy {
  readonly allowManagedOnly?: boolean;
  readonly allowedServers?: readonly string[];
  readonly deniedServers?: readonly string[];
}

export interface ManagedPluginsPolicy {
  readonly allowManagedOnly?: boolean;
  readonly allowedPlugins?: readonly string[];
  readonly deniedPlugins?: readonly string[];
}

export interface ManagedPluginDescriptor {
  readonly id: string;
  readonly root: string;
  readonly manifestPath: string;
  readonly systemPrompt?: string;
}

export interface ManagedPolicy {
  readonly models: ManagedModelsPolicy;
  readonly permission: ManagedPermissionPolicy;
  readonly hooks: ManagedHooksPolicy;
  readonly tools: ManagedToolsPolicy;
  readonly mcp: ManagedMcpPolicy;
  readonly plugins: ManagedPluginsPolicy;
}

export const EMPTY_MANAGED_POLICY: ManagedPolicy = {
  models: {},
  permission: {},
  hooks: {},
  tools: {},
  mcp: {},
  plugins: {},
};

export interface ManagedPolicyDiagnostic {
  readonly severity: 'warning' | 'error';
  readonly message: string;
  readonly path?: string;
}

export interface ManagedModelDescriptor {
  readonly alias: string;
  readonly id?: string;
  readonly providerName?: string;
  readonly providerType?: string;
}

export interface IManagedPolicyService {
  readonly _serviceBrand: undefined;

  readonly ready: Promise<void>;
  readonly onDidReload: Event<void>;
  readonly rootDir: string;
  readonly active: boolean;
  readonly managedConfig: ResolvedConfig;
  readonly managedRawSnake: ResolvedConfig;
  readonly managedRules: readonly PermissionRule[];
  readonly policy: ManagedPolicy;
  readonly managedHooks: readonly HookDefConfig[];
  readonly instructions: string;
  readonly mcpPath?: string;
  readonly mcpServers: Readonly<Record<string, McpServerConfigEntry>>;
  readonly pluginsDir?: string;
  readonly managedPlugins: readonly ManagedPluginDescriptor[];
  readonly loadedFiles: readonly string[];
  readonly skippedFiles: readonly string[];
  readonly pinnedKeys: readonly string[];
  readonly diagnostics: readonly ManagedPolicyDiagnostic[];
  reload(): Promise<void>;
}

export const IManagedPolicyService: ServiceIdentifier<IManagedPolicyService> =
  createDecorator<IManagedPolicyService>('managedPolicyService');

export function stripManagedInstructions(systemPrompt: string): string {
  if (systemPrompt.startsWith(`${MANAGED_INSTRUCTIONS_HEADER}\n`)) return '';
  const index = systemPrompt.indexOf(`\n\n${MANAGED_INSTRUCTIONS_HEADER}\n`);
  if (index === -1) return systemPrompt;
  return systemPrompt.slice(0, index);
}

export function withManagedInstructions(base: string, instructions: string): string {
  const stripped = stripManagedInstructions(base);
  if (instructions.length === 0) return stripped;
  return stripped.length === 0 ? instructions : `${stripped}\n\n${instructions}`;
}

function matchesPattern(value: string, pattern: string): boolean {
  if (!pattern.includes('*')) return value === pattern;
  const escaped = pattern.replaceAll(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*');
  return new RegExp(`^${escaped}$`).test(value);
}

function matchesAny(value: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => matchesPattern(value, pattern));
}

export function blockedErrorMessage(reason: string): string {
  return `Blocked by managed policy: ${reason}`;
}

export function modelPolicyViolation(
  policy: ManagedModelsPolicy,
  model: ManagedModelDescriptor,
): string | undefined {
  const providers = [model.providerName, model.providerType].filter(
    (value): value is string => value !== undefined && value.length > 0,
  );
  if (
    policy.allowedProviders !== undefined &&
    !providers.some((provider) => matchesAny(provider, policy.allowedProviders!))
  ) {
    return `provider for model "${model.alias}" is not in allowed_providers`;
  }
  const names = [model.alias, model.id].filter(
    (value): value is string => value !== undefined && value.length > 0,
  );
  if (
    policy.deniedModels !== undefined &&
    names.some((name) => matchesAny(name, policy.deniedModels!))
  ) {
    return `model "${model.alias}" is in denied_models`;
  }
  if (
    policy.allowedModels !== undefined &&
    !names.some((name) => matchesAny(name, policy.allowedModels!))
  ) {
    return `model "${model.alias}" is not in allowed_models`;
  }
  return undefined;
}

export function isMcpServerAllowedByPolicy(
  policy: ManagedMcpPolicy,
  name: string,
  isManaged: boolean,
): boolean {
  if (!isManaged && policy.allowManagedOnly === true) return false;
  if (policy.deniedServers !== undefined && matchesAny(name, policy.deniedServers)) return false;
  if (policy.allowedServers !== undefined && !matchesAny(name, policy.allowedServers)) return false;
  return true;
}

export function isPluginAllowedByPolicy(
  policy: ManagedPluginsPolicy,
  id: string,
  isManaged: boolean,
): boolean {
  if (!isManaged && policy.allowManagedOnly === true) return false;
  if (policy.deniedPlugins !== undefined && matchesAny(id, policy.deniedPlugins)) return false;
  if (policy.allowedPlugins !== undefined && !matchesAny(id, policy.allowedPlugins)) return false;
  return true;
}

export function permissionModePolicyViolation(
  policy: ManagedPermissionPolicy,
  mode: PermissionMode,
  pinnedMode?: PermissionMode,
): string | undefined {
  if (pinnedMode !== undefined && mode !== pinnedMode) {
    return `permission mode is pinned to "${pinnedMode}"`;
  }
  if (policy.allowedModes !== undefined && !policy.allowedModes.includes(mode)) {
    return `permission mode "${mode}" is not in allowed_modes`;
  }
  return undefined;
}
