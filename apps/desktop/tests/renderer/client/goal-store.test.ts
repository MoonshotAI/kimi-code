import { beforeEach, describe, expect, it } from 'vitest';

import type { AppGoal } from '../../../src/renderer/core/api';
import { goalStore } from '../../../src/renderer/client/stores/goal';

function makeGoal(status: string): AppGoal {
  return { objective: 'obj', status, turnsUsed: 1, wallClockMs: 100 } as AppGoal;
}

beforeEach(() => {
  goalStore().resetGoals();
});

describe('goalStore applyGoalFrame', () => {
  it('replaces the local goal with the frame goal and bumps the version', () => {
    const store = goalStore();
    store.goalBySession = { s1: makeGoal('active') };
    store.goalVersionBySession = { s1: 1 };

    store.applyGoalFrame('s1', { ...makeGoal('paused'), turnsUsed: 4 });

    expect(store.goalBySession.s1).toMatchObject({ status: 'paused', turnsUsed: 4 });
    expect(store.goalVersionBySession.s1).toBe(2);
  });

  it('clears the local goal when the frame has none or it completed', () => {
    const store = goalStore();
    store.goalBySession = { s1: makeGoal('active'), s2: makeGoal('active') };

    store.applyGoalFrame('s1', null);
    store.applyGoalFrame('s2', makeGoal('complete'));

    expect(store.goalBySession.s1).toBeUndefined();
    expect(store.goalBySession.s2).toBeUndefined();
  });
});

describe('goalStore applyGoalDiff', () => {
  it('applies additions and removals to both slices', () => {
    const store = goalStore();

    store.applyGoalDiff({ s1: makeGoal('active') }, { s1: 2 });
    expect(store.goalBySession.s1?.status).toBe('active');
    expect(store.goalVersionBySession.s1).toBe(2);

    store.applyGoalDiff({}, {});
    expect(store.goalBySession).toEqual({});
    expect(store.goalVersionBySession).toEqual({});
  });
});

describe('goalStore $resetSession', () => {
  it('clears only the target session goal and version', () => {
    const store = goalStore();
    store.applyGoalFrame('s1', makeGoal('active'));
    store.applyGoalFrame('s2', makeGoal('paused'));

    store.$resetSession('s1');

    expect(store.goalBySession.s1).toBeUndefined();
    expect(store.goalVersionBySession.s1).toBeUndefined();
    expect(store.goalBySession.s2?.status).toBe('paused');
    expect(store.goalVersionBySession.s2).toBe(1);
  });
});
