import type { TokenUsage } from '#/llm/response';
import type { OpenAIDecodeFixture } from '../types';

function usageSplit(
  name: string,
  usage: Record<string, unknown>,
  split: Pick<TokenUsage, 'output'> &
    Partial<Pick<TokenUsage, 'inputOther' | 'inputCacheRead' | 'inputCacheCreation'>>,
): OpenAIDecodeFixture {
  return {
    name,
    chunks: [{ choices: [], usage }],
    expected: [{ type: 'usage', usage: { ...split, raw: usage } }],
    replay: { response: { choices: [], usage } },
  };
}

export default [
  usageSplit(
    'Kimi public API first round with cache write',
    {
      prompt_tokens: 2_609,
      completion_tokens: 22,
      total_tokens: 2_631,
      prompt_tokens_details: { cache_write_tokens: 2_560 },
      completion_tokens_details: { reasoning_tokens: 8 },
    },
    { inputOther: 49, output: 22, inputCacheRead: undefined, inputCacheCreation: 2_560 },
  ),
  usageSplit(
    'Kimi public API second round with cache read and zero write',
    {
      prompt_tokens: 2_609,
      completion_tokens: 30,
      total_tokens: 2_639,
      cached_tokens: 2_560,
      prompt_tokens_details: { cached_tokens: 2_560, cache_write_tokens: 0 },
      completion_tokens_details: { reasoning_tokens: 16 },
    },
    { inputOther: 49, output: 30, inputCacheRead: 2_560, inputCacheCreation: 0 },
  ),
  usageSplit(
    'Kimi cache write example',
    {
      completion_tokens: 112,
      prompt_tokens: 373,
      total_tokens: 485,
      completion_tokens_details: { reasoning_tokens: 90 },
      prompt_tokens_details: { cache_write_tokens: 256 },
    },
    { inputOther: 117, output: 112, inputCacheRead: undefined, inputCacheCreation: 256 },
  ),
  usageSplit(
    'cache reads and writes',
    {
      prompt_tokens: 1_000,
      completion_tokens: 20,
      prompt_tokens_details: { cached_tokens: 600, cache_write_tokens: 256 },
    },
    { inputOther: 144, output: 20, inputCacheRead: 600, inputCacheCreation: 256 },
  ),
  usageSplit(
    'zero cache write keeps cache read unknown',
    {
      prompt_tokens: 120,
      completion_tokens: 30,
      prompt_tokens_details: { cache_write_tokens: 0 },
    },
    { inputOther: 120, output: 30, inputCacheRead: undefined, inputCacheCreation: 0 },
  ),
  usageSplit(
    'null cache write',
    {
      prompt_tokens: 120,
      completion_tokens: 30,
      prompt_tokens_details: { cache_write_tokens: null },
    },
    { inputOther: 120, output: 30, inputCacheRead: undefined, inputCacheCreation: 0 },
  ),
];
