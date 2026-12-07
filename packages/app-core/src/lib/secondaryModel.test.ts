import { describe, expect, it } from 'vitest';
import {
  buildSecondaryModelConfig,
  normalizeSecondaryModelDescription,
  readSecondaryModelSelection,
  serializeSecondaryModelEntry,
  toSecondaryModelConfigPatch,
} from './secondaryModel';

describe('readSecondaryModelSelection', () => {
  it.each([
    ['unconfigured', undefined, { followMain: true, allProviders: [], items: [], rule: '' }],
    ['null section', null, { followMain: true, allProviders: [], items: [], rule: '' }],
    [
      'lone default_model',
      { defaultModel: 'kimi/k2' },
      {
        followMain: false,
        allProviders: [],
        items: [{ alias: 'kimi/k2', description: '', effort: '' }],
        rule: '',
      },
    ],
    [
      'legacy model',
      { model: 'kimi/k2' },
      {
        followMain: false,
        allProviders: [],
        items: [{ alias: 'kimi/k2', description: '', effort: '' }],
        rule: '',
      },
    ],
    [
      'follow_main with annotated pool',
      { followMain: true, rule: 'Cost first', models: { a: 'fast', b: { description: 'smart', effort: 'high' } } },
      {
        followMain: true,
        allProviders: [],
        items: [
          { alias: 'a', description: 'fast', effort: '' },
          { alias: 'b', description: 'smart', effort: 'high' },
        ],
        rule: 'Cost first',
      },
    ],
    [
      'legacy default_model missing from models appended in order',
      { defaultModel: 'c', models: { a: 'fast', b: 'smart' } },
      {
        followMain: false,
        allProviders: [],
        items: [
          { alias: 'a', description: 'fast', effort: '' },
          { alias: 'b', description: 'smart', effort: '' },
          { alias: 'c', description: '', effort: '' },
        ],
        rule: '',
      },
    ],
  ])('maps %s', (_label, config, expected) => {
    expect(readSecondaryModelSelection(config)).toEqual(expected);
  });

  it('expands providers from groups in group order, locking covered items and keeping overrides in place', () => {
    expect(
      readSecondaryModelSelection(
        {
          providers: ['acme', 'missing-provider'],
          models: { 'acme/smart': { description: 'hard', effort: 'high' }, solo: 'standalone' },
        },
        [
          { provider: 'acme', options: [{ id: 'acme/fast' }, { id: 'acme/smart' }] },
          { provider: 'other', options: [{ id: 'other/plain' }] },
        ],
      ),
    ).toEqual({
      followMain: false,
      allProviders: ['acme', 'missing-provider'],
      items: [
        { alias: 'solo', description: 'standalone', effort: '' },
        { alias: 'acme/fast', description: '', effort: '', providerLocked: true },
        { alias: 'acme/smart', description: 'hard', effort: 'high', providerLocked: true },
      ],
      rule: '',
    });
  });
});

describe('buildSecondaryModelConfig', () => {
  it.each([
    ['follow-main only', { followMain: true, items: [], rule: '' }, null],
    [
      'follow-main with a retained rule after removing the last extra model',
      { followMain: true, items: [], rule: '  Cost first  ' },
      { followMain: true, rule: 'Cost first' },
    ],
    [
      'follow_main with annotated item and trimmed rule',
      { followMain: true, items: [{ alias: 'a', description: 'fast', effort: 'low' }], rule: '  Use a  ' },
      { followMain: true, rule: 'Use a', models: { a: { description: 'fast', effort: 'low' } } },
    ],
    [
      'concrete-only without defaultModel',
      {
        followMain: false,
        items: [
          { alias: 'b', description: 'smart', effort: '' },
          { alias: 'a', description: '', effort: 'high' },
        ],
      },
      { models: { b: 'smart', a: { effort: 'high' } } },
    ],
    [
      'deduped providers without snapshotting unannotated locked items',
      {
        followMain: true,
        allProviders: ['acme', 'acme'],
        items: [
          { alias: 'acme/fast', description: '', effort: '', providerLocked: true },
          { alias: 'acme/smart', description: 'hard', effort: '', providerLocked: true },
        ],
      },
      { followMain: true, providers: ['acme'], models: { 'acme/smart': 'hard' } },
    ],
    [
      'providers only without follow-main',
      {
        followMain: false,
        allProviders: ['acme'],
        items: [{ alias: 'acme/fast', description: '', effort: '', providerLocked: true }],
      },
      { providers: ['acme'] },
    ],
  ])('builds %s', (_label, selection, expected) => {
    expect(buildSecondaryModelConfig(selection)).toEqual(expected);
  });

  it('serializes description-only, effort-only, and combined entries', () => {
    expect(serializeSecondaryModelEntry({ description: 'fast', effort: '' })).toBe('fast');
    expect(serializeSecondaryModelEntry({ description: '', effort: 'high' })).toEqual({ effort: 'high' });
    expect(serializeSecondaryModelEntry({ description: 'fast', effort: 'low' })).toEqual({
      description: 'fast',
      effort: 'low',
    });
  });
});

describe('toSecondaryModelConfigPatch', () => {
  it.each([
    ['clears the section when next follows main', { defaultModel: 'a' }, null, null],
    [
      'sends null for dropped keys and entries',
      { defaultModel: 'a', rule: 'Cost first', followMain: true, models: { a: 'fast', b: 'smart' } },
      { followMain: true, models: { a: 'fast', b: { description: 'smart', effort: 'high' } } },
      {
        defaultModel: null,
        rule: null,
        followMain: true,
        models: { a: 'fast', b: { description: 'smart', effort: 'high' } },
      },
    ],
    [
      'clears dropped providers and models',
      { followMain: true, providers: ['acme'], models: { a: '' } },
      { followMain: true },
      { followMain: true, providers: null, models: null },
    ],
  ])('%s', (_label, current, next, expected) => {
    expect(toSecondaryModelConfigPatch(current, next)).toEqual(expected);
  });
});

describe('normalizeSecondaryModelDescription', () => {
  it('collapses embedded line breaks into single spaces and trims', () => {
    expect(normalizeSecondaryModelDescription('  快速检索\n适合小改动\r\n  成本低  ')).toBe(
      '快速检索 适合小改动 成本低',
    );
  });
});
