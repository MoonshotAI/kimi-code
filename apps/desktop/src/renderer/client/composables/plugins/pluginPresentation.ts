import type { IconName } from '../../../ui/icons/icons';
import type { PluginViewModel } from './usePlugins';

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
