import type { AppPluginUiKimiPermission, AppPluginUiPermissions } from '@moonshot-ai/app-core/api';

export interface PluginUiCapabilityRow {
  capabilityKey: string;
  label: string;
  code: string;
  granted: boolean;
}

type TranslateFn = (key: string, params?: Record<string, unknown>) => string;

const KIMI_PERMISSION_I18N_KEY: Record<AppPluginUiKimiPermission, string> = {
  'ui:page': 'settings.plugins.permKimiUiPage',
  'ui:panel': 'settings.plugins.permKimiUiPanel',
  'ui:session-card': 'settings.plugins.permKimiUiSessionCard',
  'session:read': 'settings.plugins.permKimiSessionRead',
  'session:write': 'settings.plugins.permKimiSessionWrite',
  'session:source': 'settings.plugins.permKimiSessionSource',
  'workspace:read': 'settings.plugins.permKimiWorkspaceRead',
  'workspace:write': 'settings.plugins.permKimiWorkspaceWrite',
  'workspace:all': 'settings.plugins.permKimiWorkspaceAll',
  'tools:register': 'settings.plugins.permKimiToolsRegister',
  'hooks:register': 'settings.plugins.permKimiHooksRegister',
  'commands:register': 'settings.plugins.permKimiCommandsRegister',
  'mention:register': 'settings.plugins.permKimiMentionRegister',
  'process:node': 'settings.plugins.permKimiProcessNode',
};

export function buildPluginPermissionRows(
  permissions: AppPluginUiPermissions | undefined,
  t: TranslateFn,
  granted?: AppPluginUiPermissions,
): PluginUiCapabilityRow[] {
  if (!permissions) return [];
  const rows: PluginUiCapabilityRow[] = [];
  const grantedNetwork = new Set(granted?.network ?? permissions.network ?? []);
  const grantedKimi = new Set(granted?.kimi ?? permissions.kimi ?? []);

  for (const origin of permissions.network ?? []) {
    rows.push({
      capabilityKey: `network:${origin}`,
      label: t('settings.plugins.permNetworkOrigin', { origin }),
      code: origin,
      granted: granted === undefined ? true : grantedNetwork.has(origin),
    });
  }

  if (permissions.clipboard === true) {
    rows.push({
      capabilityKey: 'clipboard',
      label: t('settings.plugins.permClipboard'),
      code: 'clipboard',
      granted: granted === undefined ? true : granted.clipboard === true,
    });
  }

  if (permissions.downloads === true) {
    rows.push({
      capabilityKey: 'downloads',
      label: t('settings.plugins.permDownloads'),
      code: 'downloads',
      granted: granted === undefined ? true : granted.downloads === true,
    });
  }

  if (permissions.media === true) {
    rows.push({
      capabilityKey: 'media',
      label: t('settings.plugins.permMedia'),
      code: 'media',
      granted: granted === undefined ? true : granted.media === true,
    });
  }

  if (permissions.openExternal === true) {
    rows.push({
      capabilityKey: 'openExternal',
      label: t('settings.plugins.permOpenExternal'),
      code: 'openExternal',
      granted: granted === undefined ? true : granted.openExternal === true,
    });
  }

  for (const perm of permissions.kimi ?? []) {
    const key = KIMI_PERMISSION_I18N_KEY[perm];
    rows.push({
      capabilityKey: perm,
      label: key ? t(key) : perm,
      code: perm,
      granted: granted === undefined ? true : grantedKimi.has(perm),
    });
  }

  return rows;
}
