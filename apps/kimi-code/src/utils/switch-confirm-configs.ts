import { abortable } from '@moonshot-ai/agent-core-v2/_base/utils/abort';
import type { KimiRegion } from '@moonshot-ai/agent-core-v2/features/serviceRegion/profile';
import {
  CLIENT_CONFIG_SCHEMAS,
  EFFORT_SWITCH_CONFIG_NAME,
  MODEL_SWITCH_CONFIRM_CONFIG_NAME,
  requestClientConfigs,
  type ClientConfigFetchOptions,
  type RegisteredClientConfigValue,
} from '@moonshot-ai/kimi-code-product/client-configs/node';

import { clientConfigs, clientConfigsBaseUrl } from '#/utils/client-configs';

export const SWITCH_CONFIRM_CONFIG_NAMES = [
  MODEL_SWITCH_CONFIRM_CONFIG_NAME,
  EFFORT_SWITCH_CONFIG_NAME,
] as const;

export type SwitchConfirmConfigName = (typeof SWITCH_CONFIRM_CONFIG_NAMES)[number];

type SwitchConfigs = {
  [K in SwitchConfirmConfigName]?: RegisteredClientConfigValue<K>;
};

interface Refresh {
  readers: number;
  readonly region: KimiRegion;
  readonly url: string;
  readonly options: ClientConfigFetchOptions;
  readonly names: readonly SwitchConfirmConfigName[];
  readonly promise: Promise<SwitchConfigs>;
}

interface Loaded {
  readonly region: KimiRegion;
  readonly configs: SwitchConfigs;
  readonly expiresAt: number;
}

const states = new Map<SwitchConfirmConfigName, Refresh | Loaded>();
const REFRESH_AFTER_MS = 24 * 60 * 60 * 1000;

async function fetchSwitchConfigs(
  url: string,
  names: readonly SwitchConfirmConfigName[],
  options: ClientConfigFetchOptions,
): Promise<SwitchConfigs> {
  const result = await requestClientConfigs(url, names, options);
  if (!result.ok) return {};
  const configs = result.configs;
  return {
    model_switch_confirm: configs[MODEL_SWITCH_CONFIRM_CONFIG_NAME] === undefined
      ? undefined
      : CLIENT_CONFIG_SCHEMAS.model_switch_confirm.parse(configs[MODEL_SWITCH_CONFIRM_CONFIG_NAME]),
    effort_switch_confirm: configs[EFFORT_SWITCH_CONFIG_NAME] === undefined
      ? undefined
      : CLIENT_CONFIG_SCHEMAS.effort_switch_confirm.parse(configs[EFFORT_SWITCH_CONFIG_NAME]),
  };
}

export async function refreshClientConfigs(
  names: readonly SwitchConfirmConfigName[],
  { signal, ...options }: ClientConfigFetchOptions = {},
): Promise<SwitchConfigs> {
  const requested = SWITCH_CONFIRM_CONFIG_NAMES.filter((name) => names.includes(name));
  const first = requested[0];
  if (first === undefined || signal?.aborted === true) return {};
  const region = clientConfigs.region();
  const url = clientConfigsBaseUrl(region);
  let refresh = states.get(first);
  if (
    !refresh || !('promise' in refresh) ||
    refresh.names.length !== requested.length ||
    !requested.every((name) => states.get(name) === refresh) ||
    refresh.region !== region || refresh.url !== url ||
    refresh.options.accessToken !== options.accessToken ||
    refresh.options.fetchImpl !== options.fetchImpl ||
    refresh.options.headers !== options.headers ||
    refresh.options.timeoutMs !== options.timeoutMs
  ) {
    const promise = fetchSwitchConfigs(url, requested, options);
    refresh = { readers: 0, region, url, names: requested, options, promise };
    for (const name of requested) states.set(name, refresh);
  }

  refresh.readers++;
  const configs = signal === undefined
    ? await refresh.promise
    : await abortable(refresh.promise, signal).catch(() => undefined);
  refresh.readers--;
  const active = configs !== undefined && !signal?.aborted && clientConfigs.region() === region;
  for (const name of requested) {
    if (states.get(name) !== refresh) continue;
    if (active) {
      states.set(name, {
        region, configs,
        expiresAt: configs[name] === undefined ? Infinity : Date.now() + REFRESH_AFTER_MS,
      });
    } else if (refresh.readers === 0) {
      states.delete(name);
    }
  }
  return active ? configs : {};
}

function loaded(name: SwitchConfirmConfigName): Loaded | undefined {
  const state = states.get(name);
  if (!state || !('configs' in state) || state.region !== clientConfigs.region()) return undefined;
  return Date.now() < state.expiresAt ? state : undefined;
}

export function needsClientConfigRefresh(name: SwitchConfirmConfigName): boolean {
  return loaded(name) === undefined;
}

export function peekSwitchConfirmConfig<K extends SwitchConfirmConfigName>(
  name: K,
): SwitchConfigs[K] {
  return loaded(name)?.configs[name];
}

export function resetClientConfigCache(name: SwitchConfirmConfigName): void {
  states.delete(name);
}

export function resetSwitchConfirmConfigs(): void {
  states.clear();
}
