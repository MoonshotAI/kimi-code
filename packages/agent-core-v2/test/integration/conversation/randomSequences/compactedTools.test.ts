import { describe, expect, it } from 'vitest';

import { toolResultProblems } from './compactedTools';
import type { SavedSequence } from './suite';
import { itReplays } from './suite';

const inputs: readonly SavedSequence[] = [
  {
    config: { provider: 'anthropic', images: true, thinking: false, smallWindow: true, toolLoading: true, hooks: false },
    commands: [
      { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [['text+noNote']], thinking: false, answers: [], retry: { step: 0, cause: 'stream error' } }, hold: { interruption: 'steer', step: 0, partial: false } } },
      { type: 'PromptCommand', fields: { plan: { toolSteps: [['denied', 'exit plan mode'], ['text+noNote', 'timed:text+noNote', 'timed:text+noNote'], ['select', 'mcp', 'background']], thinking: false, answers: ['reject with feedback', 'reject', 'reject with feedback'] }, kind: 'prompt' } },
      { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [], thinking: true, answers: [], retry: { step: 0, cause: 'stream error' } }, hold: { interruption: 'background task', step: 0, partial: false } } },
      { type: 'PromptCommand', fields: { plan: { toolSteps: [['text+noNote', 'crash', 'text+noNote']], thinking: false, answers: ['stop'] }, kind: 'prompt' } },
      { type: 'ToolResultCommand', fields: { kind: 'read after write', value: 0 } },
   ],
  },
  {
    config: { provider: 'google-genai', images: false, thinking: false, smallWindow: true, toolLoading: true, hooks: false },
    commands: [
      { type: 'PromptCommand', fields: { plan: { toolSteps: [['text+noNote', 'mcp', 'timed:text+noNote'], ['mcp', 'mcp'], ['text+noNote', 'question', 'mcp']], thinking: false, answers: ['reject with feedback', 'reject with feedback', 'reject', 'reject with feedback'] }, kind: 'prompt' } },
      { type: 'PromptCommand', fields: { plan: { toolSteps: [['text+noNote', 'background', 'text+noNote', 'crash']], thinking: true, answers: ['stop'], retry: { step: 0, cause: 'stream error' } }, kind: 'prompt' } },
      { type: 'PromptCommand', fields: { plan: { toolSteps: [['background', 'text+noNote', 'select'], ['imageOnly+noNote+error', 'imageOnly+emptyNote', 'empty+noNote']], thinking: true, answers: ['approve', 'reject with feedback'] }, kind: 'skill' } },
      { type: 'ToolResultCommand', fields: { kind: 'read after write', value: 0 } },
   ],
  },
  {
    config: { provider: 'kimi', images: false, thinking: false, smallWindow: true, toolLoading: false, hooks: true },
    commands: [
      { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, hold: { interruption: 'steer', step: 0, partial: false } } },
      { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [['crash', 'imageOnly+note+error', 'large']], thinking: false, answers: [] }, hold: { interruption: 'background task', step: 0, partial: false } } },
      { type: 'ToolResultCommand', fields: { kind: 'read after write', value: 0 } },
   ],
  },
  {
    config: { provider: 'openai_responses', images: true, thinking: true, smallWindow: true, toolLoading: false, hooks: true },
    commands: [
      { type: 'ToolResultCommand', fields: { kind: 'read after write', value: 0 } },
      { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [['todo', 'question', 'mcp', 'text+noNote']], thinking: false, answers: ['stop'] }, hold: { interruption: 'steer', step: 1, partial: false } } },
      { type: 'PromptCommand', fields: { plan: { toolSteps: [['text+noNote'], ['denied', 'text+noNote']], thinking: false, answers: ['approve', 'stop'] }, kind: 'prompt' } },
      { type: 'PromptCommand', fields: { plan: { toolSteps: [['timed:text+noNote', 'text+noNote']], thinking: false, answers: ['stop'] }, kind: 'prompt' } },
      { type: 'ToolResultCommand', fields: { kind: 'read after write', value: 0 } },
   ],
  },
];

for (const sequence of inputs) {
  itReplays(`a read after a write across automatic compaction on ${sequence.config.provider}`, sequence);
}

describe('compacted tool result evidence', () => {
  const callId = 'result_3';
  const lane = 'turn 3';
  const expected = 'sample 3.0';
  const result = (text: string) => ({ role: 'tool' as const, callId, calls: [], text });
  const capture = (text: string) => new Map([[5, { lane, results: new Map([[callId, text]]) }]]);
  const summary = (id: string, text: string) => ({
    index: 5, lane: 'compaction', protocol: 'anthropic' as const,
    view: { messages: [
      { role: 'assistant' as const, calls: [{ id, name: 'Read', arguments: '{}' }], text: '' },
      result(text),
   ] },
  });
  const continuation = { index: 6, lane, protocol: 'anthropic' as const, view: { messages: [] } };
  const stub = '[Tool result omitted for compaction]';
  const check = (recorded: string, id: string, output: string, resumed: string) =>
    toolResultProblems([summary(id, output), { ...continuation, lane: resumed }], capture(recorded), 3, callId, expected);

  it('requires the original text, a paired stub and the current turn together', () => {
    expect(check(expected, callId, stub, lane)).toEqual([]);
    expect(check('different', callId, stub, lane)).toEqual([expect.stringContaining('pre-compaction')]);
    expect(check(expected, 'other', stub, lane)).toEqual([expect.stringContaining('pairing')]);
    expect(check(expected, callId, 'unrelated', lane)).toEqual([expect.stringContaining('pairing')]);
    expect(check(expected, callId, stub, 'turn 1')).toEqual([expect.stringContaining('expected turn 3')]);
    expect(toolResultProblems([summary(callId, stub)], capture(expected), 3, callId, expected)).toEqual([expect.stringContaining('no continuation')]);
  });

  it('still rejects a placeholder on the normal request path', () => {
    const ordinary = (text: string) => toolResultProblems([{ ...continuation, view: { messages: [result(text)] } }], capture(expected), 3, callId, expected);
    expect(ordinary(expected)).toEqual([]);
    expect(ordinary(stub)).toEqual([expect.stringContaining('expected tool result')]);
  });
});
