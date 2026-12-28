export function createBrowserUiCommandQueue() {
  const tails = new Map<string, Promise<void>>();
  return function enqueue<T>(key: string, command: () => Promise<T>): Promise<T> {
    const result = (tails.get(key) ?? Promise.resolve()).then(command);
    const tail = result.then(() => undefined, () => undefined);
    tails.set(key, tail);
    void tail.then(() => { if (tails.get(key) === tail) tails.delete(key); });
    return result;
  };
}

export function createBrowserUiRequestTracker() {
  const live = new Map<number, AbortController>();
  return {
    accept: (requestId: number): void => { live.set(requestId, new AbortController()); },
    signal: (requestId: number): AbortSignal | undefined => live.get(requestId)?.signal,
    cancel: (requestId: number): void => { live.get(requestId)?.abort(); live.delete(requestId); },
    isLive: (requestId: number): boolean => live.has(requestId),
  };
}
