import { log } from '#/utils/log';

export interface Event {
  readonly type: string;
}

export interface Entry<E extends Event> {
  readonly seq: number;
  readonly time: number;
  readonly event: E;
}

export interface Projection<S, E extends Event, C = void> {
  readonly initial: () => S;
  readonly reduce: (state: S, entry: Entry<E>, context: C) => S;
}

export interface View<S> {
  getState(): S;
  subscribe(listener: (state: S) => void): () => void;
  dispose(): void;
}

export interface MutableView<S, E extends Event, C = void> extends View<S> {
  apply(entry: Entry<E>, context?: C): void;
  restore(entries: readonly Entry<E>[], context?: C): void;
}

export interface CreateViewOptions<S> {
  readonly initial?: S;
  readonly onError?: (error: unknown) => void;
}

export function replay<S, E extends Event, C = void>(
  projection: Projection<S, E, C>,
  entries: readonly Entry<E>[],
  context?: C,
): S {
  let state = projection.initial();
  for (const entry of entries) state = projection.reduce(state, entry, context as C);
  return state;
}

export function createView<S, E extends Event, C = void>(
  projection: Projection<S, E, C>,
  options: CreateViewOptions<S> = {},
): MutableView<S, E, C> {
  let state = 'initial' in options ? options.initial as S : projection.initial();
  let disposed = false;
  const listeners = new Set<(state: S) => void>();
  const onError = options.onError ?? ((error: unknown) => log.error({ err: error }, 'store view listener failed'));
  const report = (error: unknown): void => {
    try {
      onError(error);
    } catch {}
  };
  const assertOpen = (): void => {
    if (disposed) throw new Error('View is disposed');
  };
  const publish = (next: S): void => {
    if (Object.is(next, state)) return;
    state = next;
    for (const listener of Array.from(listeners)) {
      try {
        listener(state);
      } catch (error) {
        report(error);
      }
    }
  };
  return {
    getState: () => state,
    subscribe: (listener) => {
      assertOpen();
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    apply: (entry, context) => {
      assertOpen();
      publish(projection.reduce(state, entry, context as C));
    },
    restore: (entries, context) => {
      assertOpen();
      publish(replay(projection, entries, context));
    },
    dispose: () => {
      disposed = true;
      listeners.clear();
    },
  };
}
