import { KIMI_CODE_PROVIDER_NAME, resolveKimiCodeRuntimeAuth } from '@moonshot-ai/kimi-code-account';
import { describe, expect, it } from 'vitest';

import { type ManagedKimiConfigShape } from '#/features/providerCatalog/config/managedModels';
import {
  countModelChanges,
  providerModelsEqual,
  reconcileManagedModels,
} from '#/features/providerCatalog/config/modelSelection';

const provider = KIMI_CODE_PROVIDER_NAME;
const auth = resolveKimiCodeRuntimeAuth({ env: {} });
const model = {
  id: 'next',
  contextLength: 131072,
  supportsReasoning: true,
  supportsImageIn: false,
  supportsVideoIn: false,
};

describe('managed model selection', () => {
  it('keeps a custom default and counts only catalog changes, even when aliases share a model', () => {
    const mine = { provider, model: 'next', maxContextSize: 8192, displayName: 'Custom' };
    const config: ManagedKimiConfigShape = {
      providers: {},
      models: { mine, 'kimi-code/old': { provider, model: 'old', maxContextSize: 2048 } },
      defaultModel: 'mine',
      thinking: { enabled: false, effort: 'low' },
    };
    const { next, refreshedAliasKeys } = reconcileManagedModels(config, [model], auth);

    expect(next.models?.['mine']).toEqual(mine);
    expect(next.defaultModel).toBe('mine');
    expect(next.thinking).toEqual({ enabled: false, effort: 'low' });
    expect(countModelChanges(config, next, refreshedAliasKeys)).toEqual({ added: 1, removed: 1 });
    expect(config.models?.['kimi-code/old']).toMatchObject({ model: 'old' });
  });

  it('compares catalog metadata in the order required by each refresh path', () => {
    const previous = { providers: {}, models: { mine: { provider, model: 'm', maxContextSize: 1024 } } };
    const next = { providers: {}, models: { mine: { maxContextSize: 1024, provider, model: 'm' } } };
    const keys = new Set(['mine']);
    expect(providerModelsEqual(previous, next, provider, keys, 'sorted')).toBe(true);
    expect(providerModelsEqual(previous, next, provider, keys, 'source')).toBe(false);
  });
});
