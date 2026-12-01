import { describe, expect, it } from 'bun:test';

const REMOVED_EXPORTS = [
  'createTransaction',
  'patch',
  'record',
  'effect',
  'hasTrigger',
  'restorePending',
  'editable',
  'start',
  'settleUnfinished',
  'closeUnfinished',
  'schedule',
  'release',
  'queueNotify',
  'steer',
  'cont',
  'initialState',
  'viewOf',
] as const;

describe('loop state module', () => {
  it('no longer carries the transactional state machine copy', async () => {
    const state = (await import('#/loop/state')) as Record<string, unknown>;
    for (const name of REMOVED_EXPORTS) {
      expect(name in state).toBe(false);
    }
  });

  it('still exports the helpers the actor loop uses', async () => {
    const state = (await import('#/loop/state')) as Record<string, unknown>;
    for (const name of ['canContinue', 'trailingCalls', 'isResumable', 'createTurn', 'normalizeUserMessage', 'draftOutcome', 'allSettled', 'settle']) {
      expect(typeof state[name]).toBe('function');
    }
  });
});
