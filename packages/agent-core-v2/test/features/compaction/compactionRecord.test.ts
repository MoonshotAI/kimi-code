import { describe, expect, it } from 'vitest';

import {
  parseContextCompactionFields,
  readContextCompactedCount,
  readContextCompactionShapeInput,
} from '#/features/compaction/compactionRecord';

describe('compactionRecord', () => {
  it('normalizes current, contextSummary-only, and legacy message-based wire records', () => {
    const current = parseContextCompactionFields({
      summary: 'raw summary',
      contextSummary: 'prefixed summary',
      compactedCount: 6,
      tokensBefore: 1200,
      tokensAfter: 300,
      keptUserMessageCount: 2,
      keptHeadUserMessageCount: 1,
      droppedCount: 1,
      retentionStrategy: 'head-tail-v1',
    });
    expect(current).toMatchObject({
      summary: 'raw summary',
      contextSummary: 'prefixed summary',
      legacySummaryMessage: undefined,
      compactedCount: 6,
      tokensBefore: 1200,
      tokensAfter: 300,
      keptUserMessageCount: 2,
      keptHeadUserMessageCount: 1,
      droppedCount: 1,
      retentionStrategy: 'head-tail-v1',
    });

    const contextOnly = parseContextCompactionFields({
      summary: null,
      contextSummary: 'context fallback',
      count: 4,
    });
    expect(contextOnly.summary).toBe('context fallback');
    expect(contextOnly.compactedCount).toBe(4);

    const legacyMessage = {
      role: 'user' as const,
      content: [
        { type: 'text' as const, text: 'part one ' },
        { type: 'think' as const, think: 'ignored' },
        { type: 'text' as const, text: 'part two' },
      ],
    };
    const legacy = parseContextCompactionFields({
      summary: legacyMessage,
      count: 3,
    });
    expect(legacy.summary).toBe('part one part two');
    expect(legacy.legacySummaryMessage).toMatchObject(legacyMessage);
    expect(legacy.compactedCount).toBe(3);

    const damagedMessageWithFallback = parseContextCompactionFields({
      summary: { role: 'user' },
      contextSummary: 'recovered from contextSummary',
      compactedCount: 2,
    });
    expect(damagedMessageWithFallback.summary).toBe('recovered from contextSummary');
    expect(damagedMessageWithFallback.legacySummaryMessage).toBeUndefined();
  });

  it('infers legacyTail only when keptUserMessageCount is absent and legacyTail is unset', () => {
    expect(
      readContextCompactionShapeInput({
        summary: 'legacy',
        compactedCount: 2,
      }).legacyTail,
    ).toBe(true);

    expect(
      readContextCompactionShapeInput({
        summary: 'modern',
        compactedCount: 2,
        keptUserMessageCount: 0,
      }).legacyTail,
    ).toBe(false);

    expect(readContextCompactedCount({ count: 5 })).toBe(5);
  });
});
