import { testModule } from '../../../harness';
import type { AnthropicEncodeFixture } from '../types';

const lookup = {
  name: 'lookup',
  description: 'Look something up',
  parameters: { type: 'object', properties: { q: { type: 'string' } } },
};

export default {
  name: 'foreign-tool-history',
  module: testModule({
    profile: { systemPrompt: 'Be useful', tools: [lookup] },
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'Look it up' }, { type: 'text', text: '  ' }] },
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'Checking' }, { type: 'text', text: '\n' }],
        toolCalls: [{ type: 'function', id: 'functions.lookup:0', name: 'lookup', arguments: '{"q":"docs"}' }],
      },
      { role: 'tool', toolCallId: 'functions.lookup:0', content: [{ type: 'text', text: 'found' }] },
      { role: 'user', content: [{ type: 'text', text: 'Thanks' }] },
    ],
  }),
  expected: {
    params: {
      model: 'test-model',
      max_tokens: 64_000,
      system: [{ type: 'text', text: 'Be useful', cache_control: { type: 'ephemeral' } }],
      tools: [{
        name: 'lookup',
        description: 'Look something up',
        input_schema: lookup.parameters,
        cache_control: { type: 'ephemeral' },
      }],
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'Look it up' }] },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Checking' },
            { type: 'tool_use', id: 'functions_lookup_0', name: 'lookup', input: { q: 'docs' } },
          ],
        },
        {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 'functions_lookup_0', content: [{ type: 'text', text: 'found' }] },
            { type: 'text', text: 'Thanks', cache_control: { type: 'ephemeral' } },
          ],
        },
      ],
    },
    betas: ['interleaved-thinking-2025-05-14'],
    useBetaApi: false,
  },
} satisfies AnthropicEncodeFixture;
