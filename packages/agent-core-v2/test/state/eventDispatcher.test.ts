/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import { queryObjects } from 'node:v8';
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { SyncDescriptor } from '#/_base/di/descriptors';
import type { CollectionView } from '#/_base/di/collection';
import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import {
  resetUnexpectedErrorHandler,
  setUnexpectedErrorHandler,
} from '#/_base/errors/unexpectedError';
import { BugIndicatingError } from '#/_base/errors/errors';
import { ILogService } from '#/_base/log/log';
import { AgentSpaceImpl } from '#/agent/agentContext/agentSpace';
import { ContextAppendLoopEvent, ContextUndo } from '#/agent/contextMemory/contextEvents';
import { IAgentBlobService } from '#/agent/blob/agentBlobService';
import { LoopJournal } from '#/agent/loop/journal';
import { TurnPrompt } from '#/agent/loop/turnOps';
import { IAgentScopeContext, makeAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { AgentStateService } from '#/agent/state/agentStateService';
import { IEventBus } from '#/app/event/eventBus';
import { EventBusService } from '#/app/event/eventBusService';
import { Event2, event2FromRecord } from '#/app/event/event2';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import { AgentModel, type AgentModelDefinition } from '#/state/agentModel';
import { IEventDispatcher, type DurableAgentRuntimeParticipant } from '#/state/eventDispatcher';
import { CycleError, EventDispatcherService } from '#/state/eventDispatcherService';
import type { EventStateContributionRecord } from '#/state/stateContribution';
import { SubagentSpawned, SubagentStarted, SubagentCompleted, SubagentFailed, SubagentCancelled } from '#/features/subagent/session/mirrorAgentRun';
import { UsageRecord } from '#/features/usage/agent/usageOps';
import { UsageAgentModelDefinition } from '#/features/usage/session/usageAgentModel';
import { defineState } from '#/state/state';
import { IWireService } from '#/wire/wire';
import type { WireRecord } from '#/wire/record';

import { registerAppendLogStore } from '../persistence/appendLog';
import { noopLogger, recordingWireLog, registerTestAgentWire, registerTestEventDispatcher, stubAgentWire, testWireScope } from '../wire/stubs';

const noopBlob: IAgentBlobService = {
  _serviceBrand: undefined,
  dehydrateParts: (parts) => ({ parts, blobs: [] }),
  writeBlobs: async () => {},
  loadParts: async (parts) => parts,
  isBlobRef: () => false,
};

function stubWireJournal(journal: WireRecord[]): IWireService {
  return {
    ...stubAgentWire(),
    seal: async () => {},
    open: async () => {},
    ensureOpened: async () => {},
    appendRecord: (record) => {
      journal.push(record as WireRecord);
    },
    append: (record) => {
      journal.push(record as WireRecord);
    },
    readJournal: async function* () {
      for (const record of journal) yield record;
    },
    readRestoreChains: () => ({ restorable: [...journal], journal: [...journal] }),
    readRestorableChain: () => [...journal],
    readJournalChain: () => [...journal],
    readTaskRestore: async () => {
      const tasks = journal.filter((record) => record.type.startsWith('task.'));
      return { restorable: tasks, journal: tasks, delivered: new Set<string>() };
    },
    readHumanChain: () => [],
    readLoopChain: () => [],
    readHumanJournal: () => [],
    read: async function* () {
      for (const record of journal) yield record;
    },
    readRaw: async function* () {
      for (const record of journal) yield record;
    },
    journalRef: { tree: 'stub', branch: 'main' },
    switchBranch: async () => {
      throw new Error('stubWireJournal.switchBranch is not implemented');
    },
    branches: () => ['main'],
    nextSeq: () => journal.length + 1,
    settled: async () => {},
    flush: async () => {}, drainPersisted: async () => {},
    lineCount: () => journal.length,
    lastContextClearLine: () => undefined,
    journalPath: () => undefined,
    externallyModified: () => false,
  };
}

interface CounterState {
  value: number;
}

class CounterAdd extends Event2<{ by: number }> {
  static override readonly type = 'state.test.counter.add';
  static override readonly durable = true;
  static override readonly schema = z.object({ by: z.number() });
}
interface CounterAdd extends z.infer<typeof CounterAdd.schema> {}

class CounterChanged extends Event2<{ value: number }> {
  static override readonly type = 'state.test.counter.changed';
  static override readonly observable = true;
}
interface CounterChanged {
  value: number;
}

class CounterSet extends Event2<{ value: number }> {
  static override readonly type = 'state.test.counter.set';
  static override readonly durable = true;
  static override readonly schema = z.object({ value: z.number() });
}
interface CounterSet extends z.infer<typeof CounterSet.schema> {}

class FailingEvent extends Event2<Record<string, never>> {
  static override readonly type = 'state.test.failing';
  static override readonly durable = true;
  static override readonly schema = z.object({});
}

class PingEvent extends Event2<Record<string, never>> {
  static override readonly type = 'state.test.ping';
}

const counterKey = defineState('state.test.counter', () => ({ value: 0 })).replayable({
  schema: z.object({ value: z.number() }),
})
  .on(CounterAdd, (s, e, ctx) => {
    s.value += e.by;
    ctx.emit(new CounterChanged({ value: s.value }));
  })
  .on(CounterSet, (s, e) => {
    s.value = e.value;
  })
  .on(FailingEvent, (s) => {
    s.value = 999;
  });

const otherKey = defineState('state.test.other', () => ({ seen: [] as string[] })).replayable({
  schema: z.object({ seen: z.array(z.string()) }),
})
  .on(CounterAdd, (s) => {
    s.seen.push('add');
  })
  .on(FailingEvent, () => {
    throw new Error('fold failure');
  });

interface CheckpointedState {
  items: string[];
}

class ItemAdd extends Event2<{ item: string }> {
  static override readonly type = 'state.test.item.add';
  static override readonly durable = true;
  static override readonly schema = z.object({ item: z.string() });
}
interface ItemAdd extends z.infer<typeof ItemAdd.schema> {}

class AnchorEvent extends Event2<Record<string, never>> {
  static override readonly type = 'state.test.anchor';
  static override readonly durable = true;
  static override readonly schema = z.object({});
}
interface AnchorEvent extends z.infer<typeof AnchorEvent.schema> {}

class UndoEvent extends Event2<{ count: number }> {
  static override readonly type = 'state.test.undo';
  static override readonly durable = true;
  static override readonly schema = z.object({ count: z.number() });
}
interface UndoEvent extends z.infer<typeof UndoEvent.schema> {}

class ClearEvent extends Event2<Record<string, never>> {
  static override readonly type = 'state.test.clear';
  static override readonly durable = true;
  static override readonly schema = z.object({});
}
interface ClearEvent extends z.infer<typeof ClearEvent.schema> {}

const checkpointedKey = defineState(
  'state.test.checkpointed',
  (): CheckpointedState => ({ items: [] }),
).replayable({ schema: z.object({ items: z.array(z.string()) }) })
  .on(ItemAdd, (s, e) => {
    s.items.push(e.item);
  })
  .on(AnchorEvent, (s, e, ctx) => {
    ctx.checkpoint();
  })
  .on(UndoEvent, (s, e, ctx) => {
    ctx.undoToCheckpoint(e.count);
  })
  .on(ClearEvent, (s, e, ctx) => {
    ctx.clearCheckpoints();
  });

let disposables: DisposableStore;
let ix: TestInstantiationService;
let dispatcher: IEventDispatcher;
let agentState: IAgentStateService;
let bus: IEventBus;
let journal: WireRecord[];

function replayServices(): TestInstantiationService {
  const replay = disposables.add(new TestInstantiationService());
  replay.set(ILogService, noopLogger);
  replay.set(IAgentScopeContext, makeAgentScopeContext({ agentId: 'main', agentScope: 'agents/main' }));
  return replay;
}

beforeEach(() => {
  disposables = new DisposableStore();
  ix = disposables.add(new TestInstantiationService());
  ix.set(ILogService, noopLogger);
  ix.set(IAgentScopeContext, makeAgentScopeContext({ agentId: 'main', agentScope: 'agents/main' }));
  ix.set(IEventBus, new SyncDescriptor(EventBusService));
  ix.set(IAgentBlobService, noopBlob);
  bus = ix.get(IEventBus);
  journal = [];
  ix.set(IWireService, stubWireJournal(journal));
  ix.set(IAgentStateService, new AgentStateService());
  ix.set(IEventDispatcher, new SyncDescriptor(EventDispatcherService));
  dispatcher = ix.get(IEventDispatcher);
  agentState = ix.get(IAgentStateService);
  agentState.contributeState(counterKey);
  agentState.contributeState(otherKey);
  agentState.contributeState(checkpointedKey);
});

afterEach(() => disposables.dispose());

describe('EventDispatcherService', () => {
  it('persists subagent lifecycle facts and replays them without publishing or rerunning work', async () => {
    const seen: string[] = [];
    disposables.add(bus.subscribe((event) => seen.push(event.type)));
    const events = [
      new SubagentSpawned({ subagentId: 'child', subagentName: 'explore', parentAgentId: 'main', callerAgentId: 'main', parentToolCallId: 'swarm-a', swarmIndex: 2, runInBackground: false }, 1000),
      new SubagentStarted({ subagentId: 'child' }, 1100),
      new SubagentCompleted({ subagentId: 'child', resultSummary: 'done' }, 1200),
      new SubagentFailed({ subagentId: 'other', error: 'failed' }, 1300),
      new SubagentCancelled({ subagentId: 'cancelled' }, 1400),
    ];
    for (const event of events) await dispatcher.dispatch(event);
    expect(journal).toEqual(events.map((event) => event.serialize()));
    expect(seen).toEqual(events.map((event) => event.type));
    await dispatcher.restore();
    expect(seen).toHaveLength(events.length);
    expect(journal).toHaveLength(events.length);
  });

  it('folds a durable event into state and appends the serialized record', async () => {
    await dispatcher.dispatch(new CounterAdd({ by: 3 }));

    expect(agentState.get(counterKey)).toEqual({ value: 3 });
    expect(agentState.get(otherKey)).toEqual({ seen: ['add'] });
    expect(journal).toEqual([{ type: 'state.test.counter.add', by: 3, time: expect.any(Number) }]);
  });

  it('publishes observable events after commit; fold-emitted events follow', async () => {
    const order: string[] = [];
    disposables.add(
      bus.subscribe(CounterChanged, (event) => {
        expect(agentState.get(counterKey).value).toBe(event.value);
        order.push(`changed:${event.value}`);
      }),
    );

    await dispatcher.dispatch(new CounterAdd({ by: 5 }));

    expect(order).toEqual(['changed:5']);
  });

  it('runs commit listeners after fold and wire append while queueing reentrant dispatches before drain', async () => {
    const order: string[] = [];
    disposables.add(bus.subscribe(CounterChanged, (event) => order.push(`bus:changed:${event.value}`)));
    const subscription = dispatcher.onDidCommit(CounterAdd, (event) => {
      order.push(`commit:${event.by}:${agentState.get(counterKey).value}:${journal.map((r) => r.type).join(',')}`);
      void dispatcher.dispatch(new CounterSet({ value: 100 }));
    });

    expect(() => dispatcher.onDidCommit(PingEvent, () => {})).toThrow(BugIndicatingError);

    await dispatcher.dispatch(new CounterAdd({ by: 5 }));
    expect(order).toEqual(['commit:5:5:state.test.counter.add', 'bus:changed:5']);
    expect(journal.map((record) => record.type)).toEqual([
      'state.test.counter.add',
      'state.test.counter.set',
    ]);
    expect(agentState.get(counterKey).value).toBe(100);

    order.length = 0;
    subscription.dispose();
    await dispatcher.dispatch(new CounterAdd({ by: 2 }));
    expect(order).toEqual(['bus:changed:102']);

    order.length = 0;
    const replaySubscription = dispatcher.onDidCommit(CounterAdd, () => order.push('replay-commit'));
    await dispatcher.restore();
    expect(order).toEqual([]);
    replaySubscription.dispose();
  });

  it('runs dispatch listeners after the queue drains and outside the dispatching critical section', async () => {
    const order: string[] = [];
    const subscription = dispatcher.onDidDispatch(CounterAdd, (event) => {
      order.push(`didDispatch:${event.by}:${journal.map((r) => r.type).join(',')}`);
      void dispatcher.dispatch(new CounterSet({ value: 200 })).then(() => {
        order.push(`nested:${agentState.get(counterKey).value}`);
      });
    });
    dispatcher.onDidCommit(CounterAdd, () => {
      order.push('commit');
      void dispatcher.dispatch(new CounterSet({ value: 100 }));
    });

    expect(() => dispatcher.onDidDispatch(PingEvent, () => {})).toThrow(BugIndicatingError);

    await dispatcher.dispatch(new CounterAdd({ by: 5 }));
    await Promise.resolve();
    expect(order).toEqual([
      'commit',
      `didDispatch:5:state.test.counter.add,state.test.counter.set`,
      'nested:200',
    ]);
    expect(journal.map((record) => record.type)).toEqual([
      'state.test.counter.add',
      'state.test.counter.set',
      'state.test.counter.set',
    ]);

    order.length = 0;
    subscription.dispose();
    await dispatcher.dispatch(new CounterAdd({ by: 1 }));
    expect(order).toEqual(['commit']);

    order.length = 0;
    const replaySubscription = dispatcher.onDidDispatch(CounterAdd, () => order.push('replay-dispatch'));
    await dispatcher.restore();
    expect(order).toEqual([]);
    replaySubscription.dispose();
  });

  it('does not publish or persist non-observable transient events', async () => {
    const seen: string[] = [];
    disposables.add(bus.subscribe((event) => seen.push(event.type)));

    await dispatcher.dispatch(new PingEvent({}));

    expect(seen).toEqual([]);
    expect(journal).toEqual([]);
  });

  it('commits all-or-nothing: a throwing fold leaves every state untouched', async () => {
    await dispatcher.dispatch(new CounterAdd({ by: 2 }));
    journal.length = 0;

    await expect(dispatcher.dispatch(new FailingEvent({}))).rejects.toThrow('fold failure');

    expect(agentState.get(counterKey).value).toBe(2);
    expect(agentState.get(otherKey).seen).toEqual(['add']);
    expect(journal).toEqual([]);
  });

  it('returns the same reference from getState when a fold is a no-op', async () => {
    const before = agentState.get(counterKey);
    await dispatcher.dispatch(new CounterSet({ value: 0 }));
    expect(agentState.get(counterKey)).toBe(before);
    expect(journal).toHaveLength(1);
  });

  it('queues reentrant dispatch from subscribers behind the current event', async () => {
    const order: string[] = [];
    let chained = false;
    disposables.add(
      bus.subscribe(CounterChanged, () => {
        order.push('changed');
        if (!chained) {
          chained = true;
          void dispatcher.dispatch(new CounterSet({ value: 100 }));
        }
      }),
    );

    await dispatcher.dispatch(new CounterAdd({ by: 1 }));

    expect(order).toEqual(['changed']);
    expect(agentState.get(counterKey).value).toBe(100);
    expect(journal.map((r) => r.type)).toEqual([
      'state.test.counter.add',
      'state.test.counter.set',
    ]);
  });

  it('rejects the failed and unexecuted reentrant dispatches without leaving promises pending', async () => {
    const queued: Promise<void>[] = [];
    disposables.add(
      bus.subscribe(CounterChanged, () => {
        queued.push(dispatcher.dispatch(new FailingEvent({})));
        queued.push(dispatcher.dispatch(new CounterSet({ value: 100 })));
      }),
    );

    await expect(dispatcher.dispatch(new CounterAdd({ by: 1 }))).rejects.toThrow('fold failure');
    const settled = await Promise.allSettled(queued);

    expect(settled).toHaveLength(2);
    expect(settled[0]).toMatchObject({ status: 'rejected', reason: expect.any(Error) });
    expect(settled[1]).toMatchObject({ status: 'rejected', reason: expect.any(Error) });
    expect(agentState.get(counterKey).value).toBe(1);
    expect(journal.map((record) => record.type)).toEqual(['state.test.counter.add']);
  });

  it('rejects only the unexecuted queued promise with CycleError past MAX_DRAIN', async () => {
    class LoopBack extends Event2<Record<string, never>> {
      static override readonly type = 'state.test.loopback';
      static override readonly observable = true;
    }
    const queued: Promise<void>[] = [];
    disposables.add(
      bus.subscribe(LoopBack, () => {
        queued.push(dispatcher.dispatch(new LoopBack({})));
      }),
    );

    await expect(dispatcher.dispatch(new LoopBack({}))).rejects.toBeInstanceOf(CycleError);
    const settled = await Promise.allSettled(queued);

    expect(settled).toHaveLength(101);
    expect(settled.slice(0, 100).every((result) => result.status === 'fulfilled')).toBe(true);
    expect(settled[100]).toMatchObject({
      status: 'rejected',
      reason: expect.any(CycleError),
    });
  });

  it('rolls back to replay-time snapshot checkpoints on unpaired undo records and gates live undo', async () => {
    await dispatcher.dispatch(new ItemAdd({ item: 'a' }));
    await dispatcher.dispatch(new AnchorEvent({}));
    await dispatcher.dispatch(new ItemAdd({ item: 'b' }));
    await dispatcher.dispatch(new AnchorEvent({}));
    await dispatcher.dispatch(new ItemAdd({ item: 'c' }));
    expect(agentState.get(checkpointedKey).items).toEqual(['a', 'b', 'c']);

    await dispatcher.dispatch(new UndoEvent({ count: 1 }));
    expect(agentState.get(checkpointedKey).items).toEqual(['a', 'b', 'c']);

    journal.push(new UndoEvent({ count: 1 }).serialize());
    journal.push(new UndoEvent({ count: 1 }).serialize());

    const ix2 = replayServices();
    ix2.set(IEventBus, new SyncDescriptor(EventBusService));
    ix2.set(IAgentBlobService, noopBlob);
    ix2.set(IWireService, stubWireJournal([...journal]));
    ix2.set(IAgentStateService, new AgentStateService());
    ix2.set(IEventDispatcher, new SyncDescriptor(EventDispatcherService));
    const replayed = ix2.get(IEventDispatcher);
    const replayedState = ix2.get(IAgentStateService);
    replayedState.contributeState(checkpointedKey);

    await replayed.restore();

    expect(replayedState.get(checkpointedKey).items).toEqual(['a']);
  });

  it('bounds replay-time checkpoint stacks at clear records and ignores undos beyond the stack', async () => {
    journal.push(
      new ItemAdd({ item: 'a' }).serialize(),
      new AnchorEvent({}).serialize(),
      new ClearEvent({}).serialize(),
      new ItemAdd({ item: 'b' }).serialize(),
      new AnchorEvent({}).serialize(),
      new ItemAdd({ item: 'c' }).serialize(),
      new UndoEvent({ count: 1 }).serialize(),
      new UndoEvent({ count: 1 }).serialize(),
    );

    const ix2 = replayServices();
    ix2.set(IEventBus, new SyncDescriptor(EventBusService));
    ix2.set(IAgentBlobService, noopBlob);
    ix2.set(IWireService, stubWireJournal([...journal]));
    ix2.set(IAgentStateService, new AgentStateService());
    ix2.set(IEventDispatcher, new SyncDescriptor(EventDispatcherService));
    const replayed = ix2.get(IEventDispatcher);
    const replayedState = ix2.get(IAgentStateService);
    replayedState.contributeState(checkpointedKey);

    await replayed.restore();

    expect(replayedState.get(checkpointedKey).items).toEqual(['a', 'b']);
  });

  it('restores silently from the journal: folds run, nothing published or appended', async () => {
    await dispatcher.dispatch(new ItemAdd({ item: 'x' }));
    await dispatcher.dispatch(new AnchorEvent({}));
    await dispatcher.dispatch(new ItemAdd({ item: 'y' }));
    const records = [...journal];

    const seen: string[] = [];
    disposables.add(bus.subscribe((event) => seen.push(event.type)));

    const ix2 = replayServices();
    ix2.set(IEventBus, new SyncDescriptor(EventBusService));
    ix2.set(IAgentBlobService, noopBlob);
    const replayJournal = [...records];
    ix2.set(IWireService, stubWireJournal(replayJournal));
    ix2.set(IAgentStateService, new AgentStateService());
    ix2.set(IEventDispatcher, new SyncDescriptor(EventDispatcherService));
    const replayed = ix2.get(IEventDispatcher);
    const replayedState = ix2.get(IAgentStateService);
    replayedState.contributeState(checkpointedKey);

    await replayed.restore();

    expect(replayedState.get(checkpointedKey).items).toEqual(['x', 'y']);
    expect(seen).toEqual([]);
    expect(replayJournal).toEqual(records);
  });

  it('keeps live dispatch immediate during initial restore and includes it in replay', async () => {
    const replay = new ItemAdd({ item: 'replay' }).serialize();
    const wire = stubWireJournal(journal);
    wire.readRestoreChains = () => ({
      restorable: [replay, ...journal],
      journal: [replay, ...journal],
    });
    const ix2 = replayServices();
    ix2.set(IEventBus, new SyncDescriptor(EventBusService));
    ix2.set(IAgentBlobService, noopBlob);
    ix2.set(IWireService, wire);
    ix2.set(IAgentStateService, new AgentStateService());
    ix2.set(IEventDispatcher, new SyncDescriptor(EventDispatcherService));
    const restoringDispatcher = ix2.get(IEventDispatcher);
    const restoringState = ix2.get(IAgentStateService);
    restoringState.contributeState(counterKey);
    restoringState.contributeState(otherKey);
    restoringState.contributeState(checkpointedKey);
    const restoring = restoringDispatcher.restore();
    expect(restoringDispatcher.restorePhase).toBe('restoring');
    const live = restoringDispatcher.dispatch(new ItemAdd({ item: 'live' }));
    let settled = false;
    void live.then(() => {
      settled = true;
    });
    await live;
    expect(settled).toBe(true);

    await restoring;
    expect(restoringState.get(checkpointedKey).items).toEqual(['replay', 'live']);
  });

  it('rebuilds partially replayed state from scratch on rerun after a fold failure', async () => {
    journal.push(new ItemAdd({ item: 'a' }).serialize(), new FailingEvent({}).serialize());

    await expect(dispatcher.restore()).rejects.toThrow('fold failure');
    expect(agentState.get(checkpointedKey).items).toEqual(['a']);

    journal.length = 0;
    journal.push(new ItemAdd({ item: 'b' }).serialize());
    await dispatcher.restore();
    expect(agentState.get(checkpointedKey).items).toEqual(['b']);
    expect(Object.isFrozen(agentState.get(checkpointedKey))).toBe(true);
  });

  it('freezes replayed and undo-restored state after restore while leaving untouched keys unfrozen', async () => {
    journal.push(
      new ItemAdd({ item: 'a' }).serialize(),
      new AnchorEvent({}).serialize(),
      new ItemAdd({ item: 'b' }).serialize(),
      new AnchorEvent({}).serialize(),
      new ItemAdd({ item: 'c' }).serialize(),
      new UndoEvent({ count: 1 }).serialize(),
      new UndoEvent({ count: 1 }).serialize(),
    );

    const ix2 = replayServices();
    ix2.set(IEventBus, new SyncDescriptor(EventBusService));
    ix2.set(IAgentBlobService, noopBlob);
    ix2.set(IWireService, stubWireJournal([...journal]));
    ix2.set(IAgentStateService, new AgentStateService());
    ix2.set(IEventDispatcher, new SyncDescriptor(EventDispatcherService));
    const replayed = ix2.get(IEventDispatcher);
    const replayedState = ix2.get(IAgentStateService);
    replayedState.contributeState(counterKey);
    replayedState.contributeState(otherKey);
    replayedState.contributeState(checkpointedKey);

    await replayed.restore();

    const state = replayedState.get(checkpointedKey);
    expect(state.items).toEqual(['a']);
    expect(Object.isFrozen(state)).toBe(true);
    expect(Object.isFrozen(state.items)).toBe(true);
    const other = replayedState.get(otherKey);
    expect(Object.isFrozen(other)).toBe(true);
    expect(Object.isFrozen(other.seen)).toBe(false);
  });

  it('skips unknown and malformed records during restore and reports them', async () => {
    const errors: unknown[] = [];
    setUnexpectedErrorHandler((error) => errors.push(error));
    try {
      const ix2 = replayServices();
      ix2.set(IEventBus, new SyncDescriptor(EventBusService));
      ix2.set(IAgentBlobService, noopBlob);
      ix2.set(
        IWireService,
        stubWireJournal([
          { type: 'state.test.unknown', value: 1, time: 1 },
          { type: 'staleGuard.recorded', path: '/tmp/a.txt', mtimeMs: 111, time: 1 },
          { type: 'staleGuard.cleared', time: 1 },
          { type: 'state.test.item.add', item: 42, time: 2 },
          { type: 'state.test.item.add', item: 'ok', time: 3 },
        ]),
      );
      ix2.set(IAgentStateService, new AgentStateService());
      const restoreLog: { level: string; message: string; payload?: unknown }[] = [];
      const capturingLogger: ILogService = {
        _serviceBrand: undefined,
        level: 'debug',
        error: () => {},
        warn: (message, payload) => restoreLog.push({ level: 'warn', message, payload }),
        info: () => {},
        debug: () => {},
        child: () => capturingLogger,
        setLevel: () => {},
        flush: async () => {},
      };
      ix2.stub(ILogService, capturingLogger);
      ix2.set(IEventDispatcher, new SyncDescriptor(EventDispatcherService));
      const replayed = ix2.get(IEventDispatcher);
      const replayedState = ix2.get(IAgentStateService);
      replayedState.contributeState(checkpointedKey);

      await replayed.restore();

      expect(replayedState.get(checkpointedKey).items).toEqual(['ok']);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({ code: 'wire.unknown_record' });
      expect(restoreLog.map((entry) => entry.message)).toEqual([
        "Unknown wire record type 'state.test.unknown' skipped during restore",
      ]);
      expect(restoreLog[0]?.payload).toMatchObject({
        code: 'wire.unknown_record',
        type: 'state.test.unknown',
      });
    } finally {
      resetUnexpectedErrorHandler();
    }
  });

  it('serializes durable events to the flat record shape and parses them back with record time', async () => {
    const event = new CounterAdd({ by: 7 });
    expect(event.serialize()).toEqual({
      type: 'state.test.counter.add',
      by: 7,
      time: event.time,
    });

    const parsed = event2FromRecord(CounterAdd, {
      type: 'state.test.counter.add',
      by: 9,
      extra: 'stripped',
      time: 1234,
    });
    expect(parsed).toBeInstanceOf(CounterAdd);
    expect(parsed!.time).toBe(1234);
    expect((parsed as CounterAdd).by).toBe(9);
    expect(event2FromRecord(CounterAdd, { type: 'state.test.counter.add', by: 'nan' })).toBeUndefined();
  });

  it('freezes committed state against mutation', async () => {
    await dispatcher.dispatch(new CounterAdd({ by: 1 }));
    const state = agentState.get(counterKey);
    expect(Object.isFrozen(state)).toBe(true);
    expect(() => {
      (state as { value: number }).value = 5;
    }).toThrow();
  });

  it('rolls back every registry and fold index change when a late contribution fails during catch-up', async () => {
    await dispatcher.dispatch(new CounterAdd({ by: 13 }));
    await dispatcher.restore();
    const lateKey = defineState('state.test.late', () => 0)
      .replayable({ schema: z.number() })
      .on(CounterAdd, (state, event) => {
        if (event.by === 13) throw new Error('late fold failure');
        return state + event.by;
      });

    expect(() => agentState.contributeState(lateKey)).toThrow('late fold failure');
    expect(agentState.has(lateKey)).toBe(false);
    expect(agentState.replayableKeys()).not.toContain(lateKey);
    await expect(dispatcher.dispatch(new CounterAdd({ by: 2 }))).resolves.toBeUndefined();
    expect(agentState.get(counterKey).value).toBe(15);
  });

  it('replays history into replayable states contributed during restore and from restore hooks', async () => {
    journal.push(new CounterAdd({ by: 3 }).serialize());
    const restore = dispatcher.restore();
    const midKey = defineState('state.test.late.mid', () => 0)
      .replayable({ schema: z.number() })
      .on(CounterAdd, (state, event) => state + event.by);
    agentState.contributeState(midKey);

    const hookKey = defineState('state.test.late.hook', () => 0)
      .replayable({ schema: z.number() })
      .on(CounterAdd, (state, event) => state + event.by);
    dispatcher.afterRestore('test-late-key', () => {
      agentState.contributeState(hookKey);
      expect(agentState.get(hookKey)).toBe(3);
    });

    await restore;
    expect(agentState.get(midKey)).toBe(3);
    expect(agentState.get(hookKey)).toBe(3);
    await dispatcher.dispatch(new CounterAdd({ by: 2 }));
    expect(agentState.get(midKey)).toBe(5);
    expect(agentState.get(hookKey)).toBe(5);
  });

  it('folds late undoable and cumulative states identically to batch replay across checkpoints, undo, and live events', async () => {
    const isolated = disposables.add(new TestInstantiationService());
    isolated.set(IEventBus, new SyncDescriptor(EventBusService));
    isolated.set(IAgentBlobService, noopBlob);
    isolated.set(IWireService, stubWireJournal([]));
    isolated.set(IAgentScopeContext, makeAgentScopeContext({ agentId: 'main', agentScope: 'agents/main' }));
    const scopedState = new AgentStateService();
    isolated.set(IAgentStateService, scopedState);
    isolated.set(ILogService, noopLogger);
    isolated.set(IEventDispatcher, new SyncDescriptor(EventDispatcherService));
    const scoped = isolated.get(IEventDispatcher);

    const prompt = (text: string) => new TurnPrompt({
      agentId: 'main',
      input: [{ type: 'text', text }],
      origin: { kind: 'user' },
    });
    const makeUndoableKey = (name: string) => defineState(name, (): CheckpointedState => ({ items: [] }))
      .replayable({ schema: z.object({ items: z.array(z.string()) }) })
      .undoable()
      .on(ItemAdd, (s, e) => {
        s.items.push(e.item);
      });
    const makeCumulativeKey = (name: string) => defineState(name, (): CheckpointedState => ({ items: [] }))
      .replayable({ schema: z.object({ items: z.array(z.string()) }) })
      .on(ItemAdd, (s, e) => {
        s.items.push(e.item);
      });

    await scoped.dispatch(prompt('a'));
    await scoped.dispatch(new ItemAdd({ item: 'a' }));
    await scoped.dispatch(prompt('b'));
    await scoped.dispatch(new ItemAdd({ item: 'b' }));
    await scoped.dispatch(new ContextUndo({ agentId: 'main', count: 1 }));

    const batchUndoable = makeUndoableKey('state.test.batch.undoable');
    const batchCumulative = makeCumulativeKey('state.test.batch.cumulative');
    scopedState.contributeState(batchUndoable);
    scopedState.contributeState(batchCumulative);
    await scoped.restore();
    await scoped.dispatch(new ItemAdd({ item: 'live-1' }));

    const lateUndoable = makeUndoableKey('state.test.late.undoable');
    const lateCumulative = makeCumulativeKey('state.test.late.cumulative');
    scopedState.contributeState(lateUndoable);
    scopedState.contributeState(lateCumulative);

    expect(scopedState.get(lateUndoable)).toEqual(scopedState.get(batchUndoable));
    expect(scopedState.get(lateUndoable)).toEqual({ items: ['a', 'live-1'] });
    expect(scopedState.get(lateCumulative)).toEqual(scopedState.get(batchCumulative));
    expect(scopedState.get(lateCumulative)).toEqual({ items: ['a', 'b', 'live-1'] });
    expect(Object.isFrozen(scopedState.get(lateUndoable))).toBe(true);
    expect(Object.isFrozen(scopedState.get(lateCumulative))).toBe(true);

    await scoped.dispatch(new ContextUndo({ agentId: 'main', count: 1 }));
    await scoped.restore();
    expect(scopedState.get(lateUndoable)).toEqual(scopedState.get(batchUndoable));
    expect(scopedState.get(lateUndoable)).toEqual({ items: [] });
    expect(scopedState.get(lateCumulative)).toEqual(scopedState.get(batchCumulative));

    await scoped.dispatch(new ItemAdd({ item: 'after-rerun' }));
    expect(scopedState.get(lateUndoable)).toEqual(scopedState.get(batchUndoable));
    expect(scopedState.get(lateUndoable)).toEqual({ items: ['after-rerun'] });
  });

  it('rejects a duplicate durable participant id without replacing the first attachment', () => {
    const participant = {
      id: 'runtime.test.duplicate',
      events: [],
      undoable: false,
      transition: () => {},
      getState: () => 0,
      commit: () => {},
    };
    const attachment = dispatcher.attach(participant);

    expect(() => dispatcher.attach({ ...participant })).toThrow(
      "Durable participant 'runtime.test.duplicate' is already attached",
    );
    attachment.dispose();
    expect(() => dispatcher.attach({ ...participant })).not.toThrow();
  });

  it('runs runtime attachments through the shared replay checkpoint pipeline', async () => {
    journal.push(
      new ItemAdd({ item: 'a' }).serialize(),
      new AnchorEvent({}).serialize(),
      new ItemAdd({ item: 'b' }).serialize(),
      new AnchorEvent({}).serialize(),
      new ItemAdd({ item: 'c' }).serialize(),
      new UndoEvent({ count: 2 }).serialize(),
    );
    let state: CheckpointedState = { items: [] };
    dispatcher.attach({
      id: 'runtime.test.checkpointed',
      events: [ItemAdd, AnchorEvent, UndoEvent],
      undoable: true,
      transition: (draft, event, ctx) => {
        if (event instanceof ItemAdd) draft.items.push(event.item);
        if (event instanceof AnchorEvent) ctx.checkpoint();
        if (event instanceof UndoEvent) ctx.undoToCheckpoint(event.count);
      },
      getState: () => state,
      commit: (next) => { state = next; },
    });

    await dispatcher.restore();

    expect(state.items).toEqual(['a']);

    await dispatcher.dispatch(new UndoEvent({ count: 1 }));
    expect(state.items).toEqual(['a']);
  });

  it('applies undo anchors and legacy undo records to an undoable participant through checkpoints', async () => {
    const isolated = new TestInstantiationService();
    const records: WireRecord[] = [];
    isolated.set(IEventBus, new SyncDescriptor(EventBusService));
    isolated.set(IAgentBlobService, noopBlob);
    isolated.set(IWireService, stubWireJournal(records));
    isolated.set(IAgentScopeContext, makeAgentScopeContext({ agentId: 'main', agentScope: 'agents/main' }));
    isolated.set(IAgentStateService, new AgentStateService());
    isolated.set(ILogService, noopLogger);
    isolated.set(IEventDispatcher, new SyncDescriptor(EventDispatcherService));
    const scoped = isolated.get(IEventDispatcher);
    const prompt = (text: string): TurnPrompt =>
      new TurnPrompt({
        agentId: 'main',
        input: [{ type: 'text', text }],
        origin: { kind: 'user' },
      });
    records.push(
      prompt('a').serialize(),
      prompt('b').serialize(),
      new ContextUndo({ agentId: 'main', count: 1 }).serialize(),
      prompt('c').serialize(),
    );
    let state: CheckpointedState = { items: [] };
    scoped.attach({
      id: 'runtime.test.legacy-undo',
      events: [TurnPrompt],
      undoable: true,
      transition: (draft, event) => {
        const part = (event as TurnPrompt).input[0];
        if (part?.type === 'text') draft.items.push(part.text);
      },
      getState: () => state,
      commit: (next) => { state = next; },
    });

    await scoped.restore();

    expect(state.items).toEqual(['a', 'c']);
    isolated.dispose();
  });

  it('brackets every restore pass with the replay hooks of runtime participants, failed passes included', async () => {
    journal.push(new ItemAdd({ item: 'a' }).serialize());
    const calls: string[] = [];
    let state: CheckpointedState = { items: [] };
    dispatcher.attach({
      id: 'runtime.test.replay-hooks',
      events: [ItemAdd],
      undoable: true,
      transition: (draft, event) => {
        if (event instanceof ItemAdd) draft.items.push(event.item);
      },
      onWillReplay: () => {
        calls.push(`will:${state.items.join(',')}`);
      },
      onDidReplay: (replayed, { ok }) => {
        calls.push(`did:${ok}:${replayed.items.join(',')}`);
        state = ok ? { items: [...replayed.items, 'settled'] } : replayed;
      },
      getState: () => state,
      commit: (next) => { state = next; },
    });

    await dispatcher.restore();
    expect(calls).toEqual(['did:true:a']);
    expect(state.items).toEqual(['a', 'settled']);

    journal.push(new ItemAdd({ item: 'b' }).serialize());
    await dispatcher.restore();
    expect(calls).toEqual(['did:true:a', 'will:a,settled', 'did:true:a,b']);
    expect(state.items).toEqual(['a', 'b', 'settled']);

    journal.push(new FailingEvent({}).serialize());
    await expect(dispatcher.restore()).rejects.toThrow('fold failure');
    expect(calls.slice(3)).toEqual(['will:a,b,settled', 'did:false:a,b']);
  });

  it('replays journal history into a late-attached participant and folds live events after', async () => {
    await dispatcher.dispatch(new ItemAdd({ item: 'a' }));
    await dispatcher.dispatch(new AnchorEvent({}));
    await dispatcher.dispatch(new ItemAdd({ item: 'b' }));
    await dispatcher.restore();

    let state: CheckpointedState = { items: [] };
    dispatcher.attach({
      id: 'runtime.test.late',
      events: [ItemAdd, AnchorEvent, UndoEvent],
      undoable: true,
      transition: (draft: CheckpointedState, event: unknown, ctx) => {
        if (event instanceof ItemAdd) draft.items.push(event.item);
        if (event instanceof AnchorEvent) ctx.checkpoint();
        if (event instanceof UndoEvent) ctx.undoToCheckpoint(event.count);
      },
      getState: () => state,
      commit: (next: CheckpointedState) => { state = next; },
    });

    expect(state.items).toEqual(['a', 'b']);

    await dispatcher.dispatch(new ItemAdd({ item: 'c' }));
    expect(state.items).toEqual(['a', 'b', 'c']);

    await dispatcher.dispatch(new UndoEvent({ count: 1 }));
    expect(state.items).toEqual(['a', 'b', 'c']);
  });

  it('registers a late-attached participant before its replay completion callback dispatches', async () => {
    await dispatcher.dispatch(new ItemAdd({ item: 'history' }));
    await dispatcher.restore();

    let state: CheckpointedState = { items: [] };
    dispatcher.attach({
      id: 'runtime.test.late-did-replay-dispatch',
      events: [ItemAdd],
      undoable: false,
      transition: (draft: CheckpointedState, event: unknown) => {
        if (event instanceof ItemAdd) draft.items.push(event.item);
      },
      onDidReplay: (_replayed, { ok }) => {
        if (ok) void dispatcher.dispatch(new ItemAdd({ item: 'from-did-replay' }));
      },
      getState: () => state,
      commit: (next: CheckpointedState) => { state = next; },
    });

    expect(state.items).toEqual(['history', 'from-did-replay']);
  });

  it('defers synchronous dispatch during late participant replay and commit until after indexing', async () => {
    await dispatcher.dispatch(new ItemAdd({ item: 'history' }));
    await dispatcher.restore();

    let state: CheckpointedState = { items: [] };
    let dispatchedFromCommit = false;
    dispatcher.attach({
      id: 'runtime.test.late-reentrant',
      events: [ItemAdd],
      undoable: false,
      transition: (draft: CheckpointedState, event: unknown) => {
        if (!(event instanceof ItemAdd)) return;
        draft.items.push(event.item);
        if (event.item === 'history') void dispatcher.dispatch(new ItemAdd({ item: 'from-transition' }));
      },
      commit: (next: CheckpointedState) => {
        state = next;
        if (dispatchedFromCommit || next.items.length === 0) return;
        dispatchedFromCommit = true;
        void dispatcher.dispatch(new ItemAdd({ item: 'from-commit' }));
      },
      getState: () => state,
    });

    expect(state.items).toEqual(['history', 'from-transition', 'from-commit']);
    expect(journal.map((record) => record['item'])).toEqual(['history', 'from-transition', 'from-commit']);
  });

  it('rejects reentrant dispatches queued during a failed late replay without indexing the participant', async () => {
    journal.push(new ItemAdd({ item: 'a' }).serialize(), new ItemAdd({ item: 'b' }).serialize());
    await dispatcher.restore();

    let queued: Promise<void> | undefined;
    const outcomes: boolean[] = [];
    const attachFailed = () => dispatcher.attach({
      id: 'runtime.test.late-reentrant-failure',
      events: [ItemAdd],
      undoable: false,
      transition: (_draft: CheckpointedState, event: unknown) => {
        if (!(event instanceof ItemAdd)) return;
        if (event.item === 'a') queued = dispatcher.dispatch(new ItemAdd({ item: 'queued' }));
        if (event.item === 'b') throw new Error('late replay boom');
      },
      onDidReplay: (_state, { ok }) => {
        outcomes.push(ok);
      },
      getState: () => ({ items: [] }),
      commit: () => {},
    });

    expect(attachFailed).toThrow('late replay boom');
    await expect(queued).rejects.toThrow('late replay boom');
    expect(outcomes).toEqual([false]);
    expect(journal.map((record) => record['item'])).toEqual(['a', 'b']);

    await dispatcher.dispatch(new ItemAdd({ item: 'after-failure' }));
    expect(journal.map((record) => record['item'])).toEqual(['a', 'b', 'after-failure']);
  });

  it('defers synchronous dispatch during post-restore state contribution until after indexing', async () => {
    await dispatcher.dispatch(new ItemAdd({ item: 'history' }));
    await dispatcher.restore();

    const lateKey = defineState('state.test.late.reentrant', (): CheckpointedState => ({ items: [] }))
      .replayable({ schema: z.object({ items: z.array(z.string()) }) })
      .on(ItemAdd, (s, e) => {
        s.items.push(e.item);
        if (e.item === 'history') void dispatcher.dispatch(new ItemAdd({ item: 'from-state-fold' }));
      });
    agentState.contributeState(lateKey);

    expect(agentState.get(lateKey).items).toEqual(['history', 'from-state-fold']);
    expect(journal.map((record) => record['item'])).toEqual(['history', 'from-state-fold']);
  });

  it('catches up a post-restore attach synchronously including prior post-restore live events', async () => {
    await dispatcher.dispatch(new ItemAdd({ item: 'history' }));
    await dispatcher.restore();
    await dispatcher.dispatch(new ItemAdd({ item: 'before-attach' }));

    let state: CheckpointedState = { items: [] };
    dispatcher.attach({
      id: 'runtime.test.late-gated',
      events: [ItemAdd],
      undoable: false,
      transition: (draft: CheckpointedState, event: unknown) => {
        if (event instanceof ItemAdd) draft.items.push(event.item);
      },
      getState: () => state,
      commit: (next: CheckpointedState) => { state = next; },
    });
    expect(state.items).toEqual(['history', 'before-attach']);

    await dispatcher.dispatch(new ItemAdd({ item: 'live' }));
    expect(state.items).toEqual(['history', 'before-attach', 'live']);
  });

  it('releases earlier parsed events before committing the last record of a large replay', async () => {
    const count = 4096;
    for (let i = 0; i < count; i++) journal.push({ type: ItemAdd.type, item: String(i) });
    let state = { seen: 0 };
    let live = count;
    dispatcher.attach({
      id: 'runtime.test.retained',
      events: [ItemAdd],
      undoable: true,
      transition: draft => {
        if (++draft.seen === count) live = queryObjects(ItemAdd, { format: 'count' });
      },
      getState: () => state,
      commit: next => { state = next; },
    });
    await dispatcher.restore();
    expect(state.seen).toBe(count);
    expect(live).toBeLessThan(count / 2);
    expect(agentState.get(checkpointedKey).items).toHaveLength(count);
  });

  it('replays a long journal without copying accumulated state per record: one working copy and one commit per participant, at restore and when attached late', async () => {
    const length = 300;
    for (let index = 0; index < length; index++) journal.push(new ItemAdd({ item: `item-${index}` }).serialize());
    const watch = (id: string) => {
      let state: CheckpointedState = { items: [] };
      const workingCopies = new Set<unknown>();
      let commits = 0;
      return {
        participant: {
          id,
          events: [ItemAdd],
          undoable: false,
          transition: (draft: CheckpointedState, event: unknown) => {
            workingCopies.add(draft);
            if (event instanceof ItemAdd) draft.items.push(event.item);
          },
          getState: () => state,
          commit: (next: CheckpointedState) => {
            commits++;
            state = next;
          },
        },
        replay: () => ({ items: state.items.length, workingCopies: workingCopies.size, commits }),
      };
    };
    const atRestore = watch('runtime.test.long.restore');
    const attachedLate = watch('runtime.test.long.late');

    dispatcher.attach(atRestore.participant);
    await dispatcher.restore();
    dispatcher.attach(attachedLate.participant);

    expect(atRestore.replay()).toEqual({ items: length, workingCopies: 1, commits: 1 });
    expect(attachedLate.replay()).toEqual({ items: length, workingCopies: 1, commits: 1 });
  });

  it('attaches participants before, during, and after restore with identical state, and rejects attach after dispose', async () => {
    journal.push(new ItemAdd({ item: 'a' }).serialize(), new ItemAdd({ item: 'b' }).serialize());
    const makeParticipant = (id: string) => {
      let state: CheckpointedState = { items: [] };
      return {
        participant: {
          id,
          events: [ItemAdd],
          undoable: false,
          transition: (draft: CheckpointedState, event: unknown) => {
            if (event instanceof ItemAdd) draft.items.push(event.item);
          },
          getState: () => state,
          commit: (next: CheckpointedState) => { state = next; },
        },
        read: () => state,
      };
    };
    const before = makeParticipant('runtime.test.phase.before');
    const during = makeParticipant('runtime.test.phase.during');
    const inHook = makeParticipant('runtime.test.phase.hook');
    const after = makeParticipant('runtime.test.phase.after');

    dispatcher.attach(before.participant);
    dispatcher.afterRestore('test-attach-in-hook', () => {
      dispatcher.attach(inHook.participant);
    });
    const restoring = dispatcher.restore();
    dispatcher.attach(during.participant);
    await restoring;
    dispatcher.attach(after.participant);

    for (const entry of [before, during, inHook, after]) {
      expect(entry.read()).toEqual({ items: ['a', 'b'] });
      expect(Object.isFrozen(entry.read())).toBe(true);
    }

    await dispatcher.dispatch(new ItemAdd({ item: 'c' }));
    for (const entry of [before, during, inHook, after]) {
      expect(entry.read()).toEqual({ items: ['a', 'b', 'c'] });
    }

    (dispatcher as EventDispatcherService).dispose();
    expect(() => dispatcher.attach(makeParticipant('runtime.test.phase.disposed').participant)).toThrow(
      /attached to a disposed event dispatcher/,
    );
  });

  it('does not own AgentSpace teardown', () => {
    const isolated = new TestInstantiationService();
    const scope = makeAgentScopeContext({ agentId: 'main', agentScope: 'agents/main' });
    const space = scope.agentContext.space as AgentSpaceImpl;
    const kill = vi.spyOn(space, '_kill');
    isolated.set(IEventBus, new SyncDescriptor(EventBusService));
    isolated.set(IAgentBlobService, noopBlob);
    isolated.set(IWireService, stubWireJournal([]));
    isolated.set(IAgentScopeContext, scope);
    isolated.set(IAgentStateService, new AgentStateService());
    isolated.set(ILogService, noopLogger);
    isolated.set(IEventDispatcher, new SyncDescriptor(EventDispatcherService));
    isolated.get(IEventDispatcher);

    isolated.dispose();

    expect(kill).not.toHaveBeenCalled();
  });

  it('withdraws a disposed replayable contribution from dispatcher folds', async () => {
    const removableKey = defineState('state.test.removable', () => 0)
      .replayable({ schema: z.number() })
      .on(CounterAdd, (state, event) => state + event.by);
    const contribution = agentState.contributeState(removableKey);
    await dispatcher.restore();

    await dispatcher.dispatch(new CounterAdd({ by: 2 }));
    expect(agentState.get(removableKey)).toBe(2);

    contribution.dispose();

    expect(agentState.has(removableKey)).toBe(false);
    expect(agentState.replayableKeys()).not.toContain(removableKey);
    await expect(dispatcher.dispatch(new CounterAdd({ by: 3 }))).resolves.toBeUndefined();
    expect(agentState.get(counterKey).value).toBe(5);
  });

  it.each(['before', 'during', 'after'])('restores the same model when requested %s restore', async (when) => {
    const isolated = disposables.add(new TestInstantiationService());
    const wire = registerTestAgentWire(isolated, 'wire/model-restore');
    const scoped = registerTestEventDispatcher(isolated);
    const space = isolated.get(IAgentScopeContext).agentContext.space;
    const read = () => space.use(UsageAgentModelDefinition, (model) => model.status().byModel?.['example']?.inputOther);
    await wire.open();
    wire.appendRecord({
      type: 'usage.record', agentId: 'test-agent', model: 'example', usage: { inputOther: 7, inputCacheCreation: 0, output: 0 },
    });
    const early: (number | undefined)[] = [];
    if (when === 'before') early.push(read());
    const restoring = scoped.restore();
    if (when === 'during') early.push(read());
    expect(early).toStrictEqual(when === 'after' ? [] : [undefined]);
    await restoring;
    expect(read()).toBe(7);
    await scoped.restore();
    expect(read()).toBe(7);
  });

  it('replays usage into a late model and participant without materializing unrelated history', async () => {
    const isolated = disposables.add(new TestInstantiationService());
    const wire = registerTestAgentWire(isolated, 'wire/late-usage');
    const scoped = registerTestEventDispatcher(isolated);
    await scoped.restore();
    wire.appendRecord({ type: 'context.append_message', message: { role: 'user', content: [] } });
    wire.appendRecord({ type: 'usage.record', agentId: 'test-agent', model: 'example', usage: { inputOther: 7 } });
    const events = new Set(['usage.record']);
    const before = wire.readJournalChain(events);
    wire.appendRecord({ type: 'usage.record', agentId: 'test-agent', model: 'example', usage: { inputOther: 2 } });
    expect(before).toHaveLength(1);
    expect(wire.readJournalChain(events).map((record) => record['usage'])).toEqual([{ inputOther: 7 }, { inputOther: 2 }]);
    const space = isolated.get(IAgentScopeContext).agentContext.space;
    const read = () => space.use(UsageAgentModelDefinition, (model) => model.status().byModel?.['example']?.inputOther);
    let total = 0;
    scoped.attach({
      id: 'runtime.test.usage',
      undoable: false,
      events: [UsageRecord],
      getState: () => ({ total }),
      commit: (next: { total: number }) => { total = next.total; },
      transition: (draft: { total: number }, event) => {
        if (event instanceof UsageRecord) draft.total += event.usage.inputOther;
      },
    });
    expect(read()).toBe(9);
    expect(total).toBe(9);
    await scoped.dispatch(new UsageRecord({
      agentId: 'test-agent', model: 'example', usage: { inputOther: 1, output: 0, inputCacheCreation: 0 },
    }));
    expect(read()).toBe(10);
    expect(total).toBe(10);
  });

  it('delivers usage exactly once to late subscribers across repeated journal scans', async () => {
    const isolated = disposables.add(new TestInstantiationService());
    const records: WireRecord[] = [];
    const log = recordingWireLog(records);
    const wire = registerTestAgentWire(isolated, 'wire/usage-rescan', { log });
    const scoped = registerTestEventDispatcher(isolated);
    await scoped.restore();
    const dispatch = (inputOther: number) => scoped.dispatch(new UsageRecord({
      agentId: 'test-agent', model: 'example', usage: { inputOther, output: 0, inputCacheCreation: 0 },
    }));
    const read = log.read;
    const totals = [0, 0];
    for (const [index, amount] of [77, 5].entries()) {
      const entered = deferred();
      const release = deferred();
      log.read = async function* <R>(...args: Parameters<IAppendLogStore['read']>) {
        entered.resolve();
        await release.promise;
        yield* read<R>(...args);
      };
      const scans = [wire.open()];
      await entered.promise;
      try {
        const prepared = wire.withReplayView((view) => {
          scoped.attach({
            id: `runtime.test.usage.${index}`,
            undoable: false,
            events: [UsageRecord],
            getState: () => ({ total: totals[index]! }),
            commit: (next: { total: number }) => { totals[index] = next.total; },
            transition: (draft: { total: number }, event) => {
              if (event instanceof UsageRecord) draft.total += event.usage.inputOther;
            },
          });
          return view.journal.filter((record) => record.type === 'usage.record').length;
        });
        scans.push(wire.open());
        await dispatch(amount);
        const count = await prepared;
        expect(totals[index]).toBe(index === 0 ? 77 : 82);
        expect(count).toBe(index + 1);
      } finally {
        release.resolve();
        await Promise.all(scans);
      }
    }
    await dispatch(1);
    expect(totals).toEqual([83, 83]);
    expect(records.filter((record) => record.type === 'usage.record')).toHaveLength(3);
  });

  it('catches up a reattached participant in the same view as the last live dispatch', async () => {
    const isolated = disposables.add(new TestInstantiationService());
    const wire = registerTestAgentWire(isolated, 'wire/late-tail');
    const scoped = registerTestEventDispatcher(isolated);
    await scoped.restore();
    let state: CheckpointedState = { items: [] };
    const attach = () => scoped.attach({
      id: 'runtime.test.reattach',
      events: [ItemAdd],
      undoable: false,
      transition: (draft: CheckpointedState, event) => {
        if (event instanceof ItemAdd) draft.items.push(event.item);
      },
      getState: () => state,
      commit: (next: CheckpointedState) => { state = next; },
    });
    const first = attach();
    await scoped.dispatch(new ItemAdd({ item: 'before' }));
    first.dispose();
    state = { items: [] };
    const pending = wire.withReplayView(() => {
      attach();
      expect(state.items).toEqual(['before', 'during']);
    });
    await scoped.dispatch(new ItemAdd({ item: 'during' }));
    await pending;
    await scoped.dispatch(new ItemAdd({ item: 'after' }));
    expect(state.items).toEqual(['before', 'during', 'after']);
    await scoped.restore();
    expect(state.items).toEqual(['before', 'during', 'after']);
  });

  it('replays late state keys and participants from a real WireService replica including loop journal records', async () => {
    const isolated = disposables.add(new TestInstantiationService());
    const storage = new InMemoryStorageService();
    isolated.stub(IFileSystemStorageService, storage);
    registerAppendLogStore(isolated);
    isolated.set(IEventBus, new SyncDescriptor(EventBusService));
    const log = isolated.get(IAppendLogStore);
    const wire = registerTestAgentWire(isolated, testWireScope('wire', 'late-replica'), { log, storage });
    const scoped = registerTestEventDispatcher(isolated);
    const states = isolated.get(IAgentStateService);
    const loopJournal = new LoopJournal(wire, 'test-agent', scoped);

    interface LoopSummary {
      prompts: number;
      loopTypes: string[];
    }
    const initialSummary = (): LoopSummary => ({ prompts: 0, loopTypes: [] });
    const foldSummary = (s: LoopSummary, event: unknown): void => {
      if (event instanceof TurnPrompt) s.prompts += 1;
      if (event instanceof ContextAppendLoopEvent) s.loopTypes.push(event.event.type);
    };
    const makeKey = (name: string) => defineState(name, initialSummary)
      .replayable({ schema: z.object({ prompts: z.number(), loopTypes: z.array(z.string()) }) })
      .on(TurnPrompt, foldSummary)
      .on(ContextAppendLoopEvent, foldSummary);
    const makeParticipant = (id: string) => {
      let state = initialSummary();
      const participant: DurableAgentRuntimeParticipant<LoopSummary> = {
        id,
        events: [TurnPrompt, ContextAppendLoopEvent],
        undoable: false,
        getState: () => state,
        commit: (next) => { state = next; },
        transition: foldSummary,
      };
      return { participant, read: () => state };
    };

    const earlyKey = makeKey('state.test.replica.early');
    const earlyParticipant = makeParticipant('runtime.test.replica.early');
    states.contributeState(earlyKey);
    scoped.attach(earlyParticipant.participant);

    await wire.seal();
    await wire.open();
    await scoped.restore();

    loopJournal.append({
      type: 'turn.started', promptIds: [],
      turnId: 0,
      trigger: 'normal',
      message: { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    });
    loopJournal.append({ type: 'step.started', turnId: 0, step: 1, stepId: 'step-1' });
    loopJournal.append({
      type: 'message.appended',
      turnId: 0,
      step: 1,
      source: 'llm',
      message: { role: 'assistant', content: [{ type: 'text', text: 'hello' }], toolCalls: [] },
    });
    await wire.flush();

    const lateKey = makeKey('state.test.replica.late');
    const lateParticipant = makeParticipant('runtime.test.replica.late');
    states.contributeState(lateKey);
    scoped.attach(lateParticipant.participant);

    expect(states.get(lateKey)).toEqual(states.get(earlyKey));
    expect(states.get(lateKey)).toEqual({ prompts: 1, loopTypes: ['step.begin', 'content.part'] });
    expect(lateParticipant.read()).toEqual(earlyParticipant.read());
    expect(lateParticipant.read()).toEqual(states.get(earlyKey));
    expect(Object.isFrozen(states.get(lateKey))).toBe(true);
    expect(Object.isFrozen(lateParticipant.read())).toBe(true);

    loopJournal.append({ type: 'step.ended', turnId: 0, step: 1, outcome: { type: 'done' } });
    expect(states.get(lateKey)).toEqual(states.get(earlyKey));
    expect(states.get(lateKey).loopTypes).toEqual(['step.begin', 'content.part', 'step.end']);
    expect(lateParticipant.read()).toEqual(states.get(earlyKey));
  });

  it('replays history into an Agent model materialized after restore and folds the triggering event once', async () => {
    const emptyView = <T,>(): CollectionView<T> => ({
      items: [],
      records: [],
      onDidChange: () => ({ dispose: () => {} }),
    });
    class LateItemsModel extends AgentModel<CheckpointedState> {
      constructor(context: ConstructorParameters<typeof AgentModel<CheckpointedState>>[0]) {
        super(context);
        this.on(ItemAdd, (event) => {
          this.state.items.push(event.item);
        });
      }
    }
    const definition: AgentModelDefinition<CheckpointedState, LateItemsModel> = {
      id: 'test.late-items-model',
      model: LateItemsModel,
      state: { initial: () => ({ items: [] }), schema: z.object({ items: z.array(z.string()) }) },
      events: [ItemAdd],
      undoable: false,
    };
    const modelView: CollectionView<AgentModelDefinition<any, any>> = {
      items: [definition],
      records: [],
      onDidChange: () => ({ dispose: () => {} }),
    };
    const records: WireRecord[] = [];
    const scope = makeAgentScopeContext({ agentId: 'main', agentScope: 'agents/main' });
    const space = scope.agentContext.space as AgentSpaceImpl;
    const wire = stubWireJournal(records);
    const bus = new EventBusService();
    const scoped = new EventDispatcherService(
      wire,
      bus,
      scope,
      new AgentStateService(),
      noopLogger as ILogService,
      emptyView<EventStateContributionRecord>(),
      modelView,
    );
    try {
      await scoped.dispatch(new ItemAdd({ item: 'before-restore' }));
      await scoped.restore();
      await scoped.dispatch(new ItemAdd({ item: 'after-restore' }));

      const readItems = () => space.use(definition, (model) => model._state().items);
      expect(readItems()).toEqual(['before-restore', 'after-restore']);

      await scoped.dispatch(new ItemAdd({ item: 'next' }));
      expect(readItems()).toEqual(['before-restore', 'after-restore', 'next']);
    } finally {
      scoped.dispose();
    }
  });

  it('defers synchronous dispatch during post-restore Agent model catch-up until after indexing', async () => {
    const emptyView = <T,>(): CollectionView<T> => ({
      items: [],
      records: [],
      onDidChange: () => ({ dispose: () => {} }),
    });
    class ReentrantLateModel extends AgentModel<CheckpointedState> {
      constructor(context: ConstructorParameters<typeof AgentModel<CheckpointedState>>[0]) {
        super(context);
        this.on(ItemAdd, (event) => {
          this.state.items.push(event.item);
          if (event.item === 'history') void scoped.dispatch(new ItemAdd({ item: 'from-model-applier' }));
        });
      }
    }
    const definition: AgentModelDefinition<CheckpointedState, ReentrantLateModel> = {
      id: 'test.reentrant-late-model',
      model: ReentrantLateModel,
      state: { initial: () => ({ items: [] }), schema: z.object({ items: z.array(z.string()) }) },
      events: [ItemAdd],
      undoable: false,
    };
    let modelItems: AgentModelDefinition<any, any>[] = [];
    let notifyModelsChanged: ((change: { added: AgentModelDefinition<any, any>[]; removed: AgentModelDefinition<any, any>[] }) => void) | undefined;
    const modelView: CollectionView<AgentModelDefinition<any, any>> = {
      get items() {
        return modelItems;
      },
      records: [],
      onDidChange: (listener) => {
        notifyModelsChanged = listener;
        return { dispose: () => {} };
      },
    };
    const records: WireRecord[] = [];
    const scope = makeAgentScopeContext({ agentId: 'main', agentScope: 'agents/main' });
    const space = scope.agentContext.space as AgentSpaceImpl;
    const scoped = new EventDispatcherService(
      stubWireJournal(records),
      new EventBusService(),
      scope,
      new AgentStateService(),
      noopLogger as ILogService,
      emptyView<EventStateContributionRecord>(),
      modelView,
    );
    try {
      await scoped.dispatch(new ItemAdd({ item: 'history' }));
      await scoped.restore();

      modelItems = [definition];
      notifyModelsChanged?.({ added: [definition], removed: [] });
      const items = space.use(definition, (model) => model._state().items);
      expect(items).toEqual(['history', 'from-model-applier']);
      expect(records.map((record) => record['item'])).toEqual(['history', 'from-model-applier']);
    } finally {
      scoped.dispose();
    }
  });

  describe('afterRestore', () => {
    it('runs tasks concurrently without registration-order blocking', async () => {
      const order: string[] = [];
      let unblockFirst!: () => void;
      const secondStarted = new Promise<void>((resolve) => { unblockFirst = resolve; });
      dispatcher.afterRestore('first', async () => {
        order.push('first:start');
        await secondStarted;
        order.push('first:end');
      });
      dispatcher.afterRestore('second', () => {
        order.push('second:start');
        unblockFirst();
        order.push('second:end');
      });

      await dispatcher.restore();

      expect(order).toEqual(['first:start', 'second:start', 'second:end', 'first:end']);
    });

    it('preserves synchronous wire order and runs tasks only on the first restore', async () => {
      dispatcher.afterRestore('write-a', () => dispatcher.dispatch(new CounterAdd({ by: 1 })));
      dispatcher.afterRestore('write-b', () => dispatcher.dispatch(new CounterAdd({ by: 2 })));

      await dispatcher.restore();
      expect(journal.map((record) => record['by'])).toEqual([1, 2]);

      await dispatcher.restore();
      expect(journal).toHaveLength(2);
    });

    it('rejects duplicate ids before restore and skips disposed registrations', async () => {
      const calls: string[] = [];
      const first = dispatcher.afterRestore('dup', () => { calls.push('first'); });
      expect(() => dispatcher.afterRestore('dup', () => { calls.push('second'); })).toThrow(BugIndicatingError);

      first.dispose();
      dispatcher.afterRestore('dup', () => { calls.push('third'); });
      await dispatcher.restore();

      expect(calls).toEqual(['third']);
    });

    it('rejects registrations once the after-restore barrier has started', async () => {
      dispatcher.afterRestore('during-barrier', () => {
        expect(() => dispatcher.afterRestore('too-late-in-barrier', () => {})).toThrow(BugIndicatingError);
      });
      await dispatcher.restore();
      expect(() => dispatcher.afterRestore('after-restore', () => {})).toThrow(BugIndicatingError);
    });

    it('fails restore after all barrier tasks settle and rejects registrations once failed', async () => {
      let releaseSlow!: () => void;
      const slowGate = new Promise<void>((resolve) => { releaseSlow = resolve; });
      let slowFinished = false;
      dispatcher.afterRestore('failing', async () => {
        throw new Error('barrier failure');
      });
      dispatcher.afterRestore('slow', async () => {
        await slowGate;
        slowFinished = true;
      });

      const restore = dispatcher.restore();
      const rejection = expect(restore).rejects.toThrow('barrier failure');
      releaseSlow();
      await rejection;

      expect(slowFinished).toBe(true);
      expect(dispatcher.restorePhase).toBe('failed');
      expect(() => dispatcher.afterRestore('after-failed', () => {})).toThrow(BugIndicatingError);
    });

    it('rejects registration after the dispatcher is disposed', () => {
      (dispatcher as EventDispatcherService).dispose();
      expect(() => dispatcher.afterRestore('disposed', () => {})).toThrow(/disposed event dispatcher/);
    });
  });
});
