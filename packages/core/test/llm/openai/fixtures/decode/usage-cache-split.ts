import type { TokenUsage } from '#/llm/response';
import type { OpenAIDecodeFixture } from '../types';

function usageSplit(
  name: string,
  usage: Record<string, unknown>,
  split: Pick<TokenUsage, 'inputOther' | 'output' | 'inputCacheRead' | 'inputCacheCreation'>,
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
    'DeepSeek cache hits',
    {
      prompt_tokens: 1_200,
      completion_tokens: 40,
      total_tokens: 1_240,
      prompt_cache_hit_tokens: 1_024,
      prompt_cache_miss_tokens: 176,
    },
    { inputOther: 176, output: 40, inputCacheRead: 1_024, inputCacheCreation: 0 },
  ),
  usageSplit(
    'DeepSeek zero cache hits',
    {
      prompt_tokens: 16,
      completion_tokens: 11,
      total_tokens: 27,
      prompt_cache_hit_tokens: 0,
      prompt_cache_miss_tokens: 16,
    },
    { inputOther: 16, output: 11, inputCacheRead: 0, inputCacheCreation: 0 },
  ),
  usageSplit(
    'Portkey prompt tokens without cache reads',
    {
      prompt_tokens: 7,
      cache_read_input_tokens: 10_427,
      cache_creation_input_tokens: 0,
      completion_tokens: 5,
      total_tokens: 10_439,
      prompt_tokens_details: { cached_tokens: 10_427 },
    },
    { inputOther: 7, output: 5, inputCacheRead: 10_427, inputCacheCreation: 0 },
  ),
  usageSplit(
    'Portkey prompt tokens above cache reads',
    {
      prompt_tokens: 3_000,
      cache_read_input_tokens: 1_000,
      cache_creation_input_tokens: 0,
      completion_tokens: 5,
      total_tokens: 4_005,
      prompt_tokens_details: { cached_tokens: 1_000 },
    },
    { inputOther: 3_000, output: 5, inputCacheRead: 1_000, inputCacheCreation: 0 },
  ),
  usageSplit(
    'prompt tokens with cache reads included',
    {
      prompt_tokens: 10_434,
      completion_tokens: 5,
      total_tokens: 10_439,
      prompt_tokens_details: { cached_tokens: 10_427 },
    },
    { inputOther: 7, output: 5, inputCacheRead: 10_427, inputCacheCreation: 0 },
  ),
  usageSplit(
    'cache creation tokens outside prompt tokens',
    {
      prompt_tokens: 20_000,
      cache_read_input_tokens: 1_000,
      cache_creation_input_tokens: 300,
      completion_tokens: 5,
      total_tokens: 21_305,
      prompt_tokens_details: { cached_tokens: 1_000 },
    },
    { inputOther: 20_000, output: 5, inputCacheRead: 1_000, inputCacheCreation: 300 },
  ),
  usageSplit(
    'cache creation tokens inside prompt tokens',
    {
      prompt_tokens: 21_300,
      cache_read_input_tokens: 1_000,
      cache_creation_input_tokens: 300,
      completion_tokens: 5,
      total_tokens: 21_305,
      prompt_tokens_details: { cached_tokens: 1_000 },
    },
    { inputOther: 20_000, output: 5, inputCacheRead: 1_000, inputCacheCreation: 300 },
  ),
  usageSplit(
    'zero prompt tokens with cache reads',
    { prompt_tokens: 0, cached_tokens: 5, completion_tokens: 10 },
    { inputOther: 0, output: 10, inputCacheRead: 5, inputCacheCreation: 0 },
  ),
  usageSplit(
    'omitted prompt tokens with cache reads',
    { cached_tokens: 5, completion_tokens: 10 },
    { inputOther: 0, output: 10, inputCacheRead: 5, inputCacheCreation: 0 },
  ),
  usageSplit(
    'all prompt tokens cached',
    { prompt_tokens: 5, cached_tokens: 5, completion_tokens: 10 },
    { inputOther: 0, output: 10, inputCacheRead: 5, inputCacheCreation: 0 },
  ),
];
