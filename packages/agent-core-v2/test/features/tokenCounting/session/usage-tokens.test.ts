import { describe, expect, it } from 'vitest';

import {
  estimateMessagesTokens,
  estimateMessageTokens,
  estimateTextTokens,
  resolveEstimatorProfile,
} from '@moonshot-ai/core/llm/context-usage';
import type { Message } from '@moonshot-ai/core/llm/message';
import {
  addUsage,
  emptyUsage,
  grandTotal,
  inputTotal,
  usageSourceOf,
} from '@moonshot-ai/core/llm/usage';

describe('TokenUsage aggregation', () => {
  it('emptyUsage leaves cache read unknown', () => {
    expect(emptyUsage()).toEqual({
      inputOther: 0,
      output: 0,
      inputCacheCreation: 0,
    });
    expect(usageSourceOf(emptyUsage())).toBe('remote');
  });

  it('addUsage sums counters without poisoning cache reads when one side omits cache details', () => {
    const a = { inputOther: 1, output: 2, inputCacheRead: 3, inputCacheCreation: 4 };
    const b = { inputOther: 10, output: 20, inputCacheRead: 30, inputCacheCreation: 40 };
    expect(addUsage(a, b)).toEqual({
      inputOther: 11,
      output: 22,
      inputCacheRead: 33,
      inputCacheCreation: 44,
    });
    expect(addUsage(a, { inputOther: 10, output: 20, inputCacheCreation: 40 })).toEqual({
      inputOther: 11,
      output: 22,
      inputCacheRead: 3,
      inputCacheCreation: 44,
    });
  });

  it('inputTotal and grandTotal always return finite numbers even when cache read is unreported', () => {
    const usage = { inputOther: 5, output: 7, inputCacheRead: 11, inputCacheCreation: 13 };
    expect(inputTotal(usage)).toBe(29);
    expect(grandTotal(usage)).toBe(36);
    expect(inputTotal({ inputOther: 5, output: 7, inputCacheCreation: 13 })).toBe(18);
    expect(grandTotal({ inputOther: 5, output: 7, inputCacheCreation: 13 })).toBe(25);
  });
});

describe('calibrated text and message estimates', () => {
  it('weights English words, code symbols, and CJK separately', () => {
    const kimi = resolveEstimatorProfile('kimi-k3.1-pro');
    expect(estimateTextTokens('abcd')).toBe(1);
    expect(estimateTextTokens('你好')).toBe(2);
    expect(estimateTextTokens('{"a":1,"b":2}', kimi)).toBeGreaterThan(estimateTextTokens('abcdefghij', kimi));
  });

  it('counts assistant and tool-call envelopes with raw argument strings and memoizes per message', () => {
    const message: Message = {
      role: 'assistant',
      content: [{ type: 'text', text: 'abcd' }],
      toolCalls: [{ type: 'function', id: 'c1', name: 'tool', arguments: '{}' }],
    };
    const first = estimateMessageTokens(message);
    expect(first).toBeGreaterThan(30);
    message.content.push({ type: 'text', text: 'mutated after the fact' });
    expect(estimateMessageTokens(message)).toBe(first);
    expect(estimateMessagesTokens([message, message])).toBe(first * 2);
  });
});
