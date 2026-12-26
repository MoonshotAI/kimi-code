import { describe, expect, it } from 'vitest';

import type { ContentPart } from '@moonshot-ai/core/llm/message';
import { textToolContent } from '@moonshot-ai/core/tool/tool-executor';
import type { ToolResult } from '@moonshot-ai/core/tool/types';

import type { AgentToolAfterContext } from '#/agent/toolExecutor/toolExecutor';
import { toolResultDataOf, toolResultDataToReturn, toolResultDataToToolResult, type AgentToolResultData } from '#/agent/toolExecutor/toolResult';

const text = (value: string): ContentPart => ({ type: 'text', text: value });
const image: ContentPart = { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAAA' } };

function afterContext(result: ToolResult, fields: Readonly<Record<string, unknown>> = {}): AgentToolAfterContext {
  return {
    call: { type: 'function', id: 'call_1', name: 'probe', arguments: '{}' },
    taskId: 'task_1',
    args: {},
    context: { origin: 'loop', turnId: 1 },
    signal: new AbortController().signal,
    prepared: undefined,
    fields,
    result,
    set: () => {},
    defer: () => {},
  };
}

const success: ToolResult = {
  toolCallId: 'call_1',
  content: textToolContent('raw'),
  outcome: { type: 'success' },
};

const failedAfter = (reason: string) => ({
  type: 'failed',
  error: { outcome: 'failed', type: 'error', phase: 'after-execute', reason, data: undefined },
});

describe('toolResultDataToToolResult', () => {
  it.each([
    {
      label: 'success keeps the note out of content',
      previous: success,
      data: { output: 'payload', note: 'done note' } as AgentToolResultData,
      expectedContent: [text('payload')],
      expectedOutcome: { type: 'success' },
      expectedNote: 'done note',
    },
    {
      label: 'failure keeps the note out of content and derives its reason from the body',
      previous: success,
      data: { output: [text('bad output'), image], note: 'failed note', isError: true } as AgentToolResultData,
      expectedContent: [text('bad output'), image],
      expectedOutcome: failedAfter('bad output'),
      expectedNote: 'failed note',
    },
    {
      label: 'media-only failure falls back to a generic reason without borrowing the note',
      previous: success,
      data: { output: [image], note: 'failed note', isError: true } as AgentToolResultData,
      expectedContent: [image],
      expectedOutcome: failedAfter('Tool "probe" returned an error.'),
      expectedNote: 'failed note',
    },
    {
      label: 'empty string note stays a structured note without adding a blank content part',
      previous: success,
      data: { output: 'body', note: '' } as AgentToolResultData,
      expectedContent: [text('body')],
      expectedOutcome: { type: 'success' },
      expectedNote: '',
    },
    {
      label: 'success without a note overrides a stale note on the input result',
      previous: { ...success, content: [...success.content, text('stale')], note: 'stale' },
      data: { output: 'fresh' } as AgentToolResultData,
      expectedContent: [text('fresh')],
      expectedOutcome: { type: 'success' },
      expectedNote: undefined,
    },
    {
      label: 'failure without a note overrides a stale note on the input result',
      previous: { ...success, note: 'stale' },
      data: { output: 'broken', isError: true } as AgentToolResultData,
      expectedContent: [text('broken')],
      expectedOutcome: failedAfter('broken'),
      expectedNote: undefined,
    },
    {
      label: 'non-string note is ignored',
      previous: success,
      data: { output: 'plain', note: 42 as unknown as string } as AgentToolResultData,
      expectedContent: [text('plain')],
      expectedOutcome: { type: 'success' },
      expectedNote: undefined,
    },
  ])('$label', ({ previous, data, expectedContent, expectedOutcome, expectedNote }) => {
    expect(toolResultDataToReturn(data, 'probe').content).toEqual(expectedContent);
    const converted = toolResultDataToToolResult(afterContext(previous), data);
    expect(converted.content).toEqual(expectedContent);
    expect(converted.outcome).toEqual(expectedOutcome);
    expect(converted.note).toBe(expectedNote);
    expect(Object.hasOwn(converted, 'note')).toBe(true);
  });
});

describe('toolResultDataOf', () => {
  it('reads body content directly without stripping a trailing part that matches the note', () => {
    const context = afterContext(
      { ...success, content: [text('first'), text('second')] },
      { note: 'second' },
    );
    expect(toolResultDataOf(context, true)).toEqual({ output: 'firstsecond', note: 'second' });
  });
});
