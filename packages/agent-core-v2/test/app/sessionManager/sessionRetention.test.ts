import { describe, expect, it } from 'bun:test';

import type { ISessionScopeHandle } from '#/_base/di/scope';
import {
  registerSessionRetentionContribution,
  sessionRetentionHolds,
} from '#/app/sessionManager/sessionRetention';

function handleOf(id: string): ISessionScopeHandle {
  return { id } as unknown as ISessionScopeHandle;
}

describe('session retention contributions', () => {
  it('does not hold a session no feature claims', () => {
    expect(sessionRetentionHolds(handleOf('session-1'))).toBe(false);
  });

  it('holds a session a feature claims and releases it on dispose', () => {
    const handle = handleOf('session-2');
    const registration = registerSessionRetentionContribution({
      id: 'test-retention',
      retains: (candidate) => candidate.id === 'session-2',
    });

    expect(sessionRetentionHolds(handle)).toBe(true);
    expect(sessionRetentionHolds(handleOf('session-3'))).toBe(false);

    registration.dispose();
    expect(sessionRetentionHolds(handle)).toBe(false);
  });

  it('lets a later registration replace an earlier one with the same id', () => {
    const first = registerSessionRetentionContribution({
      id: 'test-replace',
      retains: () => true,
    });
    const second = registerSessionRetentionContribution({
      id: 'test-replace',
      retains: () => false,
    });

    expect(sessionRetentionHolds(handleOf('session-4'))).toBe(false);

    second.dispose();
    first.dispose();
  });
});
