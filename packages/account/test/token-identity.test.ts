import { describe, expect, it } from 'vitest';

import { workspaceKindOf } from '../src/token-identity';
import type { KimiTokenIdentity } from '../src/types';

describe('workspaceKindOf', () => {
  it.each<[string, KimiTokenIdentity | null | undefined, ReturnType<typeof workspaceKindOf>]>([
    ['a cached business id', { userId: 'u_biz', businessId: 'biz-1' }, 'business'],
    ['a cached empty business id', { userId: 'u_personal', businessId: '' }, 'personal'],
    ['an unresolved user', { userId: 'u_unresolved' }, 'unknown'],
    ['a token without a user id', {}, 'unknown'],
    ['a signed-out identity', null, 'unknown'],
    ['a missing identity', undefined, 'unknown'],
  ])('classifies %s', (_label, identity, expected) => {
    expect(workspaceKindOf(identity)).toBe(expected);
  });
});
