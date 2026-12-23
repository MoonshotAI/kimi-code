import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import { afterEach, expect, it } from 'vitest';

import { z } from 'zod';

import { IAgentStateService } from '#/agent/state/agentState';
import { defineState } from '#/state/state';
import { TestInstantiationService } from '#/_base/di/test';
import { FileStorageService } from '#/persistence/backends/node-fs/fileStorageService';
import { InMemorySessionLockService } from '#/persistence/backends/memory/sessionLockService';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { ISessionLockService } from '#/persistence/interface/sessionLock';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { UsageAgentModelDefinition } from '#/features/usage/session/usageAgentModel';
import { UsageRecord } from '#/features/usage/agent/usageOps';
import { restoreLoopJournal } from '#/agent/loop/journal';
import { projectActiveUndo } from '#/agent/undo/turnUndo';
import { ContextUndo } from '#/agent/contextMemory/contextEvents';
import { TurnSteer } from '#/agent/loop/turnOps';
import { WireService } from '#/wire/wireService';
import { registerAppendLogStore } from '../persistence/appendLog';
import { registerTestAgentWire, registerTestEventDispatcher } from './stubs';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const dispose of cleanup.splice(0)) await dispose(); });

async function session(recordUsage = true) {
  const dir = await mkdtemp(join(tmpdir(), 'wire-window-'));
  const ix = new TestInstantiationService();
  cleanup.push(async () => { ix.dispose(); await rm(dir, { recursive: true, force: true }); });
  const storage = new FileStorageService(dir);
  const locks = new InMemorySessionLockService();
  ix.stub(ISessionLockService, locks);
  ix.stub(IFileSystemStorageService, storage);
  registerAppendLogStore(ix);
  const wire = registerTestAgentWire(ix, 'example', { log: ix.get(IAppendLogStore), storage });
  if (!(wire instanceof WireService)) throw new Error('Expected file wire');
  const dispatcher = registerTestEventDispatcher(ix);
  await dispatcher.restore();
  const usage = (inputOther: number) => new UsageRecord({ agentId: 'test-agent', model: 'example', usage: { inputOther, output: 0, inputCacheCreation: 0 } });
  if (recordUsage) await dispatcher.dispatch(usage(7));
  else wire.appendRecord({ type: 'task.example' });
  for (let i = 3; i <= 260; i++) wire.appendRecord({ type: 'task.example', text: `记录${i}` });
  await wire.flush();
  const view = wire.spanView()!;
  expect(view.get(260)).toBeDefined();
  const space = ix.get(IAgentScopeContext).agentContext.space;
  const total = () => space.use(UsageAgentModelDefinition, (model) => model.status().byModel?.['example']?.inputOther);
  return { wire, dispatcher, storage, locks, usage, view, total, states: ix.get(IAgentStateService) };
}

it('limits retirement by publication, runtime readiness, session ownership and the first leased line', async () => {
  const { wire, view, locks } = await session();
  const publish = (throughSeq: number, ready: number) => wire.confirmPublished({ view, throughSeq }, ready);
  const hold = locks.tryHold;
  locks.tryHold = () => false;
  expect(publish(260, 260)).toBe(0);
  locks.tryHold = hold;
  expect(publish(127, 260)).toBe(0);
  expect(publish(260, 128)).toBe(128);
  const stream = wire.stream('raw')[Symbol.asyncIterator]();
  expect((await stream.next()).value.line).toBe(1);
  expect(publish(260, 260)).toBe(128);
  await stream.return?.();
  expect(publish(260, 260)).toBe(256);
  expect(() => wire.readJournalChain()).toThrow(/replay view/i);
  expect((await wire.readTaskRestore()).journal).toHaveLength(258);
});

it('rehydrates the exact prefix and commits a synchronous late attachment with concurrent tail events', async () => {
  const { wire, dispatcher, usage, view, storage, total } = await session();
  const before = wire.readRestoreChains();
  expect(wire.confirmPublished({ view, throughSeq: 260 }, 260)).toBe(256);
  const read = storage.readStream.bind(storage);
  let entered = false;
  const end = view.get(256)!.end - 1;
  storage.readStream = async function* (scope, key, range) {
    expect(range).toEqual({ start: 0, end });
    if (!entered) {
      entered = true;
      await dispatcher.dispatch(usage(4));
    }
    yield* read(scope, key, range);
  };
  let state = { sum: 0 };
  await dispatcher.prepareAttach!(() => {
    expect(wire.readRestoreChains().journal.slice(0, 260)).toEqual(before.journal);
    dispatcher.attach({ id: 'example', events: [UsageRecord], undoable: true,
      getState: () => state, commit: (next: typeof state) => { state = next; },
      transition: (draft: typeof state, event) => { if (event instanceof UsageRecord) draft.sum += event.usage.inputOther; },
    });
    expect(state.sum).toBe(11);
    expect(total()).toBe(11);
  });
  expect(entered).toBe(true);
  await dispatcher.dispatch(usage(1));
  expect(state.sum).toBe(12);
  await dispatcher.restore();
  expect(state.sum).toBe(12);
  expect(() => wire.readRestoreChains()).toThrow(/replay view/i);
});

it('rejects replaced or short prefixes before delivering history and releases failed reader leases', async () => {
  const { wire, view, storage } = await session();
  expect(wire.confirmPublished({ view, throughSeq: 260 }, 128)).toBe(128);
  const read = storage.readStream.bind(storage);
  storage.readStream = async function* () { yield new Uint8Array(0); };
  await expect(wire.withReplayView(() => 'partial')).rejects.toThrow();
  expect(wire.confirmPublished({ view, throughSeq: 260 }, 260)).toBe(256);
  storage.readStream = async function* (...args) {
    yield* read(...args);
    await writeFile(wire.journalPath()!, '');
  };
  await expect(wire.withReplayView(() => 'stale')).rejects.toThrow();
  storage.readStream = read;
  await wire.open();
  expect(wire.confirmPublished({ view, throughSeq: 260 }, 260)).toBe(0);
  expect(wire.readJournalChain()).toHaveLength(1);
});

it.each(['journal', 'active', 'restorable'] as const)('returns the first %s block before a late read fails and retries an oversized split record', async kind => {
  const { wire, storage } = await session();
  const text = '界'.repeat(800_000);
  wire.appendRecord({ type: 'task.example', text });
  for (let i = 0; i < 124; i++) wire.appendRecord({ type: 'task.example', text: `more ${i}` });
  await wire.flush();
  const view = wire.spanView()!;
  expect(wire.confirmPublished({ view, throughSeq: 385 })).toBe(384);
  const read = storage.readStream.bind(storage);
  const start = view.get(261)!.start;
  storage.readStream = async function* (scope, key, range) {
    if (range && range.end >= start) throw new Error('interrupted read');
    yield* read(scope, key, range);
  };
  const stream = wire.stream(kind)[Symbol.asyncIterator]();
  expect((await stream.next()).value.line).toBe(1);
  for (let i = 2; i <= 260; i++) await stream.next();
  await expect(stream.next()).rejects.toThrow('interrupted read');
  storage.readStream = read;
  const restored = await wire.readTaskRestore();
  expect(restored.journal[258]?.['text']).toBe(text);
  expect(restored.journal.at(-1)?.['text']).toBe('more 123');
});

it('pairs a legacy steer and its message across a block boundary and preserves switched history', async () => {
  const { wire } = await session();
  const origin = { kind: 'user' };
  const input = [{ type: 'text', text: 'interleaved' }];
  wire.appendRecord({ type: 'turn.prompt', turnId: 1, origin, trigger: 'normal', input });
  wire.appendRecord({ type: 'context.append_message', message: { role: 'user', origin, id: 's', content: input } });
  wire.appendRecord({ type: 'turn.steer', turnId: 1, messageId: 's', input: [{ type: 'text', text: 'x'.repeat(2 ** 21) }] });
  wire.appendRecord({ type: 'turn.ended', turnId: 1, reason: 'completed' });
  for (let i = 0; i < 120; i++) wire.appendRecord({ type: 'task.example' });
  await wire.flush();
  const read = async () => {
    const out = [];
    for await (const row of wire.stream('restorable')) out.push(row);
    return out;
  };
  const expected = await read();
  expect(wire.confirmPublished({ view: wire.spanView()!, throughSeq: wire.lineCount() })).toBe(384);
  expect(await read()).toStrictEqual(expected);
  await wire.switchBranch({ turns: 1 });
  const switched = await read();
  await wire.open();
  expect(await read()).toStrictEqual(switched);
});

it('keeps legacy steer pairing without loading discarded branch bodies', async () => {
  const { wire, storage } = await session();
  const origin = { kind: 'user' };
  const input = [{ type: 'text', text: 'steer' }];
  wire.appendRecord({ type: 'turn.prompt', turnId: 1, promptId: 'first', origin, input: [] });
  wire.appendRecord({ type: 'context.append_message', message: { role: 'user', id: 's', origin, content: input } });
  wire.appendRecord({ type: 'turn.steer', messageId: 's', origin, input, turnId: 1 });
  wire.appendRecord({ type: 'turn.prompt', turnId: 3, promptId: 'removed', origin, input: [] });
  wire.appendRecord({ type: 'task.example', text: 'gone' });
  await wire.switchBranch({ turns: 1 });
  for (let i = 0; i < 120; i++) wire.appendRecord({ type: 'task.example' });
  await wire.flush();
  const expected = wire.readRestorableChain();
  const view = wire.spanView()!;
  const discarded = view.get(265)!;
  expect(wire.confirmPublished({ view, throughSeq: wire.lineCount() })).toBe(384);
  const read = storage.readStream.bind(storage);
  storage.readStream = async function* (scope, key, range) {
    if (!range || (range.start < discarded.end && range.end >= discarded.start)) throw new Error('loaded discarded body');
    yield* read(scope, key, range);
  };
  const records = [];
  for await (const row of wire.stream('restorable')) records.push(row.record);
  expect(records).toStrictEqual(expected);
});

it('streams the surviving branch without reading the removed tool payload into memory', async () => {
  const { wire, storage } = await session();
  wire.appendRecord({ type: 'turn.prompt', turnId: 1, promptId: 'keep', origin: { kind: 'user' }, input: [] });
  wire.appendRecord({ type: 'turn.prompt', turnId: 2, promptId: 'drop', origin: { kind: 'user' }, input: [] });
  wire.appendRecord({ type: 'task.example', text: 'x'.repeat(3 * 1024 ** 2) });
  await wire.switchBranch({ turns: 1 });
  for (let i = 0; i < 120; i++) wire.appendRecord({ type: 'task.example', text: `tail-${i}` });
  await wire.flush();
  const expected = wire.readRestorableChain();
  const view = wire.spanView()!;
  const removed = view.get(263)!;
  expect(wire.confirmPublished({ view, throughSeq: wire.lineCount() })).toBe(384);
  const read = storage.readStream.bind(storage);
  storage.readStream = async function* (scope, key, range) {
    if (!range || (range.start < removed.end && range.end >= removed.start)) throw new Error('read removed body');
    yield* read(scope, key, range);
  };
  const result = [];
  for await (const { record } of wire.stream('restorable')) result.push(record);
  expect(result).toStrictEqual(expected);
});

it('accepts the first synchronous usage event after retirement without reading the prefix', async () => {
  const { wire, view, total, dispatcher, usage } = await session(false);
  expect(wire.confirmPublished({ view, throughSeq: 260 }, 260)).toBe(256);
  const dispatched = dispatcher.dispatch(usage(9));
  await dispatched;
  expect(total()).toBe(9);
});

it('invalidates a reader across a rescan even when its file is identical', async () => {
  const { wire, view } = await session();
  expect(wire.confirmPublished({ view, throughSeq: 260 }, 260)).toBe(256);
  const stream = wire.stream('journal')[Symbol.asyncIterator]();
  await stream.next();
  await wire.open();
  await expect(stream.next()).rejects.toThrow(/changed/);
  expect(wire.confirmPublished({ view, throughSeq: 260 }, 260)).toBe(0);
  expect(wire.readRestoreChains().journal).toHaveLength(260);
});

it('recovers branch history and global line numbers after switching across a retired block', async () => {
  const { wire } = await session();
  const input = [{ type: 'text', text: 'example' }];
  const origin = { kind: 'user' };
  wire.appendRecord({ type: 'turn.prompt', input, origin, promptId: 'p', turnId: 1, trigger: 'normal', time: 1 });
  wire.appendRecord({ type: 'context.append_message', message: { role: 'user', content: input, toolCalls: [], origin, id: 'p' }, time: 2 });
  for (let i = 0; i < 130; i++) wire.appendRecord({ type: 'task.example', text: 'removed' });
  await wire.flush();
  const view = wire.spanView()!;
  expect(wire.confirmPublished({ view, throughSeq: 392 }, 392)).toBe(384);
  const switched = await wire.switchBranch({ turns: 1 });
  expect(switched.forkLine).toBe(260);
  expect(view.current()).toBe(false);
  const read = async () => {
    const lines = [];
    for await (const line of wire.stream('restorable')) lines.push(line);
    return lines;
  };
  const branch = await read();
  expect(branch.some(({record}) => record['text'] === 'removed')).toBe(false);
  await wire.open();
  expect(await read()).toEqual(branch);
});

it('replays a late state key synchronously and releases the view after a failed attachment', async () => {
  const { wire, view, dispatcher, usage, states } = await session();
  expect(wire.confirmPublished({ view, throughSeq: 260 }, 128)).toBe(128);
  await expect(dispatcher.prepareAttach!(() => { throw new Error('attach failed'); })).rejects.toThrow('attach failed');
  expect(() => wire.readRestoreChains()).toThrow(/replay view/i);
  expect(wire.confirmPublished({ view, throughSeq: 260 }, 260)).toBe(256);
  const key = defineState('wire.test.usage', () => ({ sum: 0 }))
    .replayable({ schema: z.object({ sum: z.number() }) })
    .on(UsageRecord, (draft, event) => { draft.sum += event.usage.inputOther; });
  await dispatcher.prepareAttach!(() => {
    states.contributeState(key);
    expect(states.get(key).sum).toBe(7);
  });
  await dispatcher.dispatch(usage(3));
  expect(states.get(key).sum).toBe(10);
  await wire.flush();
});

it('retains uncommitted lines, rejects old publications and releases cancelled streams', async () => {
  const { wire, view } = await session();
  for (let i = 0; i < 130; i++) wire.appendRecord({ type: 'task.example', text: 'tail' });
  expect(wire.confirmPublished({ view, throughSeq: 260 }, 260)).toBe(0);
  const current = wire.spanView();
  const confirmed = current && wire.confirmPublished({ view: current, throughSeq: 390 }, 390);
  expect(confirmed).toBe(current ? 256 : undefined);
  await wire.flush();
  const published = { view: wire.spanView()!, throughSeq: 390 };
  expect(wire.confirmPublished(published, 256)).toBe(256);
  const abort = new AbortController();
  const stream = wire.stream('active', abort.signal)[Symbol.asyncIterator]();
  await stream.next();
  abort.abort();
  await expect(stream.next()).rejects.toMatchObject({ name: 'AbortError' });
  expect(wire.confirmPublished(published, 390)).toBe(384);
  await wire.withReplayView(({journal}) => {
    expect(journal).toHaveLength(390);
    expect(journal.at(-1)?.['text']).toBe('tail');
  });
});

for (const legacy of ['undo', 'steer']) {
  it(`preserves synchronous model input and undo anchors through legacy ${legacy} and branch restore`, async () => {
    const { wire, dispatcher } = await session();
    const origin = { kind: 'user' } as const;
    const agentId = 'test-agent';
    const text = (value: string) => [{ type: 'text' as const, text: value }];
    const prompt = (promptId: string) => wire.appendRecord({ type: 'turn.prompt', input: text(promptId), origin, promptId, trigger: 'normal' });
    for (const id of ['a', 'b']) {
      wire.appendRecord({ type: 'context.append_message', message: { role: 'user', id: legacy === 'undo' ? id : undefined, content: text(id) } });
    }
    if (legacy === 'undo') {
      wire.appendRecord({ type: 'context.clear' });
      prompt('b');
    } else wire.appendRecord({ type: 'turn.steer', input: text('b') });
    await wire.flush();
    expect(wire.confirmPublished({ view: wire.spanView()!, throughSeq: wire.lineCount() })).toBe(256);
    const check = async () => {
      const loop = wire.project('loop', lines => restoreLoopJournal(lines.map(row => row.record)));
      const undo = wire.project('undo', projectActiveUndo);
      await wire.withReplayView(() => {
        expect(loop).toStrictEqual(restoreLoopJournal(wire.readLoopChain().map(row => row.record)));
        expect(undo).toStrictEqual(projectActiveUndo(wire.readHumanJournal()));
      });
    };
    await check();
    await dispatcher.dispatch(legacy === 'undo' ? new ContextUndo({ agentId, count: 1 }) : new TurnSteer({ agentId, origin, input: text('a') }));
    await check();
    prompt('new');
    await check();
    await wire.switchBranch({ turns: 1 });
    await check();
    prompt('again');
    await check();
    await wire.flush();
  });
}
