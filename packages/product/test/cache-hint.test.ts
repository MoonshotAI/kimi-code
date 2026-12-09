import { describe, expect, it } from 'bun:test';

import {
  evaluateCacheHint,
  formatIdleDuration,
  type CacheHintConfig,
} from '../src/cache-hint';

const CONFIG: CacheHintConfig = {
  version: 1,
  config: {
    'kimi-k2': { min_tokens_to_hint: 1_000, cache_duration: 600 },
  },
};

const BASE = {
  now: 10_000_000,
  lastActiveAt: 10_000_000 - 3_600_000,
  totalTokens: 4_000,
  modelId: 'kimi-k2',
  config: CONFIG,
  dismissed: false,
};

describe('evaluateCacheHint', () => {
  it('hints after the configured duration above the token floor', () => {
    expect(evaluateCacheHint(BASE)).toEqual({
      kind: 'hint',
      idleSeconds: 3_600,
      totalTokens: 4_000,
    });
  });

  it('skips when dismissed', () => {
    expect(evaluateCacheHint({ ...BASE, dismissed: true })).toEqual({
      kind: 'skip',
      reason: 'dismissed',
    });
  });

  it('skips when data is missing', () => {
    expect(evaluateCacheHint({ ...BASE, config: undefined })).toEqual({
      kind: 'skip',
      reason: 'missing_config',
    });
    expect(evaluateCacheHint({ ...BASE, modelId: undefined })).toEqual({
      kind: 'skip',
      reason: 'missing_model',
    });
    expect(evaluateCacheHint({ ...BASE, lastActiveAt: undefined })).toEqual({
      kind: 'skip',
      reason: 'missing_activity',
    });
    expect(evaluateCacheHint({ ...BASE, totalTokens: undefined })).toEqual({
      kind: 'skip',
      reason: 'missing_tokens',
    });
  });

  it('skips when the model has no rule', () => {
    expect(evaluateCacheHint({ ...BASE, modelId: 'other' })).toEqual({
      kind: 'skip',
      reason: 'rule_missing',
    });
  });

  it('skips clock skew, the cache window, and the token floor', () => {
    expect(evaluateCacheHint({ ...BASE, now: BASE.lastActiveAt - 1 })).toEqual({
      kind: 'skip',
      reason: 'clock_skew',
    });
    expect(
      evaluateCacheHint({ ...BASE, now: BASE.lastActiveAt + 600 * 1_000 }),
    ).toEqual({ kind: 'skip', reason: 'within_duration' });
    expect(evaluateCacheHint({ ...BASE, totalTokens: 999 })).toEqual({
      kind: 'skip',
      reason: 'below_threshold',
    });
  });
});

describe('formatIdleDuration', () => {
  it('formats minutes, hours, and days', () => {
    expect(formatIdleDuration(30)).toBe('1m');
    expect(formatIdleDuration(45 * 60)).toBe('45m');
    expect(formatIdleDuration(3 * 3_600)).toBe('3h');
    expect(formatIdleDuration((3 * 3_600) + (20 * 60))).toBe('3h 20m');
    expect(formatIdleDuration(26 * 3_600)).toBe('1d 2h');
    expect(formatIdleDuration(24 * 3_600)).toBe('1d');
  });
});
