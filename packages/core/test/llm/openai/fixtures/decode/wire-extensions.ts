import type { OpenAIDecodeFixture } from '../types';

const messageExtensions = {
  x_vendor: { first: true, nested: { source: 'message' } },
  extra_content: { google: { thought_signature: 'message-signature' } },
};
const partExtensions = {
  x_vendor: { source: 'part', values: [1, 2] },
};
const initialToolExtensions = {
  x_vendor: { source: 'tool', signature: 'opaque' },
  extra_content: { google: { thought_signature: 'tool-signature' } },
};
const completeToolExtensions = {
  ...initialToolExtensions,
  x_late: { arrived: 'after-initial-function-delta' },
};

export default {
  name: 'wire-extensions',
  chunks: [
    {
      choices: [{
        delta: {
          content: [{ type: 'text', text: 'checking', ...partExtensions }],
          x_vendor: { first: true, nested: { source: 'message' } },
        },
      }],
    },
    {
      choices: [{
        delta: {
          tool_calls: [{
            index: 0,
            id: 'call_1',
            type: 'function',
            function: { name: 'weather', arguments: '{"city":"Paris"}' },
            extras: { thought_signature_b64: 'legacy-extras' },
            ...initialToolExtensions,
          }],
          extra_content: messageExtensions.extra_content,
        },
      }],
    },
    {
      choices: [{
        delta: {
          tool_calls: [{
            index: 0,
            function: { arguments: '' },
            x_late: completeToolExtensions.x_late,
          }],
        },
      }],
    },
    { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
  ],
  expected: [
    {
      type: 'wireExtensions',
      extensions: { openai: { x_vendor: messageExtensions.x_vendor } },
    },
    {
      type: 'part',
      part: {
        type: 'text',
        text: 'checking',
        wireExtensions: { openai: partExtensions },
      },
    },
    {
      type: 'wireExtensions',
      extensions: { openai: { extra_content: messageExtensions.extra_content } },
    },
    {
      type: 'part',
      part: {
        type: 'function',
        id: 'call_1',
        name: 'weather',
        arguments: '{"city":"Paris"}',
        extras: { thought_signature_b64: 'legacy-extras' },
        wireExtensions: { openai: initialToolExtensions },
        _streamIndex: 0,
      },
    },
    {
      type: 'toolCallEnd',
      index: 0,
      wireExtensions: { openai: completeToolExtensions },
    },
    { type: 'finish', finish: { finishReason: 'tool_calls', rawFinishReason: 'tool_calls' } },
  ],
  replay: {
    response: {
      choices: [{
        message: {
          content: [{ type: 'text', text: 'checking', ...partExtensions }],
          tool_calls: [{
            id: 'call_1',
            type: 'function',
            function: { name: 'weather', arguments: '{"city":"Paris"}' },
            extras: { thought_signature_b64: 'legacy-extras' },
            ...completeToolExtensions,
          }],
          ...messageExtensions,
        },
        finish_reason: 'tool_calls',
      }],
    },
    expected: [
      {
        type: 'wireExtensions',
        extensions: { openai: messageExtensions },
      },
      {
        type: 'part',
        part: {
          type: 'text',
          text: 'checking',
          wireExtensions: { openai: partExtensions },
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
          wireExtensions: { openai: completeToolExtensions },
          _streamIndex: 0,
        },
      },
      {
        type: 'toolCallEnd',
        index: 0,
        wireExtensions: { openai: completeToolExtensions },
      },
      { type: 'finish', finish: { finishReason: 'tool_calls', rawFinishReason: 'tool_calls' } },
    ],
  },
} satisfies OpenAIDecodeFixture;
