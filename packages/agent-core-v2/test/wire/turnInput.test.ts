import { describe, expect, it, vi } from 'vitest';

import type { WireRecord } from '#/wire/record';
import { markWireTurnClockOnly, matchWireTurnInputRecords } from '#/wire/turnInput';

describe('matchWireTurnInputRecords with all user messages', () => {
  it('matches prompt ids across different origin kinds before falling back to kind', () => {
    const records = [
      {
        type: 'turn.prompt',
        input: 'prompt text',
        promptId: 'p-1',
        origin: { kind: 'user' },
      },
      {
        type: 'context.append_message',
        message: {
          role: 'user',
          id: 'p-1',
          content: 'different text',
          origin: { kind: 'cron_job' },
        },
      },
    ] as unknown as WireRecord[];

    expect(matchWireTurnInputRecords(records, true)).toEqual([
      {
        appendIndex: 1,
        inputIndex: 0,
        visibleTurnIndex: 0,
        turnId: expect.any(Number),
      },
    ]);
  });

  it('excludes clock-only prompts and falls back to kind match when content differs', () => {
    const clockOnly = markWireTurnClockOnly({
      type: 'turn.prompt',
      input: 'clock only',
      origin: { kind: 'user' },
      turnId: 99,
    } as WireRecord);
    const realPrompt = {
      type: 'turn.prompt',
      input: 'real input',
      origin: { kind: 'user' },
    } as WireRecord;
    const append = {
      type: 'context.append_message',
      message: { role: 'user', content: 'wrapped input', origin: { kind: 'user' } },
    } as WireRecord;

    expect(matchWireTurnInputRecords([clockOnly, realPrompt, append], true)).toEqual([
      {
        appendIndex: 2,
        inputIndex: 1,
        visibleTurnIndex: 0,
        turnId: expect.any(Number),
      },
    ]);
  });

  it('allows turn.steer inputs after the append index but not later turn.prompt inputs', () => {
    const append = {
      type: 'context.append_message',
      message: { role: 'user', content: 'hello', origin: { kind: 'user' } },
    } as WireRecord;
    const promptAfter = {
      type: 'turn.prompt',
      input: 'prompt later',
      origin: { kind: 'user' },
    } as WireRecord;
    const steerAfter = {
      type: 'turn.steer',
      input: 'steer after',
      origin: { kind: 'user' },
    } as WireRecord;

    expect(matchWireTurnInputRecords([append, promptAfter, steerAfter], true)[0]).toMatchObject({
      inputIndex: 2,
    });
  });

  it('leaves non-user message appends out of matches', () => {
    const records = [
      { type: 'turn.prompt', input: 'hello', origin: { kind: 'user' } },
      { type: 'context.append_message', message: { role: 'assistant', content: 'reply' } },
    ] as unknown as WireRecord[];

    expect(matchWireTurnInputRecords(records, true)).toEqual([]);
  });

  it('uses a linear JSON.stringify budget on large cron histories with wrapped append content', () => {
    const count = 2_000;
    const records: WireRecord[] = [];
    for (let i = 0; i < count; i += 1) {
      records.push({
        type: 'turn.prompt',
        input: `watch ${String(i)}`,
        origin: { kind: 'cron_job' },
      } as WireRecord);
    }
    for (let i = 0; i < count; i += 1) {
      records.push({
        type: 'context.append_message',
        message: { role: 'user', content: `wrapped ${String(i)}`, origin: { kind: 'cron_job' } },
      } as WireRecord);
    }

    const spy = vi.spyOn(JSON, 'stringify');
    let stringifyCalls = -1;
    let result: ReturnType<typeof matchWireTurnInputRecords>;
    try {
      const callsBefore = spy.mock.calls.length;
      result = matchWireTurnInputRecords(records, true);
      stringifyCalls = spy.mock.calls.length - callsBefore;
    } finally {
      spy.mockRestore();
    }

    expect(stringifyCalls).toBeGreaterThanOrEqual(count);
    expect(stringifyCalls).toBeLessThanOrEqual(count * 2);
    expect(result).toHaveLength(count);
    expect(result.map((m) => m.inputIndex)).toEqual(
      Array.from({ length: count }, (_, i) => i),
    );
  });
});
