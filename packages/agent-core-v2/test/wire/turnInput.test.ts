import { describe, expect, it, spyOn } from 'bun:test';

import { matchWireTurnInputRecords } from '#/wire/turnInput';
import type { WireRecord } from '#/wire/record';

function prompt(index: number, overrides: Record<string, unknown> = {}): WireRecord {
  return {
    type: 'turn.prompt',
    input: [{ type: 'text', text: `prompt ${index}` }],
    origin: { kind: 'user' },
    ...overrides,
  } as unknown as WireRecord;
}

function append(index: number, overrides: Record<string, unknown> = {}): WireRecord {
  return {
    type: 'context.append_message',
    message: {
      role: 'user',
      content: [{ type: 'text', text: `prompt ${index}` }],
      origin: { kind: 'user' },
    },
    ...overrides,
  } as unknown as WireRecord;
}

describe('matchWireTurnInputRecords', () => {
  it('matches by content, keeps prompt ordering, and consumes each input once', () => {
    const records: WireRecord[] = [
      prompt(0),
      append(0),
      prompt(1),
      { type: 'wire.test.other', time: 1 } as unknown as WireRecord,
      append(1),
      append(9),
    ];

    expect(matchWireTurnInputRecords(records)).toEqual([
      { appendIndex: 1, inputIndex: 0, visibleTurnIndex: 0, turnId: 0 },
      { appendIndex: 4, inputIndex: 2, visibleTurnIndex: 1, turnId: 1 },
      { appendIndex: 5, inputIndex: undefined, visibleTurnIndex: 2, turnId: undefined },
    ]);
  });

  it('falls back to an id match when no input matches by content', () => {
    const records: WireRecord[] = [
      prompt(0),
      prompt(1, { promptId: 'msg-1' }),
      append(0, {
        message: {
          role: 'user',
          id: 'msg-1',
          content: [{ type: 'text', text: 'unmatched' }],
          origin: { kind: 'user' },
        },
      }),
    ];

    expect(matchWireTurnInputRecords(records)[0]?.inputIndex).toBe(1);
  });

  it('does not serialize every input for every append', () => {
    const count = 200;
    const records: WireRecord[] = [];
    for (let index = 0; index < count; index += 1) records.push(prompt(index));
    for (let index = 0; index < count; index += 1) records.push(append(index + count));

    const stringify = spyOn(JSON, 'stringify');
    try {
      const matches = matchWireTurnInputRecords(records);
      expect(matches).toHaveLength(count);
      expect(matches.every((match) => match.inputIndex !== undefined)).toBe(true);
      expect(stringify.mock.calls.length).toBeLessThanOrEqual(count * 3);
    } finally {
      stringify.mockRestore();
    }
  });
});
