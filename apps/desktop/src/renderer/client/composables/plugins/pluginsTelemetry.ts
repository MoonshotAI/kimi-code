import { track } from '../../contracts';
import type { PluginViewModel } from './usePlugins';
import { isDaemonApiError, isDaemonNetworkError } from '../../../core/api';

export type ExtensionManageObjectType = 'plugin' | 'skill' | 'mcp';
export type ExtensionManageOrigin = 'custom' | 'marketplace' | 'plugin' | 'builtin';
export type PluginInstallGateType = 'login_required' | 'quota_ok' | 'upgrade_required';
export type PluginInstallGateAction = 'login' | 'upgrade' | 'install' | 'cancel';
export type PluginSourceType = 'http_url' | 'github' | 'local_path';
export type McpSourceType = 'http' | 'sse' | 'stdio';
export type CustomAddSourceType = PluginSourceType | McpSourceType;
export type CustomAddEntry = 'plus_menu' | 'top_button' | 'empty_state';
export type PluginFailureReason =
  | 'unauthorized'
  | 'network_error'
  | 'not_found'
  | 'invalid_source'
  | 'invalid_package'
  | 'unsupported_platform'
  | 'catalog_changed'
  | 'other';
export type McpAddFailureReason =
  | 'invalid_config'
  | 'auth_failed'
  | 'network_or_timeout'
  | 'protocol_error'
  | 'other';
export type OAuthFailureReason = 'timeout' | 'denied' | 'exchange_failed' | 'other';

export interface FailureAttribution<R extends string> {
  readonly failure_reason?: R;
  readonly error_code?: number;
}

export function pluginOriginOf(row: PluginViewModel | undefined): 'marketplace' | 'custom' {
  return row?.installedPlugin?.origin === 'marketplace' || (row?.installedPlugin === undefined && row?.catalogEntry !== undefined)
    ? 'marketplace'
    : 'custom';
}

export function pluginTargetId(row: PluginViewModel): string {
  return row.installedPlugin?.id ?? row.catalogEntry?.id ?? row.id;
}

export function classifyPluginFailure(error: unknown): FailureAttribution<PluginFailureReason> {
  if (isDaemonNetworkError(error)) return { failure_reason: 'network_error' };
  if (!isDaemonApiError(error)) return { failure_reason: 'other' };
  const code = error.code;
  if (code === undefined) return { failure_reason: 'other' };
  if (code >= 40100 && code < 40200) return { failure_reason: 'unauthorized', error_code: code };
  if (code >= 40400 && code < 40500) return { failure_reason: 'not_found', error_code: code };
  if (code === 40934) return { failure_reason: 'catalog_changed', error_code: code };
  const details = error.details as Record<string, unknown> | null | undefined;
  if (code === 40001 && details !== null && details !== undefined && 'platform' in details) {
    return { failure_reason: 'unsupported_platform', error_code: code };
  }
  return { failure_reason: 'other', error_code: code };
}

export function classifyMcpAddFailure(error: unknown): FailureAttribution<McpAddFailureReason> {
  if (isDaemonNetworkError(error)) return { failure_reason: 'network_or_timeout' };
  if (isDaemonApiError(error)) {
    return error.code === undefined ? { failure_reason: 'other' } : { failure_reason: 'other', error_code: error.code };
  }
  return { failure_reason: 'other' };
}

export function classifyPluginSourceType(source: string): PluginSourceType {
  const trimmed = source.trim();
  if (/^https?:\/\/(?:www\.)?github\.com\//i.test(trimmed)) return 'github';
  if (/^https?:\/\//i.test(trimmed)) return 'http_url';
  return 'local_path';
}

export function classifyMcpSourceType(text: string, transport?: string): McpSourceType {
  if (transport === 'stdio' || transport === 'sse' || transport === 'http') return transport;
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const servers = (parsed['mcpServers'] ?? parsed) as Record<string, unknown>;
    const first = Object.values(servers).find((value) => typeof value === 'object' && value !== null) as
      | Record<string, unknown>
      | undefined;
    if (first !== undefined) {
      if (typeof first['command'] === 'string') return 'stdio';
      if (first['transport'] === 'sse' || first['type'] === 'sse') return 'sse';
      if (typeof first['url'] === 'string') return 'http';
    }
  } catch {
    if (/"command"\s*:/.test(text)) return 'stdio';
    if (/"(?:transport|type)"\s*:\s*"sse"/.test(text)) return 'sse';
  }
  return 'http';
}

export function trackExtensionManageTabSwitched(
  level: 'primary' | 'secondary',
  targetTab: 'market' | 'installed' | 'plugin' | 'skill' | 'mcp',
): void {
  track('extension_manage_tab_switched', { level, target_tab: targetTab });
}

export function trackExtensionManageScopeFiltered(tab: 'skill' | 'mcp', scope: 'global' | 'project'): void {
  track('extension_manage_scope_filtered', { tab, scope });
}

export function trackExtensionManageDetailViewed(input: {
  objectType: 'plugin' | 'skill';
  targetId: string;
  origin: 'marketplace' | 'custom' | 'builtin';
  source: 'market' | 'installed';
}): void {
  track('extension_manage_detail_viewed', {
    object_type: input.objectType,
    target_id: input.targetId,
    origin: input.origin,
    source: input.source,
  });
}

export function trackPluginInstallGateView(pluginId: string, gateType: PluginInstallGateType): void {
  track('plugin_install_gate_view', { plugin_id: pluginId, gate_type: gateType });
}

export function trackPluginInstallGateClick(
  pluginId: string,
  gateType: PluginInstallGateType,
  action: PluginInstallGateAction,
): void {
  track('plugin_install_gate_click', { plugin_id: pluginId, gate_type: gateType, action });
}

export function trackPluginInstallFinished(
  row: PluginViewModel,
  outcome: 'ok' | 'error',
  error?: unknown,
): void {
  track('plugin_install_finished', {
    plugin_id: pluginTargetId(row),
    channel: row.official ? 'official' : 'featured',
    outcome,
    ...(outcome === 'error' ? classifyPluginFailure(error) : {}),
  });
}

export function trackPluginUpdateFinished(
  row: PluginViewModel,
  outcome: 'ok' | 'error',
  error?: unknown,
): void {
  track('plugin_update_finished', {
    plugin_id: pluginTargetId(row),
    origin: pluginOriginOf(row),
    outcome,
    ...(outcome === 'error' ? classifyPluginFailure(error) : {}),
  });
}

export function trackExtensionManageCustomAddView(objectType: 'plugin' | 'mcp', entry: CustomAddEntry): void {
  track('extension_manage_custom_add_view', { object_type: objectType, entry });
}

export function trackExtensionManageCustomAddSubmit(
  objectType: 'plugin' | 'mcp',
  sourceType: CustomAddSourceType,
): void {
  track('extension_manage_custom_add_submit', { object_type: objectType, source_type: sourceType });
}

export function trackExtensionManageCustomAddFinished(input: {
  objectType: 'plugin' | 'mcp';
  sourceType: CustomAddSourceType;
  outcome: 'ok' | 'error' | 'cancelled';
  attribution?: FailureAttribution<PluginFailureReason | McpAddFailureReason>;
}): void {
  track('extension_manage_custom_add_finished', {
    object_type: input.objectType,
    source_type: input.sourceType,
    outcome: input.outcome,
    ...(input.outcome === 'error' ? (input.attribution ?? { failure_reason: 'other' }) : {}),
  });
}

export function trackExtensionManageOAuthFinished(input: {
  objectType: 'plugin' | 'mcp';
  entry: 'status_badge' | 'detail_button';
  targetId: string;
  origin: 'marketplace' | 'custom';
  outcome: 'ok' | 'error' | 'cancelled';
  failureReason?: OAuthFailureReason;
}): void {
  track('extension_manage_oauth_finished', {
    object_type: input.objectType,
    entry: input.entry,
    target_id: input.targetId,
    origin: input.origin,
    outcome: input.outcome,
    ...(input.outcome === 'error' ? { failure_reason: input.failureReason ?? 'other' } : {}),
  });
}

export function trackExtensionManageItemAction(input: {
  objectType: ExtensionManageObjectType;
  targetId: string;
  origin: ExtensionManageOrigin;
  action?: 'remove' | 'enable' | 'disable';
  outcome: 'ok' | 'error';
}): void {
  track('extension_manage_item_action', {
    object_type: input.objectType,
    target_id: input.targetId,
    origin: input.origin,
    action: input.action ?? 'remove',
    outcome: input.outcome,
  });
}

export function reportExtensionToggleResult(input: {
  objectType: ExtensionManageObjectType;
  targetId: string;
  origin: ExtensionManageOrigin;
  enabled: boolean;
  ok: boolean;
}): void {
  trackExtensionManageItemAction({
    objectType: input.objectType,
    targetId: input.targetId,
    origin: input.origin,
    action: input.enabled ? 'enable' : 'disable',
    outcome: input.ok ? 'ok' : 'error',
  });
}

export function trackExtensionManageMcpTestFinished(input: {
  mode: 'create' | 'edit';
  sourceType: CustomAddSourceType;
  outcome: 'ok' | 'error';
  serverCount: number;
  durationMs: number;
}): void {
  track('extension_manage_mcp_test_finished', {
    mode: input.mode,
    source_type: input.sourceType,
    outcome: input.outcome,
    server_count: input.serverCount,
    duration_ms: Math.max(0, Math.round(input.durationMs)),
  });
}

export function trackExtensionManageOverwriteDialog(input: {
  targetType: 'plugin' | 'mcp' | 'projectConflict';
  action: 'view' | 'confirm' | 'cancel';
}): void {
  track('extension_manage_overwrite_dialog', {
    target_type: input.targetType === 'projectConflict' ? 'project_conflict' : input.targetType,
    action: input.action,
  });
}
