import { expect } from 'vitest';

import type { GoogleGenAIDecodeFixture } from '../types';

export default {
  name: 'split-function-call',
  chunks: [
    {
      responseId: 'resp-split-tool',
      candidates: [
        {
          content: {
            role: 'model',
            parts: [
              {
                functionCall: { name: 'Bash', args: {} },
                thoughtSignature: 'sig-split',
              },
              {
                functionCall: { id: 'call-2', name: 'Read', args: {} },
              },
            ],
          },
          finishReason: 'FINISH_REASON_UNSPECIFIED',
        },
      ],
    },
    {
      candidates: [
        {
          content: {
            role: 'model',
            parts: [
              {
                functionCall: { id: 'call-1', name: '', args: { command: 'echo ADAPTER_TEST' } },
              },
              {
                functionCall: { id: 'call-2', name: '', args: { path: 'README.md' } },
              },
            ],
          },
          finishReason: 'STOP',
        },
      ],
    },
  ],
  expected: [
    { type: 'messageId', messageId: 'resp-split-tool' },
    { type: 'finish', finish: { finishReason: 'none', rawFinishReason: null } },
    {
      type: 'part',
      part: {
        type: 'function',
        id: expect.stringMatching(/^Bash_/),
        rawId: 'call-1',
        name: 'Bash',
        arguments: '{"command":"echo ADAPTER_TEST"}',
        extras: { thought_signature_b64: 'sig-split' },
      },
    },
    { type: 'toolCallEnd', index: undefined },
    {
      type: 'part',
      part: {
        type: 'function',
        id: expect.stringMatching(/^Read_call-2_[0-9a-f]{8}$/),
        rawId: 'call-2',
        name: 'Read',
        arguments: '{"path":"README.md"}',
        extras: undefined,
      },
    },
    { type: 'toolCallEnd', index: undefined },
    { type: 'finish', finish: { finishReason: 'completed', rawFinishReason: 'STOP' } },
  ],
} satisfies GoogleGenAIDecodeFixture;
