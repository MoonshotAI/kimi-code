/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';

import { z } from 'zod';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { BugIndicatingError } from '#/_base/errors/errors';
import {
  resetUnexpectedErrorHandler,
  setUnexpectedErrorHandler,
} from '#/_base/errors/unexpectedError';
import { ILogService } from '#/_base/log/log';
import { AgentSpaceImpl } from '#/agent/agentContext/agentSpace';
import '#/agent/contextMemory/conversationTime';
import { IAgentBlobService } from '#/agent/blob/agentBlobService';
import { ContextAppendMessage, ContextUndo } from '#/agent/contextMemory/contextEvents';
import { IAgentScopeContext, makeAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { AgentStateService } from '#/agent/state/agentStateService';
import { Event2, event2FromRecord } from '#/app/event/event2';
import { IEventBus } from '#/app/event/eventBus';
import { EventBusService } from '#/app/event/eventBusService';
import {
  SubagentSpawned,
  SubagentStarted,
  SubagentCompleted,
  SubagentFailed,
  SubagentCancelled,
} from '#/session/subagent/mirrorAgentRun';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { CycleError, EventDispatcherService } from '#/state/eventDispatcherService';
import { defineState } from '#/state/state';
import type { WireRecord } from '#/wire/record';
import { IWireService } from '#/wire/wire';

const noopBlob: IAgentBlobService = {
  _serviceBrand: undefined,
  offloadParts: async (parts) => parts,
  loadParts: async (parts) => parts,
  isBlobRef: () => false,
};

function stubWireJournal(journal: WireRecord[]): IWireService {
  return {
    _serviceBrand: undefined,
    readLoopChain: () => [],
    readHumanJournal: () => [],
    seal: async () => {},
    appendRecord: (record) => {
      journal.push(record as WireRecord);
    },
    append: (record) => {
      journal.push(record as WireRecord);
    },
    onDidAppendRecord: () => ({ dispose: () => {} }),
    readJournal: async function* () {
      for (const record of journal) yield record;
    },
    readRestorable: async function* () {
      for (const record of journal) yield record;
    },
    readRestoreChains: async () => ({ restorable: [...journal], journal: [...journal] }),
    readTaskRestore: () => {
      const tasks = journal.filter((record) => record.type.startsWith('task.'));
      return Promise.resolve({ restorable: tasks, journal: tasks });
    },
    readHumanChain: () => [],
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
    flush: async () => {},
    drainPersisted: async () => {},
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

const counterKey = defineState('state.test.counter', () => ({ value: 0 }))
  .replayable({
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

const otherKey = defineState('state.test.other', () => ({ seen: [] as string[] }))
  .replayable({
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

const checkpointedKey = defineState('state.test.checkpointed', (): CheckpointedState => ({
  items: [],
}))
  .replayable({ schema: z.object({ items: z.array(z.string()) }) })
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

const mutableKey = defineState('state.test.mutable', (): CheckpointedState => ({ items: [] }))
  .replayable({ schema: z.object({ items: z.array(z.string()) }), mutableReplay: true })
  .undoable({
    onUndo: (s, count) => {
      s.items = s.items.slice(0, Math.max(0, s.items.length - count));
    },
  })
  .on(ItemAdd, (s, e) => {
    s.items.push(e.item);
  })
  .on(FailingEvent, (s) => {
    s.items.push('mutable-before-failure');
  });

let disposables: DisposableStore;
let ix: TestInstantiationService;
let dispatcher: IEventDispatcher;
let agentState: IAgentStateService;
let bus: IEventBus;
let journal: WireRecord[];

beforeEach(() => {
  disposables = new DisposableStore();
  ix = disposables.add(new TestInstantiationService());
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
  agentState.contributeState(mutableKey);
  agentState.contributeState(otherKey);
  agentState.contributeState(checkpointedKey);
});

afterEach(() => disposables.dispose());

describe('EventDispatcherService', () => {
  it('persists subagent lifecycle facts and replays them without publishing or rerunning work', async () => {
    const seen: string[] = [];
    disposables.add(bus.subscribe((event) => seen.push(event.type)));
    const events = [
      new SubagentSpawned(
        {
          subagentId: 'child',
          subagentName: 'explore',
          parentAgentId: 'main',
          callerAgentId: 'main',
          parentToolCallId: 'swarm-a',
          swarmIndex: 2,
          runInBackground: false,
        },
        1000,
      ),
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

    const failure = await dispatcher.dispatch(new LoopBack({})).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(CycleError);
    expect((failure as CycleError).repeatedType).toBe('state.test.loopback');
    expect((failure as CycleError).message).toContain('repeated: state.test.loopback');
    const settled = await Promise.allSettled(queued);

    expect(settled).toHaveLength(101);
    expect(settled.slice(0, 100).every((result) => result.status === 'fulfilled')).toBe(true);
    expect(settled[100]).toMatchObject({
      status: 'rejected',
      reason: expect.any(CycleError),
    });
  });

  it('drains a long finite cascade past the old total cap without reporting a cycle', async () => {
    class ChainStepA extends Event2<Record<string, never>> {
      static override readonly type = 'state.test.chain.a';
      static override readonly observable = true;
    }
    class ChainStepB extends Event2<Record<string, never>> {
      static override readonly type = 'state.test.chain.b';
      static override readonly observable = true;
    }
    class ChainStepC extends Event2<Record<string, never>> {
      static override readonly type = 'state.test.chain.c';
      static override readonly observable = true;
    }
    let remaining = 150;
    const next = (): Event2<Record<string, never>> => {
      remaining -= 1;
      if (remaining <= 0) return new ChainStepA({});
      const phase = remaining % 3;
      if (phase === 0) return new ChainStepB({});
      if (phase === 1) return new ChainStepC({});
      return new ChainStepA({});
    };
    const follow = (): void => {
      if (remaining <= 0) return;
      void dispatcher.dispatch(next());
    };
    disposables.add(bus.subscribe(ChainStepA, follow));
    disposables.add(bus.subscribe(ChainStepB, follow));
    disposables.add(bus.subscribe(ChainStepC, follow));

    await expect(dispatcher.dispatch(new ChainStepA({}))).resolves.toBeUndefined();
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

    const ix2 = disposables.add(new TestInstantiationService());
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

    const ix2 = disposables.add(new TestInstantiationService());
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

    const ix2 = disposables.add(new TestInstantiationService());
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

  it('keeps live dispatch immediate and includes it in mutable replay', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const replay = new ItemAdd({ item: 'replay' }).serialize();
    const wire = stubWireJournal(journal);
    wire.readRestoreChains = async () => {
      await gate;
      return { restorable: [replay], journal: [replay] };
    };
    const ix2 = disposables.add(new TestInstantiationService());
    ix2.set(IEventBus, new SyncDescriptor(EventBusService));
    ix2.set(IAgentBlobService, noopBlob);
    ix2.set(IWireService, wire);
    ix2.set(IAgentStateService, new AgentStateService());
    ix2.set(IEventDispatcher, new SyncDescriptor(EventDispatcherService));
    const restoringDispatcher = ix2.get(IEventDispatcher);
    const restoringState = ix2.get(IAgentStateService);
    restoringState.contributeState(counterKey);
    restoringState.contributeState(mutableKey);
    restoringState.contributeState(otherKey);
    restoringState.contributeState(checkpointedKey);
    const restoring = restoringDispatcher.restore();
    const live = restoringDispatcher.dispatch(new ItemAdd({ item: 'live' }));
    let settled = false;
    void live.then(() => {
      settled = true;
    });
    await live;
    expect(settled).toBe(true);
    expect(restoringState.get(mutableKey).items).toEqual(['live']);

    release();
    await restoring;
    expect(restoringState.get(mutableKey).items).toEqual(['live', 'replay']);
  });

  it('discards mutable replay state when a later fold fails and can restore again', async () => {
    const initial = agentState.get(mutableKey);
    journal.push(new ItemAdd({ item: 'a' }).serialize(), new FailingEvent({}).serialize());

    await expect(dispatcher.restore()).rejects.toThrow('fold failure');
    expect(agentState.get(mutableKey)).toBe(initial);
    expect(agentState.get(mutableKey).items).toEqual([]);

    journal.length = 0;
    journal.push(new ItemAdd({ item: 'b' }).serialize());
    await dispatcher.restore();
    expect(agentState.get(mutableKey).items).toEqual(['b']);
    expect(Object.isFrozen(agentState.get(mutableKey))).toBe(true);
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

    const ix2 = disposables.add(new TestInstantiationService());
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
      const ix2 = disposables.add(new TestInstantiationService());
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
    expect(
      event2FromRecord(CounterAdd, { type: 'state.test.counter.add', by: 'nan' }),
    ).toBeUndefined();
  });

  it('freezes committed state against mutation', async () => {
    await dispatcher.dispatch(new CounterAdd({ by: 1 }));
    const state = agentState.get(counterKey);
    expect(Object.isFrozen(state)).toBe(true);
    expect(() => {
      (state as { value: number }).value = 5;
    }).toThrow();
  });

  it('rolls back every registry and fold index change when a late contribution fails', async () => {
    await dispatcher.restore();
    const lateKey = defineState('state.test.late', () => 0)
      .replayable({ schema: z.number() })
      .on(CounterAdd, (state, event) => state + event.by);

    expect(() => agentState.contributeState(lateKey)).toThrow(BugIndicatingError);
    expect(agentState.has(lateKey)).toBe(false);
    expect(agentState.replayableKeys()).not.toContain(lateKey);
    await expect(dispatcher.dispatch(new CounterAdd({ by: 2 }))).resolves.toBeUndefined();
    expect(agentState.get(counterKey).value).toBe(2);
  });

  it('rolls back a replayable contribution while restore is running', async () => {
    const restore = dispatcher.restore();
    const lateKey = defineState('state.test.late.mid', () => 0)
      .replayable({ schema: z.number() })
      .on(CounterAdd, (state, event) => state + event.by);

    expect(() => agentState.contributeState(lateKey)).toThrow(BugIndicatingError);
    expect(agentState.has(lateKey)).toBe(false);
    expect(agentState.replayableKeys()).not.toContain(lateKey);
    await restore;
    await expect(dispatcher.dispatch(new CounterAdd({ by: 2 }))).resolves.toBeUndefined();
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
      commit: (next) => {
        state = next;
      },
    });

    await dispatcher.restore();

    expect(state.items).toEqual(['a']);

    await dispatcher.dispatch(new UndoEvent({ count: 1 }));
    expect(state.items).toEqual(['a']);
  });

  it('replays journal history into a late-attached participant and folds live events after', async () => {
    await dispatcher.dispatch(new ItemAdd({ item: 'a' }));
    await dispatcher.dispatch(new AnchorEvent({}));
    await dispatcher.dispatch(new ItemAdd({ item: 'b' }));
    await dispatcher.restore();

    let state: CheckpointedState = { items: [] };
    await dispatcher.attachLate({
      id: 'runtime.test.late',
      events: [ItemAdd, AnchorEvent, UndoEvent],
      undoable: true,
      transition: (draft, event, ctx) => {
        if (event instanceof ItemAdd) draft.items.push(event.item);
        if (event instanceof AnchorEvent) ctx.checkpoint();
        if (event instanceof UndoEvent) ctx.undoToCheckpoint(event.count);
      },
      getState: () => state,
      commit: (next) => {
        state = next;
      },
    });

    expect(state.items).toEqual(['a', 'b']);

    await dispatcher.dispatch(new ItemAdd({ item: 'c' }));
    expect(state.items).toEqual(['a', 'b', 'c']);

    await dispatcher.dispatch(new UndoEvent({ count: 1 }));
    expect(state.items).toEqual(['a', 'b', 'c']);
  });

  it('queues live dispatch during a late attach and drains it after the catch-up', async () => {
    await dispatcher.dispatch(new ItemAdd({ item: 'history' }));
    await dispatcher.restore();

    let state: CheckpointedState = { items: [] };
    const participant = {
      id: 'runtime.test.late-gated',
      events: [ItemAdd] as const,
      undoable: false,
      transition: (draft: CheckpointedState, event: unknown) => {
        if (event instanceof ItemAdd) draft.items.push(event.item);
      },
      getState: () => state,
      commit: (next: CheckpointedState) => {
        state = next;
      },
    };
    const late = dispatcher.attachLate(participant);
    const live = dispatcher.dispatch(new ItemAdd({ item: 'live' }));
    await late;
    await live;

    expect(state.items).toEqual(['history', 'live']);
  });

  it('rejects late attach before restore, attaches after restore, and rejects a pending late attach on dispose', async () => {
    const participant = {
      id: 'runtime.test.late-phase',
      events: [] as const,
      undoable: false,
      transition: () => {},
      getState: () => 0,
      commit: () => {},
    };

    await expect(dispatcher.attachLate({ ...participant })).rejects.toThrow(
      /late-attached while the event dispatcher is in phase 'new'/,
    );

    await dispatcher.restore();

    expect(() => dispatcher.attach({ ...participant })).toThrow(/must attach before restore/);
    await expect(dispatcher.attachLate({ ...participant })).resolves.toBeDefined();

    const wire = ix.get(IWireService);
    let releaseRead!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    wire.readRestorable = async function* () {
      await gate;
      yield* [];
    };
    wire.readJournal = async function* () {
      await gate;
      yield* [];
    };
    const rerun = dispatcher.restore();
    const pending = dispatcher.attachLate({ ...participant, id: 'runtime.test.late-dispose' });
    (dispatcher as EventDispatcherService).dispose();

    await expect(pending).rejects.toThrow(/disposed while a late attach was pending/);

    releaseRead();
    await rerun;
  });

  it.each([1000, 4000, 8000])(
    'replays %d records in one mutable participant window',
    async (count) => {
      for (let index = 0; index < count; index++)
        journal.push(new ItemAdd({ item: String(index) }).serialize());
      let state: CheckpointedState = { items: [] };
      const before = state;
      let staging: CheckpointedState | undefined;
      let commits = 0;
      let transitions = 0;
      dispatcher.attach({
        id: 'runtime.test.mutable-scaling',
        events: [ItemAdd],
        undoable: false,
        mutableReplay: true,
        transition: (draft: CheckpointedState, event) => {
          if (!(event instanceof ItemAdd)) return;
          if (staging === undefined) staging = draft;
          else if (draft !== staging) throw new Error('participant state copied per record');
          if (state !== before) throw new Error('participant published during replay');
          draft.items.push(event.item);
          transitions++;
        },
        getState: () => state,
        commit: (next) => {
          state = next;
          commits++;
        },
      });
      await dispatcher.restore();
      expect(transitions).toBe(count);
      expect(commits).toBe(1);
      expect(before.items).toEqual([]);
      expect(state.items).toHaveLength(count);
      expect(state.items.at(-1)).toBe(String(count - 1));
      expect(Object.isFrozen(state.items)).toBe(true);
    },
  );

  it('stages mutable participant replay and publishes once before folding live changes', async () => {
    journal.push(new ItemAdd({ item: 'a' }).serialize(), new ItemAdd({ item: 'b' }).serialize());
    let state: CheckpointedState = { items: [] };
    const initial = state;
    const commits: boolean[] = [];
    const replayed: boolean[] = [];
    let started = 0;
    dispatcher.attach({
      id: 'runtime.test.mutable',
      events: [ItemAdd],
      undoable: false,
      mutableReplay: true,
      transition: (draft: CheckpointedState, event) => {
        expect(state).toBe(initial);
        if (event instanceof ItemAdd) draft.items.push(event.item);
      },
      getState: () => state,
      commit: (next, silent) => {
        state = next;
        commits.push(silent);
      },
      onWillReplay: () => {
        started++;
      },
      onDidReplay: (_next, result) => {
        replayed.push(result.ok);
      },
    });
    await dispatcher.restore();
    expect(initial.items).toEqual([]);
    expect(state.items).toEqual(['a', 'b']);
    expect(commits).toEqual([false]);
    expect(started).toBe(1);
    expect(replayed).toEqual([true]);
    expect(Object.isFrozen(state.items)).toBe(true);
  });

  it('does not publish mutable participant changes when replay fails', async () => {
    journal.push(new ItemAdd({ item: 'a' }).serialize(), new ItemAdd({ item: 'bad' }).serialize());
    let state: CheckpointedState = { items: ['previous'] };
    const previous = state;
    let failed = false;
    dispatcher.attach({
      id: 'runtime.test.mutable-failure',
      events: [ItemAdd],
      undoable: false,
      mutableReplay: true,
      transition: (draft: CheckpointedState, event) => {
        if (!(event instanceof ItemAdd)) return;
        draft.items.push(event.item);
        if (event.item === 'bad') throw new Error('participant replay failed');
      },
      getState: () => state,
      commit: (next) => {
        state = next;
      },
      onDidReplay: (_next, result) => {
        failed = !result.ok;
      },
    });
    let failure: unknown;
    try {
      await dispatcher.restore();
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    expect(state).toBe(previous);
    expect(state.items).toEqual(['previous']);
    expect(failed).toBe(true);
  });

  it('folds anchor messages and delegates custom participant undo', async () => {
    const host = disposables.add(new TestInstantiationService());
    host.set(IEventBus, new SyncDescriptor(EventBusService));
    host.set(IAgentBlobService, noopBlob);
    host.set(IWireService, stubWireJournal([]));
    host.set(
      IAgentScopeContext,
      makeAgentScopeContext({ agentId: 'main', agentScope: 'agents/main' }),
    );
    host.set(IAgentStateService, new AgentStateService());
    host.set(IEventDispatcher, new SyncDescriptor(EventDispatcherService));
    const dispatcher = host.get(IEventDispatcher);
    let state: CheckpointedState = { items: [] };
    dispatcher.attach({
      id: 'runtime.test.custom-undo',
      events: [ContextAppendMessage],
      undoable: true,
      mutableReplay: true,
      transition: (draft: CheckpointedState, event) => {
        if (event instanceof ContextAppendMessage) draft.items.push(event.message.id!);
      },
      onUndo: (draft, count) => {
        draft.items.splice(Math.max(0, draft.items.length - count));
      },
      getState: () => state,
      commit: (next) => {
        state = next;
      },
    });
    await dispatcher.restore();
    await dispatcher.dispatch(
      new ContextAppendMessage({
        agentId: 'main',
        message: {
          id: 'p1',
          role: 'user',
          origin: { kind: 'user' },
          content: [{ type: 'text', text: 'hi' }],
          toolCalls: [],
        },
      }),
    );
    expect(state.items).toEqual(['p1']);
    await dispatcher.dispatch(new ContextUndo({ agentId: 'main', count: 1 }));
    expect(state.items).toEqual([]);
  });

  it('does not publish mutable participants before blob rehydration succeeds', async () => {
    const key = defineState('state.test.rehydrate-failure', () => 0)
      .replayable({
        schema: z.number(),
        blobs: {
          dehydrate: (record) => record,
          rehydrate: () => {
            throw new Error('rehydration failed');
          },
        },
      })
      .on(ItemAdd, (state) => state + 1);
    agentState.contributeState(key);
    journal.push(new ItemAdd({ item: 'a' }).serialize());
    let state: CheckpointedState = { items: [] };
    const before = state;
    dispatcher.attach({
      id: 'rehydration',
      events: [ItemAdd],
      undoable: false,
      mutableReplay: true,
      transition: (draft: CheckpointedState, event) => {
        if (event instanceof ItemAdd) draft.items.push(event.item);
      },
      getState: () => state,
      commit: (next) => {
        state = next;
      },
    });
    const result = await Promise.allSettled([dispatcher.restore()]);
    expect(result[0]?.status).toBe('rejected');
    expect(state).toBe(before);
    expect(state.items).toEqual([]);
  });

  it('queues live events until mutable participant rehydration succeeds', async () => {
    let reject!: (error: Error) => void;
    let entered!: () => void;
    const waiting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<number>((_resolve, fail) => {
      reject = fail;
    });
    const key = defineState('state.test.rehydrate-live', () => 0)
      .replayable({
        schema: z.number(),
        blobs: {
          dehydrate: (record) => record,
          rehydrate: () => {
            entered();
            return gate;
          },
        },
      })
      .on(ItemAdd, (state) => state + 1);
    agentState.contributeState(key);
    journal.push(new ItemAdd({ item: 'history' }).serialize());
    let state: CheckpointedState = { items: [] };
    const before = state;
    dispatcher.attach({
      id: 'gated-rehydrate',
      events: [ItemAdd],
      undoable: false,
      mutableReplay: true,
      transition: (draft: CheckpointedState, event) => {
        if (event instanceof ItemAdd) draft.items.push(event.item);
      },
      getState: () => state,
      commit: (next) => {
        state = next;
      },
    });
    const restoring = dispatcher.restore();
    await waiting;
    const live = dispatcher.dispatch(new ItemAdd({ item: 'live' }));
    expect(state).toBe(before);
    const results = Promise.allSettled([restoring, live]);
    reject(new Error('rehydration failed'));
    expect((await results).map((result) => result.status)).toEqual(['rejected', 'rejected']);
    expect(state).toBe(before);
  });

  it('rejects unsafe mutable replay checkpoint contracts', async () => {
    expect(() =>
      dispatcher.attach({
        id: 'unsafe',
        events: [],
        undoable: true,
        mutableReplay: true,
        transition: () => {},
        getState: () => ({}),
        commit: () => {},
      }),
    ).toThrow(/requires custom onUndo/);
    journal.push(new ItemAdd({ item: 'a' }).serialize());
    dispatcher.attach({
      id: 'checkpoint',
      events: [ItemAdd],
      undoable: false,
      mutableReplay: true,
      transition: (_draft, _event, ctx) => {
        ctx.checkpoint();
      },
      getState: () => ({}),
      commit: () => {},
    });
    let error: unknown;
    try {
      await dispatcher.restore();
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(BugIndicatingError);
  });

  it('rejects an in-flight late replay after disposal without publishing or attaching it', async () => {
    await dispatcher.restore();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    ix.get(IWireService).readJournal = async function* () {
      await gate;
      yield new ItemAdd({ item: 'late' }).serialize();
    };
    let state: CheckpointedState = { items: [] };
    const before = state;
    const outcomes: boolean[] = [];
    const attached = dispatcher.attachLate({
      id: 'late-disposed',
      events: [ItemAdd],
      undoable: false,
      mutableReplay: true,
      transition: (draft: CheckpointedState, event) => {
        if (event instanceof ItemAdd) draft.items.push(event.item);
      },
      getState: () => state,
      commit: (next) => {
        state = next;
      },
      onDidReplay: (_state, { ok }) => {
        outcomes.push(ok);
      },
    });
    (dispatcher as EventDispatcherService).dispose();
    release();
    const result = await Promise.allSettled([attached]);
    expect(result[0]?.status).toBe('rejected');
    expect(state).toBe(before);
    expect(outcomes).toEqual([false]);
  });

  it('recovers a mutable replay from failure without retaining staged values', async () => {
    let state: CheckpointedState = { items: [] };
    let fail = false;
    dispatcher.attach({
      id: 'recovery',
      events: [ItemAdd],
      undoable: false,
      mutableReplay: true,
      transition: (draft: CheckpointedState, event) => {
        if (event instanceof ItemAdd) draft.items.push(event.item);
        if (fail) throw new Error('replay failure');
      },
      getState: () => state,
      commit: (next) => {
        state = next;
      },
    });
    await dispatcher.restore();
    await dispatcher.dispatch(new ItemAdd({ item: 'a' }));
    const before = state;
    fail = true;
    const failed = await Promise.allSettled([dispatcher.restore()]);
    expect(failed[0]?.status).toBe('rejected');
    expect(state).toBe(before);
    fail = false;
    await dispatcher.restore();
    expect(state.items).toEqual(['a']);
    await dispatcher.dispatch(new ItemAdd({ item: 'b' }));
    expect(before.items).toEqual(['a']);
    expect(state.items).toEqual(['a', 'b']);
  });

  it('does not own AgentSpace teardown', () => {
    const isolated = new TestInstantiationService();
    const scope = makeAgentScopeContext({ agentId: 'main', agentScope: 'agents/main' });
    const space = scope.agentContext.space as AgentSpaceImpl;
    const kill = spyOn(space, '_kill');
    isolated.set(IEventBus, new SyncDescriptor(EventBusService));
    isolated.set(IAgentBlobService, noopBlob);
    isolated.set(IWireService, stubWireJournal([]));
    isolated.set(IAgentScopeContext, scope);
    isolated.set(IAgentStateService, new AgentStateService());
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

  it('rejects a dispatch queued behind a rerun restore instead of leaving it pending', async () => {
    await dispatcher.restore();

    let late: Promise<void> | undefined;
    disposables.add(
      bus.subscribe((event) => {
        if (event.type !== 'state.test.counter.changed') return;
        queueMicrotask(() => {
          late = dispatcher.dispatch(new ItemAdd({ item: 'late' }));
        });
      }),
    );

    const rerun = dispatcher.restore();
    await dispatcher.dispatch(new CounterChanged({ value: 1 }));
    await rerun;

    const outcome = await Promise.race([
      new Promise<string>((resolve) => {
        void late?.then(
          () => resolve('resolved'),
          (error: unknown) => resolve(error instanceof Error ? error.message : String(error)),
        );
      }),
      new Promise<string>((resolve) => {
        setTimeout(() => resolve('pending'), 200);
      }),
    ]);

    expect(late).toBeDefined();
    expect(outcome).toContain('restore finished while the event was still queued');
    expect(agentState.get(checkpointedKey).items).toEqual([]);
  });
});
