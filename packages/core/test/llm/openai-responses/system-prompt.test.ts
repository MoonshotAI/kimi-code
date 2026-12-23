import { describe, expect, it } from 'vitest';

import { openAIResponsesProtocol } from '#/llm/builtin/protocol/openai-responses/index';
import { createSystemMessage, createUserMessage } from '#/llm/message';

import { testModule } from '../harness';

function encode(name: string, systemPrompt?: string) {
  return openAIResponsesProtocol.encode(testModule({
    model: { spec: { provider: 'openai', name } },
    profile: { systemPrompt },
    messages: [createUserMessage('First'), createSystemMessage('Inline')],
  })).params;
}

const history = [
  { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'First' }] },
  { type: 'message', role: 'system', content: [{ type: 'input_text', text: 'Inline' }] },
];

describe('OpenAI Responses system prompt placement', () => {
  it.each(['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.3-astra'])('prefixes developer instructions for %s', (name) => {
    const params = encode(name, 'Be helpful');
    expect(params).not.toHaveProperty('instructions');
    expect(params.input).toEqual([
      { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'Be helpful' }] },
      ...history,
    ]);
  });

  it.each(['gpt-6.1-sol', 'gpt-6.3-sol', 'gpt-6.2-sol-2026-11-01', 'custom'])('keeps instructions for %s', (name) => {
    expect(encode(name, 'Be helpful')).toMatchObject({ instructions: 'Be helpful', input: history });
  });

  it.each(['', undefined])('omits an empty system prompt (%s)', (prompt) => {
    const params = encode('gpt-6.2-sol', prompt);
    expect(params).not.toHaveProperty('instructions');
    expect(params.input).toEqual(history);
  });
});
