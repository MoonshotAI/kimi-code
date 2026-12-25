import type { AppPluginSummary } from '../../../core/api';
import type { IconName } from '../../../ui/icons/icons';
import type { PluginInstallConflict, PluginViewModel } from './usePlugins';
import { classifyPluginSourceType, pluginOriginOf, type PluginSourceType } from './pluginsTelemetry';

export interface SameNameCompareEntry {
  label: string;
  name: string;
  meta: string;
  icon: IconName;
  iconUrl?: string;
}

export function matchesPluginSearch(row: PluginViewModel, search: string): boolean {
  const query = search.trim().toLocaleLowerCase();
  if (query === '') return true;
  return [row.displayName, row.shortDescription ?? '']
    .some((value) => value.toLocaleLowerCase().includes(query));
}

export function formatPluginVersion(version: string): string {
  return /^\d/.test(version) ? `v${version}` : version;
}

type Translate = (key: string, params?: Record<string, unknown>) => string;

export function pluginUnsupportedTooltip(row: PluginViewModel, t: Translate): string | undefined {
  const capability = row.capability;
  if (capability?.supported !== false) return undefined;
  const reason = capability.unsupportedReason;
  if (reason?.code === 'macos') {
    return t('plugins.unsupportedMacos', { name: row.displayName });
  }
  if (reason?.code === 'macos-version') {
    return t('plugins.unsupportedMacosVersion', { name: row.displayName, version: reason.minVersion });
  }
  if (reason?.code === 'windows-x64') {
    return t('plugins.unsupportedWindowsX64', { name: row.displayName });
  }
  return t('plugins.unsupportedGeneric', { name: row.displayName });
}

export type PluginOverwriteSource = PluginSourceType | 'marketplace' | 'custom';

export interface PluginOverwriteSide {
  name: string;
  version?: string;
  source: PluginOverwriteSource;
  iconUrl?: string;
}

export interface PluginOverwriteComparison {
  incoming: PluginOverwriteSide;
  existing: PluginOverwriteSide;
}

export type PluginOverwriteIncoming =
  | { readonly kind: 'custom'; readonly source: string }
  | { readonly kind: 'marketplace'; readonly iconUrl?: string };

export function buildPluginOverwriteComparison(
  conflict: PluginInstallConflict,
  incoming: PluginOverwriteIncoming,
  installedRows: readonly PluginViewModel[],
): PluginOverwriteComparison {
  const existingRow = installedRows.find((row) => row.installedPlugin?.id === conflict.pluginId);
  return {
    incoming: {
      name: conflict.incomingDisplayName ?? conflict.displayName,
      version: conflict.incomingVersion,
      source: incoming.kind === 'marketplace' ? 'marketplace' : classifyPluginSourceType(incoming.source),
      ...(incoming.kind === 'marketplace' && incoming.iconUrl !== undefined ? { iconUrl: incoming.iconUrl } : {}),
    },
    existing: {
      name: existingRow?.displayName ?? conflict.displayName,
      version: existingRow?.installedPlugin?.version,
      source: existingRow === undefined ? 'custom' : pluginOriginOf(existingRow),
      iconUrl: existingRow?.iconUrl,
    },
  };
}

export function formatPluginOverwriteMeta(side: PluginOverwriteSide, t: Translate): string {
  const source = ((): string => {
    switch (side.source) {
      case 'marketplace':
        return t('settings.plugins.marketplaceGroup');
      case 'custom':
        return t('settings.plugins.custom');
      case 'github':
        return t('plugins.addPluginSourceGithub');
      case 'http_url':
        return t('plugins.addPluginSourceZip');
      case 'local_path':
        return t('plugins.addPluginSourceLocal');
    }
  })();
  if (side.version === undefined || side.version === '') return source;
  return t('plugins.addPluginOverwriteVersionSource', { version: formatPluginVersion(side.version), source });
}

export function pluginOverwriteItems(comparison: PluginOverwriteComparison, t: Translate): SameNameCompareEntry[] {
  const toEntry = (label: string, side: PluginOverwriteSide): SameNameCompareEntry => ({
    label,
    name: side.name,
    meta: formatPluginOverwriteMeta(side, t),
    icon: 'plugin',
    ...(side.iconUrl === undefined ? {} : { iconUrl: side.iconUrl }),
  });
  return [
    toEntry(t('plugins.addPluginOverwriteIncoming'), comparison.incoming),
    toEntry(t('plugins.addPluginOverwriteExisting'), comparison.existing),
  ];
}

export function shouldOpenMcpAfterInstall(
  row: PluginViewModel,
  installed: readonly AppPluginSummary[],
): boolean {
  const entry = row.catalogEntry;
  if (entry === undefined || entry.capabilityId !== undefined) return false;
  const plugin = row.installedPlugin ??
    installed.find((item) => item.catalogId === entry.id) ??
    installed.find((item) => item.id === entry.id);
  return (plugin?.mcpServerCount ?? 0) > 0;
}
