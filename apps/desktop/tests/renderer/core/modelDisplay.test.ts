import { describe, expect, it } from 'vitest';
import {
  groupModelsByProvider,
  modelDisplayName,
  providerDisplayName,
  subagentEffortSuffix,
} from '../../../src/renderer/core/lib/modelDisplay';
import type { AppModel } from '../../../src/renderer/core/api/types';

const catalog: AppModel[] = [
  {
    id: 'k2-cheap',
    provider: 'managed:kimi-code',
    model: 'kimi-k2-cheap',
    displayName: 'Kimi K2 Cheap',
    maxContextSize: 100_000,
  },
  {
    id: 'k2',
    provider: 'managed:kimi-code',
    model: 'kimi-k2',
    maxContextSize: 250_000,
  },
];

describe('modelDisplayName', () => {
  it('prefers the catalog display name on an exact id match', () => {
    expect(modelDisplayName('k2-cheap', catalog)).toBe('Kimi K2 Cheap');
  });

  it('falls back to the raw model name when no display name exists', () => {
    expect(modelDisplayName('k2', catalog)).toBe('kimi-k2');
  });

  it('matches on the bare model name when the alias is unknown', () => {
    expect(modelDisplayName('kimi-k2-cheap', catalog)).toBe('Kimi K2 Cheap');
  });

  it('strips the provider prefix for aliases missing from the catalog', () => {
    expect(modelDisplayName('provider/moonshot-v1-128k', catalog)).toBe('moonshot-v1-128k');
    expect(modelDisplayName('k2.5', catalog)).toBe('k2.5');
  });

  it('returns undefined for an empty alias and survives a missing catalog', () => {
    expect(modelDisplayName(undefined, catalog)).toBeUndefined();
    expect(modelDisplayName('', catalog)).toBeUndefined();
    expect(modelDisplayName('k2-cheap', undefined)).toBe('k2-cheap');
  });
});

describe('subagentEffortSuffix', () => {
  it('hides undefined, empty, and the boolean states', () => {
    expect(subagentEffortSuffix(undefined)).toBeUndefined();
    expect(subagentEffortSuffix('')).toBeUndefined();
    expect(subagentEffortSuffix('off')).toBeUndefined();
    expect(subagentEffortSuffix('on')).toBeUndefined();
  });

  it('shows any concrete level verbatim', () => {
    expect(subagentEffortSuffix('low')).toBe('Low');
    expect(subagentEffortSuffix('high')).toBe('High');
    expect(subagentEffortSuffix('max')).toBe('Max');
  });
});

describe('providerDisplayName', () => {
  const t = (key: string) => `t:${key}`;

  it('labels the managed Kimi Code provider as the Kimi subscription', () => {
    expect(providerDisplayName('managed:kimi-code', t)).toBe('t:providers.kimiSubscription');
  });

  it('shows the provider display name when one is set', () => {
    const providers = [{ id: 'openai', displayName: 'My Gateway' }, { id: 'blank', displayName: '' }];
    expect(providerDisplayName('openai', t, providers)).toBe('My Gateway');
    expect(providerDisplayName('blank', t, providers)).toBe('blank');
    expect(providerDisplayName('other', t, providers)).toBe('other');
  });

  it('keeps other provider ids unchanged', () => {
    expect(providerDisplayName('openai', t)).toBe('openai');
    expect(providerDisplayName('managed:other', t)).toBe('managed:other');
  });
});

describe('groupModelsByProvider', () => {
  const t = (key: string) => (key === 'providers.kimiSubscription' ? 'Kimi 订阅' : key);
  const options = [
    { id: 'z/2', label: 'Zeta 2', provider: 'zeta' },
    { id: 'm/2', label: 'Kimi K2 Highspeed', provider: 'managed:kimi-code' },
    { id: 'a/1', label: 'Alpha 1', provider: 'alpha' },
    { id: 'm/1', label: 'Kimi K2', provider: 'managed:kimi-code' },
    { id: 'b/1', label: 'Beta 1', provider: 'beta' },
  ];
  const providers = [
    { id: 'zeta', displayName: 'Zeta' },
    { id: 'beta', displayName: 'A Beta Gateway' },
    { id: 'alpha', displayName: 'Alpha' },
  ];

  it('pins the Kimi subscription provider first and sorts other providers by display name', () => {
    const groups = groupModelsByProvider(options, t, providers);
    expect(groups.map((group) => group.provider)).toEqual([
      'managed:kimi-code',
      'beta',
      'alpha',
      'zeta',
    ]);
    expect(groups[0]?.options.map((option) => option.label)).toEqual(['Kimi K2', 'Kimi K2 Highspeed']);
  });

  it('falls back to provider ids when no display names are registered', () => {
    expect(groupModelsByProvider(options, t).map((group) => group.provider)).toEqual([
      'managed:kimi-code',
      'alpha',
      'beta',
      'zeta',
    ]);
    expect(groupModelsByProvider([options[0]!, options[2]!], t).map((group) => group.provider)).toEqual([
      'alpha',
      'zeta',
    ]);
  });

  it('keeps configured providers with no models as empty groups in display-name order', () => {
    const withEmpty = [
      ...providers,
      { id: 'managed:kimi-code', displayName: '' },
      { id: 'a-empty', displayName: 'A Empty Gateway' },
    ];
    const groups = groupModelsByProvider(options, t, withEmpty);
    expect(groups.map((group) => group.provider)).toEqual([
      'managed:kimi-code',
      'beta',
      'a-empty',
      'alpha',
      'zeta',
    ]);
    expect(groups[2]?.options).toEqual([]);
  });
});
