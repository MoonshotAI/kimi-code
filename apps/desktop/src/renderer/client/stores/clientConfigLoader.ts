import { getClientApi } from '../client/api';
import { shallowRef, type ShallowRef } from 'vue';
import type { ReadRequestOptions } from '../../core/api';

export const CLIENT_CONFIG_LOADER = Symbol('clientConfigLoader');

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

export interface ClientConfigFlight {
  readonly signal?: AbortSignal;
  readonly background: boolean;
  readonly promise: Promise<void>;
}

export interface ClientConfigLoaderControl {
  readonly name: string;
  readonly begin: (flight: ClientConfigFlight) => object;
  readonly finish: (
    requestId: object,
    flightPromise: Promise<void>,
    raw: unknown,
    aborted: boolean,
  ) => void;
}

export interface ClientConfigTarget {
  readonly [CLIENT_CONFIG_LOADER]: ClientConfigLoaderControl;
}

export interface ClientConfigLoader<T> extends ClientConfigTarget {
  readonly value: ShallowRef<T | undefined>;
  readonly refresh: (options?: ReadRequestOptions) => Promise<void>;
  readonly needsLoad: () => boolean;
  readonly reset: () => void;
}

export function createClientConfigLoader<T>(
  name: string,
  parse: (raw: unknown) => T,
): ClientConfigLoader<T> {
  const value = shallowRef<T>();
  let loadState: 'idle' | 'loading' | 'settled' = 'idle';
  let refreshFlight: ClientConfigFlight | null = null;
  let latestRequest: object | null = null;

  function parseRaw(raw: unknown): T | undefined {
    if (raw === null || raw === undefined) return undefined;
    try {
      const parsed = parse(raw);
      return parsed === null || parsed === undefined ? undefined : parsed;
    } catch {
      return undefined;
    }
  }

  function begin(flight: ClientConfigFlight): object {
    value.value = undefined;
    loadState = 'loading';
    const requestId = {};
    latestRequest = requestId;
    refreshFlight = flight;
    return requestId;
  }

  function finish(
    requestId: object,
    flightPromise: Promise<void>,
    raw: unknown,
    aborted: boolean,
  ): void {
    if (refreshFlight?.promise === flightPromise) {
      refreshFlight = null;
    }
    if (latestRequest !== requestId) return;
    if (aborted) {
      value.value = undefined;
      loadState = 'idle';
      return;
    }
    value.value = parseRaw(raw);
    loadState = 'settled';
  }

  function needsLoad(): boolean {
    return value.value === undefined && loadState !== 'settled';
  }

  async function refresh(options?: ReadRequestOptions): Promise<void> {
    const signal = options?.signal;
    if (isAborted(signal)) return;
    const background = options?.background ?? true;
    if (
      refreshFlight !== null &&
      refreshFlight.background === background &&
      !isAborted(refreshFlight.signal) &&
      (signal === refreshFlight.signal || signal === undefined)
    ) {
      const flight = refreshFlight;
      await flight.promise;
      if (signal === undefined && isAborted(flight.signal) && needsLoad()) {
        return refresh(options);
      }
      return;
    }
    let resolveFlight!: () => void;
    const flightPromise = new Promise<void>((resolve) => {
      resolveFlight = resolve;
    });
    const requestId = begin({ signal, background, promise: flightPromise });
    try {
      const raw = await getClientApi().getClientConfig(name, options);
      finish(requestId, flightPromise, raw, isAborted(signal));
    } catch {
      finish(requestId, flightPromise, undefined, isAborted(signal));
    } finally {
      resolveFlight();
    }
  }

  function reset(): void {
    value.value = undefined;
    loadState = 'idle';
    refreshFlight = null;
    latestRequest = null;
  }

  return {
    value,
    refresh,
    needsLoad,
    reset,
    [CLIENT_CONFIG_LOADER]: {
      name,
      begin,
      finish,
    },
  };
}

export async function refreshClientConfigs(
  targets: readonly ClientConfigTarget[],
  options?: ReadRequestOptions,
): Promise<void> {
  const signal = options?.signal;
  if (isAborted(signal)) return;
  const controllers = [...new Set(targets.map((target) => target[CLIENT_CONFIG_LOADER]))];
  if (controllers.length === 0) return;
  const background = options?.background ?? true;
  let resolveFlight!: () => void;
  const flightPromise = new Promise<void>((resolve) => {
    resolveFlight = resolve;
  });
  const entries = controllers.map((controller) => ({
    controller,
    requestId: controller.begin({ signal, background, promise: flightPromise }),
  }));
  const names = [...new Set(controllers.map((controller) => controller.name))];
  try {
    const configs = await getClientApi().getClientConfigs(names, options);
    const aborted = isAborted(signal);
    for (const { controller, requestId } of entries) {
      controller.finish(requestId, flightPromise, configs[controller.name], aborted);
    }
  } catch {
    const aborted = isAborted(signal);
    for (const { controller, requestId } of entries) {
      controller.finish(requestId, flightPromise, undefined, aborted);
    }
  } finally {
    resolveFlight();
  }
}
