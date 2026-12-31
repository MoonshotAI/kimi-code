import type { AppPluginSummary } from '../../core/api';
import { isDebugModeEnabled } from '../lib/trace';

export interface PluginDevToolsDesktopBridge {
  togglePluginDebugDevTools?: () => Promise<{ opened: boolean }>;
}

function getPluginDevToolsDesktopBridge(): PluginDevToolsDesktopBridge | undefined {
  const globalBridge = (globalThis as { kimiDesktop?: PluginDevToolsDesktopBridge }).kimiDesktop;
  if (globalBridge !== undefined) return globalBridge;
  if (typeof window !== 'undefined') {
    return (window as { kimiDesktop?: PluginDevToolsDesktopBridge }).kimiDesktop;
  }
  return undefined;
}

export function canTogglePluginDevTools(): boolean {
  return typeof getPluginDevToolsDesktopBridge()?.togglePluginDebugDevTools === 'function';
}

export async function togglePluginDevTools(): Promise<{ opened: boolean }> {
  const desktop = getPluginDevToolsDesktopBridge();
  if (typeof desktop?.togglePluginDebugDevTools !== 'function') {
    return { opened: false };
  }
  const result = await desktop.togglePluginDebugDevTools();
  return { opened: result?.opened ?? false };
}

export function isPluginDevEligible(
  plugin: Pick<AppPluginSummary, 'source' | 'locallyModified' | 'managed'> | undefined,
  options?: { pluginDevMode?: boolean },
): boolean {
  if (!plugin || plugin.managed === true) return false;
  return (
    plugin.source === 'local-path' ||
    plugin.locallyModified === true ||
    options?.pluginDevMode === true ||
    isDebugModeEnabled()
  );
}
