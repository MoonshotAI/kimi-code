import { describe, expect, it } from 'vitest';
import {
  ACTIVE_SESSION_IN_OTHER_GROUP,
  scopedActiveSessionId,
  workspaceIdsContainingSession,
  type SessionGroupLike,
} from '../../../src/renderer/features/sidebar/groupScopedProps';

function group(id: string, sessionIds: string[]): SessionGroupLike {
  return { workspace: { id }, sessions: sessionIds.map((sid) => ({ id: sid })) };
}

const GROUPS = [group('a', ['a1', 'a2']), group('b', ['b1']), group('c', [])];

describe('workspaceIdsContainingSession', () => {
  it('finds every group that lists the session', () => {
    expect([...workspaceIdsContainingSession(GROUPS, 'a2')]).toEqual(['a']);
    expect([...workspaceIdsContainingSession([...GROUPS, group('d', ['a2'])], 'a2')]).toEqual(['a', 'd']);
  });

  it('returns nothing for an empty or unknown session', () => {
    expect(workspaceIdsContainingSession(GROUPS, '').size).toBe(0);
    expect(workspaceIdsContainingSession(GROUPS, 'zz').size).toBe(0);
  });
});

describe('scopedActiveSessionId', () => {
  it('passes the active session through to the group that lists it', () => {
    expect(scopedActiveSessionId('a1', true)).toBe('a1');
  });

  it('keeps "no active session" distinguishable from "active elsewhere"', () => {
    expect(scopedActiveSessionId('', false)).toBe('');
    expect(scopedActiveSessionId('', true)).toBe('');
    expect(scopedActiveSessionId('a1', false)).toBe(ACTIVE_SESSION_IN_OTHER_GROUP);
    expect(ACTIVE_SESSION_IN_OTHER_GROUP).not.toBe('');
  });
});
