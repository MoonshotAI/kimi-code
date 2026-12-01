import { describe, expect, it, spyOn } from 'bun:test';

import type { TranscriptTurn } from '#/model/turn';
import { TranscriptDocument } from '#/ops/apply';
import type { AppendOp } from '#/ops/operation';

function makeTurn(ordinal: number): TranscriptTurn {
  const turnId = `t${String(ordinal)}`;
  const stepId = `${turnId}.0`;
  return {
    kind: 'turn',
    turnId,
    ordinal,
    state: 'running',
    origin: { kind: 'user' },
    steps: [
      {
        kind: 'step',
        stepId,
        turnId,
        ordinal: 0,
        state: 'running',
        frames: [{ kind: 'text', frameId: `${stepId}.f0`, role: 'assistant', text: 'hello' }],
      },
    ],
  };
}

function appendTo(turnId: string, offset: number, text: string): AppendOp {
  return {
    op: 'append',
    target: { type: 'frame', turnId, stepId: `${turnId}.0`, frameId: `${turnId}.0.f0` },
    offset,
    text,
  };
}

describe('TranscriptDocument items cache', () => {
  it('reads a streamed append without re-deriving every entry from the id map', () => {
    const turns = Array.from({ length: 200 }, (_, index) => makeTurn(index));
    const doc = new TranscriptDocument({
      items: turns,
      tasks: [],
      interactions: [],
      attachments: [],
    });

    expect(doc.apply(appendTo('t5', 5, ' world')).changed).toBe(true);

    const getSpy = spyOn(Map.prototype, 'get');
    try {
      const items = doc.items;
      expect(items).toHaveLength(200);
      expect(getSpy.mock.calls).toHaveLength(0);
    } finally {
      getSpy.mockRestore();
    }

    expect(doc.getTurn('t5')?.steps[0]?.frames[0]).toMatchObject({ text: 'hello world' });
  });

  it('keeps handed-out item arrays immutable across changes', () => {
    const turns = Array.from({ length: 10 }, (_, index) => makeTurn(index));
    const doc = new TranscriptDocument({
      items: turns,
      tasks: [],
      interactions: [],
      attachments: [],
    });

    const before = doc.items;
    expect(doc.apply(appendTo('t3', 5, '!')).changed).toBe(true);
    const after = doc.items;

    expect(after).not.toBe(before);
    expect(before[3]).toBe(turns[3]);
    expect(after[3]).not.toBe(turns[3]);
    expect(after[0]).toBe(turns[0]);
    expect(after).toHaveLength(10);
  });
});
