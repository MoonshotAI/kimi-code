import { describe, expect, it } from 'vitest';

import {
  isThinkingOn,
  thinkingEffortFromConfig,
  thinkingEffortToConfig,
} from '@/tui/utils/thinking-config';

describe('thinkingEffortToConfig', () => {
  it.each([
    ['off', { enabled: false }],
    ['on', { enabled: true }],
    ['low', { enabled: true, effort: 'low' }],
    ['high', { enabled: true, effort: 'high' }],
    ['max', { enabled: true, effort: 'max' }],
  ] as const)('maps %s → %o without model efforts', (effort, expected) => {
    expect(thinkingEffortToConfig(effort)).toEqual(expected);
  });

  it.each([
    ['low', { enabled: true, effort: 'low' }],
    ['high', { enabled: true, effort: 'high' }],
    ['max', { enabled: true, effort: 'high' }],
    ['ultra', { enabled: true, effort: 'ultra' }],
  ] as const)('maps %s → %o for [low, high, max] without a default', (effort, expected) => {
    expect(thinkingEffortToConfig(effort, { supportEfforts: ['low', 'high', 'max'] })).toEqual(
      expected,
    );
  });

  it('treats a single declared level as the top tier', () => {
    expect(thinkingEffortToConfig('max', { supportEfforts: ['max'] })).toEqual({ enabled: true });
  });

  it.each([
    ['low', { enabled: true, effort: 'low' }],
    ['high', { enabled: true, effort: 'high' }],
    ['max', { enabled: true, effort: 'high' }],
  ] as const)('maps %s → %o for [low, high, max] with default high', (effort, expected) => {
    expect(
      thinkingEffortToConfig(effort, {
        supportEfforts: ['low', 'high', 'max'],
        defaultEffort: 'high',
      }),
    ).toEqual(expected);
  });

  it('persists the top tier when the delivered default is the top tier', () => {
    expect(
      thinkingEffortToConfig('max', {
        supportEfforts: ['low', 'high', 'max'],
        defaultEffort: 'max',
      }),
    ).toEqual({ enabled: true, effort: 'max' });
  });

  it('saves the delivered default instead of a non-top pick above it', () => {
    expect(
      thinkingEffortToConfig('high', {
        supportEfforts: ['low', 'high', 'max'],
        defaultEffort: 'low',
      }),
    ).toEqual({ enabled: true, effort: 'low' });
  });

  it('falls back to the top-tier rule when the declared default is not a listed level', () => {
    expect(
      thinkingEffortToConfig('max', {
        supportEfforts: ['low', 'high', 'max'],
        defaultEffort: 'ultra',
      }),
    ).toEqual({ enabled: true, effort: 'high' });
  });

  it.each([
    ['low', { enabled: true, effort: 'low' }],
    ['medium', { enabled: true, effort: 'medium' }],
    ['high', { enabled: true, effort: 'high' }],
    ['xhigh', { enabled: true, effort: 'high' }],
    ['max', { enabled: true, effort: 'high' }],
  ] as const)(
    'maps %s → %o for [low, medium, high, xhigh, max] with default high',
    (effort, expected) => {
      expect(
        thinkingEffortToConfig(effort, {
          supportEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
          defaultEffort: 'high',
        }),
      ).toEqual(expected);
    },
  );
});

describe('isThinkingOn', () => {
  it.each([
    ['off', false],
    ['on', true],
    ['low', true],
    ['high', true],
    ['max', true],
  ] as const)('%s → %s', (effort, expected) => {
    expect(isThinkingOn(effort)).toBe(expected);
  });
});

describe('thinkingEffortFromConfig', () => {
  it.each([
    [undefined, undefined],
    [{}, undefined],
    [{ enabled: true }, undefined],
    [{ enabled: false }, 'off'],
    [{ enabled: true, effort: 'high' }, 'high'],
    [{ effort: 'max' }, 'max'],
  ] as const)('%o → %s', (config, expected) => {
    expect(thinkingEffortFromConfig(config)).toBe(expected);
  });
});
