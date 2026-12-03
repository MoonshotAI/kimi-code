import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test';

import { LIVE_OUTPUT_INTERVAL_MS, LIVE_OUTPUT_MAX_CHARS, LiveToolOutput } from '../src/live-output';

describe('LiveToolOutput', () => {
  let shown: Array<readonly [string, string]>;
  let output: LiveToolOutput;

  beforeEach(() => {
    jest.useFakeTimers();
    shown = [];
    output = new LiveToolOutput((toolCallId, text) => {
      shown.push([toolCallId, text]);
    });
  });

  afterEach(() => {
    output.dispose();
    jest.useRealTimers();
  });

  it('shows the first output at once, then at most one update per interval with everything printed so far', () => {
    output.append('1:a', 0, 'one\n');
    expect(shown).toEqual([['1:a', 'one\n']]);

    output.append('1:a', 4, 'two\n');
    output.append('1:a', 8, 'three\n');
    jest.advanceTimersByTime(LIVE_OUTPUT_INTERVAL_MS - 1);
    expect(shown).toHaveLength(1);
    jest.advanceTimersByTime(1);
    expect(shown).toEqual([
      ['1:a', 'one\n'],
      ['1:a', 'one\ntwo\nthree\n'],
    ]);

    jest.advanceTimersByTime(LIVE_OUTPUT_INTERVAL_MS);
    expect(shown).toHaveLength(2);
    output.append('1:a', 14, 'four\n');
    expect(shown.at(-1)).toEqual(['1:a', 'one\ntwo\nthree\nfour\n']);
  });

  it('ignores a chunk that carries no text', () => {
    output.append('1:a', 0, '');
    expect(shown).toEqual([]);
  });

  it('keeps each call to its own output', () => {
    output.append('1:a', 0, 'from a\n');
    output.append('1:b', 0, 'from b\n');

    expect(shown).toEqual([
      ['1:a', 'from a\n'],
      ['1:b', 'from b\n'],
    ]);
  });

  it('keeps only the last characters of a long output and says it cut the start', () => {
    output.append('1:a', 0, 'x'.repeat(LIVE_OUTPUT_MAX_CHARS));
    output.append('1:a', LIVE_OUTPUT_MAX_CHARS, 'tail');
    jest.advanceTimersByTime(LIVE_OUTPUT_INTERVAL_MS);

    expect(shown.at(-1)?.[1]).toBe(`[…truncated]\n${'x'.repeat(LIVE_OUTPUT_MAX_CHARS - 4)}tail`);
  });

  it('counts offsets in bytes, not characters', () => {
    output.append('1:a', 0, 'hé\n');
    output.append('1:a', 4, 'next\n');
    jest.advanceTimersByTime(LIVE_OUTPUT_INTERVAL_MS);

    expect(shown.at(-1)).toEqual(['1:a', 'hé\nnext\n']);
  });

  it('drops a chunk that does not continue the output already shown', () => {
    output.append('1:a', 0, 'one\n');
    output.append('1:a', 9, 'gap\n');
    jest.advanceTimersByTime(LIVE_OUTPUT_INTERVAL_MS);
    expect(shown).toEqual([['1:a', 'one\n']]);

    output.append('1:a', 4, 'two\n');
    expect(shown).toEqual([
      ['1:a', 'one\n'],
      ['1:a', 'one\ntwo\n'],
    ]);
  });

  it('ignores a chunk that repeats output already shown', () => {
    output.append('1:a', 0, 'one\n');
    output.append('1:a', 0, 'one\n');
    jest.advanceTimersByTime(LIVE_OUTPUT_INTERVAL_MS);
    expect(shown).toEqual([['1:a', 'one\n']]);

    output.append('1:a', 4, 'two\n');
    expect(shown.at(-1)).toEqual(['1:a', 'one\ntwo\n']);
  });

  it('ignores output that does not start at the beginning of the call', () => {
    output.append('1:a', 5, 'late\n');
    expect(shown).toEqual([]);

    output.append('1:a', 0, 'start\n');
    expect(shown).toEqual([['1:a', 'start\n']]);
  });

  it('sends nothing more for a call once it ends, not even output still waiting to be sent', () => {
    output.append('1:a', 0, 'one\n');
    output.append('1:a', 4, 'two\n');
    output.end('1:a');
    jest.advanceTimersByTime(LIVE_OUTPUT_INTERVAL_MS);

    expect(shown).toEqual([['1:a', 'one\n']]);
  });

  it('drops the output still waiting for every call when disposed', () => {
    output.append('1:a', 0, 'one\n');
    output.append('1:a', 4, 'two\n');
    output.append('1:b', 0, 'other\n');
    output.append('1:b', 6, 'more\n');
    output.dispose();
    jest.advanceTimersByTime(LIVE_OUTPUT_INTERVAL_MS);

    expect(shown).toEqual([
      ['1:a', 'one\n'],
      ['1:b', 'other\n'],
    ]);
  });
});
