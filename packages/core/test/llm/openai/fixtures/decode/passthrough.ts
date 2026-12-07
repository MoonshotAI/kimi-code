import { testModule } from '../../../harness';
import type { OpenAIDecodeFixture } from '../types';

const key = 'https://relay.example.com/v1#gemini-3-pro';
const part = {
  type: 'text' as const,
  text: '',
  passthrough: { [key]: { extra_content: { google: { thought_signature: 'sig-part' } } } },
};
const toolCall = {
  type: 'function' as const,
  id: 'call_1',
  name: 'weather',
  arguments: '{"city":"Paris"}',
  extras: { thought_signature_b64: 'legacy-extras' },
  passthrough: {
    [key]: {
      extra_content: { google: { thought_signature: 'sig-early' } },
      x_vendor: { source: 'with-name' },
    },
  },
  _streamIndex: 0,
};

export default {
  name: 'passthrough',
  module: testModule({ passthroughKey: key }),
  chunks: [
    {
      choices: [{
        delta: {
          content: [
            null,
            { type: 'text', text: '', extra_content: { google: { thought_signature: 'sig-part' } } },
            { type: 'unknown_part', x_ignored: true },
          ],
          x_message_ignored: { top: 'level' },
        },
      }],
    },
    {
      choices: [{
        delta: {
          tool_calls: [{ index: 0, id: 'call_1', extra_content: { google: { thought_signature: 'sig-early' } } }],
        },
      }],
    },
    {
      choices: [{
        delta: {
          tool_calls: [{
            index: 0,
            type: 'function',
            function: { name: 'weather', arguments: '{"city":"Paris"}' },
            extras: { thought_signature_b64: 'legacy-extras' },
            x_vendor: { source: 'with-name' },
          }],
        },
      }],
    },
    {
      choices: [{
        delta: {
          tool_calls: [{ index: 0, x_late: { arrived: 'after-name' } }],
        },
      }],
    },
    { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
  ],
  expected: [
    { type: 'part', part },
    { type: 'part', part: toolCall },
    {
      type: 'toolCallEnd',
      index: 0,
      passthrough: {
        [key]: {
          extra_content: { google: { thought_signature: 'sig-early' } },
          x_vendor: { source: 'with-name' },
          x_late: { arrived: 'after-name' },
        },
      },
    },
    { type: 'finish', finish: { finishReason: 'tool_calls', rawFinishReason: 'tool_calls' } },
  ],
  replay: {
    response: {
      choices: [{
        message: {
          content: [{ type: 'text', text: '', extra_content: { google: { thought_signature: 'sig-part' } } }],
          x_message_ignored: { top: 'level' },
          tool_calls: [{
            id: 'call_1',
            type: 'function',
            function: { name: 'weather', arguments: '{"city":"Paris"}' },
            extras: { thought_signature_b64: 'legacy-extras' },
            extra_content: { google: { thought_signature: 'sig-early' } },
            x_vendor: { source: 'with-name' },
            x_late: { arrived: 'after-name' },
          }],
        },
        finish_reason: 'tool_calls',
      }],
    },
    expected: [
      { type: 'part', part },
      {
        type: 'part',
        part: {
          ...toolCall,
          passthrough: {
            [key]: {
              extra_content: { google: { thought_signature: 'sig-early' } },
              x_vendor: { source: 'with-name' },
              x_late: { arrived: 'after-name' },
            },
          },
        },
      },
      { type: 'toolCallEnd', index: 0 },
      { type: 'finish', finish: { finishReason: 'tool_calls', rawFinishReason: 'tool_calls' } },
    ],
  },
} satisfies OpenAIDecodeFixture;
