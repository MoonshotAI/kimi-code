import { describe, expect, it } from 'vitest';

import type { AssistantMessage, FinishReason, ToolCall } from '@moonshot-ai/core/llm/message';
import type { StepOutcome } from '@moonshot-ai/core/loop/index';
import { stepFinishReason } from '#/wire/stepFinishReason';

const toolCall: ToolCall = { type: 'function', id: 'call_1', name: 'Read', arguments: '{}' };

function assistant(finishReason: FinishReason | null | undefined, toolCalls: ToolCall[] = []): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text: 'hi' }],
    toolCalls,
    ...(finishReason === undefined ? {} : { attributes: { finish: { finishReason, rawFinishReason: null } } }),
  };
}

describe('stepFinishReason', () => {
  it.each<[string, StepOutcome, AssistantMessage | undefined, string]>([
    ['continuing with tool calls', { type: 'continue' }, assistant('tool_calls', [toolCall]), 'tool_use'],
    ['done with tool calls', { type: 'done' }, assistant('tool_calls', [toolCall]), 'tool_use'],
    ['done with a completed reply', { type: 'done' }, assistant('completed'), 'end_turn'],
    ['a reply cut off at the output limit', { type: 'done' }, assistant('truncated'), 'max_tokens'],
    ['a reply blocked by the provider', { type: 'done' }, assistant('filtered'), 'filtered'],
    ['a paused reply', { type: 'continue' }, assistant('paused'), 'paused'],
    ['another provider finish', { type: 'done' }, assistant('other'), 'other'],
    ['an unrecognized provider finish', { type: 'done' }, assistant('custom' as FinishReason), 'custom'],
    ['tool_calls without any actual tool call on continue', { type: 'continue' }, assistant('tool_calls', []), 'other'],
    ['tool_calls without any actual tool call on done', { type: 'done' }, assistant('tool_calls', []), 'other'],
    ['steered after a completed reply', { type: 'done', cause: { by: 'loop', reason: 'steered' } }, assistant('completed'), 'interrupted'],
    ['steered without a message', { type: 'done', cause: { by: 'loop', reason: 'steered' } }, undefined, 'interrupted'],
    ['aborted with a message', { type: 'aborted', reason: new Error('stop') }, assistant('completed'), 'interrupted'],
    ['aborted without a message', { type: 'aborted' }, undefined, 'interrupted'],
    ['failed with a message', { type: 'failed', error: new Error('boom') }, assistant('completed'), 'error'],
    ['failed without a message', { type: 'failed' }, undefined, 'error'],
    ['blocked at step start', { type: 'blocked', at: 'step.starting', cause: { by: 'hook', reason: 'hook_failed' } }, undefined, 'error'],
    ['blocked at step end', { type: 'blocked', at: 'step.stopping', cause: { by: 'hook', reason: 'hook_failed' } }, assistant('completed'), 'error'],
    ['continuing without a message', { type: 'continue' }, undefined, 'tool_use'],
    ['done without a message', { type: 'done' }, undefined, 'end_turn'],
    ['continuing without a finish reason', { type: 'continue' }, assistant(undefined), 'tool_use'],
    ['done without a finish reason', { type: 'done' }, assistant(undefined), 'end_turn'],
    ['continuing with a null finish reason', { type: 'continue' }, assistant(null), 'tool_use'],
    ['done with a null finish reason', { type: 'done' }, assistant(null), 'end_turn'],
  ])('%s', (_case, outcome, message, expected) => {
    expect(stepFinishReason(outcome, message)).toBe(expected);
  });
});
