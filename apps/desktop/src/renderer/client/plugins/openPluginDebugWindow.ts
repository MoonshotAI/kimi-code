export interface PluginDebugDesktopBridge {
  openPluginDebugWindow?: (payload: {
    pluginId: string;
    pluginName?: string;
  }) => Promise<{ opened: boolean; reused?: boolean }>;
  togglePluginDebugDevTools?: () => Promise<{ opened: boolean }>;
}

export interface OpenPluginDebugWindowInput {
  pluginId: string;
  pluginName?: string;
}

export interface OpenPluginDebugWindowResult {
  opened: boolean;
  mode: 'desktop' | 'web' | 'none';
}

export function getPluginDebugDesktopBridge(): PluginDebugDesktopBridge | undefined {
  const globalBridge = (globalThis as { kimiDesktop?: PluginDebugDesktopBridge }).kimiDesktop;
  if (globalBridge !== undefined) return globalBridge;
  if (typeof window !== 'undefined') {
    return (window as { kimiDesktop?: PluginDebugDesktopBridge }).kimiDesktop;
  }
  return undefined;
}

export function parsePluginDebugQuery(search: string): string | null {
  try {
    const raw = new URLSearchParams(search).get('pluginDebug');
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

export function canTogglePluginDebugDevTools(): boolean {
  return typeof getPluginDebugDesktopBridge()?.togglePluginDebugDevTools === 'function';
}

export async function togglePluginDebugDevTools(): Promise<{ opened: boolean }> {
  const desktop = getPluginDebugDesktopBridge();
  if (typeof desktop?.togglePluginDebugDevTools !== 'function') {
    return { opened: false };
  }
  const result = await desktop.togglePluginDebugDevTools();
  return { opened: result?.opened ?? false };
}

export async function openPluginDebugWindow(
  input: OpenPluginDebugWindowInput,
): Promise<OpenPluginDebugWindowResult> {
  const pluginId = input.pluginId.trim();
  if (pluginId === '') {
    return { opened: false, mode: 'none' };
  }
  const pluginName =
    typeof input.pluginName === 'string' && input.pluginName.trim() !== ''
      ? input.pluginName.trim()
      : undefined;

  const desktop = getPluginDebugDesktopBridge();
  if (typeof desktop?.openPluginDebugWindow === 'function') {
    const result = await desktop.openPluginDebugWindow({
      pluginId,
      ...(pluginName !== undefined ? { pluginName } : {}),
    });
    return { opened: result?.opened ?? false, mode: 'desktop' };
  }

  if (typeof window !== 'undefined' && typeof window.open === 'function' && window.location?.href) {
    const url = new URL(window.location.href);
    url.searchParams.set('pluginDebug', pluginId);
    window.open(url.toString(), `kimi-plugin-debug-${pluginId}`, 'noopener');
    return { opened: true, mode: 'web' };
  }

  return { opened: false, mode: 'none' };
}
