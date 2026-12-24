import {
  EFFORT_SWITCH_CONFIG_NAME,
  ESTIMATED_CACHE_DURATION_CONFIG_NAME,
  getClientConfigs,
  MODEL_SWITCH_CONFIRM_CONFIG_NAME,
  peekClientConfig,
  RECOMMENDED_EFFORT_CONFIG_NAME,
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
  RECOMMENDED_EFFORT_CONFIG_NAME,
  ESTIMATED_CACHE_DURATION_CONFIG_NAME,
] as const;

interface SwitchSlot {
  settled: boolean;
  requestId?: object;
  controller?: AbortController;
  inFlight?: {
    readonly accessToken?: string;
    readonly fetchImpl?: typeof fetch;
    readonly path?: string;
    readonly region: ReturnType<typeof clientConfigs.region>;
    readonly promise: Promise<unknown>;
  };
}

const switchSlots: Record<SwitchConfirmConfigName, SwitchSlot> = {
  [MODEL_SWITCH_CONFIRM_CONFIG_NAME]: { settled: false },
  [EFFORT_SWITCH_CONFIG_NAME]: { settled: false },
};

function isSwitchConfirmName(name: RegisteredClientConfigName): name is SwitchConfirmConfigName {
  return name === MODEL_SWITCH_CONFIRM_CONFIG_NAME || name === EFFORT_SWITCH_CONFIG_NAME;
}

export async function refreshClientConfigs<K extends RegisteredClientConfigName>(
  names: readonly K[],
  options: ClientConfigFetchOptions = {},
): Promise<{ [P in K]: RegisteredClientConfigValue<P> | undefined }> {
  const region = clientConfigs.region();
  const result: Record<string, unknown> = {};
  const pending: Promise<unknown>[] = [];
  const toFetch: K[] = [];

  for (const name of new Set(names)) {
    const slot = isSwitchConfirmName(name) ? switchSlots[name] : undefined;
    const inFlight = slot?.inFlight;
    if (
      inFlight !== undefined &&
      inFlight.accessToken === options.accessToken &&
      inFlight.fetchImpl === options.fetchImpl &&
      inFlight.path === options.path &&
      inFlight.region === region
    ) {
      pending.push(
        inFlight.promise.then((value) => {
          result[name] = value;
        }),
      );
      continue;
    }
    if (slot !== undefined) {
      clientConfigs.reset(name);
      slot.settled = false;
      slot.controller?.abort();
    }
    toFetch.push(name);
  }

  if (toFetch.length > 0) {
    const controller = new AbortController();
    const requestId = {};
    const signal =
      options.signal === undefined
        ? controller.signal
        : AbortSignal.any([options.signal, controller.signal]);
    for (const name of toFetch) {
      if (!isSwitchConfirmName(name)) continue;
      switchSlots[name].requestId = requestId;
      switchSlots[name].controller = controller;
    }
    const request = getClientConfigs(clientConfigs, toFetch, { ...options, signal });
    for (const name of toFetch) {
      const slot = isSwitchConfirmName(name) ? switchSlots[name] : undefined;
      const promise = request
        .then((values) => values[name])
        .finally(() => {
          if (slot !== undefined && slot.requestId === requestId) {
            slot.settled = true;
            slot.inFlight = undefined;
            slot.controller = undefined;
          }
        });
      if (slot !== undefined) {
        slot.inFlight = {
          accessToken: options.accessToken,
          fetchImpl: options.fetchImpl,
          path: options.path,
          region,
          promise,
        };
      }
      pending.push(
        promise.then((value) => {
          result[name] = value;
        }),
      );
    }
  }

  await Promise.all(pending);
  return result as { [P in K]: RegisteredClientConfigValue<P> | undefined };
}

export function needsClientConfigRefresh(name: SwitchConfirmConfigName): boolean {
  return !switchSlots[name].settled && peekClientConfig(clientConfigs, name) === undefined;
}

export function peekSwitchConfirmConfig<K extends SwitchConfirmConfigName>(
  name: K,
): RegisteredClientConfigValue<K> | undefined {
  return peekClientConfig(clientConfigs, name);
}

export function resetClientConfigCache(name: SwitchConfirmConfigName): void {
  const slot = switchSlots[name];
  slot.controller?.abort();
  slot.settled = false;
  slot.requestId = undefined;
  slot.controller = undefined;
  slot.inFlight = undefined;
  clientConfigs.reset(name);
}
