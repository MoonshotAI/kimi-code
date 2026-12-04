import { testModule } from '../../../harness';
import type { OpenAIEncodeFixture } from '../types';

const message = {
  role: 'assistant' as const,
  content: [{
    type: 'text' as const,
    text: 'checking',
    wireExtensions: {
      openai: {
        type: 'raw-part-type',
        text: 'raw-part-text',
        x_vendor: { source: 'part' },
      },
    },
  }],
  toolCalls: [{
    type: 'function' as const,
    id: 'call_1',
    name: 'weather',
    arguments: '{"city":"Paris"}',
    extras: { thought_signature_b64: 'legacy-extras' },
    wireExtensions: {
      openai: {
        id: 'raw-call-id',
        type: 'raw-call-type',
        function: { name: 'raw-name', arguments: 'raw-arguments' },
        x_vendor: { source: 'tool' },
        extra_content: { google: { thought_signature: 'tool-signature' } },
      },
    },
  }],
  wireExtensions: {
    openai: {
      role: 'raw-role',
      content: 'raw-content',
      x_vendor: { source: 'message' },
      extra_content: { google: { thought_signature: 'message-signature' } },
    },
  },
};

export default {
  name: 'wire-extensions',
  module: testModule({ messages: [message] }),
  expected: {
    params: {
      model: 'test-model',
      messages: [{
        role: 'assistant',
        content: [{
          type: 'text',
          text: 'checking',
          x_vendor: { source: 'part' },
        }],
        tool_calls: [{
          id: 'call_1',
          type: 'function',
          function: { name: 'weather', arguments: '{"city":"Paris"}' },
          x_vendor: { source: 'tool' },
          extra_content: { google: { thought_signature: 'tool-signature' } },
        }],
        x_vendor: { source: 'message' },
        extra_content: { google: { thought_signature: 'message-signature' } },
      }],
    },
  },
} satisfies OpenAIEncodeFixture;
