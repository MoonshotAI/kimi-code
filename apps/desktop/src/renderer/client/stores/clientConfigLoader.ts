import { shallowRef } from 'vue';
import { getClientApi } from '../client/api';
import type { ReadRequestOptions } from '../../core/api';

export function createClientConfigLoader<T>(name: string, parse: (raw: unknown) => T) {
  const value = shallowRef<T>();
  let settled = false;
  let pending: {
    signal?: AbortSignal;
    background: boolean;
    promise: Promise<T | undefined>;
  } | undefined;

  function needsLoad(): boolean {
    return value.value === undefined && !settled;
  }

  async function refresh(
    options?: ReadRequestOptions,
    fetchBatch?: () => Promise<Record<string, unknown>>,
  ): Promise<void> {
    const signal = options?.signal;
    if (signal?.aborted) return;
    const background = options?.background ?? true;
    const previous = pending;
    if (
      previous && previous.background === background && !previous.signal?.aborted &&
      (signal === undefined || signal === previous.signal)
    ) {
      await previous.promise;
      if (!signal && previous.signal?.aborted && needsLoad() && !pending) await refresh(options);
      return;
    }

    async function load(): Promise<T | undefined> {
      try {
        const raw = fetchBatch
          ? (await fetchBatch())[name]
          : await getClientApi().getClientConfig(name, options);
        return raw === null || raw === undefined ? undefined : parse(raw);
      } catch {
        return undefined;
      }
    }

    const promise = load();
    pending = { signal, background, promise };
    try {
      const config = await promise;
      if (pending?.promise !== promise || signal?.aborted) return;
      value.value = config;
      settled = true;
    } finally {
      if (pending?.promise === promise) pending = undefined;
    }
  }

  function reset(): void {
    pending = undefined;
    settled = false;
    value.value = undefined;
  }

  return { value, refresh, needsLoad, reset };
}
