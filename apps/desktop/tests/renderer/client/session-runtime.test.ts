import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sessionRuntimeStore } from '../../../src/renderer/client/stores/sessionRuntime';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';

beforeEach(() => {
  const store = sessionRuntimeStore();
  store.runtimes.clear();
  store.profileWriteChainBySid.clear();
  store.lastTurnReasonChangeBySession = {};
  store.forkInFlightBySession = {};
  store.sessionStatusSettledBySession = {};
  store.unavailableModelBySession = {};
  sessionsStore().setSessions([]);
  sessionsStore().setActiveSessionId(undefined);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('runtimeFor / peekRuntime', () => {
  it('runtimeFor creates the entry once and returns the same object on repeat calls', () => {
    const store = sessionRuntimeStore();
    expect(store.runtimes.size).toBe(0);
    const first = store.runtimeFor('s1');
    expect(store.runtimes.size).toBe(1);
    expect(store.runtimeFor('s1')).toBe(first);
  });

  it('peekRuntime returns undefined without creating an entry', () => {
    const store = sessionRuntimeStore();
    expect(store.peekRuntime('s1')).toBeUndefined();
    expect(store.runtimes.size).toBe(0);
    store.runtimeFor('s1');
    expect(store.peekRuntime('s1')).toBe(store.runtimes.get('s1'));
  });
});

describe('$resetSession', () => {
  it('deletes only the target session runtime and record keys', () => {
    const store = sessionRuntimeStore();
    store.runtimeFor('s1');
    store.runtimeFor('s2');
    store.lastTurnReasonChangeBySession = { s1: 7, s2: 2 };
    store.forkInFlightBySession = { s1: true, s2: true };

    store.$resetSession('s1');

    expect(store.peekRuntime('s1')).toBeUndefined();
    expect(store.lastTurnReasonChangeBySession).toEqual({ s2: 2 });
    expect(store.forkInFlightBySession).toEqual({ s2: true });
    expect(store.peekRuntime('s2')).toBeDefined();
  });

  it('forgets the settled status but keeps the unavailable model notice of the target session', () => {
    const store = sessionRuntimeStore();
    store.sessionStatusSettledBySession = { s1: true, s2: true };
    store.unavailableModelBySession = { s1: 'Model unavailable', s2: 'Model unavailable' };

    store.$resetSession('s1');

    expect(store.sessionStatusSettledBySession).toEqual({ s2: true });
    expect(store.unavailableModelBySession).toEqual({ s1: 'Model unavailable', s2: 'Model unavailable' });
  });

  it('clears record keys even when no entry exists', () => {
    const store = sessionRuntimeStore();
    store.lastTurnReasonChangeBySession = { s1: 3 };

    store.$resetSession('s1');

    expect(store.lastTurnReasonChangeBySession).toEqual({});
  });
});

describe('profileWriteChainBySid', () => {
  it('survives $resetSession so a restored session still serializes behind the in-flight write', () => {
    const store = sessionRuntimeStore();
    store.runtimeFor('s1');
    const chain = Promise.resolve(true);
    store.profileWriteChainBySid.set('s1', chain);

    store.$resetSession('s1');

    expect(store.peekRuntime('s1')).toBeUndefined();
    expect(store.profileWriteChainBySid.get('s1')).toBe(chain);
  });
});

describe('turn records', () => {
  it('noteLastTurnReasonChange counts the changes per session', () => {
    const store = sessionRuntimeStore();
    store.noteLastTurnReasonChange('s1');
    store.noteLastTurnReasonChange('s1');
    store.noteLastTurnReasonChange('s2');
    expect(store.lastTurnReasonChangeBySession).toEqual({ s1: 2, s2: 1 });
  });
});
