import type { KimiRegion } from '@moonshot-ai/agent-core-v2/features/serviceRegion/profile';
import {
  EFFORT_SWITCH_CONFIG_NAME,
  ESTIMATED_CACHE_DURATION_CONFIG_NAME,
  getClientConfigs,
  MODEL_SWITCH_CONFIRM_CONFIG_NAME,
  peekClientConfig,
  type ClientConfigFetchOptions,
  type RegisteredClientConfigName,
  type RegisteredClientConfigValue,
} from '@moonshot-ai/kimi-code-product/client-configs/node';

import { clientConfigs } from '#/utils/client-configs';

export type SwitchConfirmConfigName =
  | typeof MODEL_SWITCH_CONFIRM_CONFIG_NAME
  | typeof EFFORT_SWITCH_CONFIG_NAME;

export const SWITCH_CONFIRM_CONFIG_NAMES = [
  MODEL_SWITCH_CONFIRM_CONFIG_NAME,
  EFFORT_SWITCH_CONFIG_NAME,
] as const satisfies readonly SwitchConfirmConfigName[];

export const STARTUP_CLIENT_CONFIG_NAMES = [
  ...SWITCH_CONFIRM_CONFIG_NAMES,
  ESTIMATED_CACHE_DURATION_CONFIG_NAME,
] as const;

const settledEmptyRegion: Record<SwitchConfirmConfigName, KimiRegion | undefined> = {
  [MODEL_SWITCH_CONFIRM_CONFIG_NAME]: undefined,
  [EFFORT_SWITCH_CONFIG_NAME]: undefined,
};

const resetGeneration: Record<SwitchConfirmConfigName, number> = {
  [MODEL_SWITCH_CONFIRM_CONFIG_NAME]: 0,
  [EFFORT_SWITCH_CONFIG_NAME]: 0,
};

function isSwitchConfirmName(name: RegisteredClientConfigName): name is SwitchConfirmConfigName {
  return name === MODEL_SWITCH_CONFIRM_CONFIG_NAME || name === EFFORT_SWITCH_CONFIG_NAME;
}

export async function refreshClientConfigs<K extends RegisteredClientConfigName>(
  names: readonly K[],
  options: ClientConfigFetchOptions = {},
): Promise<{ [P in K]: RegisteredClientConfigValue<P> | undefined }> {
  const unique = [...new Set(names)];
  const region = clientConfigs.region();
  const generations = new Map<SwitchConfirmConfigName, number>();
  for (const name of unique) {
    if (isSwitchConfirmName(name)) generations.set(name, resetGeneration[name]);
  }
  const values = await getClientConfigs(clientConfigs, unique, options);
  if (options.signal?.aborted !== true && clientConfigs.region() === region) {
    for (const name of unique) {
      if (!isSwitchConfirmName(name)) continue;
      if (resetGeneration[name] !== generations.get(name)) continue;
      const key = name as K & SwitchConfirmConfigName;
      settledEmptyRegion[name] = values[key] === undefined ? region : undefined;
    }
  }
  return values;
}

export function needsClientConfigRefresh(name: SwitchConfirmConfigName): boolean {
  if (peekClientConfig(clientConfigs, name) !== undefined) return false;
  return settledEmptyRegion[name] !== clientConfigs.region();
}

export function peekSwitchConfirmConfig<K extends SwitchConfirmConfigName>(
  name: K,
): RegisteredClientConfigValue<K> | undefined {
  return peekClientConfig(clientConfigs, name);
}

export function resetClientConfigCache(name: SwitchConfirmConfigName): void {
  resetGeneration[name] += 1;
  settledEmptyRegion[name] = undefined;
  clientConfigs.reset(name);
}

export function resetSwitchConfirmConfigs(): void {
  for (const name of SWITCH_CONFIRM_CONFIG_NAMES) {
    resetClientConfigCache(name);
  }
}
