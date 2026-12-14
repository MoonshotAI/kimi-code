import { track } from '@moonshot-ai/app-client/contracts';
import type { PluginViewModel } from '@moonshot-ai/app-client/composables';
import type { AppMcpEntry } from '@moonshot-ai/app-core/api';

export type ExtensionInstallErrorCategory = 'network' | 'manifest' | 'source' | 'unknown';

export function classifyExtensionAddError(message: string | undefined): ExtensionInstallErrorCategory {
  if (!message) return 'unknown';
  const lower = message.toLowerCase();
  if (lower.includes('manifest') || lower.includes('plugin.json')) return 'manifest';
  if (/network|fetch|download|timed?\s*out|enotfound|econn|eai_again|\b404\b|\b5\d\d\b/.test(lower)) return 'network';
  if (/does not exist|invalid|unsupported|not a|url|source/.test(lower)) return 'source';
  return 'unknown';
}

export function trackMarketplaceInstallResult(
  row: PluginViewModel,
  result: 'success' | 'failed',
  error?: string,
): void {
  track('extensions_market_install_result', {
    plugin_name: row.displayName,
    source: row.official ? 'official' : 'curated',
    result,
    ...(result === 'failed' ? { error_category: classifyExtensionAddError(error) } : {}),
  });
}

export function trackCustomAddResult(
  kind: 'plugin' | 'mcp',
  result: 'success' | 'failed',
  error?: string,
): void {
  track('extensions_custom_add_result', {
    kind,
    result,
    ...(result === 'failed' ? { error_category: classifyExtensionAddError(error) } : {}),
  });
}

export function trackPluginManageAction(row: PluginViewModel, action: 'enable' | 'disable' | 'remove'): void {
  track('extensions_manage_action', {
    object_type: 'plugin',
    origin: row.installedPlugin?.origin === 'custom' ? 'custom' : 'marketplace',
    action,
  });
}

export function trackSkillManageAction(scope: 'global' | 'project', action: 'enable' | 'disable' | 'delete'): void {
  track('extensions_manage_action', {
    object_type: 'skill',
    origin: 'custom',
    scope,
    action,
  });
}

export function trackExtensionsScopeSwitch(scope: 'global' | 'project'): void {
  track('extensions_scope_switch', { scope });
}

export function trackMcpManageAction(scope: 'global' | 'project', action: 'enable' | 'disable' | 'edit' | 'delete'): void {
  track('extensions_manage_action', {
    object_type: 'mcp',
    origin: 'custom',
    scope,
    action,
  });
}

export function trackMcpAuthResult(entry: AppMcpEntry, result: 'success' | 'cancelled' | 'failed'): void {
  track('extensions_auth_result', {
    origin: 'custom',
    scope: entry.scope,
    result,
  });
}

export function trackExtensionsAuthResult(
  row: PluginViewModel | undefined,
  result: 'success' | 'cancelled' | 'failed',
): void {
  const marketplace = row?.installedPlugin?.origin === 'marketplace';
  track('extensions_auth_result', {
    origin: marketplace ? 'marketplace' : 'custom',
    ...(marketplace && row ? { plugin_name: row.displayName } : {}),
    result,
  });
}
