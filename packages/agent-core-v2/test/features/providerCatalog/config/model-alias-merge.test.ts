import { describe, expect, it } from 'vitest';

import {
  CUSTOM_REGISTRY_MODEL_FIELDS,
  MANAGED_KIMI_MODEL_FIELDS,
  mergeRefreshedModelAlias,
} from '#/features/providerCatalog/config/model-alias-merge';

describe('mergeRefreshedModelAlias', () => {
  it('preserves overrides while refreshing managed fields', () => {
    const merged = mergeRefreshedModelAlias(
      {
        provider: 'managed:kimi-code',
        model: 'kimi-k2',
        maxContextSize: 262144,
        supportEfforts: ['low'],
        overrides: { supportEfforts: ['low'] },
      },
      {
        provider: 'managed:kimi-code',
        model: 'kimi-k2',
        maxContextSize: 262144,
        supportEfforts: ['low', 'high', 'max'],
      },
      MANAGED_KIMI_MODEL_FIELDS,
    );

    expect(merged.supportEfforts).toEqual(['low', 'high', 'max']);
    expect(merged.overrides).toEqual({ supportEfforts: ['low'] });
  });

  it('drops managed top-level fields when upstream stops declaring them', () => {
    const merged = mergeRefreshedModelAlias(
      {
        provider: 'managed:kimi-code',
        model: 'kimi-k2',
        maxContextSize: 262144,
        supportEfforts: ['low'],
      },
      {
        provider: 'managed:kimi-code',
        model: 'kimi-k2',
        maxContextSize: 262144,
      },
      MANAGED_KIMI_MODEL_FIELDS,
    );

    expect(merged.supportEfforts).toBeUndefined();
  });

  it('refreshes custom-registry supportEfforts from upstream', () => {
    const merged = mergeRefreshedModelAlias(
      {
        provider: 'registry',
        model: 'gpt-5.5',
        maxContextSize: 131072,
        supportEfforts: ['low', 'high'],
      },
      {
        provider: 'registry',
        model: 'gpt-5.5',
        maxContextSize: 131072,
        supportEfforts: ['low', 'high', 'max'],
        defaultEffort: 'high',
      },
      CUSTOM_REGISTRY_MODEL_FIELDS,
    );

    expect(merged.supportEfforts).toEqual(['low', 'high', 'max']);
    expect(merged.defaultEffort).toBe('high');
  });

  it('drops custom-registry effort fields when upstream stops declaring them', () => {
    const merged = mergeRefreshedModelAlias(
      {
        provider: 'registry',
        model: 'gpt-5.5',
        maxContextSize: 131072,
        supportEfforts: ['low', 'high'],
        defaultEffort: 'high',
      },
      {
        provider: 'registry',
        model: 'gpt-5.5',
        maxContextSize: 131072,
      },
      CUSTOM_REGISTRY_MODEL_FIELDS,
    );

    expect(merged.supportEfforts).toBeUndefined();
    expect(merged.defaultEffort).toBeUndefined();
  });
});


describe('model fold config schema', () => {
  it('rejects a non-boolean fold value with a field-level validation error', async () => {
    const { ModelsSectionSchema } = await import('#/features/providerCatalog/config/configSection');
    const parsed = ModelsSectionSchema.safeParse({
      'kimi/folded': { provider: 'kimi', model: 'folded', maxContextSize: 131072, fold: 'yes' },
    });
    if (parsed.success) throw new Error('expected non-boolean fold to fail validation');
    expect(parsed.error.issues.some((issue) => issue.path.includes('fold'))).toBe(true);
  });
});
