import { describe, expect, it } from 'vitest';

import {
  resolveProjectModel,
  type ProjectModelRequest,
  type ResolvedProjectModel,
} from '#/features/project/projectModels';
import { thinkingWithin } from '#/features/project/roleModelChoice';
import type { ModelCatalogItem } from '#/features/providerCatalog/catalog/model/catalog';

const MODELS: readonly ModelCatalogItem[] = [
  { provider: 'p', fold: false, model: 'main', max_context_size: 1, support_efforts: ['low', 'high'], default_effort: 'low' },
  { provider: 'p', fold: false, model: 'plain', max_context_size: 1, capabilities: ['image_in'] },
  { provider: 'p', fold: false, model: 'always', max_context_size: 1, support_efforts: ['low', 'high'], default_effort: 'high', capabilities: ['always_thinking'] },
  { provider: 'p', fold: false, model: 'named', display_name: 'Named Model', max_context_size: 1 },
];

function catalog(defaultModel: string | undefined, models = MODELS) {
  return {
    listModels: async () => models,
    findByName: () => [],
    getDefaultModelId: () => defaultModel,
  };
}

describe('resolveProjectModel', () => {
  const stored = { modelSetting: 'role_model', thinkingIsStored: true } as const;
  const rows: [string, ProjectModelRequest, ResolvedProjectModel][] = [
    ['keeps a stored model that exists', { ...stored, model: 'main', thinking: 'high' }, { modelId: 'main', thinking: 'high' }],
    ['finds a model by its display name', { ...stored, model: 'named model' }, { modelId: 'named' }],
    [
      'replaces a stored model that is gone and keeps a level the default has',
      { ...stored, model: 'gone', thinking: 'high' },
      { modelId: 'main', thinking: 'high', fallback: { setting: 'role_model', requested: 'gone', used: 'main' } },
    ],
    [
      'drops a stored level the used model lacks',
      { ...stored, model: 'gone', thinking: 'extreme' },
      { modelId: 'main', thinking: 'low', fallback: { setting: 'role_model', requested: 'gone', used: 'main', droppedThinking: 'extreme' } },
    ],
    [
      'drops a stored level for a model that does not think',
      { ...stored, model: 'plain', thinking: 'high' },
      { modelId: 'plain', fallback: { setting: 'role_model', requested: 'plain', used: 'plain', droppedThinking: 'high' } },
    ],
    ['keeps thinking switched off', { ...stored, model: 'main', thinking: 'off' }, { modelId: 'main', thinking: 'off' }],
  ];
  it.each(rows)('%s', async (_name, request, expected) => {
    expect(await resolveProjectModel(catalog('main'), request)).toEqual(expected);
  });

  it('takes "off" as a level only where the model can do without thinking', async () => {
    expect(await resolveProjectModel(catalog('main'), { model: 'main', thinking: 'off' })).toEqual({ modelId: 'main', thinking: 'off' });
    await expect(resolveProjectModel(catalog('main'), { model: 'always', thinking: 'off' })).rejects.toThrow('not supported by model "always"');
    expect(await resolveProjectModel(catalog('main'), { ...stored, model: 'always', thinking: 'off' })).toMatchObject({ thinking: 'high' });
  });

  it.each([
    ['main', { from: 'off', to: 'low' }, undefined, 'low', undefined],
    ['main', { from: 'off', to: 'high' }, 'off', 'off', undefined],
    ['main', { from: 'off', to: 'off' }, 'high', 'off', 'high'],
    ['main', { from: 'low', to: 'high' }, 'off', 'low', 'off'],
    ['always', { from: 'off', to: 'low' }, undefined, 'low', undefined],
    ['plain', {}, undefined, undefined, undefined],
  ] as const)('%s in the range %j, asked for %s: %s', (name, range, requested, thinking, moved) => {
    const item = MODELS.find(({ model }) => model === name)!;
    const chosen = thinkingWithin({ entry: { model: name, ...range }, item }, requested);
    expect([chosen.thinking, chosen.moved]).toEqual([thinking, moved]);
  });

  it('refuses what the request itself names wrongly', async () => {
    await expect(resolveProjectModel(catalog('main'), { model: 'gone' })).rejects.toThrow('Unknown model "gone"');
    await expect(resolveProjectModel(catalog('main'), { ...stored, thinkingIsStored: false, model: 'main', thinking: 'extreme' })).rejects.toThrow(
      'not supported by model "main"',
    );
  });

  it('refuses without a usable default, unless having no model is allowed', async () => {
    const request = { modelSetting: 'coordinator_model', model: 'gone' } as const;
    for (const unusable of [undefined, 'also-gone']) {
      await expect(resolveProjectModel(catalog(unusable), request)).rejects.toThrow('Unknown model "gone"');
      expect(await resolveProjectModel(catalog(unusable), { ...request, mayHaveNoModel: true })).toEqual({
        fallback: { setting: 'coordinator_model', requested: 'gone' },
      });
    }
  });

  it('passes the request through while no model is configured', async () => {
    expect(await resolveProjectModel(catalog(undefined, []), { model: 'any', thinking: 'high' })).toEqual({ modelId: 'any', thinking: 'high' });
  });
});
