import { describe, expect, it, vi } from 'vitest';

import { createUserMessage } from '#/llm/message';
import { loopProjection, type LoopRecord } from '#/loop/record';
import { replay, type Entry, type Projection } from '#/store/projection';
import { createReplica } from '#/store/replica';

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

describe('store replica', () => {
  it('tracks appended entries, exposes the last seq as version, and isolates entry arrays', () => {
    const replica = createReplica<Note>();
    expect(replica.version).toBe(0);
    expect(replica.entries()).toEqual([]);

    replica.append(note('a', 1));
    replica.append(note('b', 2));
    expect(replica.version).toBe(2);
    const snapshot = replica.entries();
    expect(snapshot).toEqual([note('a', 1), note('b', 2)]);
    (snapshot as Entry<Note>[]).pop();
    expect(replica.entries()).toHaveLength(2);

    const replacement = [note('c', 7)];
    replica.reset(replacement);
    replacement.push(note('d', 8));
    expect(replica.version).toBe(7);
    expect(replica.entries()).toEqual([note('c', 7)]);

    replica.reset([]);
    expect(replica.version).toBe(0);
    expect(replica.entries()).toEqual([]);
  });

  it('replays existing entries on view creation and folds appends incrementally', () => {
    const replica = createReplica<Note>();
    replica.append(note('a', 1));
    replica.append(note('b', 2));
    const reduce = vi.fn(texts.reduce);
    const view = replica.view({ ...texts, reduce });
    const seen: (readonly string[])[] = [];
    view.subscribe((state) => seen.push(state));

    expect(view.getState()).toEqual(['a', 'b']);
    expect(seen).toEqual([]);
    expect(reduce).toHaveBeenCalledTimes(2);

    replica.append(note('c', 3));
    expect(view.getState()).toEqual(['a', 'b', 'c']);
    expect(seen).toEqual([['a', 'b', 'c']]);
    expect(reduce).toHaveBeenCalledTimes(3);
    expect(replay(texts, replica.entries())).toEqual(view.getState());
  });

  it('recomputes live views from scratch on reset', () => {
    const replica = createReplica<Note>();
    replica.append(note('a', 1));
    replica.append(note('b', 2));
    const initial = vi.fn(texts.initial);
    const reduce = vi.fn(texts.reduce);
    const view = replica.view({ initial, reduce });
    const seen: (readonly string[])[] = [];
    view.subscribe((state) => seen.push(state));
    initial.mockClear();
    reduce.mockClear();

    replica.reset([note('c', 1)]);
    expect(initial).toHaveBeenCalledTimes(1);
    expect(reduce).toHaveBeenCalledTimes(1);
    expect(view.getState()).toEqual(['c']);

    replica.append(note('d', 2));
    expect(view.getState()).toEqual(['c', 'd']);
    expect(seen).toEqual([['c'], ['c', 'd']]);
  });

  it('notifies subscribers only when the reduced state reference changes', () => {
    const empty: readonly string[] = [];
    const replica = createReplica<Note>();
    const view = replica.view<readonly string[]>({
      initial: () => empty,
      reduce: (state, { event }) => (event.text === 'skip' ? state : [...state, event.text]),
    });
    const listener = vi.fn();
    view.subscribe(listener);

    replica.append(note('skip', 1));
    expect(listener).not.toHaveBeenCalled();
    replica.append(note('keep', 2));
    expect(listener).toHaveBeenCalledTimes(1);
    replica.reset([note('skip', 1)]);
    expect(listener).toHaveBeenCalledTimes(2);
    replica.reset([note('skip', 1)]);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('isolates listener and reducer failures across subscribers and views', () => {
    const errors: unknown[] = [];
    const replica = createReplica<Note>({
      onError: (error) => {
        errors.push(error);
        throw new Error('reporter failed');
      },
    });
    const healthy = replica.view(texts);
    const seen: (readonly string[])[] = [];
    const unsubscribeFailing = healthy.subscribe(() => {
      throw new Error('listener failed');
    });
    healthy.subscribe((state) => seen.push(state));

    const broken = replica.view<readonly string[]>({
      initial: () => [],
      reduce: (state, { event }) => {
        if (event.text === 'boom') throw new Error('boom');
        return [...state, event.text];
      },
    });
    const brokenListener = vi.fn();
    broken.subscribe(brokenListener);

    replica.append(note('a', 1));
    expect(seen).toEqual([['a']]);
    expect(broken.getState()).toEqual(['a']);
    expect(errors).toEqual([new Error('listener failed')]);
    unsubscribeFailing();

    replica.append(note('boom', 2));
    expect(errors).toEqual([new Error('listener failed'), new Error('boom')]);
    expect(broken.getState()).toEqual(['a']);
    expect(() => broken.subscribe(() => {})).toThrow('View is disposed');
    expect(seen).toEqual([['a'], ['a', 'boom']]);

    replica.append(note('b', 3));
    replica.reset([note('c', 1)]);
    expect(brokenListener).toHaveBeenCalledTimes(1);
    expect(healthy.getState()).toEqual(['c']);
    expect(errors).toHaveLength(2);
  });

  it('detaches disposed views from future appends and resets', () => {
    const replica = createReplica<Note>();
    replica.append(note('a', 1));
    const reduce = vi.fn(texts.reduce);
    const view = replica.view({ ...texts, reduce });
    const listener = vi.fn();
    view.subscribe(listener);
    reduce.mockClear();

    view.dispose();
    view.dispose();
    replica.append(note('b', 2));
    replica.reset([note('c', 1)]);
    expect(reduce).not.toHaveBeenCalled();
    expect(listener).not.toHaveBeenCalled();
    expect(view.getState()).toEqual(['a']);
    expect(() => view.subscribe(() => {})).toThrow('View is disposed');

    const next = replica.view(texts);
    expect(next.getState()).toEqual(['c']);
  });

  it('derives loop record state from replica entries through loopProjection', () => {
    const replica = createReplica<LoopRecord>();
    const message = createUserMessage('hi');
    const events: LoopRecord[] = [
      { type: 'system_prompt.settled', systemPrompt: 'system' },
      { type: 'turn.started', turnId: 0, trigger: 'normal', promptIds: [] },
      { type: 'message.appended', turnId: 0, source: 'normal', message },
      { type: 'turn.ended', turnId: 0, outcome: { type: 'done' }, promptIds: [] },
    ];
    replica.append({ seq: 1, time: 10, event: events[0]! });
    const view = replica.view(loopProjection());
    for (const [index, event] of events.slice(1).entries()) {
      replica.append({ seq: index + 2, time: (index + 2) * 10, event });
    }

    expect(view.getState()).toEqual(replay(loopProjection(), replica.entries()));
    expect(view.getState().profile.systemPrompt).toBe('system');
    expect(view.getState().messages).toEqual([message]);
    expect(view.getState().nextTurnId).toBe(1);
    expect(view.getState().turns).toEqual([{ turnId: 0, start: 2, end: 4, outcome: { type: 'done' } }]);
  });
});
