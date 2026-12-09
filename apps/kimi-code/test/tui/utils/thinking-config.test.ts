import { describe, expect, it } from 'vitest';

import {
  isThinkingOn,
  thinkingEffortFromConfig,
  thinkingEffortToConfig,
} from '@/tui/utils/thinking-config';

const SUBSCRIPTION = 'managed:kimi-code';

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
    ['medium', { enabled: true, effort: 'medium' }],
    ['high', { enabled: true, effort: 'high' }],
    ['xhigh', { enabled: true, effort: 'high' }],
    ['max', { enabled: true, effort: 'high' }],
    ['off', { enabled: false }],
  ] as const)(
    'maps %s → %o for a Kimi subscription model with default high',
    (effort, expected) => {
      expect(
        thinkingEffortToConfig(effort, {
          provider: SUBSCRIPTION,
          supportEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
          defaultEffort: 'high',
        }),
      ).toEqual(expected);
    },
  );

  it('persists the top tier when it is the declared default of a Kimi subscription model', () => {
    expect(
      thinkingEffortToConfig('max', {
        provider: SUBSCRIPTION,
        supportEfforts: ['low', 'high', 'max'],
        defaultEffort: 'max',
      }),
    ).toEqual({ enabled: true, effort: 'max' });
  });

  it('uses the middle tier as the default when a Kimi subscription model declares none or an unlisted one', () => {
    const efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
    expect(thinkingEffortToConfig('max', { provider: SUBSCRIPTION, supportEfforts: efforts })).toEqual({
      enabled: true,
      effort: 'high',
    });
    expect(thinkingEffortToConfig('medium', { provider: SUBSCRIPTION, supportEfforts: efforts })).toEqual({
      enabled: true,
      effort: 'medium',
    });
    expect(
      thinkingEffortToConfig('xhigh', {
        provider: SUBSCRIPTION,
        supportEfforts: efforts,
        defaultEffort: 'ultra',
      }),
    ).toEqual({ enabled: true, effort: 'high' });
  });

  it('keeps an effort the Kimi subscription model does not list as picked', () => {
    expect(
      thinkingEffortToConfig('ultra', {
        provider: SUBSCRIPTION,
        supportEfforts: ['low', 'high', 'max'],
        defaultEffort: 'high',
      }),
    ).toEqual({ enabled: true, effort: 'ultra' });
  });

  it.each([
    ['xhigh', { enabled: true, effort: 'xhigh' }],
    ['max', { enabled: true, effort: 'max' }],
  ] as const)('persists %s as picked for another provider model above its default', (effort, expected) => {
    expect(
      thinkingEffortToConfig(effort, {
        provider: 'anthropic',
        supportEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        defaultEffort: 'high',
      }),
    ).toEqual(expected);
  });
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
