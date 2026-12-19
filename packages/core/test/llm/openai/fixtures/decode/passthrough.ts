import { testModule } from '../../../harness';
import type { OpenAIDecodeFixture } from '../types';

const key = 'https://relay.example.com/v1#gemini-3-pro';

export default {
  name: 'passthrough',
  module: testModule({ passthroughKey: key }),
  chunks: [
    {
      choices: [{
        delta: {
          role: 'assistant',
          content: [
            null,
            { type: 'text', text: '', extra_content: { google: { thought_signature: 'sig-part' } } },
            { type: 'unknown_part', x_ignored: true },
          ],
          x_message_ignored: { top: 'level' },
          tool_calls: [{
            index: 0,
            id: 'call_1',
            type: 'function',
            function: { name: 'weather', arguments: '{"city":"Paris"}' },
            extras: { thought_signature_b64: 'legacy-extras' },
            extra_content: { google: { thought_signature: 'sig-tool' } },
            x_vendor: { source: 'same-chunk' },
          }],
        },
      }],
    },
    { choices: [{ delta: { content: '', role: 'assistant' }, finish_reason: 'tool_calls' }] },
  ],
  expected: [
    {
      type: 'part',
      part: {
        type: 'text',
        text: '',
        passthrough: { [key]: { extra_content: { google: { thought_signature: 'sig-part' } } } },
      },
    },
    {
      type: 'part',
      part: {
        type: 'function',
        id: 'call_1',
        name: 'weather',
        arguments: '{"city":"Paris"}',
        extras: { thought_signature_b64: 'legacy-extras' },
        passthrough: {
          [key]: {
            extra_content: { google: { thought_signature: 'sig-tool' } },
            x_vendor: { source: 'same-chunk' },
          },
        },
        _streamIndex: 0,
      },
    },
    { type: 'toolCallEnd', index: 0 },
    { type: 'finish', finish: { finishReason: 'tool_calls', rawFinishReason: 'tool_calls' } },
  ],
  replay: {
    response: {
      choices: [{
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: '', extra_content: { google: { thought_signature: 'sig-part' } } }],
          x_message_ignored: { top: 'level' },
          tool_calls: [{
            id: 'call_1',
            type: 'function',
            function: { name: 'weather', arguments: '{"city":"Paris"}' },
            extras: { thought_signature_b64: 'legacy-extras' },
            extra_content: { google: { thought_signature: 'sig-tool' } },
            x_vendor: { source: 'same-chunk' },
          }],
        },
        finish_reason: 'tool_calls',
      }],
    },
  },
} satisfies OpenAIDecodeFixture;
