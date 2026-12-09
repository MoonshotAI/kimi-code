import type { CapabilityStatus } from '@moonshot-ai/kimi-code-sdk';

type CapabilityId = CapabilityStatus['id'];

const CAPABILITY_PLUGIN_IDS: Readonly<Record<CapabilityId, readonly string[]>> = {
  'kimi-webbridge': ['kimi-browser-extension', 'kimi-webbridge'],
  'kimi-cu': ['kimi-cu', 'kimi-cu-win'],
};

const CAPABILITY_PLUGIN_ID_SET = new Set(Object.values(CAPABILITY_PLUGIN_IDS).flat());

export function capabilityIdForMarketplaceEntry(
  entryId: string,
  catalogIsDefault: boolean,
): CapabilityId | undefined {
  if (!catalogIsDefault) return undefined;
  switch (entryId) {
    case 'kimi-browser-extension':
      return 'kimi-webbridge';
    case 'kimi-cu':
    case 'kimi-cu-win':
      return 'kimi-cu';
    default:
      return undefined;
  }
}

export function isCapabilityPluginId(pluginId: string): boolean {
  return CAPABILITY_PLUGIN_ID_SET.has(pluginId);
}
