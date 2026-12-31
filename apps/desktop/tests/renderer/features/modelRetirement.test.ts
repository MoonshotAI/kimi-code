import { describe, expect, it } from 'vitest';
import type { AppModel } from '../../../src/renderer/core/api';
import { modelRetirement, modelRetirementNotice } from '../../../src/renderer/features/composer/modelMenuShared';

const t = (key: string, params?: Record<string, unknown>) => `${key} ${JSON.stringify(params)}`;
const next: AppModel = { id: 'free/new', provider: 'free', model: 'new', displayName: 'New', maxContextSize: 1 };
const old = (upgrade: AppModel['upgrade']): AppModel => ({ id: 'free/old', provider: 'free', model: 'old', maxContextSize: 1, upgrade });

describe('modelRetirement', () => {
  it('finds the replacement and the local retirement time', () => {
    const retirementAt = '2026-12-22T16:00:00Z';
    const date = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(Date.parse(retirementAt));
    expect(modelRetirement(old({ model: next.id, retirementAt }), [next], 'en')).toStrictEqual({ target: next, date });
    expect(modelRetirement(old({ model: next.id, retirementAt: 'soon' }), [next], 'en')).toStrictEqual({ target: next });
  });

  it('stays quiet unless the replacement is another model of the same provider', () => {
    expect(modelRetirement(old(undefined), [next], 'en')).toBeUndefined();
    expect(modelRetirement(old({ model: 'free/old' }), [next], 'en')).toBeUndefined();
    expect(modelRetirement(old({ model: 'free/missing' }), [next], 'en')).toBeUndefined();
    expect(modelRetirement(old({ model: next.id }), [{ ...next, provider: 'other' }], 'en')).toBeUndefined();
  });

  it('words the notice with the date only when it is known', () => {
    expect(modelRetirementNotice({ target: next, date: 'Dec 22' }, t)).toBe(`model.retiringOn ${JSON.stringify({ target: 'New', date: 'Dec 22' })}`);
    expect(modelRetirementNotice({ target: next }, t)).toBe(`model.retiring ${JSON.stringify({ target: 'New' })}`);
  });
});
