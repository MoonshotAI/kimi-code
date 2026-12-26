import type { IconName } from '../../ui/icons/icons';
import type {
  AppPluginPermissionScope,
  AppPluginSandboxPermission,
  AppPluginUiManifest,
  AppPluginUiPermissions,
} from '../../core/api';

export interface PluginUiCapabilityRow {
  capabilityKey: string;
  label: string;
  code: string;
  granted: boolean;
}

export interface PluginHumanSummaryItem {
  key: string;
  label: string;
  icon: IconName;
  code?: string;
}

export type PluginUiSlotDescriptors = Pick<
  AppPluginUiManifest,
  'pages' | 'panels' | 'sessionCards' | 'marketplaces'
>;

type TranslateFn = (key: string, params?: Record<string, unknown>) => string;

const SANDBOX_PERMISSION_I18N_KEY: Record<AppPluginSandboxPermission, string> = {
  clipboardRead: 'settings.plugins.permClipboardRead',
  clipboardWrite: 'settings.plugins.permClipboardWrite',
  downloads: 'settings.plugins.permDownloads',
  media: 'settings.plugins.permMedia',
  openExternal: 'settings.plugins.permOpenExternal',
};

const SANDBOX_PERMISSION_ICON: Record<AppPluginSandboxPermission, IconName> = {
  clipboardRead: 'copy',
  clipboardWrite: 'copy',
  downloads: 'download',
  media: 'microphone',
  openExternal: 'external-link',
};

const SCOPE_PERMISSION_I18N_KEY: Record<AppPluginPermissionScope, string> = {
  'session:read': 'settings.plugins.permScopeSessionRead',
  'session:write': 'settings.plugins.permScopeSessionWrite',
  'session:interactions': 'settings.plugins.permScopeSessionInteractions',
  'workspace:read': 'settings.plugins.permScopeWorkspaceRead',
  'workspace:files': 'settings.plugins.permScopeWorkspaceFiles',
  'workspace:git': 'settings.plugins.permScopeWorkspaceGit',
  'workspace:sessions': 'settings.plugins.permScopeWorkspaceSessions',
  'workspace:all': 'settings.plugins.permScopeWorkspaceAll',
  'tools:register': 'settings.plugins.permScopeToolsRegister',
  'hooks:register': 'settings.plugins.permScopeHooksRegister',
  'commands:register': 'settings.plugins.permScopeCommandsRegister',
  'mentions:register': 'settings.plugins.permScopeMentionsRegister',
  'providers:register': 'settings.plugins.permScopeProvidersRegister',
  'plugins:manage': 'settings.plugins.permScopePluginsManage',
};

const SCOPE_PERMISSION_ICON: Record<AppPluginPermissionScope, IconName> = {
  'session:read': 'message',
  'session:write': 'message',
  'session:interactions': 'shield-question',
  'workspace:read': 'folder',
  'workspace:files': 'file-text',
  'workspace:git': 'git-fork',
  'workspace:sessions': 'folder',
  'workspace:all': 'folder',
  'tools:register': 'terminal',
  'hooks:register': 'sparkles',
  'commands:register': 'terminal',
  'mentions:register': 'at',
  'providers:register': 'model',
  'plugins:manage': 'plugin',
};

export function resolvePluginSummaryItemIcon(key: string): IconName {
  if (key.startsWith('slot:page:')) return 'layout-grid';
  if (key.startsWith('slot:panel:')) return 'panel-collapse-right';
  if (key.startsWith('slot:card:')) return 'session-info';
  if (key.startsWith('slot:marketplace:')) return 'plugin';
  if (key.startsWith('network:')) return 'globe';
  if (key.startsWith('skill:')) return 'skill';
  if (key.startsWith('mcp:')) return 'mcp';
  if (key.startsWith('backend:')) return 'terminal';
  if (key.startsWith('hooks:')) return 'sparkles';
  if (key.startsWith('sandbox:')) {
    const sb = key.slice('sandbox:'.length) as AppPluginSandboxPermission;
    return SANDBOX_PERMISSION_ICON[sb] ?? 'shield-question';
  }
  if (key.startsWith('scope:')) {
    const scope = key.slice('scope:'.length) as AppPluginPermissionScope;
    return SCOPE_PERMISSION_ICON[scope] ?? 'shield-question';
  }
  return 'plugin';
}

export function formatPluginBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function buildPluginHumanSummaryItems(input: {
  permissions?: AppPluginUiPermissions;
  ui?: PluginUiSlotDescriptors;
  t: TranslateFn;
}): PluginHumanSummaryItem[] {
  const { permissions, ui, t } = input;
  const items: PluginHumanSummaryItem[] = [];

  for (const page of ui?.pages ?? []) {
    items.push({
      key: `slot:page:${page.id}`,
      label: t('settings.plugins.contribPageSummary', { title: page.title }),
      icon: 'layout-grid',
      code: `pages:${page.id}`,
    });
  }
  for (const panel of ui?.panels ?? []) {
    items.push({
      key: `slot:panel:${panel.id}`,
      label: t('settings.plugins.contribPanelSummary', { title: panel.title }),
      icon: 'panel-collapse-right',
      code: `panels:${panel.id}`,
    });
  }
  for (const card of ui?.sessionCards ?? []) {
    items.push({
      key: `slot:card:${card.id}`,
      label: t('settings.plugins.contribSessionCardSummary', { title: card.title }),
      icon: 'session-info',
      code: `sessionCards:${card.id}`,
    });
  }
  for (const marketplace of ui?.marketplaces ?? []) {
    items.push({
      key: `slot:marketplace:${marketplace.id}`,
      label: t('settings.plugins.contribMarketplaceSummary', { title: marketplace.title }),
      icon: 'plugin',
      code: marketplace.url,
    });
  }

  for (const origin of permissions?.network ?? []) {
    items.push({
      key: `network:${origin}`,
      label: t('settings.plugins.permNetworkOrigin', { origin }),
      icon: 'globe',
      code: origin,
    });
  }
  for (const sb of permissions?.sandbox ?? []) {
    const key = SANDBOX_PERMISSION_I18N_KEY[sb];
    items.push({
      key: `sandbox:${sb}`,
      label: key ? t(key) : sb,
      icon: SANDBOX_PERMISSION_ICON[sb] ?? 'shield-question',
      code: sb,
    });
  }
  for (const scope of permissions?.scopes ?? []) {
    const key = SCOPE_PERMISSION_I18N_KEY[scope];
    items.push({
      key: `scope:${scope}`,
      label: key ? t(key) : scope,
      icon: SCOPE_PERMISSION_ICON[scope] ?? 'shield-question',
      code: scope,
    });
  }

  return items;
}

export function buildPluginPermissionRows(
  permissions: AppPluginUiPermissions | undefined,
  t: TranslateFn,
  granted?: AppPluginUiPermissions,
  ui?: PluginUiSlotDescriptors,
): PluginUiCapabilityRow[] {
  const rows: PluginUiCapabilityRow[] = [];

  if ((ui?.pages?.length ?? 0) > 0) {
    rows.push({
      capabilityKey: 'pages',
      label: t('settings.plugins.capPages'),
      code: 'pages',
      granted: true,
    });
  }
  if ((ui?.panels?.length ?? 0) > 0) {
    rows.push({
      capabilityKey: 'panels',
      label: t('settings.plugins.capPanels'),
      code: 'panels',
      granted: true,
    });
  }
  if ((ui?.sessionCards?.length ?? 0) > 0) {
    rows.push({
      capabilityKey: 'sessionCards',
      label: t('settings.plugins.capSessionCards'),
      code: 'sessionCards',
      granted: true,
    });
  }
  const marketplaceTitles = (ui?.marketplaces ?? []).map((marketplace) => marketplace.title);
  if (marketplaceTitles.length > 0) {
    rows.push({
      capabilityKey: 'marketplaces',
      label: t('settings.plugins.contribMarketplaceSummary', { title: marketplaceTitles.join(', ') }),
      code: 'marketplaces',
      granted: granted === undefined || (granted.scopes ?? []).includes('plugins:manage'),
    });
  }

  if (!permissions) return rows;

  const grantedNetwork = new Set(granted?.network ?? permissions.network ?? []);
  const grantedSandbox = new Set(granted?.sandbox ?? permissions.sandbox ?? []);
  const grantedScopes = new Set(granted?.scopes ?? permissions.scopes ?? []);

  for (const origin of permissions.network ?? []) {
    rows.push({
      capabilityKey: `network:${origin}`,
      label: t('settings.plugins.permNetworkOrigin', { origin }),
      code: origin,
      granted: granted === undefined ? true : grantedNetwork.has(origin),
    });
  }

  for (const sb of permissions.sandbox ?? []) {
    const key = SANDBOX_PERMISSION_I18N_KEY[sb];
    rows.push({
      capabilityKey: sb,
      label: key ? t(key) : sb,
      code: sb,
      granted: granted === undefined ? true : grantedSandbox.has(sb),
    });
  }

  for (const scope of permissions.scopes ?? []) {
    const key = SCOPE_PERMISSION_I18N_KEY[scope];
    rows.push({
      capabilityKey: scope,
      label: key ? t(key) : scope,
      code: scope,
      granted: granted === undefined ? true : grantedScopes.has(scope),
    });
  }

  return rows;
}
