import { mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { WireRecord } from '@moonshot-ai/agent-core-v2/wire/record';
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { ConversationWindow } from '../../src/services/conversation/conversationWindow';
import { PageChanged, subscribePage, subscribeSealed } from '../../src/services/conversation/pageSubscription';

import { applyConversationRecord, createConversationState, settleOrphanTurns } from '../../src/services/conversation/conversationFold';
import { withModelContext } from '../../src/services/conversation/modelContext';
import { TurnPages, type TurnPageSource } from '../../src/services/conversation/turnPages';
import { TurnPageStore } from '../../src/services/conversation/turnPageStore';

let cacheDir: string;
let store: TurnPageStore;
beforeEach(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), 'turn-pages-'));
  store = new TurnPageStore({ cacheDir });
});
afterEach(async () => rm(cacheDir, { recursive: true, force: true }));

function source(records: WireRecord[]): TurnPageSource {
  return {
    sessionId: 'session', agentId: 'main', branch: 'active', generation: 'file-1', wireVersion: '1',
    throughSeq: records.length, debug: false, local: true, isCurrent: () => true,
    async *stream(kind) {
      expect(kind).toBe('restorable');
      for (const [index, record] of records.entries()) yield { record: { time: 0, ...record }, line: index + 1 };
    },
  };
}

function loop(event: Record<string, unknown>): WireRecord {
  return { type: 'context.append_loop_event', event };
}

function turn(turnId: number, text: string, url?: string): WireRecord[] {
  const id = `p${turnId}`;
  const origin = { kind: 'user' };
  const content: unknown[] = [{ type: 'text', text }];
  if (url) content.push({ type: 'image_url', imageUrl: { url } });
  return [
    { type: 'turn.prompt', turnId, promptId: id, origin, input: [] },
    { type: 'context.append_message', message: { role: 'user', id, origin, content } },
    { type: 'context.append_message', message: { role: 'user', origin: { kind: 'injection', variant: 'plan_mode' }, content: [{ type: 'text', text: 'debug only' }] } },
    loop({ type: 'step.begin', turnId: String(turnId), step: 1, uuid: id }),
    loop({ type: 'content.part', turnId: String(turnId), step: 1, stepUuid: id, part: { type: 'text', text: 'reply' } }),
    loop({ type: 'step.end', turnId: String(turnId), step: 1, uuid: id, finishReason: 'end_turn' }),
    { type: 'turn.ended', turnId, reason: 'completed', requestId: `req${turnId}` },
  ];
}

async function files() {
  const root = join(cacheDir, 'turn-pages');
  return (await readdir(root, { recursive: true })).map(name => join(root, name));
}

it.each([false, true])('matches the full fold at every ordinal after fork, failed compaction, undo and orphan recovery (debug=%s)', async debug => {
  const records = [
    ...turn(1, 'first'), { type: 'full_compaction.begin', source: 'manual' },
    { type: 'full_compaction.cancel', error: { message: 'failed' } }, ...turn(2, 'gone'),
    { type: 'context.undo', count: 1 }, ...turn(3, 'last').slice(0, -1),
  ];
  const fork = { source: 'fork', forkedFrom: 'parent' } as const;
  const state = createConversationState('main', fork, true);
  for (const record of records) applyConversationRecord(state, record);
  const turns = settleOrphanTurns(state).turns.map(t => debug ? withModelContext(t, state.modelContext[t.turn_id]) : t);
  expect(JSON.stringify(turns)).not.toContain('gone');
  expect(JSON.stringify(turns).includes('debug only')).toBe(debug);
  const pages = new TurnPages(store, { ...source(records), debug, fork });
  for (const before of [undefined, 0, ...turns.map(t => t.ordinal), 99]) {
    const older = turns.filter(t => before === undefined || t.ordinal < before);
    for (const limit of [1, 2, 20]) {
      const page = await pages.page(before, limit);
      expect(page.turns).toStrictEqual(JSON.parse(JSON.stringify(older.slice(-limit))));
      expect(page.has_more ? page.turns[0]?.ordinal : null).toBe(older.length > limit ? older.at(-limit)?.ordinal : null);
    }
  }
});

it('revises the original call across an oversized turn and keeps old feedback, owner and undo anchors', async () => {
  const first = turn(1, 'first');
  first.splice(4, 0, loop({ type: 'tool.call', turnId: '1', step: 1, stepUuid: 'p1', toolCallId: 'call', name: 'Read' }));
  const records = [...first, ...turn(2, '大'.repeat(360000)), ...turn(3, 'last')];
  const old = new TurnPages(store, source(records));
  const page = await old.page(2, 20);
  expect(page.turns.map(t => t.ordinal)).toEqual([1]);
  expect(page.has_more).toBe(true);
  const id = (await old.page(1, 1)).turns[0]!.turn_id;
  const next = new TurnPages(store, source([...records, loop({ type: 'tool.result', toolCallId: 'call', result: { output: 'late' } })]));
  const summary = await next.summary();
  expect(summary.ownerPromptId).toBe('p3');
  expect(summary.anchors.map(a => a.turnId)).toContain(id);
  expect(summary.tools).toContainEqual(['call', id]);
  expect(await next.turn(id)).toMatchObject({ feedback: { requestId: 'req1' }, turn: { items: expect.arrayContaining([expect.objectContaining({ item_id: 'call', output: 'late' })]) } });
  expect(JSON.stringify(await old.turn(id))).not.toContain('late');
});

it('loads blobs only for selected turns, accounts for expanded bytes, and never saves inline media', async () => {
  const data = 'data:image/png;base64,' + 'a'.repeat(1050000);
  const input = source([...turn(1, 'old'), ...turn(2, 'image', 'blobref:example')]);
  const pages = new TurnPages(store, { ...input, loadMedia: async () => data });
  const page = await pages.page(undefined, 2);
  expect(page.turns.map(t => t.ordinal)).toEqual([1]);
  expect(JSON.stringify(page)).toContain(data);
  await new TurnPages(store, source(turn(3, 'inline', data))).page(undefined, 1);
  const unsafe = [];
  const saved = [];
  for (const file of await files()) {
    const info = await stat(file);
    const mode = info.isDirectory() ? 0o700 : 0o600;
    if (process.platform !== 'win32' && (info.mode & 0o777) !== mode) unsafe.push(file);
    if (info.isFile()) saved.push(await readFile(file, 'utf8'));
  }
  expect(unsafe).toEqual([]);
  expect(saved.join('')).toContain('blobref:example');
  expect(saved.join('')).not.toContain('data:image');
});

it('reopens without replay and rebuilds damaged pages and directories before serving a new version', async () => {
  const input = source(turn(1, 'old'));
  const read = (s: TurnPageSource) => new TurnPages(store, s).page(undefined, 1);
  const first = await read(input);
  expect(await read({ ...input, stream: () => { throw new Error('unexpected replay'); } })).toEqual(first);
  for (const suffix of ['.page', '.index']) {
    const file = (await files()).find(name => name.endsWith(suffix))!;
    await writeFile(file, 'broken');
    expect(await read(input)).toEqual(first);
    expect(await readFile(file, 'utf8')).not.toBe('broken');
  }
  for (const patch of [{ branch: 'other' }, { generation: 'new' }, { wireVersion: '2' }, { agentId: 'child' }, { sessionId: 'second' }, { debug: true }]) {
    expect(JSON.stringify(await read({ ...source(turn(1, 'new')), ...patch }))).toContain('new');
  }
  await store.deleteSession('session');
  expect(JSON.stringify(await read(source(turn(1, 'deleted'))))).toContain('deleted');
});

it('refuses stale or remote reads and falls back to replay on a linked cache or exhausted budget', async () => {
  const input = source(turn(1, 'text'));
  for (const patch of [{ local: false }, { sessionId: '../escape' }, { isCurrent: () => false }]) {
    await expect(new TurnPages(store, { ...input, ...patch }).page(undefined, 1)).rejects.toThrow();
  }
  await new TurnPages(new TurnPageStore({ cacheDir }, 1), input).page(undefined, 1);
  expect((await files()).filter(f => f.endsWith('.page'))).toHaveLength(0);
  const root = join(cacheDir, 'turn-pages');
  await rm(root, { recursive: true });
  await symlink(cacheDir, root, 'junction');
  expect(JSON.stringify(await new TurnPages(store, input).page(undefined, 1))).toContain('text');
  expect(await readdir(cacheDir)).toEqual(['turn-pages']);
});

it('keeps running work off disk while sealing older turns', async () => {
  const pages = new TurnPages(store, { ...source([...turn(1, 'sealed'), ...turn(2, 'pending').slice(0, -1)]), runningTurn: 2 });
  expect((await pages.page(undefined, 2)).turns.at(-1)?.status).toBe('running');
  const blocks = (await files()).filter(name => name.endsWith('.page'));
  expect(blocks).toHaveLength(1);
  expect(await readFile(blocks[0]!, 'utf8')).toContain('sealed');
  expect(await readFile(blocks[0]!, 'utf8')).not.toContain('pending');
  expect((await pages.page(1, 1)).turns[0]?.ordinal).toBe(0);
});

it('discards a generation that changed during replay without publishing it', async () => {
  let valid = true;
  const input = source(turn(1, 'stale'));
  const pages = new TurnPages(store, {
    ...input, isCurrent: () => valid,
    async *stream(kind) {
      yield* input.stream(kind);
      valid = false;
    },
  });
  await expect(pages.page(undefined, 1)).rejects.toThrow();
  expect((await files()).filter(f => f.endsWith('.index'))).toEqual([]);
});

it('keeps old replies, tools and undo anchors addressable across the hot boundary without replay', async () => {
  const first = turn(1, 'first');
  first.splice(4, 0, loop({ type: 'tool.call', turnId: '1', step: 1, stepUuid: 'p1', toolCallId: 'call', name: 'Read' }));
  const records = [...first, ...turn(2, 'x'.repeat(4200000)), ...Array.from({ length: 22 }, (_, i) => turn(i + 3, 'next')).flat()];
  const input = { ...source(records), debug: true };
  const window = await ConversationWindow.restore(store, input);
  expect(window.retained()).toMatchObject({ sealed: 20, active: 0 });
  const firstPage = await window.page(1, 1);
  const id = firstPage.turns[0]!.turn_id;
  expect(await window.feedbackTurn(id, 'p1:0')).toMatchObject({ requestId: 'req1' });
  expect(await window.feedbackTurn(id, 'absent')).toBeUndefined();
  expect(await window.undoPlan(id)).toMatchObject({ anchors: 24, removed: expect.arrayContaining([id]) });
  const late = { ...loop({ type: 'tool.result', toolCallId: 'call', result: { output: 'late' } }), time: 42 };
  await window.append(input.throughSeq + 1, [late]);
  expect(JSON.stringify(firstPage)).not.toContain('late');
  for (const debug of [false, true]) {
    const full = new TurnPages(store, { ...source([...records, late]), debug });
    for (const before of [1, 2, 7, undefined]) {
      expect(await window.page(before, 20, { debugContext: debug })).toStrictEqual(await full.page(before, 20));
    }
  }
  await window.append(input.throughSeq + 2, [{ type: 'context.undo', count: 23 }]);
  expect(window.summary()).toMatchObject({ latestAgentTurnId: id, ownerPromptId: 'p1' });
  expect(await window.page(undefined, 20)).toMatchObject({ turns: [{ turn_id: id }], has_more: false });
  await window.append(input.throughSeq + 3, turn(25, 'after undo').slice(0, -1));
  expect((await window.page(undefined, 1)).turns[0]).toMatchObject({ ordinal: 1, status: 'running' });
});

it('evicts oversized ended turns while keeping an active turn and rejects a page overtaken by undo', async () => {
  const start = deferred();
  const finish = deferred<string>();
  const input = source([...turn(1, 'x'.repeat(4200000)), ...turn(2, 'open', 'blobref:image').slice(0, -1)]);
  const window = await ConversationWindow.restore(store, { ...input, runningTurn: 2, loadMedia: () => { start.resolve(); return finish.promise; } });
  expect(window.retained()).toMatchObject({ sealed: 0, active: 1 });
  const pending = window.page(undefined, 1);
  await start.promise;
  await window.append(input.throughSeq + 1, [{ type: 'context.undo', count: 1 }]);
  finish.resolve('data:image/png;base64,AA');
  await expect(pending).rejects.toThrow(/changed/);
  expect((await window.page(undefined, 1)).turns[0]?.ordinal).toBe(0);
});

it('sends the initial turns before later deltas, drops covered events and releases a cancelled read', async () => {
  const frames: string[] = [];
  const gate = deferred();
  const sub = subscribePage(async signal => {
    await gate.promise;
    signal.throwIfAborted();
    return { throughSeq: 2, page: { turns: [], has_more: false } };
  }, frame => frames.push(frame.type === 'notice' ? frame.title : frame.type));
  sub.push({ type: 'notice', level: 'warning', title: 'covered' }, 2);
  sub.push({ type: 'notice', level: 'warning', title: 'next' }, 3);
  sub.push({ type: 'notice', level: 'warning', title: 'live' });
  expect(frames).toEqual([]);
  gate.resolve();
  await sub.ready;
  sub.push({ type: 'notice', level: 'warning', title: 'duplicate' }, 2);
  expect(frames).toEqual(['turns', 'next', 'live']);
  sub.dispose();
  const cancelled = subscribePage(signal => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(new Error('cancelled')));
  }), frame => frames.push(frame.type));
  cancelled.dispose();
  await cancelled.ready;
  expect(frames).toEqual(['turns', 'next', 'live']);
});

it('keeps restricted model context out of ordinary local pages and handles parallel readers independently', async () => {
  const input = source(Array.from({ length: 24 }, (_, i) => turn(i + 1, 'x')).flat());
  const window = await ConversationWindow.restore(store, input);
  const controller = new AbortController();
  const first = window.page(1, 1, {}, controller.signal);
  const second = window.page(1, 1);
  controller.abort();
  await expect(first).rejects.toMatchObject({ name: 'AbortError' });
  expect((await second).turns[0]).toMatchObject({ ordinal: 0 });
  await expect(window.page(1, 1, { debugContext: true })).rejects.toThrow(/debug/i);
  const blocks = (await files()).filter(path => path.endsWith('.page'));
  expect(blocks.length).toBeGreaterThan(0);
  for (const path of blocks) expect(await readFile(path, 'utf8')).not.toContain('debug only');
});

it('retries a changed first page once, drains live events after turns and releases both reads', async () => {
  const input = { ...source(turn(1, 'from disk')), agentId: 'child' };
  const expected = await new TurnPages(store, input).page(undefined, 20);
  const frames: unknown[] = [];
  let opened = 0;
  let released = 0;
  const sub = subscribePage(async signal => {
    const attempt = ++opened;
    const pages = new TurnPages(store, { ...input, isCurrent: () => attempt === 2, stream: () => { throw new Error('unexpected replay'); } });
    try {
      return await pages.firstPage(20, signal);
    } finally {
      released++;
    }
  }, frame => frames.push(frame));
  const notice = { type: 'notice', level: 'warning', title: 'after' } as const;
  sub.push(notice, input.throughSeq + 1);
  await sub.ready;
  expect(frames).toEqual([{ type: 'turns', ...expected }, notice]);
  expect(released).toBe(2);
  sub.dispose();
});

it('keeps the last ended agent and its continuation owner across cold system turns and undo', async () => {
  const records = [
    ...turn(1, 'before').slice(0, -1), { type: 'turn.ended', turnId: 1, reason: 'cancelled' },
    ...Array.from({ length: 22 }, () => [
      { type: 'full_compaction.begin', source: 'manual' }, { type: 'full_compaction.cancel', error: { message: 'failed' } },
    ]).flat(), ...turn(2, 'removed'), { type: 'context.undo', count: 1 },
  ];
  const input = source(records);
  const window = await ConversationWindow.restore(store, input);
  const turnId = (await window.page(1, 1)).turns[0]!.turn_id;
  expect((await window.page(undefined, 20)).turns.every(entry => entry.kind === 'system')).toBe(true);
  expect(window.summary()).toMatchObject({ latestAgentTurnId: turnId, latestAgentEnded: true, ownerPromptId: 'p1', continuable: true });
});

it('keeps a pending approval resident until resolution even when the turn has ended', async () => {
  const first = turn(1, 'before');
  first.splice(4, 0, { type: 'interaction.request', id: 'approval', kind: 'approval', toolCallId: 'call', request: { toolName: 'Read', turnId: 1 } });
  const input = source([...first, ...Array.from({ length: 24 }, (_, i) => turn(i + 2, 'next')).flat()]);
  const window = await ConversationWindow.restore(store, input);
  expect(window.retained()).toMatchObject({ active: 1, sealed: 20 });
  await window.append(input.throughSeq + 1, [{ type: 'interaction.resolved', id: 'approval', response: { decision: 'approved' } }]);
  expect(window.retained()).toMatchObject({ active: 0, sealed: 20 });
});

it('packs a cold page of short replies together and reopens only its block', async () => {
  const records = Array.from({ length: 60 }, (_, i) => turn(i, `item ${i}`)).flat();
  const window = await ConversationWindow.restore(store, source(records));
  const blocks = (await files()).filter(path => path.endsWith('.page'));
  expect(blocks).toHaveLength(1);
  const page = await window.page(20, 20);
  expect(page.turns.map(entry => entry.ordinal)).toEqual(Array.from({ length: 20 }, (_, i) => i));
  expect(page.has_more).toBe(false);
});

function coldHistory(url?: string) {
  const records = Array.from({ length: 25 }, (_, i) => turn(i + 1, `question ${i}`, i === 0 ? url : undefined)).flat();
  records.splice(4, 0, loop({ type: 'tool.call', turnId: '1', step: 1, stepUuid: 'p1', toolCallId: 'call', name: 'Read' }));
  return records;
}

const delayed = { ...loop({ type: 'tool.result', toolCallId: 'call', result: { output: 'late output' } }), time: 42 };

it('replays evicted turns at the committed boundary before applying a late result', async () => {
  const records = coldHistory();
  const window = await ConversationWindow.restore(new TurnPageStore({ cacheDir }, 1024), source(records));
  expect((await files()).filter(path => path.endsWith('.page'))).toEqual([]);
  const first = await window.page(5, 5);
  expect(first.turns.map(t => t.ordinal)).toEqual([0, 1, 2, 3, 4]);
  const id = first.turns[0]!.turn_id;
  expect(await window.undoPlan(id)).toMatchObject({ anchors: 25 });
  records.push(delayed);
  await window.append(records.length, [delayed]);
  expect(await window.feedbackTurn(id, 'p1:0')).toMatchObject({ requestId: 'req1' });
  const actual = await window.page(1, 1);
  expect(JSON.stringify(actual)).toContain('late output');
  expect(actual).toStrictEqual(await new TurnPages(store, source(records)).page(1, 1));
});

it('rejects partial replay and preserves the previous page and summary after a failed batch', async () => {
  const records = coldHistory();
  const window = await ConversationWindow.restore(new TurnPageStore({ cacheDir }, 1), source(records));
  const previous = window.summary();
  const page = await window.page(undefined, 20);
  const removed = records.pop()!;
  const batch = [...turn(26, 'uncommitted'), delayed];
  const seq = previous.throughSeq + batch.length;
  await expect(window.append(seq, batch)).rejects.toThrow();
  expect(window.summary()).toEqual(previous);
  expect(await window.page(undefined, 20)).toEqual(page);
  records.push(removed, ...batch);
  await window.append(seq, batch);
  expect(window.summary()).toMatchObject({ throughSeq: seq, ownerPromptId: 'p26' });
});

it('serves inline media outside the hot window without caching the data URL', async () => {
  const url = 'data:image/png;base64,AA==';
  const records = coldHistory(url);
  const window = await ConversationWindow.restore(store, { ...source(records), debug: true });
  expect(window.retained()).toMatchObject({ sealed: 20, active: 0 });
  expect(JSON.stringify(await window.page(1, 1))).toContain(url);
  records.push(delayed);
  await window.append(records.length, [delayed]);
  const result = JSON.stringify(await window.page(1, 1, { debugContext: true }));
  expect(result).toContain(url);
  expect(result).toContain('late output');
  const saved = [];
  for (const path of await files()) if ((await stat(path)).isFile()) saved.push(await readFile(path, 'utf8'));
  expect(saved.join('')).toContain('question 1');
  expect(saved.join('')).not.toContain(url);
});

it('builds a first frame without an index and recovers after block eviction', async () => {
  const pages = new TurnPages(store, source(turn(1, 'first')));
  const signal = new AbortController().signal;
  const snapshot = await pages.firstPage(10, signal);
  expect(JSON.stringify(snapshot)).toContain('first');
  await rm((await files()).find(path => path.endsWith('.page'))!);
  expect(await pages.firstPage(10, signal)).toEqual(snapshot);
});

it.each([false, true])('reacquires a superseded first frame once and refuses mixed generations (persistent=%s)', async persistent => {
  const old = new TurnPages(store, source(turn(1, 'obsolete')));
  await old.page(undefined, 1);
  const next = new TurnPages(store, { ...source(turn(1, 'replacement')), generation: 'file-2' });
  const expected = await next.page(undefined, 1);
  const frames: unknown[] = [];
  let releases = 0;
  const sub = subscribeSealed({ debug: false, limit: 1,
    async acquire() { return { reader: !releases || persistent ? old : next, dispose() { releases++; } }; },
    onLive: () => ({ dispose() {} }), invalidate: () => frames.push('invalidated'), send: frame => frames.push(frame),
  });
  const [outcome] = await Promise.allSettled([sub.ready]);
  const conflict = { status: 'rejected', reason: expect.any(PageChanged) };
  expect(outcome).toEqual(persistent ? conflict : { status: 'fulfilled', value: undefined });
  expect(releases).toBe(2);
  expect(frames).toEqual(persistent ? [] : [{ type: 'turns', ...expected }]);
  sub.dispose();
});

it('refuses to publish a short replay as a complete first frame or window', async () => {
  const records = turn(1, 'partial');
  const input = source(records);
  records.pop();
  await expect(new TurnPages(store, input).firstPage(10, new AbortController().signal)).rejects.toBeInstanceOf(PageChanged);
  await expect(ConversationWindow.restore(store, input)).rejects.toBeInstanceOf(PageChanged);
  expect((await files()).filter(path => path.endsWith('.index'))).toEqual([]);
});
