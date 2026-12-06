import { describe, expect, it } from 'vitest';

import { createView, replay, type Entry, type Projection } from '#/store/projection';

interface Note {
  readonly type: 'note';
  readonly text: string;
}

function note(text: string, seq: number): Entry<Note> {
  return { seq, time: seq * 10, event: { type: 'note', text } };
}

const texts: Projection<readonly string[], Note> = {
  initial: () => [],
  reduce: (state, { event }) => [...state, event.text],
};

describe('projection view', () => {
  it('replays and incrementally folds entries', () => {
    expect(replay(texts, [note('a', 0), note('b', 1)])).toEqual(['a', 'b']);
    const view = createView(texts);
    view.apply(note('a', 0));
    view.apply(note('b', 1));
    expect(view.getState()).toEqual(['a', 'b']);
  });

  it('passes caller context through apply and restore', () => {
    const view = createView<readonly string[], Note, string>({
      initial: () => [],
      reduce: (state, { event }, context) => [...state, `${context}${event.text}`],
    });
    view.apply(note('a', 0), 'live:');
    expect(view.getState()).toEqual(['live:a']);
    view.restore([note('b', 0)], 'replay:');
    expect(view.getState()).toEqual(['replay:b']);
  });

  it('restores from history and notifies only for changed state references', () => {
    const view = createView(texts);
    const seen: (readonly string[])[] = [];
    view.subscribe((state) => seen.push(state));
    view.apply(note('a', 0));
    view.restore([note('b', 0), note('c', 1)]);
    view.apply(note('d', 2));
    expect(view.getState()).toEqual(['b', 'c', 'd']);
    expect(seen).toEqual([['a'], ['b', 'c'], ['b', 'c', 'd']]);
    const initial = seen[0]!;
    const identity = createView<readonly string[], Note>({
      initial: () => initial,
      reduce: (state) => state,
    });
    identity.subscribe((state) => seen.push(state));
    identity.restore([]);
    expect(seen).toHaveLength(3);
  });

  it('keeps the last valid state when a reducer fails', () => {
    const view = createView(texts);
    const seen: (readonly string[])[] = [];
    view.subscribe((state) => seen.push(state));
    view.apply(note('a', 0));
    const broken = createView<readonly string[], Note>({
      initial: () => [],
      reduce: (state, entry) => {
        if (entry.event.text === 'boom') throw new Error('boom');
        return [...state, entry.event.text];
      },
    });
    broken.subscribe((state) => seen.push(state));
    broken.apply(note('a', 0));
    expect(() => broken.apply(note('boom', 1))).toThrow('boom');
    expect(broken.getState()).toEqual(['a']);
    broken.apply(note('b', 2));
    expect(broken.getState()).toEqual(['a', 'b']);
  });

  it('isolates listener failures and disposes subscriptions', () => {
    const errors: unknown[] = [];
    const view = createView(texts, { onError: (error) => errors.push(error) });
    const seen: (readonly string[])[] = [];
    view.subscribe(() => {
      throw new Error('listener failed');
    });
    const unsubscribe = view.subscribe((state) => seen.push(state));
    view.apply(note('a', 0));
    expect(seen).toEqual([['a']]);
    expect(errors).toHaveLength(1);
    unsubscribe();
    view.apply(note('b', 1));
    expect(seen).toEqual([['a']]);
    view.dispose();
    expect(() => view.subscribe(() => {})).toThrow('View is disposed');
    expect(() => view.apply(note('c', 2))).toThrow('View is disposed');
  });
});
