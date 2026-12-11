import { describe, expect, it } from 'vitest';

import { isCodeMembershipPlan, isMembershipCreditPluginEntry } from '#/utils/plugin-membership';

describe('plugin membership helpers', () => {
  it('treats Free and Go as non-Code plans and higher tiers as Code membership', () => {
    expect(isCodeMembershipPlan(10, 1)).toBe(false);
    expect(isCodeMembershipPlan(20, 1)).toBe(true);
    expect(isCodeMembershipPlan(15, 2)).toBe(false);
    expect(isCodeMembershipPlan(16, 2)).toBe(true);
  });

  it('prefers catalog billing over the official ID fallback and ignores curated namesakes', () => {
    expect(isMembershipCreditPluginEntry({ id: 'kimi-datasource', billing: { type: 'free' } })).toBe(false);
    expect(isMembershipCreditPluginEntry({ id: 'acme', billing: { type: 'membership' } })).toBe(true);
    expect(isMembershipCreditPluginEntry({ id: 'kimi-datasource', tier: 'official' })).toBe(true);
    expect(isMembershipCreditPluginEntry({ id: 'image_generation', tier: 'curated' })).toBe(false);
  });
});
