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
  usageSplit(
    'Portkey cache read left out of the prompt tokens',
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
    'Portkey cache read smaller than the prompt tokens',
    {
      prompt_tokens: 20_000,
      cache_read_input_tokens: 10_427,
      cache_creation_input_tokens: 0,
      completion_tokens: 5,
      total_tokens: 30_432,
      prompt_tokens_details: { cached_tokens: 10_427 },
    },
    { inputOther: 20_000, output: 5, inputCacheRead: 10_427, inputCacheCreation: 0 },
  ),
  usageSplit(
    'Portkey cache write left out of the prompt tokens',
    {
      prompt_tokens: 7,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 10_427,
      completion_tokens: 5,
      total_tokens: 10_439,
      prompt_tokens_details: { cached_tokens: 0 },
    },
    { inputOther: 7, output: 5, inputCacheRead: 0, inputCacheCreation: 10_427 },
  ),
  usageSplit(
    'cache read larger than the prompt tokens without a total',
    { prompt_tokens: 7, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 10_427 } },
    { inputOther: 7, output: 5, inputCacheRead: 10_427, inputCacheCreation: 0 },
  ),
  usageSplit(
    'cache write larger than the prompt tokens without a total',
    { prompt_tokens: 7, completion_tokens: 5, cache_creation_input_tokens: 10_427 },
    { inputOther: 7, output: 5, inputCacheRead: undefined, inputCacheCreation: 10_427 },
  ),
  usageSplit(
    'cache read with zero prompt tokens',
    { prompt_tokens: 0, completion_tokens: 5, total_tokens: 105, prompt_tokens_details: { cached_tokens: 100 } },
    { inputOther: 0, output: 5, inputCacheRead: 100, inputCacheCreation: 0 },
  ),
  usageSplit(
    'as many reasoning tokens outside the completion tokens as cached tokens',
    {
      prompt_tokens: 2_000,
      completion_tokens: 50,
      total_tokens: 2_306,
      prompt_tokens_details: { cached_tokens: 256 },
      completion_tokens_details: { reasoning_tokens: 256 },
    },
    { inputOther: 1_744, output: 50, inputCacheRead: 256, inputCacheCreation: 0 },
  ),
  usageSplit(
    'LiteLLM cache fields beside prompt tokens that include the cache',
    {
      prompt_tokens: 10_434,
      cache_read_input_tokens: 10_427,
      cache_creation_input_tokens: 0,
      completion_tokens: 5,
      total_tokens: 10_439,
      prompt_tokens_details: { cached_tokens: 10_427 },
    },
    { inputOther: 7, output: 5, inputCacheRead: 10_427, inputCacheCreation: 0 },
  ),
  usageSplit(
    'reasoning counted in the total but not in the completion tokens',
    {
      prompt_tokens: 2_000,
      completion_tokens: 50,
      total_tokens: 2_850,
      prompt_tokens_details: { cached_tokens: 600 },
      completion_tokens_details: { reasoning_tokens: 800 },
    },
    { inputOther: 1_400, output: 50, inputCacheRead: 600, inputCacheCreation: 0 },
  ),
];
