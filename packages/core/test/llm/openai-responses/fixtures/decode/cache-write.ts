import type { OpenAIResponsesRawUsage } from '#/llm/builtin/protocol/openai-responses/index';
import type { OpenAIResponsesDecodeFixture } from '../types';

function cacheWrite(
  name: string,
  details: NonNullable<OpenAIResponsesRawUsage['input_tokens_details']>,
  inputOther: number,
): OpenAIResponsesDecodeFixture {
  const usage = { input_tokens: 12_000, input_tokens_details: details, output_tokens: 1 };
  const response = { status: 'completed', usage };
  return {
    name,
    chunks: [{ type: 'response.completed', response }],
    replay: { response },
    expected: [
      {
        type: 'usage',
        usage: {
          inputOther,
          inputCacheRead: details.cached_tokens,
          inputCacheCreation: details.cache_write_tokens,
          output: 1,
          raw: usage,
        },
      },
      { type: 'finish', finish: { finishReason: 'completed', rawFinishReason: 'completed' } },
    ],
  };
}

export default [
  cacheWrite('mixed cache reads and writes', { cached_tokens: 4_000, cache_write_tokens: 7_000 }, 1_000),
  cacheWrite('cold cache write', { cached_tokens: 0, cache_write_tokens: 12_000 }, 0),
  cacheWrite('write without reported reads', { cache_write_tokens: 7_000 }, 5_000),
];
