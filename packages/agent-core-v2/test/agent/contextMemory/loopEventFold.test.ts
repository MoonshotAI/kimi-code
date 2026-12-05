import { describe, expect, it } from 'bun:test';

import {
  foldAppendMessage,
  foldLoopEvent,
  type LoopRecordedEvent,
} from '#/agent/contextMemory/loopEventFold';
import type { ContextMessage } from '#/agent/contextMemory/types';

function toolCallEvent(id: string, callIndex?: number): LoopRecordedEvent {
  return {
    type: 'tool.call',
    stepUuid: 's1',
    toolCallId: id,
    name: 'Bash',
    args: { command: id },
    ...(callIndex === undefined ? {} : { callIndex }),
  };
}

function toolResultEvent(id: string): LoopRecordedEvent {
  return { type: 'tool.result', toolCallId: id, result: { output: `${id} output` } };
}

function foldStep(events: readonly LoopRecordedEvent[]): readonly ContextMessage[] {
  const all: LoopRecordedEvent[] = [{ type: 'step.begin', uuid: 's1' }, ...events, { type: 'step.end', uuid: 's1' }];
  let next: readonly ContextMessage[] = [];
  for (const event of all) next = foldLoopEvent(next, event);
  return next;
}

function assistantOf(messages: readonly ContextMessage[]) {
  const assistant = messages[0];
  if (assistant?.role !== 'assistant') throw new Error('expected assistant message');
  return assistant;
}

function callIdsOf(events: readonly LoopRecordedEvent[]): readonly string[] {
  return assistantOf(foldStep(events)).toolCalls.map((call) => call.id);
}

function resultIdsOf(events: readonly LoopRecordedEvent[]): readonly (string | undefined)[] {
  return foldStep(events)
    .filter((message) => message.role === 'tool')
    .map((message) => (message.role === 'tool' ? message.toolCallId : undefined));
}

describe('loop-event fold parity', () => {
  function appendAll(
    state: readonly ContextMessage[],
    messages: readonly ContextMessage[],
  ): readonly ContextMessage[] {
    let next = state;
    for (const message of messages) {
      next = foldAppendMessage(next, message);
    }
    return next;
  }

  function foldAll(
    state: readonly ContextMessage[],
    events: readonly LoopRecordedEvent[],
  ): readonly ContextMessage[] {
    let next = state;
    for (const event of events) {
      next = foldLoopEvent(next, event);
    }
    return next;
  }

  function comparable(messages: readonly ContextMessage[]): unknown {
    return messages.map((m) => ({
      role: m.role,
      content: m.content,
      toolCalls: m.toolCalls,
      toolCallId: m.toolCallId,
      isError: m.isError,
      note: m.note,
      durationMs: m.durationMs,
    }));
  }

  it('keeps the recorded timing of each folded content part', () => {
    const folded = foldAll(
      [],
      [
        { type: 'step.begin', uuid: 's1' },
        {
          type: 'content.part',
          stepUuid: 's1',
          part: { type: 'think', think: 'plan' },
          startedAt: 1_000,
          durationMs: 1_500,
        },
        {
          type: 'content.part',
          stepUuid: 's1',
          part: { type: 'text', text: 'answer' },
        },
        { type: 'step.end', uuid: 's1' },
      ],
    );

    expect(folded[0]?.contentTimings).toEqual([{ startedAt: 1_000, durationMs: 1_500 }, undefined]);
  });

  it('folds a text + tool-call + tool-result step into the append_message shape', () => {
    const baseline = comparable(
      appendAll(
        [],
        [
          {
            role: 'assistant',
            content: [{ type: 'text', text: 'I will call.' }],
            toolCalls: [{ type: 'function', id: 'c1', name: 'Bash', arguments: '{"q":"moon"}' }],
          },
          {
            role: 'tool',
            content: [{ type: 'text', text: 'lookup result' }],
            toolCalls: [],
            toolCallId: 'c1',
            isError: false,
            durationMs: 42,
          },
          {
            role: 'assistant',
            content: [],
            toolCalls: [{ type: 'function', id: 'c2', name: 'Lookup', arguments: '{"q":"mars"}' }],
          },
          {
            role: 'tool',
            content: [{ type: 'text', text: 'other result' }],
            toolCalls: [],
            toolCallId: 'c2',
            isError: false,
          },
        ],
      ),
    );

    const folded = comparable(
      foldAll(
        [],
        [
          { type: 'step.begin', uuid: 's1' },
          {
            type: 'content.part',
            stepUuid: 's1',
            part: { type: 'text', text: 'I will call.' },
          },
          {
            type: 'tool.call',
            stepUuid: 's1',
            toolCallId: 'c1',
            name: 'Bash',
            args: { q: 'moon' },
          },
          {
            type: 'tool.result',
            toolCallId: 'c1',
            result: { output: 'lookup result', isError: false, durationMs: 42 },
          },
          { type: 'step.end', uuid: 's1' },
          { type: 'step.begin', uuid: 's2' },
          {
            type: 'tool.call',
            stepUuid: 's2',
            toolCallId: 'c2',
            name: 'Lookup',
            args: { q: 'mars' },
          },
          {
            type: 'tool.result',
            toolCallId: 'c2',
            result: { output: 'other result', isError: false, durationMs: 7 },
          },
          { type: 'step.end', uuid: 's2' },
        ],
      ),
    );

    expect(folded).toEqual(baseline);
  });

  it('keeps block indexes on content parts and tool calls', () => {
    const folded = foldAll(
      [],
      [
        { type: 'step.begin', uuid: 's1' },
        {
          type: 'content.part',
          stepUuid: 's1',
          part: { type: 'think', think: 'first', encrypted: 'signature-1', blockIndex: 0 },
        },
        {
          type: 'tool.call',
          stepUuid: 's1',
          toolCallId: 'c1',
          name: 'Bash',
          args: {},
          blockIndex: 1,
        },
        {
          type: 'content.part',
          stepUuid: 's1',
          part: { type: 'think', think: 'second', encrypted: 'signature-2', blockIndex: 2 },
        },
        { type: 'tool.result', toolCallId: 'c1', result: { output: 'ok' } },
        { type: 'step.end', uuid: 's1' },
      ],
    );

    expect(folded[0]?.content).toEqual([
      { type: 'think', think: 'first', encrypted: 'signature-1', blockIndex: 0 },
      { type: 'think', think: 'second', encrypted: 'signature-2', blockIndex: 2 },
    ]);
    expect(folded[0]?.toolCalls).toEqual([
      { type: 'function', id: 'c1', name: 'Bash', arguments: '{}', blockIndex: 1 },
    ]);
  });

  it('puts the tool calls of a step back in the order the model sent them, whatever order they were recorded in', () => {
    expect(callIdsOf([toolCallEvent('b', 1), toolCallEvent('c', 2), toolCallEvent('a', 0)])).toEqual(['a', 'b', 'c']);
    expect(callIdsOf([toolCallEvent('b'), toolCallEvent('c'), toolCallEvent('a')])).toEqual(['b', 'c', 'a']);
  });

  it('puts the tool results of a step in the order of its calls, and closes a call without a result in its place', () => {
    expect(
      resultIdsOf([toolCallEvent('b', 1), toolResultEvent('b'), toolCallEvent('a', 0), toolCallEvent('c', 2), toolResultEvent('a')]),
    ).toEqual(['a', 'b', 'c']);
    expect(resultIdsOf([toolCallEvent('b'), toolResultEvent('b'), toolCallEvent('a'), toolResultEvent('a')])).toEqual(['b', 'a']);
  });

  it('rebuilds tool call arguments byte-for-byte from argsRaw', () => {
    const raw = '{ "q":  "moon", "limit": 1e3, "big": 9007199254740993, "esc": "\\u0041", "q": "dup" }';
    const folded = foldAll([], [
      { type: 'step.begin', uuid: 's1' },
      {
        type: 'tool.call',
        stepUuid: 's1',
        toolCallId: 'c1',
        name: 'Bash',
        args: { q: 'dup', limit: 1000, big: 9007199254740992, esc: 'A' },
        argsRaw: raw,
      },
      { type: 'tool.result', toolCallId: 'c1', result: { output: 'ok' } },
      { type: 'step.end', uuid: 's1' },
    ]);
    const assistant = assistantOf(folded);
    expect(assistant.toolCalls[0]?.arguments).toBe(raw);
  });

  it('keeps invalid or empty raw arguments unencoded instead of double-encoding them', () => {
    const folded = foldAll([], [
      { type: 'step.begin', uuid: 's1' },
      {
        type: 'tool.call',
        stepUuid: 's1',
        toolCallId: 'c1',
        name: 'Bash',
        args: '{"command": "ls"',
        argsRaw: '{"command": "ls"',
      },
      { type: 'tool.call', stepUuid: 's1', toolCallId: 'c2', name: 'Bash', args: '', argsRaw: '' },
      { type: 'step.end', uuid: 's1' },
    ]);
    const assistant = assistantOf(folded);
    expect(assistant.toolCalls.map((call) => call.arguments)).toEqual(['{"command": "ls"', '']);
  });

  it('rebuilds arguments from parsed args for legacy records without argsRaw', () => {
    const folded = foldAll([], [
      { type: 'step.begin', uuid: 's1' },
      { type: 'tool.call', stepUuid: 's1', toolCallId: 'c1', name: 'Bash', args: { q: 'moon' } },
      { type: 'tool.call', stepUuid: 's1', toolCallId: 'c2', name: 'Bash' },
      { type: 'step.end', uuid: 's1' },
    ]);
    const assistant = assistantOf(folded);
    expect(assistant.toolCalls.map((call) => call.arguments)).toEqual(['{"q":"moon"}', null]);
  });

  it('folds an errored tool result into the append_message shape', () => {
    const baseline = comparable(
      appendAll(
        [],
        [
          {
            role: 'assistant',
            content: [],
            toolCalls: [{ type: 'function', id: 'c2', name: 'Bash', arguments: '{}' }],
          },
          {
            role: 'tool',
            content: [{ type: 'text', text: 'boom' }],
            toolCalls: [],
            toolCallId: 'c2',
            isError: true,
          },
        ],
      ),
    );

    const folded = comparable(
      foldAll(
        [],
        [
          { type: 'step.begin', uuid: 's2' },
          {
            type: 'tool.call',
            stepUuid: 's2',
            toolCallId: 'c2',
            name: 'Bash',
            args: {},
          },
          {
            type: 'tool.result',
            toolCallId: 'c2',
            result: { output: 'boom', isError: true },
          },
          { type: 'step.end', uuid: 's2' },
        ],
      ),
    );

    expect(folded).toEqual(baseline);
  });

  function shapes(messages: readonly ContextMessage[]) {
    return messages.map((m) => ({
      role: m.role,
      content: m.content,
      toolCalls: m.toolCalls,
      toolCallId: m.toolCallId,
      isError: m.isError,
      partial: m.partial,
    }));
  }

  it('drops an empty partial assistant left by a failed attempt when the retry begins', () => {
    const folded = foldAll(
      [],
      [
        { type: 'step.begin', uuid: 's1' },
        { type: 'step.begin', uuid: 's2' },
        {
          type: 'content.part',
          stepUuid: 's2',
          part: { type: 'text', text: 'recovered' },
        },
        { type: 'step.end', uuid: 's2' },
      ],
    );

    expect(shapes(folded)).toEqual([
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'recovered' }],
        toolCalls: [],
        toolCallId: undefined,
        isError: undefined,
        partial: undefined,
      },
    ]);
  });

  it('seals a failed attempt’s partial assistant and closes its tool exchange on the next step.begin', () => {
    const folded = foldAll(
      [],
      [
        { type: 'step.begin', uuid: 's1' },
        {
          type: 'content.part',
          stepUuid: 's1',
          part: { type: 'text', text: 'half' },
        },
        {
          type: 'tool.call',
          stepUuid: 's1',
          toolCallId: 'c1',
          name: 'Bash',
          args: {},
        },
        { type: 'step.begin', uuid: 's2' },
      ],
    );

    expect(shapes(folded)).toEqual([
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'half' }],
        toolCalls: [{ type: 'function', id: 'c1', name: 'Bash', arguments: '{}' }],
        toolCallId: undefined,
        isError: undefined,
        partial: undefined,
      },
      {
        role: 'tool',
        content: expect.any(Array),
        toolCalls: [],
        toolCallId: 'c1',
        isError: true,
        partial: undefined,
      },
      {
        role: 'assistant',
        content: [],
        toolCalls: [],
        toolCallId: undefined,
        isError: undefined,
        partial: true,
      },
    ]);
  });

  it('drops an assistant that produced no output at step.end', () => {
    const folded = foldAll(
      [],
      [
        { type: 'step.begin', uuid: 's1' },
        { type: 'step.end', uuid: 's1' },
      ],
    );

    expect(folded).toEqual([]);
  });

  it('keeps the open assistant untouched when step.end reports an interruption', () => {
    const folded = foldAll(
      [],
      [
        { type: 'step.begin', uuid: 's1' },
        {
          type: 'content.part',
          stepUuid: 's1',
          part: { type: 'text', text: 'partial' },
        },
        { type: 'step.end', uuid: 's1', finishReason: 'interrupted' },
      ],
    );

    expect(shapes(folded)).toEqual([
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'partial' }],
        toolCalls: [],
        toolCallId: undefined,
        isError: undefined,
        partial: true,
      },
    ]);
  });

  it('settles a failed step at the next step.begin as before', () => {
    const folded = foldAll(
      [],
      [
        { type: 'step.begin', uuid: 's1' },
        { type: 'step.end', uuid: 's1', finishReason: 'error' },
        { type: 'step.begin', uuid: 's2' },
        {
          type: 'content.part',
          stepUuid: 's2',
          part: { type: 'text', text: 'recovered' },
        },
        { type: 'step.end', uuid: 's2' },
      ],
    );

    expect(shapes(folded)).toEqual([
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'recovered' }],
        toolCalls: [],
        toolCallId: undefined,
        isError: undefined,
        partial: undefined,
      },
    ]);
  });

  it('drops an assistant whose only recorded part is an empty thinking block at step.end', () => {
    const folded = foldAll(
      [],
      [
        { type: 'step.begin', uuid: 's1' },
        {
          type: 'content.part',
          stepUuid: 's1',
          part: { type: 'think', think: '' },
        },
        { type: 'step.end', uuid: 's1' },
      ],
    );

    expect(folded).toEqual([]);
  });

  it('drops a vacuous partial assistant left by a failed attempt when the retry begins', () => {
    const folded = foldAll(
      [],
      [
        { type: 'step.begin', uuid: 's1' },
        {
          type: 'content.part',
          stepUuid: 's1',
          part: { type: 'think', think: '   ' },
        },
        { type: 'step.begin', uuid: 's2' },
        {
          type: 'content.part',
          stepUuid: 's2',
          part: { type: 'text', text: 'recovered' },
        },
        { type: 'step.end', uuid: 's2' },
      ],
    );

    expect(shapes(folded)).toEqual([
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'recovered' }],
        toolCalls: [],
        toolCallId: undefined,
        isError: undefined,
        partial: undefined,
      },
    ]);
  });

  it('seals a step whose thinking block has real content', () => {
    const folded = foldAll(
      [],
      [
        { type: 'step.begin', uuid: 's1' },
        {
          type: 'content.part',
          stepUuid: 's1',
          part: { type: 'think', think: 'real reasoning' },
        },
        { type: 'step.end', uuid: 's1' },
      ],
    );

    expect(folded.at(-1)?.content).toEqual([{ type: 'think', think: 'real reasoning' }]);
  });

  it('seals a step whose empty thinking block carries a provider signature', () => {
    const folded = foldAll(
      [],
      [
        { type: 'step.begin', uuid: 's1' },
        {
          type: 'content.part',
          stepUuid: 's1',
          part: { type: 'think', think: '', encrypted: 'sig' },
        },
        { type: 'step.end', uuid: 's1' },
      ],
    );

    expect(folded.at(-1)?.content).toEqual([{ type: 'think', think: '', encrypted: 'sig' }]);
  });

  it('seals a step that pairs an empty thinking block with real text', () => {
    const folded = foldAll(
      [],
      [
        { type: 'step.begin', uuid: 's1' },
        {
          type: 'content.part',
          stepUuid: 's1',
          part: { type: 'think', think: '' },
        },
        {
          type: 'content.part',
          stepUuid: 's1',
          part: { type: 'text', text: 'answer' },
        },
        { type: 'step.end', uuid: 's1' },
      ],
    );

    expect(folded.at(-1)?.content).toEqual([
      { type: 'think', think: '' },
      { type: 'text', text: 'answer' },
    ]);
  });

  it('seals an assistant with tool calls even when its thinking block is empty', () => {
    const folded = foldAll(
      [],
      [
        { type: 'step.begin', uuid: 's1' },
        {
          type: 'content.part',
          stepUuid: 's1',
          part: { type: 'think', think: '' },
        },
        {
          type: 'tool.call',
          stepUuid: 's1',
          toolCallId: 'c1',
          name: 'Lookup',
          args: {},
        },
        { type: 'step.end', uuid: 's1' },
      ],
    );

    expect(shapes(folded)).toEqual([
      {
        role: 'assistant',
        content: [{ type: 'think', think: '' }],
        toolCalls: [{ type: 'function', id: 'c1', name: 'Lookup', arguments: '{}' }],
        toolCallId: undefined,
        isError: undefined,
        partial: undefined,
      },
      {
        role: 'tool',
        content: expect.any(Array),
        toolCalls: [],
        toolCallId: 'c1',
        isError: true,
        partial: undefined,
      },
    ]);
  });

  it('folds a tool-result note as structured model-only metadata', () => {
    const baseline = comparable(
      appendAll(
        [],
        [
          {
            role: 'assistant',
            content: [],
            toolCalls: [{ type: 'function', id: 'c3', name: 'Screenshot', arguments: '{}' }],
          },
          {
            role: 'tool',
            content: [{ type: 'text', text: 'result text' }],
            toolCalls: [],
            toolCallId: 'c3',
            isError: false,
            note: '<system>Image compressed.</system>',
          },
        ],
      ),
    );

    const folded = comparable(
      foldAll(
        [],
        [
          { type: 'step.begin', uuid: 's3' },
          {
            type: 'tool.call',
            stepUuid: 's3',
            toolCallId: 'c3',
            name: 'Screenshot',
            args: {},
          },
          {
            type: 'tool.result',
            toolCallId: 'c3',
            result: {
              output: 'result text',
              isError: false,
              note: '<system>Image compressed.</system>',
            },
          },
          { type: 'step.end', uuid: 's3' },
        ],
      ),
    );

    expect(folded).toEqual(baseline);
  });

  it('matches immutable output while reusing the state array in mutable mode', () => {
    const user: ContextMessage = {
      role: 'user',
      content: [{ type: 'text', text: 'go' }],
      toolCalls: [],
    };
    let actual = foldAppendMessage([], user, true);
    let expected = foldAppendMessage([], user);
    const restored = actual;
    const events: LoopRecordedEvent[] = [
      { type: 'step.begin', uuid: 's1' },
      { type: 'content.part', stepUuid: 's1', part: { type: 'text', text: 'first' } },
      { type: 'tool.call', stepUuid: 's1', toolCallId: 'c1', name: 'Bash', args: {} },
      { type: 'tool.result', toolCallId: 'c1', result: { output: 'done' } },
      { type: 'step.end', uuid: 's1' },
      { type: 'step.begin', uuid: 's2' },
      { type: 'step.begin', uuid: 's3' },
      { type: 'content.part', stepUuid: 's3', part: { type: 'text', text: 'last' } },
      { type: 'step.end', uuid: 's3' },
    ];
    for (const event of events) {
      actual = foldLoopEvent(actual, event, true);
      expected = foldLoopEvent(expected, event);
      expect(actual).toBe(restored);
      expect(actual).toEqual(expected);
    }
  });

  it('preserves deferred messages when mutable replay switches to live folding', () => {
    const events: LoopRecordedEvent[] = [
      { type: 'step.begin', uuid: 's1' },
      { type: 'tool.call', stepUuid: 's1', toolCallId: 'c1', name: 'Bash', args: {} },
    ];
    let actual: readonly ContextMessage[] = [];
    let expected: readonly ContextMessage[] = [];
    for (const event of events) {
      actual = foldLoopEvent(actual, event, true);
      expected = foldLoopEvent(expected, event);
    }
    const deferred: ContextMessage = {
      role: 'user',
      content: [{ type: 'text', text: 'deferred' }],
      toolCalls: [],
    };
    actual = foldAppendMessage(actual, deferred, true);
    expected = foldAppendMessage(expected, deferred);
    expect(actual).toEqual(expected);

    for (const event of [
      { type: 'tool.result', toolCallId: 'c1', result: { output: 'done' } },
      { type: 'step.end', uuid: 's1' },
    ] as const) {
      actual = foldLoopEvent(actual, event, false);
      expected = foldLoopEvent(expected, event);
      expect(actual).toEqual(expected);
    }
    expect(actual.map((message) => message.role)).toEqual(['assistant', 'tool', 'user']);
  });
});
