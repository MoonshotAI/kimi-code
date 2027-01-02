import { getClientApi } from './api';
import type { ReadRequestOptions, TurnFileHistoryChange } from '../../core/api';

import type { FetchTurnFileChanges, TurnFileChangesResult } from '../contracts';

const cache = new Map<
  string,
  Promise<readonly TurnFileHistoryChange[] | 'unrecorded' | undefined>
>();
const settled = new Map<string, readonly TurnFileHistoryChange[]>();
const CACHE_CAP = 500;

const pendingSignals = new WeakMap<Promise<unknown>, AbortSignal>();

function memoPromise<T>(
  store: Map<string, Promise<T>>,
  key: string,
  load: () => Promise<T>,
  afterSettle: (pending: Promise<T>, value: T | undefined) => void,
  signal?: AbortSignal,
): Promise<T> {
  let pending = store.get(key);
  const owner = pending && pendingSignals.get(pending);
  if (owner && (owner.aborted || owner !== signal)) pending = undefined;
  if (pending === undefined) {
    const request = load();
    pending = request;
    store.set(key, request);
    const evict = () => {
      if (store.get(key) === request) store.delete(key);
    };
    const cleanup = () => {
      signal?.removeEventListener('abort', evict);
      pendingSignals.delete(request);
    };
    if (signal) {
      pendingSignals.set(request, signal);
      signal.addEventListener('abort', evict, { once: true });
      if (signal.aborted) evict();
    }
    void request.then(
      (value) => {
        cleanup();
        if (!signal?.aborted && store.get(key) === request) afterSettle(request, value);
      },
      () => {
        cleanup();
        evict();
      },
    );
  }
  return pending;
}

export function clearTurnFileHistorySession(sessionId: string): void {
  const prefix = `${sessionId}:`;
  for (const key of [...cache.keys()]) {
    if (key.startsWith(prefix)) cache.delete(key);
  }
  for (const key of settled.keys()) {
    if (key.startsWith(prefix)) settled.delete(key);
  }
}

export function turnFileChangesFetcher(
  getSessionId: () => string | undefined,
  getReadOptions?: () => ReadRequestOptions | undefined,
): FetchTurnFileChanges {
  const fetchChanges = (turnId: number): Promise<TurnFileChangesResult> => {
    const sessionId = getSessionId();
    const options = getReadOptions?.();
    if (!sessionId) return Promise.resolve(undefined);
    if (options?.signal?.aborted) return Promise.resolve('cancelled');
    const key = `${sessionId}:${turnId}`;
    return memoPromise(
      cache,
      key,
      () => {
        const api = getClientApi();
        return options === undefined
          ? api.getTurnFileChanges(sessionId, turnId)
          : api.getTurnFileChanges(sessionId, turnId, options);
      },
      (pending, value) => {
        if (value === 'unrecorded') {
          if (cache.get(key) === pending) cache.delete(key);
          return;
        }
        if (value !== undefined) {
          settled.delete(key);
          settled.set(key, value);
        }
        while (cache.size > CACHE_CAP) {
          const oldest = cache.keys().next().value;
          if (oldest === undefined) break;
          cache.delete(oldest);
        }
        while (settled.size > CACHE_CAP) {
          const oldest = settled.keys().next().value;
          if (oldest === undefined) break;
          settled.delete(oldest);
        }
      },
      options?.signal,
    ).then(
      (value): TurnFileChangesResult => options?.signal?.aborted ? 'cancelled' : value === 'unrecorded' ? undefined : value,
      (error: unknown): TurnFileChangesResult => {
        if (options?.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) return 'cancelled';
        throw error;
      },
    );
  };
  const peek = (turnId: number): TurnFileChangesResult => {
    const sessionId = getSessionId();
    return sessionId ? settled.get(`${sessionId}:${turnId}`) : undefined;
  };
  return Object.assign(fetchChanges, { getSignal: () => getReadOptions?.()?.signal, peek });
}
