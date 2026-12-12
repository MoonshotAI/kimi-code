import { describe, expect, it } from 'vitest';
import {
  buildSecondaryModelPatch,
  readSecondaryModelEntry,
  serializeSecondaryModelEntry,
} from './secondaryModel';

describe('buildSecondaryModelPatch', () => {
  it('writes defaultModel when no pool exists', () => {
    expect(buildSecondaryModelPatch(undefined, { model: 'kimi/k2' })).toEqual({
      defaultModel: 'kimi/k2',
    });
  });

  it('appends an empty-description entry when the choice is outside the pool', () => {
    expect(
      buildSecondaryModelPatch(
        { defaultModel: 'a', models: { a: 'fast', b: '' } },
        { model: 'c' },
      ),
    ).toEqual({
      defaultModel: 'c',
      models: { a: 'fast', b: '', c: '' },
    });
  });

  it('leaves the pool untouched when the choice is already a pool key with the same effort', () => {
    expect(
      buildSecondaryModelPatch({ defaultModel: 'a', models: { a: '', b: '' } }, { model: 'b' }),
    ).toEqual({ defaultModel: 'b' });
    expect(
      buildSecondaryModelPatch(
        { defaultModel: 'a', models: { a: '', b: { description: 'smart', effort: 'high' } } },
        { model: 'b', effort: 'high' },
      ),
    ).toEqual({ defaultModel: 'b' });
  });

  it('writes the chosen effort on the model entry instead of the section', () => {
    expect(buildSecondaryModelPatch(undefined, { model: 'kimi/k2', effort: 'high' })).toEqual({
      defaultModel: 'kimi/k2',
      models: { 'kimi/k2': { effort: 'high' } },
    });
    expect(
      buildSecondaryModelPatch(
        { defaultModel: 'a', models: { a: 'fast', b: 'smart' } },
        { model: 'b', effort: 'low' },
      ),
    ).toEqual({
      defaultModel: 'b',
      models: { a: 'fast', b: { description: 'smart', effort: 'low' } },
    });
  });

  it('clears an entry effort by writing the entry back as its description', () => {
    expect(
      buildSecondaryModelPatch(
        { defaultModel: 'a', models: { a: { description: 'fast', effort: 'high' } } },
        { model: 'a' },
      ),
    ).toEqual({ defaultModel: 'a', models: { a: 'fast' } });
  });

  it('does not write the legacy model key, the removed default_effort, or touch force', () => {
    const patch = buildSecondaryModelPatch(
      { defaultModel: 'a', force: true },
      { model: 'b', effort: 'low' },
    );
    expect(patch).toEqual({ defaultModel: 'b', models: { b: { effort: 'low' } } });
    expect('defaultEffort' in patch).toBe(false);
    expect('model' in patch).toBe(false);
  });
});

describe('secondary model entries', () => {
  it('reads string and object entries', () => {
    expect(readSecondaryModelEntry('fast')).toEqual({ description: 'fast', effort: '' });
    expect(readSecondaryModelEntry({ effort: 'low' })).toEqual({ description: '', effort: 'low' });
    expect(readSecondaryModelEntry(undefined)).toEqual({ description: '', effort: '' });
  });

  it('serializes entries without an effort as plain strings', () => {
    expect(serializeSecondaryModelEntry({ description: 'fast' })).toBe('fast');
    expect(serializeSecondaryModelEntry({ description: 'fast', effort: 'low' })).toEqual({
      description: 'fast',
      effort: 'low',
    });
    expect(serializeSecondaryModelEntry({ effort: 'low' })).toEqual({ effort: 'low' });
  });
});
