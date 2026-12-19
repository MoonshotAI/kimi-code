import { log } from '#/utils/log';

import {
  createView,
  replay,
  type Entry,
  type Event,
  type MutableView,
  type Projection,
  type View,
} from './projection';

export interface Replica<E extends Event> {
  readonly version: number;
  entries(): readonly Entry<E>[];
  view<S>(projection: Projection<S, E>): View<S>;
}

export interface MutableReplica<E extends Event> extends Replica<E> {
  append(entry: Entry<E>): void;
  reset(entries: readonly Entry<E>[]): void;
}

export interface CreateReplicaOptions {
  readonly onError?: (error: unknown) => void;
}

export function createReplica<E extends Event>(options: CreateReplicaOptions = {}): MutableReplica<E> {
  let entries: Entry<E>[] = [];
  const updates = new Set<(added?: Entry<E>) => void>();
  const onError = options.onError ?? ((error: unknown) => log.error({ err: error }, 'store replica view failed'));
  const report = (error: unknown): void => {
    try {
      onError(error);
    } catch {}
  };
  const publish = (added?: Entry<E>): void => {
    for (const update of Array.from(updates)) update(added);
  };
  return {
    get version() {
      return entries.at(-1)?.seq ?? 0;
    },
    entries: () => entries.slice(),
    append: (entry) => {
      entries.push(entry);
      publish(entry);
    },
    reset: (next) => {
      entries = next.slice();
      publish();
    },
    view: <S>(projection: Projection<S, E>): View<S> => {
      const view: MutableView<S, E> = createView(projection, {
        initial: replay(projection, entries),
        onError,
      });
      const dispose = (): void => {
        updates.delete(update);
        view.dispose();
      };
      const update = (added?: Entry<E>): void => {
        try {
          if (added === undefined) {
            view.restore(entries);
          } else {
            view.apply(added);
          }
        } catch (error) {
          dispose();
          report(error);
        }
      };
      updates.add(update);
      return {
        getState: () => view.getState(),
        subscribe: (listener) => view.subscribe(listener),
        dispose,
      };
    },
  };
}
