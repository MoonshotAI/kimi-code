import { shallowRef } from 'vue';
import { getClientApi } from '../client/api';
import type { ReadRequestOptions } from '../../core/api';

export function createClientConfigLoader<T>(name: string, parse: (raw: unknown) => T) {
  const value = shallowRef<T>();
  let settled = false;
  let pending: {
    signal?: AbortSignal;
    background: boolean;
    promise: Promise<unknown>;
  } | undefined;

  async function refresh(
    options?: ReadRequestOptions,
    fetchBatch?: () => Promise<Record<string, unknown>>,
  ): Promise<void> {
    const signal = options?.signal;
    if (signal?.aborted) return;
    const background = options?.background ?? true;
    const previous = pending;
    if (previous && previous.background === background && !previous.signal?.aborted &&
        (signal === undefined || signal === previous.signal)) {
      await previous.promise.catch(() => undefined);
      if (!signal && previous.signal?.aborted && !settled && !pending) await refresh(options);
      return;
    }

    const promise = fetchBatch
      ? fetchBatch().then((configs) => configs[name])
      : getClientApi().getClientConfig(name, options);
    pending = { signal, background, promise };
    try {
      const raw = await promise.catch(() => undefined);
      if (pending?.promise !== promise || signal?.aborted) return;
      value.value = raw === null || raw === undefined ? undefined : parse(raw);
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

  return { value, refresh, needsLoad: () => !settled, reset };
}
