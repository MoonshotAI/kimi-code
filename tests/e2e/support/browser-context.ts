export class BrowserRun {
  private readonly controller = new AbortController();
  readonly signal: AbortSignal = this.controller.signal;
  private readonly inFlight = new Set<Promise<unknown>>();

  cancel(error: Error): void {
    this.controller.abort(error);
  }

  async drained(body: Promise<void>): Promise<void> {
    await Promise.allSettled([body, ...this.inFlight]);
  }

  context<T extends object>(context: T): T {
    const { signal, inFlight } = this;
    const handles = new WeakMap<object, object>();
    const guard = (target: object): object => {
      const existing = handles.get(target);
      if (existing) return existing;
      const view = new Proxy(target, {
        get(owner, name) {
          signal.throwIfAborted();
          const value: unknown = Reflect.get(owner, name, owner);
          if (owner === context && value && typeof value === 'object') return guard(value);
          if (typeof value !== 'function') return value;
          return (...args: unknown[]) => {
            signal.throwIfAborted();
            const result: unknown = Reflect.apply(value, owner, args);
            if (result instanceof Promise) {
              const pending = name === 'reached' || name === 'waitForRequest' || name === 'waitForHeldTurn'
                ? interruptWait(result, signal) : result;
              inFlight.add(pending);
              return pending.finally(() => inFlight.delete(pending)).then(answer => {
                signal.throwIfAborted();
                return name === 'secondClient' || name === 'secondTerminal' ? guard(answer) : answer;
              });
            }
            if (result && typeof result === 'object' && typeof name === 'string' &&
              ['hold', 'lane', 'route', 'script', 'scriptFor', 'unscripted', 'clear', 'mcp'].includes(name)) return guard(result);
            return result;
          };
        },
      });
      handles.set(target, view);
      return view;
    };
    return guard(context) as T;
  }
}

function interruptWait(waiting: Promise<unknown>, signal: AbortSignal): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const abort = (): void => reject(signal.reason instanceof Error ? signal.reason : new Error('Browser scenario cancelled'));
    signal.addEventListener('abort', abort, { once: true });
    void waiting.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    if (signal.aborted) abort();
  });
}
