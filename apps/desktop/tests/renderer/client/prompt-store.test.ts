import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AppMessage, AppQueuedInput } from '../../../src/renderer/core/api';
import type { PromptEnvelope } from '../../../src/renderer/client/client/types';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { movedQueue, promptStore } from '../../../src/renderer/client/stores/prompt';

const memStorage = new Map<string, string>();
beforeEach(() => {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => memStorage.get(key) ?? null,
    setItem: (key: string, value: string) => void memStorage.set(key, value),
    removeItem: (key: string) => void memStorage.delete(key),
    clear: () => memStorage.clear(),
  });
});

function envelope(text: string): PromptEnvelope {
  return { text, attachments: [], skills: [], permissionMode: undefined };
}

function bubble(id: string, metadata?: Record<string, unknown>): AppMessage {
  return {
    id,
    sessionId: 's1',
    role: 'user',
    content: [{ type: 'text', text: `text of ${id}` }],
    createdAt: '2026-08-31T10:00:00.000Z',
    metadata,
  } as AppMessage;
}

let sidSeq = 0;
function sid(): string {
  sidSeq += 1;
  return `s-${sidSeq}`;
}

beforeEach(() => {
  memStorage.clear();
  sessionsStore().setActiveSessionId(undefined);
  const store = promptStore();
  store.queuedBySession = {};
  store.queueBySession = {};
  store.pendingCompactionBySession = {};
  store.inFlightBySession = {};
  store.optimisticMessagesBySession = {};
  store.setDraftEntry('newChat');
});

describe('queue actions', () => {
  it('enqueueForSession appends under the given session and assigns unique ids', () => {
    promptStore().enqueueForSession('s-active', envelope('first'), 'draft one');
    promptStore().enqueueForSession('s-active', envelope('second'));
    const queued = promptStore().queuedBySession['s-active'] ?? [];
    expect(queued.map((q) => q.text)).toEqual(['first', 'second']);
    expect(queued[0]!.editText).toBe('draft one');
    expect(queued[0]!.id).toBeTruthy();
    expect(queued[0]!.id).not.toBe(queued[1]!.id);
  });

  it('removeQueuedAt splices and reports the head change', () => {
    const s = sid();
    promptStore().restoreQueueEntry(s, { ...envelope('a'), id: 'a' });
    promptStore().restoreQueueEntry(s, { ...envelope('b'), id: 'b' });
    promptStore().restoreQueueEntry(s, { ...envelope('c'), id: 'c' });
    const removed = promptStore().removeQueuedAt(s, 1);
    expect((promptStore().queuedBySession[s] ?? []).map((q) => q.text)).toEqual(['c', 'a']);
    expect(removed?.previousHead?.text).toBe('c');
    expect(removed?.nextHead?.text).toBe('c');
    expect(promptStore().removeQueuedAt(s, 5)).toBeNull();
  });

  it('removeQueuedAt of the head reports the NEW head', () => {
    const s = sid();
    promptStore().restoreQueueEntry(s, { ...envelope('a'), id: 'a' });
    promptStore().restoreQueueEntry(s, { ...envelope('b'), id: 'b' });
    const removed = promptStore().removeQueuedAt(s, 0);
    expect(removed?.previousHead?.text).toBe('b');
    expect(removed?.nextHead?.text).toBe('a');
  });

  it('moveQueued reorders and reports the head change; invalid indices no-op', () => {
    const s = sid();
    promptStore().restoreQueueEntry(s, { ...envelope('a'), id: 'a' });
    promptStore().restoreQueueEntry(s, { ...envelope('b'), id: 'b' });
    promptStore().restoreQueueEntry(s, { ...envelope('c'), id: 'c' });
    const moved = promptStore().moveQueued(s, 0, 2);
    expect((promptStore().queuedBySession[s] ?? []).map((q) => q.text)).toEqual(['b', 'a', 'c']);
    expect(moved?.previousHead?.text).toBe('c');
    expect(moved?.nextHead?.text).toBe('b');
    expect(promptStore().moveQueued(s, 1, 1)).toBeNull();
    expect(promptStore().moveQueued(s, -1, 0)).toBeNull();
  });

  it('dropQueueHead returns and removes the head; restoreQueueEntry re-inserts at position', () => {
    const s = sid();
    promptStore().restoreQueueEntry(s, { ...envelope('a'), id: 'a' });
    promptStore().restoreQueueEntry(s, { ...envelope('b'), id: 'b' });
    const head = promptStore().dropQueueHead(s);
    expect(head?.text).toBe('b');
    expect((promptStore().queuedBySession[s] ?? []).map((q) => q.text)).toEqual(['a']);
    promptStore().restoreQueueEntry(s, head!);
    expect((promptStore().queuedBySession[s] ?? []).map((q) => q.text)).toEqual(['b', 'a']);
    expect(promptStore().dropQueueHead(sid())).toBeUndefined();
  });

  it('restoreQueueEntry clamps the index to the queue length', () => {
    const s = sid();
    promptStore().restoreQueueEntry(s, { ...envelope('a'), id: 'a' });
    promptStore().restoreQueueEntry(s, { ...envelope('b'), id: 'b' }, 99);
    expect((promptStore().queuedBySession[s] ?? []).map((q) => q.text)).toEqual(['a', 'b']);
  });

});


describe('unsettled compaction tracking', () => {
  it('notes started and settled markers and forgets them with prompt state', () => {
    const s = sid();
    expect(promptStore().hasUnsettledCompaction(s)).toBe(false);
    promptStore().noteCompactionStarted(s);
    expect(promptStore().hasUnsettledCompaction(s)).toBe(true);
    promptStore().noteCompactionSettled(s);
    expect(promptStore().hasUnsettledCompaction(s)).toBe(false);
    promptStore().noteCompactionStarted(s);
    promptStore().forgetPromptState(s);
    expect(promptStore().hasUnsettledCompaction(s)).toBe(false);
  });
});

describe('flush failure budget', () => {
  it('notes, reads and clears the per-entry failure count', () => {
    const s = sid();
    expect(promptStore().queueFlushFailureFor(s)).toBeUndefined();
    promptStore().noteQueueFlushFailure(s, 'k1', 2);
    expect(promptStore().queueFlushFailureFor(s)).toEqual({ key: 'k1', count: 2 });
    promptStore().clearQueueFlushFailure(s);
    expect(promptStore().queueFlushFailureFor(s)).toBeUndefined();
  });
});


describe('in-flight', () => {
  it('setInFlight writes the flag per session', () => {
    const s = sid();
    promptStore().setInFlight(s, true);
    expect(promptStore().inFlightBySession[s]).toBe(true);
    promptStore().setInFlight(s, false);
    expect(promptStore().inFlightBySession[s]).toBe(false);
  });
});

describe('optimistic bubbles', () => {
  it('addOptimisticMessage appends in order', () => {
    const s = sid();
    promptStore().addOptimisticMessage(s, bubble('m1'));
    promptStore().addOptimisticMessage(s, bubble('m2'));
    expect((promptStore().optimisticMessagesBySession[s] ?? []).map((m) => m.id)).toEqual(['m1', 'm2']);
  });

  it('setOptimisticMessages replaces the list and drops the key when empty', () => {
    const s = sid();
    promptStore().addOptimisticMessage(s, bubble('m1'));
    promptStore().setOptimisticMessages(s, [bubble('m9')]);
    expect((promptStore().optimisticMessagesBySession[s] ?? []).map((m) => m.id)).toEqual(['m9']);
    promptStore().setOptimisticMessages(s, []);
    expect(promptStore().optimisticMessagesBySession[s]).toBeUndefined();
  });

  it('removeOptimisticMessage drops by id and deletes the key on empty', () => {
    const s = sid();
    promptStore().addOptimisticMessage(s, bubble('m1'));
    promptStore().removeOptimisticMessage(s, 'm1');
    expect(promptStore().optimisticMessagesBySession[s]).toBeUndefined();
  });

  it('clearOptimisticMessages drops the whole list', () => {
    const s = sid();
    promptStore().addOptimisticMessage(s, bubble('m1'));
    promptStore().clearOptimisticMessages(s);
    expect(promptStore().optimisticMessagesBySession[s]).toBeUndefined();
  });
});

describe('first-prompt lock / draft entry', () => {
  it('tryBeginStartingFirstPrompt claims once; end releases', () => {
    const wid = `w-${sid()}`;
    const store = promptStore();
    expect(store.isStartingFirstPrompt).toBe(false);
    expect(store.tryBeginStartingFirstPrompt(wid)).toBe(true);
    expect(store.isStartingFirstPrompt).toBe(true);
    expect(store.tryBeginStartingFirstPrompt(wid)).toBe(false);
    store.endStartingFirstPrompt(wid);
    expect(store.isStartingFirstPrompt).toBe(false);
    expect(store.tryBeginStartingFirstPrompt(wid)).toBe(true);
    store.endStartingFirstPrompt(wid);
  });

  it('setDraftEntry switches the draft entry kind', () => {
    expect(promptStore().draftEntry).toBe('newChat');
    promptStore().setDraftEntry('workspace');
    expect(promptStore().draftEntry).toBe('workspace');
  });
});

describe('forgetPromptState', () => {
  it('drops the per-session lifecycle bookkeeping but keeps the state fields', () => {
    const s = sid();
    const other = sid();
    promptStore().restoreQueueEntry(s, { ...envelope('a'), id: 'a' });
    promptStore().restoreQueueEntry(other, { ...envelope('x'), id: 'x' });
    promptStore().setInFlight(s, true);
    promptStore().addOptimisticMessage(s, bubble('m1'));
    promptStore().noteQueueFlushFailure(s, 'k', 1);

    promptStore().forgetPromptState(s);

    expect(promptStore().queueFlushFailureFor(s)).toBeUndefined();
    expect(promptStore().queuedBySession[s]).toHaveLength(1);
    expect(promptStore().inFlightBySession[s]).toBe(true);
    expect(promptStore().optimisticMessagesBySession[s]).toHaveLength(1);
    expect(promptStore().queuedBySession[other]).toHaveLength(1);
  });

  it('clearQueued / clearInFlight drop the state fields', () => {
    const s = sid();
    promptStore().restoreQueueEntry(s, { ...envelope('a'), id: 'a' });
    promptStore().setInFlight(s, true);
    promptStore().clearQueued(s);
    promptStore().clearInFlight(s);
    expect(promptStore().queuedBySession[s]).toBeUndefined();
    expect(promptStore().inFlightBySession[s]).toBeUndefined();
  });
});

function queuedInput(promptId: string): AppQueuedInput {
  return {
    promptId,
    content: [{ type: 'text', text: `text of ${promptId}` }],
    createdAt: '2026-12-05T00:00:00.000Z',
  };
}

describe('server queue mirror', () => {
  it('movedQueue reorders prompt entries by prompt id', () => {
    const entries = [queuedInput('a'), queuedInput('c'), queuedInput('b')];
    expect(movedQueue(entries, 'b', 'a')?.map((e) => e.promptId)).toEqual(['b', 'a', 'c']);
    expect(movedQueue(entries, 'a')?.map((e) => e.promptId)).toEqual(['c', 'b', 'a']);
    expect(movedQueue(entries, 'missing', 'a')).toBeUndefined();
    expect(movedQueue(entries, 'a', 'missing')).toBeUndefined();
    expect(movedQueue(entries, 'a', 'a')).toBeUndefined();
  });

  it('tracks confirmed snapshots across optimistic moves and restores on failure', () => {
    const s = sid();
    promptStore().setQueue(s, [queuedInput('a'), queuedInput('b'), queuedInput('c')]);
    promptStore().showQueue(s, movedQueue(promptStore().queueBySession[s] ?? [], 'c', 'a')!);
    promptStore().confirmQueueMove(s, 'c', 'a');
    promptStore().showQueue(s, movedQueue(promptStore().queueBySession[s] ?? [], 'b', 'c')!);
    expect((promptStore().queueBySession[s] ?? []).map((e) => e.promptId)).toEqual(['b', 'c', 'a']);
    promptStore().restoreConfirmedQueue(s);
    expect((promptStore().queueBySession[s] ?? []).map((e) => e.promptId)).toEqual(['c', 'a', 'b']);
  });

  it('keeps listed optimistic bubbles until echoed and only prunes withdrawn ones on reconnect', () => {
    const s = sid();
    promptStore().addOptimisticMessage(s, bubble('m1', { 'kimiWeb.promptId': 'p1', 'kimiWeb.queued': true }));
    promptStore().setQueue(s, [queuedInput('p1')]);
    expect((promptStore().optimisticMessagesBySession[s] ?? []).map((m) => m.id)).toEqual(['m1']);

    promptStore().setQueue(s, []);
    expect((promptStore().optimisticMessagesBySession[s] ?? []).map((m) => m.id)).toEqual(['m1']);

    promptStore().addOptimisticMessage(s, bubble('m2', { 'kimiWeb.promptId': 'p2', 'kimiWeb.queued': true }));
    promptStore().awaitQueueSnapshots();
    promptStore().setQueue(s, [queuedInput('p2')]);
    expect((promptStore().optimisticMessagesBySession[s] ?? []).map((m) => m.id)).toEqual(['m2']);
  });

  it('drops optimistic bubbles for withdrawn prompt ids while keeping normal dequeues and same-tick requeues', () => {
    const s = sid();
    promptStore().addOptimisticMessage(s, bubble('m1', { 'kimiWeb.promptId': 'p1', 'kimiWeb.queued': true }));
    promptStore().addOptimisticMessage(s, bubble('m2', { 'kimiWeb.promptId': 'p2', 'kimiWeb.queued': true }));
    promptStore().setQueue(s, [queuedInput('p1'), queuedInput('p2')]);

    promptStore().setQueue(s, [queuedInput('p2')]);
    expect((promptStore().optimisticMessagesBySession[s] ?? []).map((m) => m.id)).toEqual(['m1', 'm2']);

    promptStore().setQueue(s, [queuedInput('p2')], ['p1']);
    expect((promptStore().optimisticMessagesBySession[s] ?? []).map((m) => m.id)).toEqual(['m2']);

    promptStore().setQueue(s, [queuedInput('p2')], ['p2']);
    expect((promptStore().optimisticMessagesBySession[s] ?? []).map((m) => m.id)).toEqual(['m2']);

    promptStore().setQueue(s, [], ['p2']);
    expect(promptStore().optimisticMessagesBySession[s]).toBeUndefined();
  });

  it('marks a queued optimistic bubble as dequeued only after it leaves the server queue without being canceled', () => {
    const s = sid();
    promptStore().setQueue(s, [queuedInput('p1')]);
    promptStore().addOptimisticMessage(s, bubble('m2', { 'kimiWeb.promptId': 'p2', 'kimiWeb.queued': true }));

    promptStore().setQueue(s, [queuedInput('p1')]);
    expect(promptStore().optimisticMessagesBySession[s]?.[0]?.metadata?.['kimiWeb.dequeued']).toBeUndefined();

    promptStore().setQueue(s, [queuedInput('p1'), queuedInput('p2')]);
    expect(promptStore().optimisticMessagesBySession[s]?.[0]?.metadata?.['kimiWeb.dequeued']).toBeUndefined();

    promptStore().setQueue(s, [queuedInput('p2')]);
    promptStore().setQueue(s, []);
    expect(promptStore().optimisticMessagesBySession[s]?.[0]?.metadata?.['kimiWeb.queued']).toBe(true);
    expect(promptStore().optimisticMessagesBySession[s]?.[0]?.metadata?.['kimiWeb.dequeued']).toBe(true);
  });

  it('dropQueueEntry and clearQueue remove mirrored entries', () => {
    const s = sid();
    promptStore().setQueue(s, [queuedInput('a'), queuedInput('b')]);
    promptStore().dropQueueEntry(s, 'a');
    expect((promptStore().queueBySession[s] ?? []).map((e) => e.promptId)).toEqual(['b']);
    promptStore().clearQueue(s);
    expect(promptStore().queueBySession[s]).toBeUndefined();
  });

  it('tracks a scheduled compaction separately from the prompt queue and forgets it with prompt state', () => {
    const s = sid();
    promptStore().setQueue(s, [queuedInput('p1')]);
    promptStore().setPendingCompaction(s, { promptId: 'c1', instruction: 'keep decisions' });
    expect(promptStore().pendingCompactionBySession[s]).toEqual({ promptId: 'c1', instruction: 'keep decisions' });
    expect((promptStore().queueBySession[s] ?? []).map((e) => e.promptId)).toEqual(['p1']);

    promptStore().clearQueue(s);
    expect(promptStore().pendingCompactionBySession[s]).toEqual({ promptId: 'c1', instruction: 'keep decisions' });

    promptStore().setPendingCompaction(s, undefined);
    expect(promptStore().pendingCompactionBySession[s]).toBeUndefined();

    promptStore().setPendingCompaction(s, { promptId: 'c2' });
    promptStore().forgetPromptState(s);
    expect(promptStore().pendingCompactionBySession[s]).toBeUndefined();
  });
});
