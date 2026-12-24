import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LIVE_ARGS_INTERVAL_MS, LIVE_ARGS_UNTHROTTLED_CHARS, LiveToolArgs } from '../src/live-args';

describe('LiveToolArgs', () => {
  let shown: string[];
  let args: LiveToolArgs;
  const show = (id: string, length: number): void => {
    args.showArgs(id, length, () => shown.push(`${id}@${length}`));
  };

  beforeEach(() => {
    vi.useFakeTimers();
    shown = [];
    args = new LiveToolArgs();
  });

  afterEach(() => {
    args.dispose();
    vi.useRealTimers();
  });

  it('shows every step of short arguments', () => {
    show('a', 1);
    show('a', 2);
    show('a', LIVE_ARGS_UNTHROTTLED_CHARS);
    expect(shown).toEqual(['a@1', 'a@2', `a@${LIVE_ARGS_UNTHROTTLED_CHARS}`]);
  });

  it('shows only the latest state of long arguments, once per interval', () => {
    show('a', 1000);
    show('a', 1001);
    show('a', 1002);
    expect(shown).toEqual(['a@1000']);
    vi.advanceTimersByTime(LIVE_ARGS_INTERVAL_MS);
    expect(shown).toEqual(['a@1000', 'a@1002']);
    vi.advanceTimersByTime(LIVE_ARGS_INTERVAL_MS * 2);
    expect(shown).toHaveLength(2);
  });

  it('shows what it still holds when the arguments are complete, and nothing after a call is dropped', () => {
    show('a', 1000);
    show('a', 1001);
    show('b', 1000);
    show('b', 1001);
    args.end('a');
    args.drop('b');
    vi.advanceTimersByTime(LIVE_ARGS_INTERVAL_MS);
    expect(shown).toEqual(['a@1000', 'b@1000', 'a@1001']);
  });
});
