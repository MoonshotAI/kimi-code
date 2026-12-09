import { describe, expect, it } from 'bun:test';

import {
  hasCoreInterfaceTests,
  shouldRetryForTokenRatio,
  tokenRatio,
  tokenWarning,
} from '#/features/spec/specCodeGate';

describe('spec code gate', () => {
  it('requires two heterogeneous cases and one invalid case', () => {
    expect(
      hasCoreInterfaceTests([
        { kind: 'heterogeneous' },
        { kind: 'heterogeneous' },
        { kind: 'invalid' },
      ]),
    ).toBe(true);
    expect(hasCoreInterfaceTests([{ kind: 'heterogeneous' }, { kind: 'invalid' }])).toBe(false);
    expect(hasCoreInterfaceTests([{ kind: 'heterogeneous' }, { kind: 'heterogeneous' }])).toBe(false);
  });

  it('computes the token ratio and warns below 0.5', () => {
    expect(tokenRatio(39, 2)).toBe(0.4875);
    expect(tokenWarning(0.49)).toBe(true);
    expect(tokenWarning(0.5)).toBe(false);
    expect(shouldRetryForTokenRatio(0.4)).toBe(true);
    expect(shouldRetryForTokenRatio(0.6)).toBe(false);
    expect(tokenRatio(10, 0)).toBe(0);
  });
});
