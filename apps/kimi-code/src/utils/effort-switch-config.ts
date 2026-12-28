import {
  EFFORT_SWITCH_CONFIG_NAME,
  type ClientConfigFetchOptions,
  type EffortSwitchConfig,
} from '@moonshot-ai/kimi-code-product/client-configs/node';

import {
  needsClientConfigRefresh,
  peekSwitchConfirmConfig,
  refreshClientConfigs,
  resetClientConfigCache,
} from '#/utils/switch-confirm-configs';

export {
  DEFAULT_EFFORT_SWITCH_CONFIG,
  EFFORT_SWITCH_CONFIG_NAME,
  matchEffortSwitchRule,
  type EffortSwitchConfig,
  type EffortSwitchRule,
} from '@moonshot-ai/kimi-code-product/client-configs/node';

export async function refreshEffortSwitchConfig(
  options: ClientConfigFetchOptions = {},
): Promise<EffortSwitchConfig | undefined> {
  const values = await refreshClientConfigs([EFFORT_SWITCH_CONFIG_NAME], options);
  return values[EFFORT_SWITCH_CONFIG_NAME];
}

export function needsEffortSwitchConfigRefresh(): boolean {
  return needsClientConfigRefresh(EFFORT_SWITCH_CONFIG_NAME);
}

export function peekEffortSwitchConfig(): EffortSwitchConfig | undefined {
  return peekSwitchConfirmConfig(EFFORT_SWITCH_CONFIG_NAME);
}

export function resetEffortSwitchConfigCache(): void {
  resetClientConfigCache(EFFORT_SWITCH_CONFIG_NAME);
}

export function resolveEffortDescription(
  config: EffortSwitchConfig | undefined,
  effort: string,
): string | undefined {
  if (config?.descriptions?.enable !== true) return undefined;
  return config.descriptions.items?.[effort]?.en;
}
