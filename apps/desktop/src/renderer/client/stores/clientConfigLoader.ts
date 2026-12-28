import { getClientApi } from '../client/api';
import { shallowRef, type ShallowRef } from 'vue';
import type { ReadRequestOptions } from '../../core/api';

const clientApi = () => getClientApi();

export const CLIENT_CONFIG_LOADER = Symbol('clientConfigLoader');

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function canJoinFlight(
  flight: ClientConfigFlight | null,
  signal: AbortSignal | undefined,
  background: boolean,
): flight is ClientConfigFlight {
  return (
    flight !== null &&
    flight.background === background &&
    !isAborted(flight.signal) &&
    (signal === flight.signal || signal === undefined)
  );
}

export interface ClientConfigFlight {
  readonly signal?: AbortSignal;
  readonly background: boolean;
  readonly promise: Promise<void>;
}

export interface ClientConfigLoaderControl {
  readonly name: string;
  readonly currentFlight: () => ClientConfigFlight | null;
  readonly needsLoad: () => boolean;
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
  let hasSettled = false;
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
      loadState = hasSettled ? 'settled' : 'idle';
      return;
    }
    value.value = parseRaw(raw);
    hasSettled = true;
    loadState = 'settled';
  }

  function needsLoad(): boolean {
    return value.value === undefined && loadState !== 'settled';
  }

  async function refresh(options?: ReadRequestOptions): Promise<void> {
    const signal = options?.signal;
    if (isAborted(signal)) return;
    const background = options?.background ?? true;
    if (canJoinFlight(refreshFlight, signal, background)) {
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
      const raw = await clientApi().getClientConfig(name, options);
      finish(requestId, flightPromise, raw, isAborted(signal));
    } catch {
      finish(requestId, flightPromise, undefined, isAborted(signal));
    } finally {
      resolveFlight();
    }
  }

  function reset(): void {
    value.value = undefined;
    hasSettled = false;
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
      currentFlight: () => refreshFlight,
      needsLoad,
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
  const joined: { controller: ClientConfigLoaderControl; flight: ClientConfigFlight }[] = [];
  const toFetch: ClientConfigLoaderControl[] = [];
  for (const controller of controllers) {
    const flight = controller.currentFlight();
    if (canJoinFlight(flight, signal, background)) {
      joined.push({ controller, flight });
    } else {
      toFetch.push(controller);
    }
  }

  const runBatch = async (batchControllers: readonly ClientConfigLoaderControl[]): Promise<void> => {
    if (batchControllers.length === 0) return;
    let resolveFlight!: () => void;
    const flightPromise = new Promise<void>((resolve) => {
      resolveFlight = resolve;
    });
    const entries = batchControllers.map((controller) => ({
      controller,
      requestId: controller.begin({ signal, background, promise: flightPromise }),
    }));
    const names = [...new Set(batchControllers.map((controller) => controller.name))];
    try {
      const configs = await clientApi().getClientConfigs(names, options);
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
  };

  await Promise.all([
    runBatch(toFetch),
    ...joined.map(({ flight }) => flight.promise),
  ]);

  if (signal === undefined && joined.length > 0) {
    const retry = joined
      .filter(({ controller, flight }) => isAborted(flight.signal) && controller.needsLoad())
      .map(({ controller }) => controller);
    if (retry.length > 0) {
      await refreshClientConfigs(
        retry.map((controller) => ({ [CLIENT_CONFIG_LOADER]: controller })),
        options,
      );
    }
  }
}
