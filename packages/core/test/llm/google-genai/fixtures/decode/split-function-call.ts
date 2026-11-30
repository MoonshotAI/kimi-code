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
                functionCall: { id: 'call-1', name: 'Bash', args: {} },
                thoughtSignature: 'sig-split',
              },
            ],
          },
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
                functionCall: { name: '', args: { command: 'echo ADAPTER_TEST' } },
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
    {
      type: 'part',
      part: {
        type: 'function',
        id: expect.stringMatching(/^Bash_call-1_[0-9a-f]{8}$/),
        rawId: 'call-1',
        name: 'Bash',
        arguments: '{"command":"echo ADAPTER_TEST"}',
        extras: { thought_signature_b64: 'sig-split' },
      },
    },
    { type: 'toolCallEnd', index: undefined },
    { type: 'finish', finish: { finishReason: 'completed', rawFinishReason: 'STOP' } },
  ],
} satisfies GoogleGenAIDecodeFixture;
