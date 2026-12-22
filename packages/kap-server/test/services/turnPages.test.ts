import { mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { WireRecord } from '@moonshot-ai/agent-core-v2/wire/record';
import { afterEach, beforeEach, expect, it } from 'vitest';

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
