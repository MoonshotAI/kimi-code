import { isMacosDesktop, isWindowsDesktop } from '@moonshot-ai/app-core/lib';

interface OpenInBridge {
  openInApp?: (appId: string, path: string) => Promise<{ ok: boolean; error?: string }>;
}

function bridge(): OpenInBridge['openInApp'] {
  return typeof window === 'undefined' ? undefined : (window as { kimiDesktop?: OpenInBridge }).kimiDesktop?.openInApp;
}

function appId(): string {
  if (isMacosDesktop) return 'finder';
  return isWindowsDesktop ? 'explorer' : 'file-manager';
}

export function canShowOnDisk(): boolean {
  return typeof bridge() === 'function';
}

export async function showOnDisk(path: string): Promise<boolean> {
  const id = appId();
  const open = bridge();
  if (open === undefined) return false;
  const result = await open(id, path).catch(() => ({ ok: false }));
  return result.ok;
}
