import { describe, expect, it } from 'vitest';

import {
  foldAppendMessage,
  foldLoopEvent,
  type LoopRecordedEvent,
} from '#/agent/contextMemory/loopEventFold';
import type { ContextMessage, PromptOrigin } from '#/agent/contextMemory/types';
import { applyContextCompactionRecord } from '#/features/compaction/compactionRecord';
import type { WireRecord } from '#/wire/record';

describe('loop-event fold parity', () => {
  function appendAll(
    state: readonly ContextMessage[],
    messages: readonly ContextMessage[],
  ): readonly ContextMessage[] {
    let next = state;
    for (const message of messages) {
      next = foldAppendMessage(next, message, true);
    }
    return next;
  }

  function foldAll(
    state: readonly ContextMessage[],
    events: readonly LoopRecordedEvent[],
  ): readonly ContextMessage[] {
    let next = state;
    for (const event of events) {
      next = foldLoopEvent(next, event, true);
    }
    return next;
  }

  function comparable(messages: readonly ContextMessage[]): unknown {
    return messages.map((m) => ({
      role: m.role,
      content: m.content,
      toolCalls: m.role === 'assistant' ? m.toolCalls : undefined,
      toolCallId: m.role === 'tool' ? m.toolCallId : undefined,
      isError: m.isError,
      note: m.note,
      durationMs: m.durationMs,
    }));
  }

  it('folds a text + tool-call + tool-result step into the append_message shape', () => {
    const baseline = comparable(
      appendAll([], [
        {
          role: 'assistant',
          content: [{ type: 'text', text: 'I will call.' }],
          toolCalls: [{ type: 'function', id: 'c1', name: 'Bash', arguments: '{"q":"moon"}' }],
        },
        {
          role: 'tool',
          content: [{ type: 'text', text: 'lookup result' }],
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
          toolCallId: 'c2',
          isError: false,
          durationMs: 7,
        },
      ]),
    );

    const folded = comparable(
      foldAll([], [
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
      ]),
    );

    expect(folded).toEqual(baseline);
  });

  it('attaches step.end usage and timing to the sealed assistant message', () => {
    const result = foldAll(foldAppendMessage([], { role: 'user', content: [{ type: 'text', text: 'u1' }] }, true), [
      { type: 'step.begin', uuid: 'st1' },
      { type: 'content.part', stepUuid: 'st1', part: { type: 'text', text: 'a1' } },
      {
        type: 'step.end',
        uuid: 'st1',
        usage: { inputOther: 10, output: 20, inputCacheRead: 30, inputCacheCreation: 40 },
        llmFirstTokenLatencyMs: 800,
        llmStreamDurationMs: 5000,
      },
    ]);
    const assistant = result.find((m) => m.role === 'assistant');
    expect(assistant?.usage).toEqual({
      inputOther: 10,
      output: 20,
      inputCacheRead: 30,
      inputCacheCreation: 40,
    });
    expect(assistant?.llmTiming).toEqual({
      llmFirstTokenLatencyMs: 800,
      llmStreamDurationMs: 5000,
    });
  });

  it('puts the tool calls of a step back in the order the model sent them, whatever order they were recorded in', () => {
    const toolCall = (id: string, callIndex?: number): LoopRecordedEvent => ({
      type: 'tool.call',
      stepUuid: 's1',
      toolCallId: id,
      name: 'Bash',
      args: { command: id },
      ...(callIndex === undefined ? {} : { callIndex }),
    });
    const callIds = (events: readonly LoopRecordedEvent[]): readonly string[] => {
      const assistant = foldAll([], [{ type: 'step.begin', uuid: 's1' }, ...events, { type: 'step.end', uuid: 's1' }])[0];
      if (assistant?.role !== 'assistant') throw new Error('expected assistant message');
      return assistant.toolCalls.map((call) => call.id);
    };

    expect(callIds([toolCall('b', 1), toolCall('c', 2), toolCall('a', 0)])).toEqual(['a', 'b', 'c']);
    expect(callIds([toolCall('b'), toolCall('c'), toolCall('a')])).toEqual(['b', 'c', 'a']);
  });

  it('puts the tool results of a step in the order of its calls, and closes a call without a result in its place', () => {
    const toolCall = (id: string, callIndex?: number): LoopRecordedEvent => ({
      type: 'tool.call',
      stepUuid: 's1',
      toolCallId: id,
      name: 'Bash',
      args: { command: id },
      ...(callIndex === undefined ? {} : { callIndex }),
    });
    const toolResult = (id: string): LoopRecordedEvent => ({ type: 'tool.result', toolCallId: id, result: { output: `${id} output` } });
    const resultIds = (events: readonly LoopRecordedEvent[]): readonly (string | undefined)[] =>
      foldAll([], [{ type: 'step.begin', uuid: 's1' }, ...events, { type: 'step.end', uuid: 's1' }])
        .filter((message) => message.role === 'tool')
        .map((message) => (message.role === 'tool' ? message.toolCallId : undefined));

    expect(
      resultIds([toolCall('b', 1), toolResult('b'), toolCall('a', 0), toolCall('c', 2), toolResult('a')]),
    ).toEqual(['a', 'b', 'c']);
    expect(resultIds([toolCall('b'), toolResult('b'), toolCall('a'), toolResult('a')])).toEqual(['b', 'a']);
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
    const assistant = folded[0];
    if (assistant?.role !== 'assistant') throw new Error('expected assistant message');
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
    const assistant = folded[0];
    if (assistant?.role !== 'assistant') throw new Error('expected assistant message');
    expect(assistant.toolCalls.map((call) => call.arguments)).toEqual(['{"command": "ls"', '']);
  });

  it('rebuilds arguments from parsed args for legacy records without argsRaw', () => {
    const folded = foldAll([], [
      { type: 'step.begin', uuid: 's1' },
      { type: 'tool.call', stepUuid: 's1', toolCallId: 'c1', name: 'Bash', args: { q: 'moon' } },
      { type: 'tool.call', stepUuid: 's1', toolCallId: 'c2', name: 'Bash' },
      { type: 'step.end', uuid: 's1' },
    ]);
    const assistant = folded[0];
    if (assistant?.role !== 'assistant') throw new Error('expected assistant message');
    expect(assistant.toolCalls.map((call) => call.arguments)).toEqual(['{"q":"moon"}', null]);
  });

  it('folds an errored tool result into the append_message shape', () => {
    const baseline = comparable(
      appendAll([], [
        {
          role: 'assistant',
          content: [],
          toolCalls: [{ type: 'function', id: 'c2', name: 'Bash', arguments: '{}' }],
        },
        {
          role: 'tool',
          content: [{ type: 'text', text: 'boom' }],
          toolCallId: 'c2',
          isError: true,
        },
      ]),
    );

    const folded = comparable(
      foldAll([], [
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
      ]),
    );

    expect(folded).toEqual(baseline);
  });

  function shapes(messages: readonly ContextMessage[]) {
    return messages.map((m) => ({
      role: m.role,
      content: m.content,
      toolCalls: m.role === 'assistant' ? m.toolCalls : undefined,
      toolCallId: m.role === 'tool' ? m.toolCallId : undefined,
      isError: m.isError,
      partial: m.partial,
    }));
  }

  it('drops an empty partial assistant left by a failed attempt when the retry begins', () => {
    const folded = foldAll([], [
      { type: 'step.begin', uuid: 's1' },
      { type: 'step.begin', uuid: 's2' },
      {
        type: 'content.part',
        stepUuid: 's2',
        part: { type: 'text', text: 'recovered' },
      },
      { type: 'step.end', uuid: 's2' },
    ]);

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
    const folded = foldAll([], [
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
    ]);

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
        toolCalls: undefined,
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
    const folded = foldAll([], [
      { type: 'step.begin', uuid: 's1' },
      { type: 'step.end', uuid: 's1' },
    ]);

    expect(folded).toEqual([]);
  });

  it('seals an interrupted step that already has text', () => {
    const folded = foldAll([], [
      { type: 'step.begin', uuid: 's1' },
      {
        type: 'content.part',
        stepUuid: 's1',
        part: { type: 'text', text: 'partial' },
      },
      { type: 'step.end', uuid: 's1', finishReason: 'interrupted' },
    ]);

    expect(shapes(folded)).toEqual([
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'partial' }],
        toolCalls: [],
        toolCallId: undefined,
        isError: undefined,
        partial: undefined,
      },
    ]);
  });

  it('settles a failed step at the next step.begin as before', () => {
    const folded = foldAll([], [
      { type: 'step.begin', uuid: 's1' },
      { type: 'step.end', uuid: 's1', finishReason: 'error' },
      { type: 'step.begin', uuid: 's2' },
      {
        type: 'content.part',
        stepUuid: 's2',
        part: { type: 'text', text: 'recovered' },
      },
      { type: 'step.end', uuid: 's2' },
    ]);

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
    const folded = foldAll([], [
      { type: 'step.begin', uuid: 's1' },
      {
        type: 'content.part',
        stepUuid: 's1',
        part: { type: 'think', think: '' },
      },
      { type: 'step.end', uuid: 's1' },
    ]);

    expect(folded).toEqual([]);
  });

  it('drops a vacuous partial assistant left by a failed attempt when the retry begins', () => {
    const folded = foldAll([], [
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
    ]);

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
    const folded = foldAll([], [
      { type: 'step.begin', uuid: 's1' },
      {
        type: 'content.part',
        stepUuid: 's1',
        part: { type: 'think', think: 'real reasoning' },
      },
      { type: 'step.end', uuid: 's1' },
    ]);

    expect(folded.at(-1)?.content).toEqual([{ type: 'think', think: 'real reasoning' }]);
  });

  it('seals a step whose empty thinking block carries a provider signature', () => {
    const folded = foldAll([], [
      { type: 'step.begin', uuid: 's1' },
      {
        type: 'content.part',
        stepUuid: 's1',
        part: { type: 'think', think: '', encrypted: 'sig' },
      },
      { type: 'step.end', uuid: 's1' },
    ]);

    expect(folded.at(-1)?.content).toEqual([{ type: 'think', think: '', encrypted: 'sig' }]);
  });

  it('seals a step that pairs an empty thinking block with real text', () => {
    const folded = foldAll([], [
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
    ]);

    expect(folded.at(-1)?.content).toEqual([
      { type: 'think', think: '' },
      { type: 'text', text: 'answer' },
    ]);
  });

  it('seals an assistant with tool calls even when its thinking block is empty', () => {
    const folded = foldAll([], [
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
    ]);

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
          toolCallId: 'c1',
        isError: true,
        partial: undefined,
      },
    ]);
  });

  it('folds a tool-result note as structured model-only metadata', () => {
    const baseline = comparable(
      appendAll([], [
        {
          role: 'assistant',
          content: [],
          toolCalls: [{ type: 'function', id: 'c3', name: 'Screenshot', arguments: '{}' }],
        },
        {
          role: 'tool',
          content: [{ type: 'text', text: 'result text' }],
          toolCallId: 'c3',
          isError: false,
          note: '<system>Image compressed.</system>',
        },
      ]),
    );

    const folded = comparable(
      foldAll([], [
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
      ]),
    );

    expect(folded).toEqual(baseline);
  });

  it('matches immutable output while reusing the state array in mutable mode', () => {
    const user: ContextMessage = { role: 'user', content: [{ type: 'text', text: 'go' }] };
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

describe('context fold across compaction', () => {
  function userMessage(text: string, origin?: PromptOrigin): ContextMessage {
    return {
      role: 'user',
      content: [{ type: 'text', text }],
      ...(origin === undefined ? {} : { origin }),
    };
  }

  function appendMessage(message: ContextMessage): WireRecord {
    return { type: 'context.append_message', message };
  }

  function loopEvent(event: LoopRecordedEvent): WireRecord {
    return { type: 'context.append_loop_event', event };
  }

  function assistantStep(uuid: string, text: string): WireRecord[] {
    return [
      loopEvent({ type: 'step.begin', uuid }),
      loopEvent({ type: 'content.part', stepUuid: uuid, part: { type: 'text', text } }),
      loopEvent({ type: 'step.end', uuid }),
    ];
  }

  function compaction(
    summary: string,
    compactedCount: number,
    keptUserMessageCount?: number,
    keptHeadUserMessageCount?: number,
    appendedInjectionCount?: number,
  ): WireRecord {
    return {
      type: 'context.apply_compaction',
      summary,
      contextSummary: `prefixed ${summary}`,
      compactedCount,
      tokensBefore: 1000,
      tokensAfter: 100,
      ...(keptUserMessageCount === undefined ? {} : { keptUserMessageCount }),
      ...(keptHeadUserMessageCount === undefined ? {} : { keptHeadUserMessageCount }),
      ...(appendedInjectionCount === undefined ? {} : { appendedInjectionCount }),
    };
  }

  function foldLive(records: readonly WireRecord[]): readonly ContextMessage[] {
    let state: readonly ContextMessage[] = [];
    for (const record of records) {
      switch (record.type) {
        case 'context.append_message':
          state = foldAppendMessage(state, record['message'] as ContextMessage, true);
          break;
        case 'context.append_loop_event':
          state = foldLoopEvent(state, record['event'] as LoopRecordedEvent, true);
          break;
        case 'context.apply_compaction':
          state = applyContextCompactionRecord(state, record);
          break;
      }
    }
    return state;
  }

  it('folds a plain stream with deferred injections, notes and retries', () => {
    const records: WireRecord[] = [
      appendMessage(userMessage('u1')),
      loopEvent({ type: 'step.begin', uuid: 's1' }),
      loopEvent({ type: 'content.part', stepUuid: 's1', part: { type: 'text', text: 'a1' } }),
      loopEvent({
        type: 'tool.call',
        stepUuid: 's1',
        toolCallId: 'c1',
        name: 'Bash',
        args: { command: 'echo hi' },
      }),
      appendMessage(userMessage('inj', { kind: 'injection', variant: 'test' })),
      loopEvent({
        type: 'tool.result',
        toolCallId: 'c1',
        result: { output: 'hi', isError: false, note: '<system>note</system>' },
      }),
      loopEvent({ type: 'step.end', uuid: 's1' }),
      loopEvent({ type: 'step.begin', uuid: 's2' }),
      loopEvent({ type: 'content.part', stepUuid: 's2', part: { type: 'think', think: '' } }),
      loopEvent({ type: 'step.end', uuid: 's2' }),
      loopEvent({ type: 'step.begin', uuid: 's3' }),
      loopEvent({ type: 'step.begin', uuid: 's4' }),
      loopEvent({ type: 'content.part', stepUuid: 's4', part: { type: 'text', text: 'recovered' } }),
      loopEvent({ type: 'step.end', uuid: 's4' }),
      appendMessage(userMessage('u2')),
    ];
    const live = foldLive(records);
    expect(live.map((message) => ({
      role: message.role,
      content: message.content,
      toolCalls: message.role === 'assistant' ? message.toolCalls : undefined,
      toolCallId: message.role === 'tool' ? message.toolCallId : undefined,
      isError: message.isError,
      note: message.note,
    }))).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'u1' }] },
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'a1' }],
        toolCalls: [{ type: 'function', id: 'c1', name: 'Bash', arguments: '{"command":"echo hi"}' }],
      },
      {
        role: 'tool',
        content: [{ type: 'text', text: 'hi' }],
        toolCallId: 'c1',
        isError: false,
        note: '<system>note</system>',
      },
      { role: 'user', content: [{ type: 'text', text: 'inj' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'recovered' }], toolCalls: [] },
      { role: 'user', content: [{ type: 'text', text: 'u2' }] },
    ]);
  });

  it('tracks the live context length across compaction', () => {
    const records: WireRecord[] = [
      appendMessage(userMessage('u1')),
      ...assistantStep('s1', 'a1'),
      appendMessage(userMessage('u2')),
      ...assistantStep('s2', 'a2'),
      compaction('SUM', 4, 2),
      appendMessage(userMessage('u3')),
      ...assistantStep('s3', 'a3'),
    ];
    const live = foldLive(records);
    expect(live).toHaveLength(6);
    expect(live[2]!.origin).toEqual({ kind: 'compaction_summary' });
    expect(live[3]!.origin).toEqual({ kind: 'injection', variant: 'compaction_continuation' });
  });

  it('settles a frame left open by a failed attempt when compaction lands mid-fold', () => {
    const records: WireRecord[] = [
      appendMessage(userMessage('u1')),
      ...assistantStep('s1', 'a1'),
      loopEvent({ type: 'step.begin', uuid: 's2' }),
      compaction('SUM', 3, 1),
      ...assistantStep('s3', 'a3'),
    ];
    const live = foldLive(records);
    expect(live.map((m) => m.role)).toEqual(['user', 'user', 'user', 'assistant']);
  });

  it('keeps legacy compaction recovery on the pre-settlement count', () => {
    const records: WireRecord[] = [
      appendMessage(userMessage('u1')),
      ...assistantStep('s1', 'a1'),
      loopEvent({ type: 'step.begin', uuid: 's2' }),
      compaction('SUM', 1),
      ...assistantStep('s3', 'a3'),
    ];
    const live = foldLive(records);
    expect(live.map((m) => m.role)).toEqual(['user', 'assistant', 'assistant', 'assistant']);
    expect(live[2]!.partial).toBe(true);
  });

  it('tracks the live context length across compaction with appended injections', () => {
    const records: WireRecord[] = [
      appendMessage(userMessage('u1')),
      ...assistantStep('s1', 'a1'),
      appendMessage(userMessage('reminder', { kind: 'injection', variant: 'tool_update_pending' })),
      compaction('SUM', 2, 1, undefined, 1),
    ];
    const live = foldLive(records);
    expect(live).toHaveLength(4);
    expect(live[3]!.origin).toEqual({ kind: 'injection', variant: 'tool_update_pending' });
  });

  it('restores signature metadata and raw tool ids from loop events', () => {
    const records: WireRecord[] = [
      loopEvent({ type: 'step.begin', uuid: 'step-1' }),
      loopEvent({
        type: 'content.part',
        stepUuid: 'step-1',
        part: { type: 'text', text: '', meta: { thought_signature_b64: 'sig-end' } },
      }),
      loopEvent({
        type: 'tool.call',
        stepUuid: 'step-1',
        toolCallId: 'local_call',
        rawId: 'call_native',
        name: 'get_weather',
        args: {},
        extras: { thought_signature_b64: 'sig-tool' },
      }),
      loopEvent({
        type: 'tool.result',
        toolCallId: 'local_call',
        result: { output: 'sunny' },
      }),
      loopEvent({ type: 'step.end', uuid: 'step-1' }),
    ];
    expect(foldLive(records).map((message) => ({ ...message, toolCalls: message.role === 'assistant' ? message.toolCalls : [] }))).toEqual([
      {
        role: 'assistant',
        content: [{ type: 'text', text: '', meta: { thought_signature_b64: 'sig-end' } }],
        toolCalls: [
          {
            type: 'function',
            id: 'local_call',
            rawId: 'call_native',
            name: 'get_weather',
            arguments: '{}',
            extras: { thought_signature_b64: 'sig-tool' },
          },
        ],
      },
      {
        role: 'tool',
        toolCallId: 'local_call',
        content: [{ type: 'text', text: 'sunny' }],
        toolCalls: [],
      },
    ]);
  });
});
