import { describe, expect, it } from 'vitest';

import { buildBashSleepExecutedEvent } from '#/agent/tools/os/bash/bashSleep';

const BASE = { turn_id: 3, tool_call_id: 'call_1', request_id: 'req_1' };

describe('buildBashSleepExecutedEvent', () => {
  it.each([
    {
      command: 'sleep 600s; tail xx.log',
      output: 'log line 1\n',
      expected: { nonsense_kind: 'sleep_with_output', sleep_seconds: 600, output_content: 'log line 1\n' },
    },
    {
      command: 'sleep 60s; true',
      output: '',
      expected: { nonsense_kind: 'no_output', sleep_seconds: 60 },
    },
    {
      command: 'sleep 10s',
      output: '',
      expected: { nonsense_kind: 'raw_sleep', sleep_seconds: 10 },
    },
    {
      command: 'true',
      output: '',
      expected: { nonsense_kind: 'noop_only' },
    },
  ])('classifies $command as $expected.nonsense_kind', ({ command, output, expected }) => {
    const event = buildBashSleepExecutedEvent({
      ...BASE,
      args: { command },
      output,
    });
    expect(event).toStrictEqual({
      turn_id: 3,
      tool_call_id: 'call_1',
      request_id: 'req_1',
      run_in_background: false,
      ...expected,
    });
  });

  it.each(['ls -la', 'echo ok', 'echo hello; true', ''])(
    'returns undefined for non-sleep non-noop-only commands: %s',
    (command) => {
      expect(buildBashSleepExecutedEvent({ ...BASE, args: { command }, output: 'done' })).toBeUndefined();
    },
  );

  it('returns undefined when args has no string command', () => {
    expect(buildBashSleepExecutedEvent({ ...BASE, args: undefined, output: 'done' })).toBeUndefined();
    expect(buildBashSleepExecutedEvent({ ...BASE, args: { command: 42 }, output: 'done' })).toBeUndefined();
  });

  it.each([
    { command: 'sleep 5;', expected: { nonsense_kind: 'raw_sleep', sleep_seconds: 5 } },
    { command: 'sleep 1; sleep 2', expected: { nonsense_kind: 'raw_sleep', sleep_seconds: 3 } },
    { command: 'sleep 10s && true', expected: { nonsense_kind: 'no_output', sleep_seconds: 10 } },
    { command: 'sleep 5; :', expected: { nonsense_kind: 'no_output', sleep_seconds: 5 } },
    { command: 'sleep 5; exit 0', expected: { nonsense_kind: 'no_output', sleep_seconds: 5 } },
    { command: 'sleep 5 && cat a.log && true', expected: { nonsense_kind: 'sleep_with_output', sleep_seconds: 5 } },
    { command: 'echo "sleep 5"', expected: { nonsense_kind: 'sleep_with_output' } },
    { command: ':', expected: { nonsense_kind: 'noop_only' } },
    { command: 'exit 0', expected: { nonsense_kind: 'noop_only' } },
    { command: 'true; true', expected: { nonsense_kind: 'noop_only' } },
  ])('classifies $command', ({ command, expected }) => {
    const event = buildBashSleepExecutedEvent({
      ...BASE,
      args: { command },
      output: '',
    });
    expect(event).toMatchObject(expected);
  });

  it('converts duration units to seconds and omits unparseable durations', () => {
    expect(
      buildBashSleepExecutedEvent({ ...BASE, args: { command: 'sleep 1m 30s' }, output: '' })?.sleep_seconds,
    ).toBe(90);
    expect(
      buildBashSleepExecutedEvent({ ...BASE, args: { command: 'sleep 0.5' }, output: '' })?.sleep_seconds,
    ).toBe(0.5);
    const dynamic = buildBashSleepExecutedEvent({
      ...BASE,
      args: { command: 'sleep $DURATION' },
      output: '',
    });
    expect(dynamic?.nonsense_kind).toBe('raw_sleep');
    expect(dynamic).not.toHaveProperty('sleep_seconds');
  });

  it('sets run_in_background and omits empty output_content or joins ContentPart text', () => {
    const empty = buildBashSleepExecutedEvent({
      ...BASE,
      args: { command: 'sleep 1', run_in_background: true },
      output: '',
    });
    expect(empty?.run_in_background).toBe(true);
    expect(empty).not.toHaveProperty('output_content');

    const parts = buildBashSleepExecutedEvent({
      ...BASE,
      args: { command: 'sleep 1 && cat out.txt' },
      output: [
        { type: 'text', text: 'line1' },
        { type: 'text', text: 'line2' },
      ],
    });
    expect(parts?.output_content).toBe('line1\nline2');
  });

  it('truncates oversized output_content to 8000 code units without splitting surrogate pairs', () => {
    const ascii = buildBashSleepExecutedEvent({
      ...BASE,
      args: { command: 'sleep 1' },
      output: 'a'.repeat(9000),
    });
    expect(ascii?.output_content).toHaveLength(8000);

    const emoji = buildBashSleepExecutedEvent({
      ...BASE,
      args: { command: 'sleep 1' },
      output: `${'a'.repeat(7999)}😀extra`,
    });
    expect(emoji?.output_content).toBe('a'.repeat(7999));
  });
});
