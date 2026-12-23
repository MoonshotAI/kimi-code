import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { queryObjects } from 'node:v8';
import { join } from 'node:path';

import {
  IAgentLoopService, IEventBus, IEventDispatcher, ILogService, IWireService, makeAgentScopeContext, type IAgentScopeHandle,
} from '@moonshot-ai/agent-core-v2';
import type { CollectionView } from '@moonshot-ai/agent-core-v2/_base/di/collection';
import { ContextAppendLoopEvent, ContextAppendMessage, ContextClear, ContextUndo } from '@moonshot-ai/agent-core-v2/agent/contextMemory/contextEvents';
import { TurnEnded, TurnPrompt } from '@moonshot-ai/agent-core-v2/agent/loop/turnOps';
import { AgentStateService } from '@moonshot-ai/agent-core-v2/agent/state/agentStateService';
import { EventBusService } from '@moonshot-ai/agent-core-v2/app/event/eventBusService';
import { EventDispatcherService } from '@moonshot-ai/agent-core-v2/state/eventDispatcherService';
import type { WireRecord } from '@moonshot-ai/agent-core-v2/wire/record';
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { expect, it, onTestFinished, vi } from 'vitest';

import type { ConversationItem } from '../../src/protocol/conversation';
import { ConversationFeed, type FeedEvent } from '../../src/services/conversation/conversationFeed';
import { ConversationWindow } from '../../src/services/conversation/conversationWindow';
import { applyConversationRecord, createConversationState } from '../../src/services/conversation/conversationFold';
import { TurnPageStore } from '../../src/services/conversation/turnPageStore';

const agentId = 'main';
const origin = { kind: 'user' } as const;
const late = (output: string) => new ContextAppendLoopEvent({ agentId, event: {
  type: 'tool.result', toolCallId: 'call', result: { output },
} });

function emptyView<T>(): CollectionView<T> {
  return { items: [], records: [], onDidChange: () => ({ dispose: () => {} }) } as unknown as CollectionView<T>;
}

async function setup(budget?: number) {
  const cacheDir = await mkdtemp(join(tmpdir(), 'cold-feed-'));
  const store = new TurnPageStore({ cacheDir }, budget);
  const journal: WireRecord[] = [];
  const view = { revision: { file: 'file', branch: 'branch' }, get: () => ({}), current: () => true };
  const stream = vi.fn(async function* () {
    for (const [i, record] of journal.entries()) yield { line: i + 1, record };
  });
  const wire = {
    appendRecord: (entry: WireRecord) => journal.push(entry),
    ensureOpened: async () => {}, flush: async () => {},
    lineCount: () => journal.length, journalPath: () => 'wire.jsonl', spanView: () => view,
    externallyModified: () => false, stream,
    readRestoreChains: () => ({ restorable: journal, journal }),
    readRestorableChain: () => { throw new Error('synchronous history unavailable'); },
  } as unknown as IWireService;
  const scope = makeAgentScopeContext({ agentId, agentScope: 'agents/main' });
  const bus = new EventBusService();
  bus.activateAgent(scope.agentContext);
  const logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } as unknown as ILogService;
  const dispatcher = new EventDispatcherService(wire, bus, scope, new AgentStateService(), logger, emptyView(), emptyView());
  const services = new Map<unknown, unknown>([
    [IEventBus, bus], [IEventDispatcher, dispatcher], [IWireService, wire], [ILogService, logger],
    [IAgentLoopService, { snapshot: () => ({ state: 'idle' }) }],
  ]);
  const handle = { id: agentId, accessor: { get: (id: unknown) => services.get(id) } } as unknown as IAgentScopeHandle;
  const seal = vi.spyOn(ConversationWindow, 'seal');
  const feed = new ConversationFeed(handle, undefined, { store, sessionId: 'session' });
  onTestFinished(async () => {
    feed.dispose();
    dispatcher.dispose();
    bus.dispose();
    seal.mockRestore();
    await store.serialize(() => rm(cacheDir, { recursive: true, force: true }));
  });
  await dispatcher.restore();
  await feed.ready;
  for (let turnId = 1; turnId <= 22; turnId++) {
    await dispatcher.dispatch(new TurnPrompt({ agentId, turnId, origin, input: [], promptId: `p${turnId}` }));
    await dispatcher.dispatch(new ContextAppendMessage({ agentId, message: {
      role: 'user', origin, content: [{ type: 'text', text: `question ${turnId}` }],
    } }));
    if (turnId === 2) {
      await dispatcher.dispatch(new ContextAppendMessage({ agentId, message: {
        role: 'assistant', content: [{ type: 'text', text: 'reply' }], toolCalls: [],
      } }));
    }
    if (turnId === 1) {
      await dispatcher.dispatch(new ContextAppendLoopEvent({ agentId, event: {
        type: 'step.begin', turnId: '1', step: 1, uuid: 's1',
      } }));
      await dispatcher.dispatch(new ContextAppendLoopEvent({ agentId, event: {
        type: 'tool.call', turnId: '1', step: 1, stepUuid: 's1', toolCallId: 'call', name: 'Read', args: {},
      } }));
    }
    await dispatcher.dispatch(new TurnEnded({ agentId, turnId, reason: 'completed' }));
  }
  await vi.waitFor(async () => {
    const result = await seal.mock.results.at(-1)?.value;
    expect(result?.hot.nextOrdinal).toBe(22);
    expect(result?.hot.turns).toHaveLength(20);
  });
  const result = await seal.mock.results.at(-1)?.value;
  const events: FeedEvent[] = [];
  feed.subscribe(event => events.push(event));
  return { feed, dispatcher, stream, events, store, journal, result, view };
}

it('confirms the exact wire span only while the complete directory survives trimming', async () => {
  const { result, view, journal } = await setup();
  expect(result?.published).toEqual({ view, throughSeq: journal.length });
});

it('releases the original cold turns while their published pages stay readable', async () => {
  const { store, journal, view } = await setup();
  vi.mocked(ConversationWindow.seal).mockRestore();
  class ColdItems extends Array<ConversationItem> {}
  const wire = {
    lineCount: () => journal.length, spanView: () => view,
    stream() { throw new Error('unexpected replay'); },
  } as unknown as IWireService;
  async function publish() {
    const state = createConversationState(agentId, undefined, true);
    for (const record of journal) applyConversationRecord(state, record);
    const first = state.turns[0]!;
    state.turns[0] = { ...first, items: new ColdItems(...first.items) };
    expect(queryObjects(ColdItems)).toBe(1);
    return ConversationWindow.seal({ store, sessionId: 'detached' }, state, wire, undefined, () => true);
  }
  const published = await publish();
  expect(published?.window.retained().sealed).toBe(20);
  expect(queryObjects(ColdItems)).toBe(0);
  expect((await published!.window.page(1, 1)).turns[0]!.ordinal).toBe(0);
});

it('withholds confirmation when trimming evicts the directory', async () => {
  const { result } = await setup(0);
  expect(result?.published).toBeUndefined();
});

it.each([true, false])('orders late results before immediate reads and undo, evicted=%s', async evict => {
  const { feed, dispatcher, stream, events, store } = await setup();
  if (evict) await store.deleteSession('session');
  await dispatcher.dispatch(late('first'));
  await dispatcher.dispatch(late('second'));
  const [page, first] = await Promise.all([feed.page(1, 1), feed.firstPage(22, true, new AbortController().signal)]);
  for (const snapshot of [page, first]) expect(snapshot.turns[0]?.items.at(-1)).toMatchObject({ output: 'second' });
  expect(events.flatMap(e => e.type === 'item.ended' ? [e.item] : [])).toMatchObject([{ output: 'first' }, { output: 'second' }]);
  expect(stream.mock.calls.length > 0).toBe(evict);
  await dispatcher.dispatch(new ContextUndo({ agentId, count: 21 }));
  const kept = await feed.page(undefined, 22);
  expect(kept.turns).toHaveLength(1);
  expect(kept.turns[0]?.items.at(-1)).toMatchObject({ output: 'second' });
});

it('looks up feedback from the newly committed cold turn and rejects a page overtaken by undo', async () => {
  const { feed, dispatcher } = await setup();
  const id = (await feed.page(2, 1)).turns[0]!.turn_id;
  await dispatcher.dispatch(new TurnEnded({ agentId, turnId: 2, reason: 'completed', requestId: 'late' }));
  expect(await feed.lookupFeedback(id)).toMatchObject({ requestId: 'late' });
  const first = feed.firstPage(22, false, new AbortController().signal);
  await dispatcher.dispatch(new ContextUndo({ agentId, count: 21 }));
  await expect(first).rejects.toThrow('Conversation page changed');
  expect(await feed.lookupFeedback(id)).toBeUndefined();
});

it.each([false, true])('retains both late changes across cold turns, evicted=%s', async evict => {
  const { feed, dispatcher, store, events } = await setup();
  if (evict) await store.deleteSession('session');
  await dispatcher.dispatch(late('retained'));
  await dispatcher.dispatch(new TurnEnded({ agentId, turnId: 2, reason: 'completed', requestId: 'second' }));
  const { turns } = await feed.page(2, 2);
  expect(turns[0]?.items.at(-1)).toMatchObject({ output: 'retained' });
  expect(await feed.lookupFeedback(turns[1]!.turn_id)).toMatchObject({ requestId: 'second' });
  expect(events.some(e => e.type === 'turns.removed')).toBe(false);
});

it('keeps the entire burst in order when the pending changes exceed the memory limit', async () => {
  const { feed, dispatcher, events } = await setup();
  const outputs = Array.from({ length: 145 }, (_, i) => String(i));
  await Promise.all(outputs.map(output => dispatcher.dispatch(late(output))));
  expect((await feed.page(1, 1)).turns[0]?.items.at(-1)).toMatchObject({ output: '144' });
  expect(events.flatMap(e => e.type === 'item.ended' && e.item.type === 'tool_call' ? [e.item.output] : [])).toEqual(outputs);
});

it('delivers changes appended during a journal snapshot without retrying the page', async () => {
  const { feed, dispatcher, events, stream, journal } = await setup();
  const entered = deferred();
  const resume = deferred();
  stream.mockImplementationOnce(async function* () {
    const snapshot = journal.slice();
    entered.resolve();
    await resume.promise;
    for (const [i, record] of snapshot.entries()) yield { line: i + 1, record };
  });
  const outputs = Array.from({ length: 270 }, (_, i) => String(i));
  await Promise.all(outputs.map(output => dispatcher.dispatch(late(output))));
  await entered.promise;
  await dispatcher.dispatch(late('last'));
  resume.resolve();
  expect((await feed.page(1, 1)).turns[0]?.items.at(-1)).toMatchObject({ output: 'last' });
  expect(events.flatMap(e => e.type === 'item.ended' && e.item.type === 'tool_call' ? [e.item.output] : [])).toEqual([...outputs, 'last']);
});

it('clears the entire directory before a pending late result can resurface', async () => {
  const { feed, dispatcher, events } = await setup();
  await dispatcher.dispatch(late('discarded'));
  await dispatcher.dispatch(new ContextClear({ agentId }));
  expect(await feed.page(undefined, 22)).toEqual({ turns: [], has_more: false });
  expect(events.at(-1)).toMatchObject({ type: 'turns.removed' });
});

it('replaces a cold item when its debug field disappears across JSON', async () => {
  const { feed, dispatcher, events, journal } = await setup();
  await dispatcher.dispatch(new ContextAppendLoopEvent({ agentId, event: {
    type: 'step.end', turnId: '1', step: 1, uuid: 's1', finishReason: 'end_turn', requestId: 'late',
  } }));
  expect((await feed.page(1, 1)).turns[0]?.items.at(-1)?.debug).toBeDefined();
  journal.pop();
  await dispatcher.restore();
  const item = (await feed.page(1, 1)).turns[0]?.items.at(-1);
  expect(item?.debug).toBeUndefined();
  expect(JSON.parse(JSON.stringify(events))).toContainEqual(expect.objectContaining({ type: 'item.ended', item: JSON.parse(JSON.stringify(item)) }));
});
