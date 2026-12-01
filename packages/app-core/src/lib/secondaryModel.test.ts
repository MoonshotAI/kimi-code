import { describe, expect, it } from 'vitest';
import {
  buildSecondaryModelConfig,
  readSecondaryModelEntry,
  readSecondaryModelSelection,
  serializeSecondaryModelEntry,
  toSecondaryModelConfigPatch,
} from './secondaryModel';

describe('readSecondaryModelSelection', () => {
  it('maps an unconfigured section to follow-main only', () => {
    expect(readSecondaryModelSelection(undefined)).toEqual({
      followMain: true,
      items: [],
      rule: '',
      defaultEffort: '',
      allModels: false,
    });
    expect(readSecondaryModelSelection(null)).toEqual({
      followMain: true,
      items: [],
      rule: '',
      defaultEffort: '',
      allModels: false,
    });
  });

  it('maps a lone default_model or legacy model to one selected concrete model', () => {
    expect(readSecondaryModelSelection({ defaultModel: 'kimi/k2', defaultEffort: 'low' })).toEqual({
      followMain: false,
      items: [{ alias: 'kimi/k2', description: '', effort: '' }],
      rule: '',
      defaultEffort: 'low',
      allModels: false,
    });
    expect(readSecondaryModelSelection({ model: 'kimi/k2' }).items).toEqual([
      { alias: 'kimi/k2', description: '', effort: '' },
    ]);
  });

  it('maps a pool without default_model to follow-main plus concrete models', () => {
    expect(
      readSecondaryModelSelection({
        rule: 'Cost first',
        models: { a: 'fast', b: { description: 'smart', effort: 'high' } },
      }),
    ).toEqual({
      followMain: true,
      items: [
        { alias: 'a', description: 'fast', effort: '' },
        { alias: 'b', description: 'smart', effort: 'high' },
      ],
      rule: 'Cost first',
      defaultEffort: '',
      allModels: false,
    });
  });

  it('puts default_model first when it is part of the pool, or prepends it when missing', () => {
    expect(
      readSecondaryModelSelection({
        defaultModel: 'b',
        models: { a: 'fast', b: 'smart' },
      }).items.map((item) => item.alias),
    ).toEqual(['b', 'a']);
    expect(
      readSecondaryModelSelection({
        defaultModel: 'c',
        models: { a: 'fast' },
      }).items.map((item) => item.alias),
    ).toEqual(['c', 'a']);
  });
});

describe('buildSecondaryModelConfig', () => {
  it('returns null when only following the main model', () => {
    expect(buildSecondaryModelConfig({ followMain: true, items: [], rule: '' })).toBeNull();
  });

  it('omits defaultModel when following the main model alongside concrete models', () => {
    expect(
      buildSecondaryModelConfig({
        followMain: true,
        items: [{ alias: 'a', description: 'fast', effort: 'low' }],
        rule: '  Use a for simple tasks  ',
      }),
    ).toEqual({
      rule: 'Use a for simple tasks',
      models: { a: { description: 'fast', effort: 'low' } },
    });
  });

  it('uses the first selected model as defaultModel when not following the main model', () => {
    expect(
      buildSecondaryModelConfig({
        followMain: false,
        items: [
          { alias: 'b', description: 'smart', effort: '' },
          { alias: 'a', description: '', effort: 'high' },
        ],
        defaultEffort: 'low',
      }),
    ).toEqual({
      defaultModel: 'b',
      defaultEffort: 'low',
      models: { b: 'smart', a: { effort: 'high' } },
    });
  });

  it('keeps allModels without carrying defaultEffort', () => {
    expect(
      buildSecondaryModelConfig({
        followMain: true,
        items: [],
        allModels: true,
        defaultEffort: 'high',
        rule: 'Cost first',
      }),
    ).toEqual({ allModels: true, rule: 'Cost first' });
  });
});

describe('secondaryModel entries', () => {
  it('normalizes and collapses pool entries on demand', () => {
    expect(readSecondaryModelEntry('fast')).toEqual({ description: 'fast', effort: '' });
    expect(readSecondaryModelEntry({ description: 'fast', effort: 'low' })).toEqual({
      description: 'fast',
      effort: 'low',
    });
    expect(serializeSecondaryModelEntry({ description: 'fast', effort: '' })).toBe('fast');
    expect(serializeSecondaryModelEntry({ description: 'fast', effort: 'low' })).toEqual({
      description: 'fast',
      effort: 'low',
    });
    expect(serializeSecondaryModelEntry({ description: '', effort: 'high' })).toEqual({
      effort: 'high',
    });
  });
});

describe('toSecondaryModelConfigPatch', () => {
  it('returns null to clear the section when the next config follows the main model', () => {
    expect(toSecondaryModelConfigPatch({ defaultModel: 'a' }, null)).toBeNull();
  });

  it('sends null for keys and pool entries that the next config drops', () => {
    expect(
      toSecondaryModelConfigPatch(
        { defaultModel: 'a', rule: 'Cost first', allModels: true, models: { a: 'fast', b: 'smart' } },
        { defaultModel: 'b', models: { b: { description: 'smart', effort: 'high' } } },
      ),
    ).toEqual({
      defaultModel: 'b',
      rule: null,
      allModels: null,
      models: { a: null, b: { description: 'smart', effort: 'high' } },
    });
  });

  it('clears defaultModel when switching from a fixed model to follow-main plus pool', () => {
    expect(
      toSecondaryModelConfigPatch(
        { defaultModel: 'a', models: { a: 'fast' } },
        { models: { a: 'fast', b: '' } },
      ),
    ).toEqual({ defaultModel: null, models: { a: 'fast', b: '' } });
  });
});
